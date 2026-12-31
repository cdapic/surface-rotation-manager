# System Patterns

## 分层

```
UI 层       GNOME Shell 扩展（indicator.js + prefs.js）
编排层      HealthModel / RecoveryController / DiagnosticsCollector
探测层      SensorProbe / MutterProbe / PolicyProbe（只读）
系统层      iio-sensor-proxy、Mutter、GNOME Shell、GSettings
硬件层      Intel ISH sensor hub → IIO accel_3d
```

原则：探测与动作分离。所有读操作无副作用，所有写操作显式触发。

## 模块职责

| 模块 | 职责 | 约束 |
|---|---|---|
| `indicator.js` | 渲染图标与菜单，动作路由到 recovery；按传入 box 挂顶栏 | 不含探测逻辑，不直接碰 D-Bus，不直接读 GSettings |
| `prefs.js` | 设置界面：顶栏图标位置（左侧/右侧），选择即写入 | 不做探测/提权 |
| `schemas/` | 本扩展 GSettings schema（`org.gnome.shell.extensions.surface-rotation-manager`，key `panel-position`，choices `left`/`right`，默认 `right`） | `gschemas.compiled` 不入库 |
| `healthModel.js` | 四层状态定义、归并、结论与建议 | 纯函数，无副作用 |
| `probes/sensorProbe.js` | Hardware + Sensor 两层（含方向值新鲜度） | 只读 `Properties.GetAll`，不 Claim/Release |
| `probes/mutterProbe.js` | Mutter 托管状态（`global.backend.get_monitor_manager()`） | 只读 |
| `probes/policyProbe.js` | `orientation-lock` + `touch-mode` | 只读 |
| `probes/touchpadProbe.js` | Type Cover 触摸板描述符退化（偏移 578 = 0x00）旁路探测 | 只读 sysfs；不进四层归并/恢复状态机；退化时菜单提示 + 复制修复命令 |
| `recovery.js` | 恢复动作：原值保留、次数/冷却、结构化结果 | 失败必须回滚 |
| `privileged.js` | 唯一提权出口：systemd D-Bus `RestartUnit('iio-sensor-proxy.service','replace')` | 单元/方法/参数写死；授权由 `/etc/polkit-1/rules.d/50-surface-rotation-manager.rules` 限定（仅本地活动会话用户对该 unit 的 `restart`） |
| `diagnostics.js` | 四层状态 + 版本 + 关键日志 → 纯文本 | 自包含，可粘贴 |
| `rotationController.js` | 路线 B：唯一 claim/release 与 `ApplyMonitorsConfig` 出口；A 闸门态自管旋转 | 只 method=1 temporary；不与 Mutter 同时旋转；无定时器；注入式 D-Bus 便于单测 |

## 四层健康模型

| 层 | 问题 | 探测来源 | 取值 |
|---|---|---|---|
| Hardware | 硬件有没有加速度计 | `HasAccelerometer` | `present` / `absent` / `unknown` |
| Sensor | 传感器是否在输出方向 | `AccelerometerOrientation` 连续取值是否变化 | `live` / `stale` / `silent` / `unknown` |
| Mutter | GNOME 是否接管方向 | `global.backend.get_monitor_manager().get_panel_orientation_managed()` | `managed` / `unmanaged` / `unknown` |
| Policy | GNOME 是否允许旋转 | `touch_mode` + `orientation-lock` | `allowed` / `blocked-by-touch-mode` / `blocked-by-lock` / `unknown` |

归并（自上而下，首个命中；完整表见 `docs/02-architecture.md` §3.3）：

```
Hardware=absent → S_BROKEN_HARDWARE
Hardware=unknown / Sensor=unknown / Mutter=unknown → S_DEGRADED_UNKNOWN
Sensor=silent → S_BROKEN_SENSOR
Sensor=live|stale:
    Mutter=managed → S_OK
    Mutter=unmanaged + Policy=blocked-by-touch-mode → S_LIMITED_BY_POLICY
    Mutter=unmanaged + Policy=allowed|blocked-by-lock → S_DEGRADED_CLAIM（B 闸门）
    Mutter=unmanaged + Policy=unknown → S_DEGRADED_UNKNOWN
探测抛错 → S_DEGRADED_UNKNOWN（保留上次有效快照）
```

- `Sensor=stale`（60 s 未变化）不构成故障；`blocked-by-lock` 是用户意图，不作 A 闸门限制处理。
- 6 个整体状态各自对应 1 个 Adwaita symbolic 图标（见 `docs/01-requirements.md` §6.1）。
- 顶栏图标默认右侧，可由 `panel-position` 切换左/右；`extension.js` 监听 `changed::panel-position`，先销毁旧 indicator 再按新位置重建，并恢复当前快照展示与动作剩余次数。
- 菜单两层：一级只留状态结论（`PopupImageMenuItem`，图标同顶栏）+ 一句动作引导（`PopupMenuItem`，空则隐藏）+ 操作；四层与方向锁定收进 `PopupSubMenuMenuItem('诊断详情')`，每层 `PopupImageMenuItem`，不可交互。
- 层图标只表状态类型（正常/受限/警示/错误/未知），文字给层名与值；A 闸门相关层用 `rotation-locked-symbolic`，不得用故障图标；结果行用中文 `stateLabel` 展示前/后态。

## 探测策略

- 事件驱动：`orientation-lock` GSettings 变更、Mutter `notify::panel-orientation-managed`、`orientation-changed`、`sensor-active`、seat `notify::touch-mode`、代理 `g-properties-changed`、代理名称出现/消失、`monitors-changed`。
- 兜底：60 s 低频率轮询；菜单打开立即刷新；恢复动作后立即强制刷新。
- 方向新鲜度：记录上次取值与时间戳，取值变化 → `live`；相同且 ≥60 s → `stale`；代理在但无方向属性 → `silent`。
- 探测失败不覆盖上次有效快照，仅标记 `unknown`。

## 恢复动作

| 动作 | 实现 | 权限 | 版本 |
|---|---|---|---|
| `toggleAutoRotate` | 写 `orientation-lock`（直接用户设置，不受次数/冷却限制；busy 时 skipped） | 无 | V0.2 |
| `reclaimAccelerometer` | 读 OLD → 写 `!OLD` → 等 ≥300 ms → 写回 OLD → 等 ≥300 ms → 重探测验证（`S_OK` success / `S_LIMITED_BY_POLICY` partial / 其它 failure） | 无 | V0.2 |
| `restartSensorProxy` | 前置仅限 `{S_DEGRADED_CLAIM, S_BROKEN_SENSOR, S_DEGRADED_UNKNOWN}`；受限 Polkit 规则 + systemd D-Bus `RestartUnit`；监视 `net.hadess.SensorProxy` 消失→出现（≤12 s）；有界稳定轮询 500 ms×10；`S_OK`→success / `S_LIMITED_BY_POLICY`→partial / 其他→failure | 受限 Polkit（规则一次性安装需 root） | V0.3（T-2 已验证有效，保留） |

结果结构：

```js
{ action, status: 'success'|'partial'|'failure'|'skipped', detail, before, after, nextSuggestion }
```

限制：恢复动作（`reclaimAccelerometer`、`restartSensorProxy`）每动作每会话上限 3 次；同一动作冷却 60 s；全局冷却 10 s；仅内存计数；禁止自动恢复。方向锁定切换不受此限制。

## 状态机不变量

- 状态只由探测结果推导，不由动作结果直接设定；动作后必须重跑探测。
- 相同状态不重复提示。
- 探测失败归入 `S_DEGRADED_UNKNOWN`。
- `S_LIMITED_BY_POLICY` 不是故障态。
- 睡眠唤醒（system bus logind `PrepareForSleep(false)`）后立即完整探测，但不自动恢复。`PrepareForSleep` 不在 `org.gnome.SessionManager`。

## 关键技术决策

- D1：新建独立扩展 `surface-rotation-manager@local`，不改造 `osk-gate-observer@local`（保留为调研工具）。
- D2：探测层只读不认领。
- D3：恢复用翻转 `orientation-lock` 触达 Mutter 官方 inhibit/unhibit 路径。
- D4：UI 分层而非单一红绿灯。
- D5：代理重启仅用户显式触发。
- D6：本期不引入 Argos。
- D7：诊断报告用纯文本。
- Q3：代理重启走受限 Polkit 规则（仅 `iio-sensor-proxy.service` 的 `restart`）+ systemd D-Bus `RestartUnit`；不引入 `pkexec`，不新增 systemd unit，不弹密码框。

## 路线 B（V0.4，已实现）

`lib/rotationController.js`：扩展自建 SensorProxy 认领（system bus `ClaimAccelerometer` + 监听 `AccelerometerOrientation`），通过 Mutter `DisplayConfig.ApplyMonitorsConfig` 的 `temporary` 方法自行设置方向。

- 激活条件（`shouldActivate` 全满足）：`sessionMode==='user'`、未锁屏、健康态非 `S_BROKEN_HARDWARE`/`S_BROKEN_SENSOR`、`mutter.managed===false`、`policy.lock===false`、`policy.touchMode===false`（A 闸门态）。`extension.js` 在每次探测快照后组装输入（`_rotationInput`），并监听 `Main.sessionMode` `updated` 重评；锁屏（`unlock-dialog`）停用。
- 流程：claim → 订阅 `PropertiesChanged` → 读 `AccelerometerOrientation` → `GetCurrentState` → `ApplyMonitorsConfig(serial, 1, 旧布局, properties)`；`baseline` 取首次激活时的 logical monitor transform；目标 transform 等于当前值则不 apply。
- 方向映射：`normal→0`、`left-up→1`、`bottom-up→2`、`right-up→3`；未知方向保持认领等推送。
- 停用：条件失效/锁屏/`disable()` 时先临时还原 baseline，再 `ReleaseAccelerometer`，解除订阅；失败只记录 `lastError`。
- 失败策略：claim/state/apply 失败记录 `lastError` 不立即重试；连续 3 次失败 → `stoppedReason='failure-limit'`，本会话停用。所有操作串行在一个 Promise 队列；无轮询定时器。
- 多显示器：`buildTemporaryRotation` 仅接受逻辑显示器数为 1；>1 返回 `multi-monitor` 并停用（不计失败）。
- UI：`indicator.js` 诊断详情加「路线 B」行（`原生`/`接管中`/`未启用（原因）`）；路线 B 接管且健康态 `S_LIMITED_BY_POLICY` 时，标题加「（路线 B 接管）」、图标 `rotation-allowed-symbolic`、引导句改为「路线 B 已接管，由扩展按方向自行旋转屏幕。」；六态健康模型不变。
- 诊断：`diagnostics.js` 追加「路线 B:」节。
- 前置验证：T-4（不影响 Mutter 认领，已验证 §15）、T-5（temporary 不写盘，已验证 §14）。GNOME 51.2 实现要点：`GetCurrentState` 返 v2 `a(iiduba(ssss)a{sv})`，`ApplyMonitorsConfig` 只收旧布局 `a(iiduba(ssa{sv}))`（monitor=`(connector, mode_name, props)`，mode_name 从 `is-current=true` 取）。
