# 架构设计

---

## 1. 分层架构

```
┌──────────────────────────────────────────────────────────────┐
│  UI 层        GNOME Shell 扩展（panel indicator + 菜单）       │
│               surface-rotation-manager@local                  │
├──────────────────────────────────────────────────────────────┤
│  编排层      StatusAggregator（聚合四层状态）                   │
│               RecoveryController（恢复动作状态机）             │
│               DiagnosticsCollector（诊断报告）                 │
├──────────────────────────────────────────────────────────────┤
│  探测层      SensorProbe   MutterProbe   PolicyProbe          │
│              （代理/传感器）（Mutter 状态）（策略/日志）        │
├──────────────────────────────────────────────────────────────┤
│  系统层      iio-sensor-proxy   Mutter   GNOME Shell          │
│              (system bus)      (session bus + Meta typelib)   │
│              GSettings                                │
├──────────────────────────────────────────────────────────────┤
│  硬件层      Intel ISH sensor hub → IIO accel_3d               │
│              Surface Go 2（无 SW_TABLET_MODE 开关）           │
└──────────────────────────────────────────────────────────────┘
```

**核心原则**：探测与动作分离。所有"读"的操作与所有"写"的操作走不同接口，
使得状态展示可以任意频繁执行，而副作用操作必须显式触发。

---

## 2. 模块划分

```
surface-rotation-manager@local/
├── metadata.json
├── extension.js              # 入口：装配各模块，注册 panel indicator
├── prefs.js                  # （V0.3+）设置项
└── lib/
    ├── indicator.js          # 面板图标 + 菜单构建
    ├── healthModel.js        # 四层健康模型：状态定义、归并、判定
    ├── probes/
    │   ├── sensorProbe.js    # 代理层 + 传感器层（方向值新鲜度）
    │   ├── mutterProbe.js    # Mutter 托管状态
    │   └── policyProbe.js    # orientation-lock + touch-mode
    ├── recovery.js           # 恢复动作（含状态保留与回滚）
    ├── privileged.js         # 提权通道（Polkit / systemd）
    └── diagnostics.js        # 诊断报告生成
```

### 2.1 各模块职责

| 模块 | 职责 | 关键约束 |
|---|---|---|
| `indicator.js` | 渲染图标与菜单；把用户动作路由到 recovery | 不含任何探测逻辑；不直接碰 D-Bus |
| `healthModel.js` | 定义四层状态与归并规则；产出"整体结论 + 建议" | 纯函数，无副作用，可单测 |
| `probes/*` | 只读探测，各自负责一层 | 不得写任何系统状态；不得长时间阻塞 |
| `recovery.js` | 执行恢复动作，含原值保留、次数上限、结果反馈 | 每个动作返回结构化结果；失败必须回滚 |
| `privileged.js` | 唯一的提权出口 | 仅暴露 `restartSensorProxy()` 一个方法 |
| `diagnostics.js` | 汇总各层状态 + 关键日志 → 文本报告 | 报告须自包含 |

---

## 3. 四层健康模型

### 3.1 分层定义（对应 C1 / C2）

| 层 | 问的问题 | 探测来源 | 状态取值 |
|---|---|---|---|
| **Hardware** | 硬件上有没有加速度计？ | `iio-sensor-proxy` `HasAccelerometer` | `present` / `absent` / `unknown` |
| **Sensor** | 传感器有没有在正常输出方向？ | `AccelerometerOrientation` 连续取值是否变化 | `live` / `stale` / `silent` / `unknown` |
| **Mutter** | GNOME 有没有接管屏幕方向？ | `global.backend.get_monitor_manager().get_panel_orientation_managed()` | `managed` / `unmanaged` / `unknown` |
| **Policy** | GNOME 允不允许自动旋转？ | `clutter_seat_get_touch_mode()` + `orientation-lock` | `allowed` / `blocked-by-touch-mode` / `blocked-by-lock` / `unknown` |

**Sensor 层取值判定**：

- `live`：最近 60 s 内观测到 `AccelerometerOrientation` 取值变化（首次读到值后 60 s 内按 `live` 计时）
- `stale`：可读到方向值但 60 s 未变化——静置设备的正常表现，**不构成故障**，仅影响 Sensor 层展示文案（与 `04-test-plan.md` F-1.2 的 60 s 阈值一致）
- `silent`：代理在且 `HasAccelerometer=true`，但 `AccelerometerOrientation` 属性缺失或为空（无输出）
- `unknown`：探测失败、代理不可达或读不到属性

**Policy 层取值优先级**：读不到 `touch-mode` 或 `orientation-lock` → `unknown`；`touch-mode=false` → `blocked-by-touch-mode`（A 闸门优先）；否则 `orientation-lock=true` → `blocked-by-lock`；否则 `allowed`。

### 3.2 关键：禁止的等同关系

```js
// ❌ 错误：把代理报告的传感器存在当作 Mutter 已认领
const healthy = props.HasAccelerometer;

// ❌ 错误：把 PanelOrientationManaged=false 当作传感器故障
if (!managed) reportSensorFailure();

// ✅ 正确：分层呈现 + 归并
```

### 3.3 归并规则

完整归并规则（自上而下，首个命中生效；纯函数 `computeHealth(snapshot)` 实现）：

| # | 条件 | 整体状态 |
|---|---|---|
| 1 | `Hardware=absent` | `S_BROKEN_HARDWARE` |
| 2 | `Hardware=unknown` | `S_DEGRADED_UNKNOWN` |
| 3 | `Hardware=present` 且 `Sensor=silent` | `S_BROKEN_SENSOR` |
| 4 | `Sensor=unknown` | `S_DEGRADED_UNKNOWN` |
| 5 | `Hardware=present` 且 `Sensor ∈ {live, stale}` 且 `Mutter=managed` | `S_OK` |
| 6 | 同上且 `Mutter=unmanaged` 且 `Policy=blocked-by-touch-mode` | `S_LIMITED_BY_POLICY` |
| 7 | 同上且 `Mutter=unmanaged` 且 `Policy ∈ {allowed, blocked-by-lock}` | `S_DEGRADED_CLAIM` |
| 8 | 同上且 `Mutter=unmanaged` 且 `Policy=unknown` | `S_DEGRADED_UNKNOWN` |
| 9 | `Mutter=unknown` | `S_DEGRADED_UNKNOWN` |
| 10 | 其余组合（含探测异常） | `S_DEGRADED_UNKNOWN` |

- `Sensor=stale` 不单独构成整体故障：静置设备方向值本就不变；`Mutter=managed` 时整体仍为 `S_OK`。
- `blocked-by-lock` 是**用户意图**而非 A 闸门限制：`Mutter=unmanaged` 时底层仍是 B 闸门（锁定只是掩盖了自动旋转），与 `allowed` 同样归 `S_DEGRADED_CLAIM`；建议文案注明锁定状态。`Mutter=managed` 时锁定不影响 `S_OK`，仅在方向锁定行显示。
- `blocked-by-touch-mode` 即使同时 `orientation-lock=true`，仍按 A 闸门归 `S_LIMITED_BY_POLICY`；方向锁定状态单独成行展示。
- 探测抛错：整体 `S_DEGRADED_UNKNOWN`，**保留上次有效快照**供诊断与展示，不用异常结果覆盖有效层值。

**关键区分**：`DEGRADED_CLAIM`（可恢复的故障）vs `LIMITED_BY_POLICY`（非故障的限制）。
用户引导文案必须区分这两者——这正是 idea.md 强调的核心。

### 3.4 归并结果 → 用户建议

| 整体状态 | 建议文案要点 | 可用动作 |
|---|---|---|
| `OK` | 自动旋转正常工作；方向已手动锁定时注明 | （V0.1 无动作；V0.2 起锁定切换） |
| `DEGRADED_CLAIM` | Mutter 认领失败且已卡死；重新认领可恢复（保留现有方向锁定） | **重新认领**、重启代理 |
| `LIMITED_BY_POLICY` | 硬件缺 tablet-mode 开关，原生路径受限；拔盖或升级到路线 B；重新认领**无效** | 重新认领（并注明无效） |
| `BROKEN_SENSOR` | 传感器存在但无方向数据输出 | 重启代理、复制报告 |
| `BROKEN_HARDWARE` | 未检测到加速度计 | 复制报告 |
| `DEGRADED_UNKNOWN` | 探测不完整或失败 | 重试探测、复制报告 |

---

## 4. 探测策略（事件驱动优先）

### 4.1 事件源

| 事件 | 来源 | 触发刷新 |
|---|---|---|
| `orientation-lock` 变化 | GSettings `changed::` | Policy 层 + 整体 |
| `panel-orientation-managed` 变化 | `global.backend.get_monitor_manager()` 的 notify 信号 | Mutter 层 + 整体 |
| `orientation-changed` | `global.backend.get_orientation_manager()` 信号 | Sensor 层 + 整体 |
| `sensor-active` | 同上 | Mutter 层 + 整体 |
| seat `notify::touch-mode` | Clutter seat | Policy 层 + 整体 |
| 代理 `g-properties-changed` | system bus proxy | Sensor 层 + 整体 |
| 代理名称出现/消失 | `Gio.bus_watch_name` | Hardware 层 + 整体 |
| 睡眠唤醒 | system bus `org.freedesktop.login1` `PrepareForSleep(false)` | 全层 + 整体（立即完整探测；`true` 只记录） |
| `monitors-changed` | Mutter DisplayConfig 信号 | 方向/transform 相关 |

### 4.2 兜底轮询

事件可能漏（尤其代理消失后重建），因此保留低频兜底：

- 主兜底：**60 s**
- 菜单打开时：**立即强制刷新一次**（用户最关心此刻状态）
- 恢复动作执行后：**立即强制刷新并展示结果**

**禁止**：高频轮询。轮询只读不改，与 Mutter 认领无冲突，但不得造成可感知开销。

### 4.3 探测实现约束

- 所有 D-Bus 调用在异步回调中完成，**不得在主循环同步阻塞**
- `AccelerometerOrientation` 的新鲜度判定：记录上次取值与时间戳，
  两次探测取值不同 → `live`；相同且超过阈值（**60 s**，与 `04-test-plan.md` F-1.2 一致）→ `stale`
- 新鲜度由 `sensorProbe` 维护（`AccelerometerOrientation` 属系统总线代理属性）；`mutterProbe` 只负责托管状态
- 探测代理时**只读属性**（`Properties.Get`），**不 Claim**
  —— 认领会与 Mutter 竞争，是有副作用的操作（对应 N2）

---

## 5. 恢复动作设计

### 5.1 动作清单

| 动作 | 实现 | 权限 | 破坏性 | 幂等 |
|---|---|---|---|---|
| `toggleAutoRotate` | 写 `orientation-lock` | 无 | 低 | 是（切换语义） |
| `reclaimAccelerometer` | 翻转 `orientation-lock` 再还原 | 无 | 低 | 是 |
| `restartSensorProxy` | `pkexec systemctl restart iio-sensor-proxy` | **提权** | 中 | 是 |
| `copyDiagnostics` | 采集 + 写剪贴板 | 无 | 无 | 是 |

**限制范围（C4）**：单会话 3 次上限、同动作 60 s 冷却、全局 10 s 冷却只作用于**恢复动作**
（`reclaimAccelerometer`，V0.3 的 `restartSensorProxy`）。
`toggleAutoRotate`（方向锁定切换）是直接用户设置，不受次数/冷却限制；仅在恢复动作执行中返回
`skipped`，写入/读回失败返回 `failure`。两者都返回统一结果结构并在动作后重新探测四层。

### 5.2 `reclaimAccelerometer` 的原值保留（C3）

```
OLD = 读 orientation-lock
TEMP = !OLD
写 orientation-lock = TEMP
等待 Mutter 完成状态同步（建议 ≥ 300 ms）
写 orientation-lock = OLD          ← 必须还原
等待
验证：认领失败计数归零 / 方向数据恢复
```

**回滚保证**：
- 任一步骤抛错 → 用 `finally` 块确保 `orientation-lock` 回到 `OLD`
- `OLD` 在动作开始时缓存，动作结束（无论成败）都必须尝试还原
- 若还原失败，必须**明确报错**（此时用户状态被改变，必须告知）

**为什么这样能恢复**：`orientation-lock` 变化 → Mutter 的
`orientation_lock_changed` → `inhibit_tracking` / `uninhibit_tracking`
→ `inhibited_count` 跨过 1/0 边界 → `sync_accelerometer_claimed()`
→ `should_claim` 翻转 → 重新发出 `ClaimAccelerometer`。
已实测有效（见 baseline §4.6）。

### 5.3 提权通道（C7）

**唯一需要提权的动作是 `restartSensorProxy`。**

方案（V0.2 用 b，V0.3 收敛为 a）：

- **(b) 立即可用**：通过 `pkexec` 调用一个**固定的、参数不可控**的命令。
  关键：命令路径与参数写死在扩展中，用户不可编辑；不接受任何用户输入拼接。
- **(a) 目标形态**：专用 systemd unit（如 `surface-rotation-manager-reset.service`），
  配一份 Polkit 策略文件，只允许该 unit 的 `restart`。

**禁止**：
- 把 `sudo` 命令暴露给用户可编辑的输入框
- 使用无限制的 `pkexec sh -c "$USER_INPUT"`
- 缓存或存储 root 凭据

### 5.4 动作结果反馈（C5）

每个动作返回统一结构：

```js
{
  action: 'reclaimAccelerometer',
  status: 'success' | 'partial' | 'failure' | 'skipped',
  detail: '人类可读的原因',
  before: { ...四层状态快照 },
  after:  { ...四层状态快照 },
  nextSuggestion: '下一步建议'
}
```

`partial` 用于"重认领成功但 A 闸门仍限制"这类情况——
这是最常见的组合，必须能表达。

---

## 6. 路线 B 预留（V0.4，非本期实现）

### 6.1 架构位置

```
UI 层      同一 indicator，追加菜单项
   │
   ├─ 路线 A：Mutter 原生路径（本期，恢复 + 引导）
   │
   └─ 路线 B：自建 RotationController
              ├─ 自建 SensorProxy（认领 + 收 AccelerometerOrientation）
              ├─ 方向映射 normal/left-up/bottom-up/right-up
              └─ ApplyMonitorsConfig(temporary)
```

### 6.2 关键约束

1. **不与 Mutter 抢**：路线 B 启用时，扩展自建认领。
   代理允许多 sender 并发认领（已实测），但需实测 Mutter 的认领是否受影响（H4）。
2. **temporary 而非 persistent**：`ApplyMonitorsConfig` 的 method 用临时模式，
   不写 `monitors.xml`（需验证 H5）。
3. **与 `orientation-lock` 共存**：用户锁定时，路线 B 也必须停止旋转——
   锁定是用户意图的最终裁决。
4. **保留原生路径**：Mutter 托管时（`panel_orientation_managed=true`，例如拔盖后），
   路线 B 不应与 Mutter 同时旋转。

### 6.3 已确认的可行性依据

- `Meta-51.typelib` 的 `Meta.Backend` 暴露 `get_monitor_manager()` / `get_orientation_manager()`，
  `MonitorManager` 暴露 `get_panel_orientation_managed()`，`OrientationManager` 暴露
  `orientation-changed` / `sensor-active`
- `org.gnome.Mutter.DisplayConfig` 提供 `GetCurrentState` / `ApplyMonitorsConfig`
- 参考实现 `apebl/gnome-shell-extension-screen-autorotate` 已验证该路线可行

---

## 7. 与既有扩展的关系

```
osk-gate-observer@local          surface-rotation-manager@local (新)
├─ seat 设备枚举                  ├─ 复用其 seat 枚举思路
├─ touch-mode 监听                ├─ 复用其 touch-mode 监听
├─ 日志写入                        └─ 复用其日志写入
└─ 写死 scratch 路径 ← 需清理       新增：状态聚合 / 恢复 / 诊断
```

**决策（Q1）**：新建独立扩展，`osk-gate-observer@local` 保留为调研工具，不合并。
理由：职责不同（只读日志 vs 用户工具）；observer 的日志路径写死到 scratch 目录不适合产品化。

**与 `touchup@mityax` 的邻接**：它已有"自动旋转关闭时的浮动旋转按钮"。
本项目**不提供**方向切换按钮，只提供锁定状态查看/切换与恢复，
避免两个入口对"锁定"的语义理解不一致。

---

## 8. 关键技术决策记录

| # | 决策 | 理由 | 备选方案及其问题 |
|---|---|---|---|
| D1 | 新建扩展而非改造 observer | 职责分离；observer 日志路径不适合产品化 | 改造 observer：会把调研工具变成产品，日志路径需重写 |
| D2 | 探测层只读不认领 | 认领有副作用，会与 Mutter 竞争（N2） | 探测时认领：能测"传感器是否真被认领"，但会干扰 Mutter |
| D3 | 恢复用翻转 `orientation-lock` | 走 Mutter 官方 inhibit/unhibit 路径；已实测有效；公开 API | 调 Mutter 私有 D-Bus：非公开，版本脆弱 |
| D4 | UI 分层而非单一红绿灯 | `PanelOrientationManaged=false` 有两种成因（故障/限制），必须区分 | 单一状态灯：会误导用户反复做无效恢复 |
| D5 | 代理重启只在用户显式点击时执行 | 禁止无限自动重试（C4） | 自动恢复：风险高且掩盖真实原因 |
| D6 | 本期不引入 Argos | 需额外安装；Fedora RPM `shell-version` 仅到 49，GNOME 51 兼容性存疑；本机已有扩展基础 | Argos：脚本化开发快，但引入依赖 + 版本风险 |
| D7 | 诊断报告用纯文本 | 便于粘贴到 issue/聊天；跨平台 | HTML/JSON：更美观但不便于贴给上游维护者 |
