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
├── prefs.js                  # 设置界面（顶栏图标位置）
├── schemas/
│   └── org.gnome.shell.extensions.surface-rotation-manager.gschema.xml
└── lib/
    ├── indicator.js          # 面板图标 + 菜单构建
    ├── healthModel.js        # 四层健康模型：状态定义、归并、判定
    ├── probes/
    │   ├── sensorProbe.js    # 代理层 + 传感器层（方向值新鲜度）
    │   ├── mutterProbe.js    # Mutter 托管状态
    │   ├── policyProbe.js    # orientation-lock + touch-mode
    │   └── touchpadProbe.js  # Type Cover 触摸板描述符退化旁路探测（不参与健康归并）
    ├── recovery.js           # 恢复动作（含状态保留与回滚）
    ├── privileged.js         # 提权通道（Polkit / systemd）
    ├── rotationController.js # 路线 B：自建认领 + 方向映射 + ApplyMonitorsConfig(temporary)
    └── diagnostics.js        # 诊断报告生成
```

### 2.1 各模块职责

| 模块 | 职责 | 关键约束 |
|---|---|---|
| `indicator.js` | 渲染图标与菜单；把用户动作路由到 recovery；按传入位置挂到顶栏 | 不含任何探测逻辑；不直接碰 D-Bus；不直接读 GSettings |
| `prefs.js` | 设置界面：顶栏图标位置（左侧/右侧） | 仅读写本扩展 GSettings；不作探测、不提权 |
| `schemas/` | 本扩展 GSettings schema（`panel-position`，choices `left`/`right`，默认 `right`） | 编译产物 `gschemas.compiled` 不入库；schema 未编译时 `getSettings()` 失败只记错误并按默认 `right` 运行 |
| `healthModel.js` | 定义四层状态与归并规则；产出"整体结论 + 建议" | 纯函数，无副作用，可单测 |
| `probes/*` | 只读探测，各自负责一层 | 不得写任何系统状态；不得长时间阻塞 |
| `recovery.js` | 执行恢复动作，含原值保留、次数上限、结果反馈 | 每个动作返回结构化结果；失败必须回滚 |
| `privileged.js` | 唯一的提权出口 | 仅暴露 `restartSensorProxy()` 一个方法 |
| `diagnostics.js` | 汇总各层状态 + 关键日志 → 文本报告 | 报告须自包含 |
| `rotationController.js` | 路线 B：唯一 claim/release 与 `ApplyMonitorsConfig` 出口；纯函数 `orientationToTransform` / `shouldActivate` / `buildTemporaryRotation` + 注入式 `RotationController` | 不与 Mutter 托管同时旋转；只 method=1 temporary；不外写持久状态；不含定时器；`destroy()` 释放信号、还原 transform、release |

`probes/touchpadProbe.js` 是旁路探测：读 sysfs 报告描述符偏移 578 判定 Type Cover 触摸板多点模式（`0x00` 退化 / `0x52` 正常 / 无 614 字节设备未连接），不进入四层归并与恢复状态机；退化时菜单追加不可交互提示行 “触摸板：多点触控退化（仅单指）” 与可点击项 “复制触摸板修复命令”，诊断报告追加 `触摸板:` 节。修复动作由用户粘贴命令在终端执行（root 操作，不走扩展）。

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
- 哨兵值：无认领客户端时 proxy 输出字符串 `'undefined'`（A 闸门态 Mutter 不认领即为此态）。它是非空字符串，状态判定沿用 `live`/`stale` 计时（不改变归并结论，`S_LIMITED_BY_POLICY` 仍为限制态），但**不作为方向值展示**（`describeLayers` 过滤该字面量）。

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

| 整体状态 | 一级引导文案（一句动作；健康态隐藏） | 可用动作 |
|---|---|---|
| `OK` | （无；锁定时：`开启「自动旋转」可解除方向锁定。`） | 锁定切换 |
| `DEGRADED_CLAIM` | `点「重新认领加速度计」恢复。`（锁定态：`…恢复，并保留方向锁定。`） | **重新认领**、重启代理 |
| `LIMITED_BY_POLICY` | `拔掉 Type Cover 即可恢复自动旋转。` | 重新认领（结果 partial；无效操作由结果行告知） |
| `BROKEN_SENSOR` | `点「重启传感器代理」重试。` | 重启代理、复制报告 |
| `BROKEN_HARDWARE` | `请复制诊断报告。` | 复制报告 |
| `DEGRADED_UNKNOWN` | `稍后刷新，或复制诊断报告。` | 重试探测、重启代理、复制报告 |

层值与结果行使用中文短标签（`正常 / 策略限制 / 认领失败 / 传感器无输出 / 无加速度计 / 状态未知`）；`S_*` 状态码、版本与日志只出现在诊断报告。
诊断详情（`describeLayerIcons`）每层图标只表达状态类型（正常/受限/警示/错误/未知），文字给出层名与值；A 闸门相关层（`mutter=unmanaged` 且 `policy=blocked-by-touch-mode`、`policy=blocked-by-touch-mode`）用 `rotation-locked-symbolic`，不使用故障图标。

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
| `restartSensorProxy` | 受限 Polkit 规则 + systemd D-Bus `RestartUnit` | 受限 Polkit（规则安装需 root） | 中 | 是 |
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

**实现（Q3 方案 a）**：

- 系统侧只有一份受限 Polkit 规则文件：`/etc/polkit-1/rules.d/50-surface-rotation-manager.rules`
  （由 `scripts/install-privileged.sh` 安装，需管理员执行一次）。
  规则仅对 `org.freedesktop.systemd1.manage-units` 且 `unit == iio-sensor-proxy.service`、
  `verb == restart`、`subject.local && subject.active` 返回 `polkit.Result.YES`；其余一律不介入。
- 扩展侧 `privileged.js` 通过 system bus 调 `org.freedesktop.systemd1.Manager.RestartUnit
  ('iio-sensor-proxy.service', 'replace')`：单元名、方法与参数全部写死，不接受任何外部输入。
- 不使用 `pkexec`，不弹密码框，不缓存凭据，不新增 systemd unit。

**失败路径**（`privileged.restartSensorProxy()` 返回 `{ok, code, detail}`）：

| code | 含义 | 处理 |
|---|---|---|
| `denied` | 规则文件不存在（本地预检，不发 D-Bus 调用，避免 systemd 默认策略弹认证框）或 systemd 返回 `AccessDenied`（会话非 active） | `failure`，`nextSuggestion` 指向安装脚本 |
| `no-unit` | systemd 中无 `iio-sensor-proxy.service` | `failure` |
| `timeout` | D-Bus 调用超时 | `failure` |
| `error` / `no-bus` | 其他 D-Bus / 总线错误 | `failure` |

规则安装后 polkitd 自动重读 `rules.d`，无需重启服务。

**禁止**：
- 把 `sudo` 命令暴露给用户可编辑的输入框
- 接受外部传入的 unit 名或其他 D-Bus 参数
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

## 6. 路线 B（V0.4，已实现）

### 6.1 架构位置

```
UI 层      同一 indicator，诊断详情追加「路线 B」行
   │
   ├─ 路线 A：Mutter 原生路径（恢复 + 引导）
   │
   └─ 路线 B：RotationController（lib/rotationController.js）
              ├─ 自建 SensorProxy（ClaimAccelerometer / ReleaseAccelerometer + PropertiesChanged 收 AccelerometerOrientation）
              ├─ 方向映射 normal/left-up/bottom-up/right-up → 0/1/2/3
              └─ ApplyMonitorsConfig(method=1 temporary)
```

### 6.2 关键约束

1. **不与 Mutter 抢**：路线 B 启用时，扩展自建认领。
   代理允许多 sender 并发认领（已实测）；**T-4 已验证并发认领时 Mutter 仍正常认领并随方向旋转**（`docs/00-baseline.md` §15）。
2. **temporary 而非 persistent**：`ApplyMonitorsConfig` 的 method 用临时模式，
   **T-5 已验证不写 `monitors.xml`**（`docs/00-baseline.md` §14）；GNOME 51.2 需按旧布局 `a(iiduba(ssa{sv}))` 重建 logical monitors。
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

### 6.4 实现（V0.4）

- **模块**：`lib/rotationController.js`，导出 `orientationToTransform`、`shouldActivate`、`buildTemporaryRotation` 与注入式 `RotationController`。
- **激活判定**（`shouldActivate`）：`sessionMode==='user'`、未锁屏、健康态非 `S_BROKEN_HARDWARE`/`S_BROKEN_SENSOR`、`mutter.managed===false`、`policy.lock===false`、`policy.touchMode===false`（A 闸门）。
  输入由 `extension.js` 在每次探测快照后组装（`_rotationInput`），并随 `Main.sessionMode` 的 `updated` 信号重评。
- **激活序列**：`ClaimAccelerometer`（system bus 异步）→ 订阅 `PropertiesChanged` → 读 `AccelerometerOrientation` → `GetCurrentState` → `ApplyMonitorsConfig(serial, 1, 旧布局, properties)`。
  首次激活记录 `baseline`（当前 logical monitor transform）；激活时目标 transform 等于当前 transform 则不 apply。
- **方向跟随**：事件驱动（`PropertiesChanged`）；transform 不变不重复 apply。无轮询定时器，重评估只来自既有探测刷新（事件 + 60 s 兜底）。
- **停用与还原**：条件失效 / 锁屏 / `disable()` 时，若已应用到非 baseline 的 transform，仅当没有接管方且未锁定时（`mutter.managed===false && touch_mode===false && orientation-lock===false`）才临时还原 baseline；原生接管（`mutter.managed===true`）或拔盖交接（`touch_mode===true`）时跳过还原（`restored=skipped-native`），方向锁定（`orientation-lock===true`）时也跳过还原（`restored=skipped-locked`，与 GNOME 原生一致：锁定=冻结当前朝向，不强制回正，避免 lock 切换瞬间与 Mutter 竞争）。**会话存续期间不主动 release 认领**：`skipped-native` / `skipped-locked` 停用时保留 claim 为 dormant 状态（只停 apply、取消方向订阅；下次激活直接复用），避免任何 stop/start 循环——iio-sensor-proxy 停/启后 first reading 缺失会让 Claim 挂起（或代理读数停摆），Mutter 认领失败后又不重试；保留 claim 使 Mutter 永远在运行中的传感器上加入，也阻止 Mutter 自己 plug/unplug 时的 stop/start。只有 `destroy()`（锁屏/disable）、`failure-limit`、`multi-monitor`、传感器异常等停用才立即 `ReleaseAccelerometer`；失败只记录 `lastError` 不抛出。每次停用后 `baseline` 清空，下次激活重新捕获。
- **状态日志**：仅在变化时输出 `route B: active (orientation=..., transform=..., baseline=...)`、`route B: apply transform=N`、`route B: restore baseline=N`、`route B: inactive (reason=..., restored=N|none|skipped-native|skipped-locked, claimed=...)`。
- **失败策略**：claim / 读状态 / apply 失败记录 `lastError`，不立即重试；claim 失败后 10 s 冷却期内不重试（不增失败计数）；连续 3 次失败后本会话停用（`stoppedReason='failure-limit'`），直到重登。传感器 D-Bus 调用超时 30 s（iio-sensor-proxy 慢路径可拖住 Claim；Mutter 自身超时 25 s）；claim 等待返回后按最近输入重新 `shouldActivate`，等待期间条件已失效则不 apply、已认领则释放且不计失败。
- **多显示器**：`buildTemporaryRotation` 只在逻辑显示器数为 1 时返回参数；多于 1 返回 `multi-monitor`，控制器停用并释放认领（外接屏旋转语义未定义，保守不启用）。
- **UI**：`indicator.js` 在诊断详情追加「路线 B」行（`原生` / `接管中` / `未启用（原因）`）；路线 B 接管且健康态为 `S_LIMITED_BY_POLICY` 时，状态标题加「（路线 B 接管）」、图标用 `rotation-allowed-symbolic`，引导句改为「路线 B 已接管，由扩展按方向自行旋转屏幕。」；六态健康模型本身不变。
- **诊断**：`diagnostics.js` 追加「路线 B:」节（激活、停用原因、连续失败停用、`lastError`、applied transform、baseline）。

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
