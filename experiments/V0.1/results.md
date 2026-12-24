# V0.1 现场验收记录（2026-12-24）

环境：Surface Go 2 / Fedora 45 / GNOME Shell 51.2 Wayland（会话 9，gnome-shell PID 128123）
安装位置：`~/.local/share/gnome-shell/extensions/surface-rotation-manager@local`
启用：`org.gnome.shell enabled-extensions` 追加该 UUID（保留原有 13 个扩展）→ 登出 → 登录
原始采集：`experiments/V0.1/acceptance-20261224-163054.log`

## 安装与生命周期

| 检查 | 结果 | 证据 |
|---|---|---|
| 重登后扩展加载 | 通过 | `gnome-extensions info`：已启用 是 / 状态 `ACTIVE`；journal 16:31:16 `[surface-rotation-manager] enabled` |
| 扩展错误 | 空 | `GetExtensionErrors` 返回 `(@as [],)` |
| 初始探测与日志 | 通过 | 16:31:16 `state: none -> S_LIMITED_BY_POLICY (event; hardware=present sensor=live mutter=unmanaged policy=blocked-by-touch-mode lock=false)` |
| 锁屏时扩展行为 | 预期禁用 | 16:32:32 journal `disabled`（`session-modes: ["user"]`，会话锁定后 Shell 自动禁用）；无错误日志 |

> 会话在 16:32:32 进入锁屏（`LockedHint=yes`，未解锁）导致扩展按设计禁用，后续真机 UI 交互未能执行。
> journal 中另见 `appindicatorsupport`、`touchup@mityax` 的既有错误栈，均不含本扩展文件路径。

## V0.1 验收项

| # | 验收项 | 结果 | 证据/说明 |
|---|---|---|---|
| F-1.1 | 四层状态一致 | **通过（真机）** | 扩展 16:31:16 快照 `hardware=present sensor=live mutter=unmanaged policy=blocked-by-touch-mode lock=false`；16:32:06 CLI `probe-state.py`：`has_accelerometer=true`、`orientation=normal`、`panel_orientation_managed=false`、`touch_mode=false`、`orientation_lock=false`，逐项一致 |
| F-1.2 | 方向数据新鲜度 | **通过（隔离 Shell + 真机转换）** | 隔离 headless Shell：60 s 兜底 + 66 s 打开菜单刷新，菜单行 `方向数据：60 s 内未变化（normal）`，整体仍 `S_LIMITED_BY_POLICY`；真机 16:47:08 拔盖后事件刷新：`S_LIMITED_BY_POLICY -> S_OK (event; hardware=present sensor=stale mutter=managed policy=allowed lock=false)`，16:47:45 插盖恢复 `S_LIMITED_BY_POLICY (sensor=live ...)`，证明 `stale` 不阻断整体 `S_OK` 且事件驱动生效；SM-13 断言通过 |
| F-1.3 | 探测不干扰 Mutter | **通过（真机）** | 登录前后 `claim_fail_count` 均为 3，无新增 `Failed to claim accelerometer`；`PanelOrientationManaged=false` 保持；探测仅 `Properties.GetAll` 不 Claim |
| F-1.4 | 探测失败降级 | **通过（模拟）** | 独立 `gjs` 注入失败总线：`SensorProbe` 返回 `hardware/sensor=unknown`；`healthModel` SM-6：保留上次有效层值并归 `S_DEGRADED_UNKNOWN`。真实断代理未执行（需重启服务/root 授权） |
| F-3.1 | 图标分层 | **通过（代码 + 隔离 Shell + 真机可见）** | 单元测试 6 状态 → 6 个不同 Adwaita symbolic 图标；隔离 Shell 实测该状态 `icon_name=rotation-locked-symbolic`；真机日志同一状态，用户目视确认菜单已出现并随状态变化（真机截图被 Shell 拒绝，未取图） |
| F-3.2 | 引导文案 | **通过（代码 + 隔离 Shell）** | 隔离 Shell 菜单行文本：`本机无 SW_TABLET_MODE 开关，GNOME 原生自动旋转需拔掉 Type Cover；重新认领不会解除该限制。`；单元测试断言包含 Type Cover 与「重新认领不会解除」 |
| F-3.4 | 菜单打开即刷新 | **通过（代码 + 隔离 Shell + 真机可见）** | 隔离 Shell 调用 `menu.open()` 后日志出现 `DEBUG_REFRESH menu-open` 并更新菜单行；真机日志显示 16:47:08/16:47:45 状态随插/拔盖事件刷新，用户目视确认菜单变化 |
| F-4.1 | 诊断报告完整性 | **通过（隔离 Shell + 真机设备依据）** | 隔离 Shell 实际生成报告含：版本（GNOME Shell 51.2 / kernel / mutter / iio-sensor-proxy）、四层状态与方向锁定、代理属性、IIO 设备与 buffer/enable、认领失败 3 条及原文、指针设备段；真机 CLI 指针设备为 Surface Keyboard Mouse + Touchpad，Clutter 枚举值验证 `POINTER_DEVICE=0` / `TOUCHPAD_DEVICE=5` 与 observer 日志设备 type 0/5 对应。真机复制动作未执行（避免覆盖用户当前剪贴板） |
| F-5.1 | 睡眠唤醒 | **通过（真机 s2idle）** | 16:54:30 扩展收到 system bus `PrepareForSleep(true)` 并记录 `prepare for sleep`；16:54:33 `PM: suspend entry (s2idle)`；16:54:31 因挂起连带锁屏按 `session-modes` `disabled`；16:55:27 `PM: suspend exit`；16:55:31 `enabled`，16:55:32 立即完整探测 `state: none -> S_LIMITED_BY_POLICY (hardware=present sensor=live mutter=unmanaged policy=blocked-by-touch-mode lock=false)`；唤醒后 `claim_fail_count` 仍为 3，无新增失败，`GetExtensionErrors` 为空 |
| F-5.5 | 锁屏/解锁 | **通过** | `metadata.json` 声明 `session-modes: ["user"]`，`GetExtensionInfo` 回显 `sessionModes: ["user"]`；真机锁屏 16:32:32 触发 `disabled`；16:45:12 解锁后触发 `enabled` 并立即完整探测（`state: none -> S_LIMITED_BY_POLICY (... hardware=present sensor=live mutter=unmanaged policy=blocked-by-touch-mode lock=false)`），无错误日志 |
| V0.1-F3 | 方向锁定状态查看 | **通过（代码 + 隔离 Shell）** | 菜单行 `方向锁定：关` 来自 GSettings `orientation-lock`；真机 CLI 同值 `false` |

## 待补（恢复/解锁后）

- 无阻塞项；仅可选：真机点击「复制诊断报告」目视确认（报告内容已在隔离 Shell 生成；未主动覆盖用户当前剪贴板）。

## 解锁后补充（2026-12-24 16:45–16:49）

- 16:45:12 解锁：`[surface-rotation-manager] enabled` + 首次完整探测 → `S_LIMITED_BY_POLICY`（F-5.5 解锁半程通过）。
- 16:47:08 拔盖事件：`S_LIMITED_BY_POLICY -> S_OK`，`sensor=stale`、`mutter=managed`、`policy=allowed`（F-1.2 真机通过）。
- 16:47:45 插盖事件：`S_OK -> S_LIMITED_BY_POLICY`，`sensor=live`、`mutter=unmanaged`、`policy=blocked-by-touch-mode`（事件驱动刷新通过）。
- 16:54:30–16:55:32 真机挂起（s2idle）并唤醒：`prepare for sleep` 日志 → 锁屏 `disabled` → resume 后解锁 `enabled` 并立即完整探测 `S_LIMITED_BY_POLICY`（F-5.1 通过；认领失败计数保持 3）。
- 用户目视确认菜单已随状态变化出现（F-3.1/F-3.4 真机可见性确认）。
- 用户反馈：菜单文案偏啰嗦，测试阶段占位，待功能稳定后统一收敛（已记入 `memory-bank/progress.md` 待办）。
