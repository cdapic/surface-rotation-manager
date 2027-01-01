# 状态机与恢复流程

---

## 1. 系统健康状态机

### 1.1 状态定义

```
S_OK                     全链路健康
S_LIMITED_BY_POLICY      A 闸门限制：被 touch-mode 判定阻断（非故障）
S_DEGRADED_CLAIM         B 闸门异常：Mutter 认领失败且已卡死
S_BROKEN_SENSOR          传感器存在但无方向数据
S_BROKEN_HARDWARE        未检测到加速度计
S_DEGRADED_UNKNOWN       探测不完整或失败
```

### 1.2 状态转移

```
                    ┌──────────────┐
                    │  探测触发     │
                    └──────┬───────┘
                           ▼
              ┌────────────────────────┐
              │  computeHealth(4 层快照) │  完整规则见 02-architecture §3.3
              └────────────┬───────────┘
                           ▼
   ┌───────────────────────────────────────────────────────────┐
   │ Hardware=absent → BROKEN_HARDWARE                          │
   │ Hardware=unknown → DEGRADED_UNKNOWN                        │
   │ Sensor=silent → BROKEN_SENSOR                              │
   │ Sensor=unknown → DEGRADED_UNKNOWN                          │
   │ Sensor ∈ {live, stale}:                                    │
   │   Mutter=managed → S_OK                                    │
   │   Mutter=unknown → DEGRADED_UNKNOWN                        │
   │   Mutter=unmanaged:                                        │
   │     Policy=blocked-by-touch-mode → LIMITED_BY_POLICY       │
   │     Policy∈{allowed, blocked-by-lock} → DEGRADED_CLAIM     │
   │     Policy=unknown → DEGRADED_UNKNOWN                      │
   │ 探测抛错 → DEGRADED_UNKNOWN（保留上次有效快照）             │
   └───────────────────────────────────────────────────────────┘
                           │
                           ▼
                  状态变化？ ──否──→ 保持
                           │是
                           ▼
                  更新图标 + 缓存快照
                           │
                           ▼
                  是否需要提示用户？
                  （仅在进入 DEGRADED/BROKEN 时提示一次，
                    同一状态不重复提示）
```

### 1.3 不变量

| # | 不变量 |
|---|---|
| I1 | 状态只能由探测结果推导，不得由恢复动作的结果直接设定 |
| I2 | 恢复动作执行后必须重跑探测，状态由新探测结果决定 |
| I3 | 相同状态不重复提示（避免打扰） |
| I4 | 探测失败不等于设备故障 → 归入 `DEGRADED_UNKNOWN` |
| I5 | `LIMITED_BY_POLICY` **不是**故障态，不应用故障态的图标与文案 |
| I6 | `Sensor=stale`（60 s 未变化）不构成整体故障，只影响 Sensor 行文案 | 
| I7 | `blocked-by-lock` 是用户意图，不得当作 A 闸门限制；方向锁定状态独立成行展示 |

---

## 2. 恢复动作状态机（单个动作）

### 2.1 通用动作生命周期

```
        ┌──────────┐
        │  IDLE    │
        └────┬─────┘
             │ 用户触发
             ▼
        ┌──────────┐
        │ PRECHECK │  可执行性检查（如：是否已达次数上限）
        └────┬─────┘
             │ 通过
             ▼
        ┌──────────┐
        │  RUNNING │  实际动作
        └────┬─────┘
             │
        ┌────┴─────────────┐
        ▼                  ▼
   ┌─────────┐       ┌──────────┐
   │ SUCCESS │       │ FAILURE  │
   └────┬────┘       └────┬─────┘
        │                 │ 回滚（如有原值需还原）
        ▼                 ▼
   ┌──────────┐      ┌──────────┐
   │ VERIFY   │      │ ROLLED   │
   │ 重新探测  │      │   BACK   │
   └────┬─────┘      └────┬─────┘
        │                 │
        └────────┬────────┘
                 ▼
        ┌──────────┐
        │  REPORT  │  结构化结果 → 菜单结果行
        └────┬─────┘
             ▼
        ┌──────────┐
        │   IDLE   │
        └──────────┘
```

### 2.2 动作结果语义

| status | 含义 | 典型场景 |
|---|---|---|
| `success` | 动作达成目标，且验证通过 | 重认领后认领失败计数归零、方向数据恢复 |
| `partial` | 动作达成部分目标 | 重认领成功，但 A 闸门仍限制 → 自动旋转仍不可用 |
| `failure` | 动作未达成目标 | 代理重启被拒绝、翻转后状态未变 |
| `skipped` | 主动放弃执行 | 次数上限已到、状态本就健康无需恢复 |

### 2.3 `skipped` 的必要性

"状态本来就健康"时点击恢复，应返回 `skipped` 而非 `success`——
否则用户会误以为工具做了事。这是 C5"明确的执行结果"的具体落实。

---

## 3. `reclaimAccelerometer` 详细流程

### 3.1 流程

```
入口：reclaimAccelerometer()
  │
  ├─ PRECHECK
  │    ├─ 检查动作冷却窗口（见 §5）
  │    └─ 检查本会话动作次数上限
  │
  ├─ RUNNING
  │    ├─ OLD ← 读 orientation-lock            ← 必须先读
  │    ├─ 记录 before 快照
  │    ├─ 写 orientation-lock = !OLD
  │    ├─ 等待 ≥300 ms（Mutter 需处理 GSettings 变更）
  │    ├─ 写 orientation-lock = OLD            ← 还原（C3）
  │    └─ 等待 ≥300 ms
  │
  ├─ 回滚保护（finally）
  │    └─ 若 orientation-lock ≠ OLD → 强制写回 OLD
  │         若写回失败 → status=failure，detail 说明状态已被改变
  │
  ├─ VERIFY
  │    ├─ 重新探测四层（S 层状态只能由新探测推导）
  │    └─ 判定（按新探测的整体状态）：
  │          S_OK                  → success
  │          S_LIMITED_BY_POLICY   → partial（A 闸门仍限制）
  │          S_DEGRADED_CLAIM/其他 → failure（未达成恢复目标）
  │
  └─ REPORT
```

### 3.2 为什么必须还原 `OLD`

用户可能**主动**开启了方向锁定（`orientation-lock=true`，因为正在用外接显示器或
希望固定方向）。恢复操作是为了修传感器认领，不应该顺带解除用户的锁定意图。

**若不还原**：一次恢复就把用户的锁定状态改了 → 屏幕在恢复后意外开始旋转 → 比原故障更糟。

> **验证口径**：`Failed to claim accelerometer` 的 journal 计数是本次启动的历史累计值，
> 不会回溯清零；恢复是否生效以**动作后的新四层探测**（整体状态是否改善）为准，
> 诊断报告保留历史日志供排查。

**关键**：`reclaimAccelerometer` 只在整体状态为 `S_OK`、未检测到加速度计、或前检查失败时
`skipped`；`S_LIMITED_BY_POLICY` 下仍可执行（用于清除被 A 闸门掩盖的 B 闸门，结果通常为 `partial`）。

### 3.3 失败时的诚实反馈

若翻转后 Mutter 仍不认领：
- 不重试（避免无限循环）
- 返回 `failure`，`detail` 说明"翻转 orientation-lock 未触发重新认领"
- `nextSuggestion` 建议改用"重启传感器代理"

### 3.4 `toggleAutoRotate`（V0.2，方向锁定切换）

```
入口：toggleAutoRotate() / setAutoRotate(enabled)
  │
  ├─ PRECHECK
  │    └─ 恢复动作 busy → skipped
  │
  ├─ RUNNING
  │    └─ 写 orientation-lock = !enabled（直接用户设置，不翻转回滚）
  │          写失败或读回不一致 → failure
  │
  ├─ VERIFY
  │    └─ 重新探测四层（整体状态按新快照展示）
  │
  └─ REPORT（status/detail/before/after/nextSuggestion；写成功即 success）
```

- 不受 C4 次数上限/冷却限制（用户随时可锁定/解锁）；不改变其他状态。
- 执行期间占用全局 busy 标志，其他恢复动作返回 `skipped`。
- 执行后新探测若仍异常属于既有状态，不把 `success` 降级（本动作目标只是切换锁定设置）。

---

## 4. `restartSensorProxy` 详细流程

```
入口：restartSensorProxy()
  │
  ├─ PRECHECK
  │    ├─ 扩展启用且提权通道可用（否则 skipped）
  │    ├─ 无其他恢复动作执行中（busy → skipped）
  │    ├─ 已有 before 快照（无 → skipped）
  │    ├─ 整体状态 ∈ {DEGRADED_CLAIM, BROKEN_SENSOR, DEGRADED_UNKNOWN}
  │    │     否则 skipped：OK=健康；LIMITED_BY_POLICY=A 闸门非代理故障；BROKEN_HARDWARE=无硬件
  │    └─ 次数上限（3/3）与冷却（同动作 60 s、全局 10 s）→ skipped
  │
  ├─ RUNNING
  │    ├─ 记录 before 快照；计数 +1（仅内存）
  │    ├─ 先在 system bus 上监视 net.hadess.SensorProxy（代理总线名）
  │    ├─ privileged.restartSensorProxy()
  │    │      → 预检规则文件不存在 → 不发 D-Bus，直接 denied（不弹认证框）
  │    │      → systemd D-Bus RestartUnit('iio-sensor-proxy.service', 'replace')
  │    │      → 未授权 / 超时 / 无单元 → failure（取消监视；不向上抛异常）
  │    └─ 等待监视结果（最长 12 s）：
  │          · 初始在位（Hardware=present/absent）：消失后再次出现 → 重启确认
  │          · 初始不在位（Hardware=unknown）：出现 → 重启确认
  │          · 超时未确认 → failure「已请求重启，但传感器代理未在 12 s 内重新出现」
  │
  ├─ VERIFY
  │    └─ 有界轮询：每 500 ms 重新探测一次，最多 10 次，
  │       直到整体状态为 OK 或 LIMITED_BY_POLICY（稳定态）或次数用尽
  │       （Mutter 重新认领与代理出数通常需要 1–2 s）
  │       判定：
  │         S_OK                → success
  │         S_LIMITED_BY_POLICY → partial（重启生效但 A 闸门仍限制）
  │         其他 / 探测失败     → failure
  │
  └─ REPORT（统一结果结构；记录动作时间与计数，受全局 busy 保护）
```

### 4.1 代理重启后的重新认领问题（Q5，已验证）

T-2 实测（`docs/00-baseline.md` §11）：代理重启后 Mutter 自动重新 Claim（15:39:21.615），
proxy 因 IIO buffer 无数据回退 sysfs polling，方向数据恢复，至 15:41:16 无新增超时。
**⇒ 重启代理在本故障态有效；V0.3 `restartSensorProxy` 保留。**

---

## 5. 次数限制与冷却（C4）

### 5.1 规则

| 限制项 | 值 | 理由 |
|---|---|---|
| 单会话动作上限 | 每个动作类型各 **3 次** | 防止无限重试 |
| 同一动作冷却窗口 | **60 s** | 防止连点 |
| 全局动作冷却 | **10 s** | 防止交叉滥用 |
| 自动恢复 | **禁止** | 恢复必须用户显式触发 |

**作用范围**：本表的次数与冷却限制作用于恢复动作（`reclaimAccelerometer`，V0.3 的
`restartSensorProxy`）；`toggleAutoRotate`（方向锁定切换）为直接用户设置，不受此限制，
仅在恢复动作执行中返回 `skipped`。计数与冷却只在内存，扩展 disable 后清零。

### 5.2 超限行为

达到上限时：
- 动作返回 `skipped`
- `detail` 说明"已达本会话恢复次数上限（3/3），建议重启会话或联系维护者"
- 菜单中该动作项在消耗次数后显示本会话剩余次数，达到上限时显示「已达本会话上限」

### 5.3 计数持久性

计数**仅存内存**，不落盘。理由：
- 落盘会让"重启会话"也无法重试，失去逃生口
- 落盘需要写文件，违反"不产生难懂的持久状态"

---

## 6. 睡眠/恢复事件处理

### 6.1 事件订阅

| 事件 | 来源 | 处理 |
|---|---|---|
| `PrepareForSleep(start)` | system bus `org.freedesktop.login1`（`/org/freedesktop/login1`，无需 root） | `start=true` 记录即将睡眠；`start=false`（唤醒）**立即触发一次完整探测** |

> GNOME 51 的 session bus `org.gnome.SessionManager` 没有 `PrepareForSleep`（基线 §5.5 实测），
> 必须订阅 system bus 的 logind 信号。

### 6.2 恢复后的强制探测理由

resume 是 B 闸门的高发场景（实测：resume 后 25 秒认领超时）。
因此睡眠唤醒后必须立刻重新评估状态，并**主动**把用户引向恢复动作。

### 6.3 不做自动恢复

即使检测到 resume 后状态异常，也**不自动执行恢复**：
- 理由：resume 后立即操作传感器可能加剧问题
- 理由：自动行为掩盖真实触发条件，不利于定位
- 改为：更新图标 + 菜单首次打开时展示恢复建议

---

## 7. 状态机实现要点

### 7.1 状态存储

```js
class HealthModel {
    #last = null;          // 上一次的整体状态
    #snapshot = null;      // 最近一次四层快照
    #claimFailCount = 0;   // 本次会话累计认领失败数
    #actionCounts = {};    // 各动作计数
    #lastActionAt = {};    // 各动作上次执行时间
}
```

### 7.2 幂等与并发

- 同一时刻只允许一个恢复动作在执行（`#busy` 标志）
- 探测与恢复动作可并发，但探测结果需带时间戳，恢复后以新探测覆盖
- 探测失败**不覆盖**上一次的有效快照，只标记 `unknown`（保留最后已知状态）

### 7.3 状态变化通知

```js
onHealthChanged(old, next) {
    updateIndicatorIcon(next);
    if (old !== next) {
        log(`[SRM] state: ${old} -> ${next}`);
        if (isProblemState(next) && !isProblemState(old)) {
            showSuggestion(next);     // 仅在从正常进入问题时提示一次（I3）
        }
    }
}
```

---

## 8. 状态机测试点（对应 `03-test-plan.md`）

| # | 场景 | 期望 |
|---|---|---|
| SM-1 | 4 层全健康 | `S_OK` |
| SM-2 | Hardware=present, Sensor=live, Mutter=unmanaged, Policy=allowed | `S_DEGRADED_CLAIM` |
| SM-3 | Hardware=present, Sensor=live, Mutter=unmanaged, Policy=blocked-by-touch-mode | `S_LIMITED_BY_POLICY` |
| SM-4 | Hardware=present, Sensor=silent | `S_BROKEN_SENSOR` |
| SM-5 | Hardware=absent | `S_BROKEN_HARDWARE` |
| SM-6 | 探测抛错 | `S_DEGRADED_UNKNOWN`，且保留上次快照 |
| SM-7 | 健康态下点"重新认领" | `skipped` |
| SM-8 | 连续点 4 次"重新认领" | 第 4 次 `skipped`（上限 3） |
| SM-9 | 60 s 内重复点同一动作 | `skipped`（冷却） |
| SM-10 | `orientation-lock=true` 时执行恢复 | 恢复后仍为 `true` |
| SM-11 | 恢复中途抛错 | `orientation-lock` 被回滚为原值 |
| SM-12 | 恢复成功后状态仍异常 | `failure` 或 `partial`，并给出下一步建议 |
| SM-13 | Hardware=present, Sensor=stale, Mutter=managed, Policy=allowed | `S_OK`（`stale` 不构成故障，仅 Sensor 行显示「60 s 未变化」） |
| SM-14 | Hardware=present, Sensor=live, Mutter=unmanaged, Policy=blocked-by-lock | `S_DEGRADED_CLAIM`（锁定不改变 B 闸门判定） |
| SM-15 | Hardware=present, Sensor=live, Mutter=unmanaged, Policy=unknown | `S_DEGRADED_UNKNOWN` |
| SM-16 | Hardware=present, Sensor=live, Mutter=managed, Policy=blocked-by-touch-mode | `S_OK`（Mutter 已托管即健康，策略不阻断已生效的托管） |
| SM-17 | 恢复动作执行中切换方向锁定 | `skipped`（busy） |
| SM-18 | 方向锁定切换连续执行 4 次以上 | 每次 `success`（不计入恢复次数/冷却） |
| SM-19 | `S_OK` 下点「重启传感器代理」 | `skipped`（健康），不发起提权调用 |
| SM-20 | `S_LIMITED_BY_POLICY` 下点「重启传感器代理」 | `skipped`（A 闸门非代理故障） |
| SM-21 | `S_BROKEN_HARDWARE` 下点「重启传感器代理」 | `skipped`（无加速度计） |
| SM-22 | `S_DEGRADED_CLAIM` 重启代理成功且 Mutter 重新接管 | `success`，`after` 为 `S_OK` |
| SM-23 | 重启代理成功但 A 闸门仍限制 | `partial`（提示拔 Type Cover） |
| SM-24 | 重启代理后仍为 `S_DEGRADED_CLAIM` | `failure`，有界轮询 ≤10 次后停止 |
| SM-25 | 规则未安装 / Polkit 拒绝 | `failure`，`nextSuggestion` 指向 `install-privileged.sh`；不静默 |
| SM-26 | 重启请求被接受但代理 12 s 内未重新出现 | `failure` |
| SM-27 | 重启代理与重认领共享全局冷却与 busy | 触发时 `skipped` |

---

## 9. 路线 B 旋转控制状态机（V0.4）

### 9.1 状态

```
INACTIVE ──(shouldActivate.ok)──→ ACTIVATING ──claim+读方向+[apply]──→ ACTIVE
   ▲                                │                                    │
   │                                │ 失败/销毁                           │ 条件失效/锁屏/disable
   └──── 停用完成（还原+release） ───┴──── DEACTIVATING ←────────────────┘
```

- `INACTIVE`：未认领；记录 `reason`（未激活原因或停用原因）、`stoppedReason`。
- `ACTIVATING`：已认领、订阅方向、读初始方向与显示状态；按需 apply（transform 等于当前值不发 apply）。
- `ACTIVE`：持有认领；`PropertiesChanged` 方向变化 → transform 变化才 apply。
- `DEACTIVATING`：若 `appliedTransform !== baseline` 先 temporary 还原 baseline，再 `ReleaseAccelerometer`；解除订阅。
- 所有阶段串行在一个 Promise 队列中执行，避免并发 apply / 双 release。

### 9.2 不变量

| # | 不变量 |
|---|---|
| RB-I1 | 只在 `shouldActivate` 六项条件全满足时激活；任一条失效立即停用 |
| RB-I2 | `orientation-lock=true` 一律停用（用户意图最终裁决）；路线 B 不放宽锁定 |
| RB-I3 | 只用 `ApplyMonitorsConfig(method=1 temporary)`；不写 `monitors.xml`，不持久化 transform |
| RB-I4 | 不与 Mutter 同时旋转：`mutter.managed===true` 时停用 |
| RB-I5 | 停用顺序：无接管方且未锁定（`mutter.managed===false && touch_mode===false && orientation-lock===false`）时先还原 baseline 再 release；原生接管或拔盖交接跳过还原（`skipped-native`），方向锁定跳过还原（`skipped-locked`） |
| RB-I5d | 停用时保留 dormant claim：`skipped-native` / `skipped-locked` 停用不 release，只停 apply 与方向订阅，下次激活复用；仅 destroy / failure-limit / multi-monitor / 传感器异常时 release（避免传感器 stop/start 后的 first-reading 挂起与读数停摆） |
| RB-I5a | `baseline` 每次激活捕获，停用后清空 |
| RB-I5b | claim 成功后按最近输入复验 `shouldActivate`；等待期间条件失效则不 apply、不记失败 |
| RB-I5c | claim 失败后 10 s 冷却内不重试；claim/传感器 D-Bus 超时 30 s |
| RB-I6 | 连续 3 次失败后本会话停止尝试（`stoppedReason='failure-limit'`），不自动恢复 |
| RB-I7 | 健康状态仍由四层探测推导；路线 B 状态不影响 `computeHealth` 结果 |
| RB-I8 | `destroy()`（`disable()`/锁屏卸载）取消订阅、尽力还原与 release 并释放引用 |
| RB-I9 | 多逻辑显示器（>1）不启用 |
| RB-I10 | 不引入轮询定时器；方向变化由 `PropertiesChanged` 推送 |

### 9.3 测试点

| # | 场景 | 期望 |
|---|---|---|
| RB-1 | `orientationToTransform` 四方向 + 未知值 | `0/1/2/3`；未知 `null` |
| RB-2 | `shouldActivate` 六条件逐条破坏 | 逐项返回对应 `reason`，不全满足不激活 |
| RB-3 | 激活时方向 `normal` 且当前 transform 0 | 不发 `ApplyMonitorsConfig`，`active` 且 `appliedTransform=0` |
| RB-4 | 激活时方向 `left-up`，当前 0 | apply transform 1 一次，`baseline=0` |
| RB-5 | 活跃时方向变化 `left-up→normal` | apply 依次 1、0；相同方向重复事件不重复 apply |
| RB-6 | 活跃时 `orientation-lock=true` | 停用：先 apply 还原 baseline，再 `ReleaseAccelerometer` |
| RB-7 | 活跃时锁屏（`unlock-dialog`）或 `disable()` | 同上；`disable` 走 `destroy()` |
| RB-8 | claim / apply 连续失败 3 次 | `stoppedReason='failure-limit'`，后续 `update` 不再尝试 |
| RB-9 | 多逻辑显示器 | `multi-monitor` 停用，不计失败 |
| RB-10 | `mutter.managed=true` | 路线 B 不激活（原生路径） |
| RB-11 | 停用时原生已接管 / 拔盖交接 | 不调用 `ApplyMonitorsConfig` 还原，仅 release；`restored=skipped-native`；baseline 清空 |
| RB-12 | claim 等待期间输入失效 | 不 apply；已认领则释放；不计失败 |
| RB-13 | claim 失败后冷却 | 10 s 内不重试、不计新失败；到期后可重试；跨冷却累计 3 次仍停用 |
| RB-14 | 方向锁定停用 | 不调用 `ApplyMonitorsConfig` 还原，`restored=skipped-locked`，仅 release，applied/baseline 清空；解锁后重新激活以当前 transform 作为新 baseline |
| RB-15 | 锁屏 / destroy（未锁定、无接管方） | 仍按原值还原 baseline 后 release |
| RB-16 | 停用后认领保持 | 原生交接 / 方向锁定停用：不调用 Release、`claimed=true`、`active=false`；再激活不增加 Claim；destroy 时 release 一次并 `claimed=false`；multi-monitor / failure-limit / broken 停用立即 release |
