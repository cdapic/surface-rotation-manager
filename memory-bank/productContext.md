# Product Context

## 问题来源：两个独立闸门

Mutter 51.2 的面板方向托管判定：

```
panel_orientation_managed = touch_mode && has_accelerometer && builtin_monitor
```

| 闸门 | 来源 | 本机现状（插 Type Cover） | 用户态可修复性 |
|---|---|---|---|
| A. touch-mode | Mutter 对 seat 的判定 | 恒为 false | 否（硬件无 tablet-mode 开关） |
| B. 加速度计认领 | Mutter 内部 `is_claimed` | 失败后永不重试 | 是（翻转 `orientation-lock`） |

- A 闸门：Surface Go 2 无 `SW_TABLET_MODE` 开关（`Intel HID switches` 仅 `SW_LID`；无 MSHW0084；无 MSFT 1006/1007/1008），Mutter 走兜底分支 `touch_mode = !has_pointer`。Type Cover 插着 → 有 pointer → `touch_mode=false`。
- B 闸门：Mutter 首次 `ClaimAccelerometer` 25 s 超时后，`should_claim=TRUE`、`is_claimed=FALSE`，`sync_accelerometer_claimed()` 提前返回，永不重发。
- 叠加体验：GNOME 51 快速设置的 Auto Rotate 开关 可见性 = `panel_orientation_managed`，插盖时整个开关消失。

## 用户场景

| # | 场景 | 期望 |
|---|---|---|
| S1 | 插盖使用、屏幕不转 | 顶栏显示被 tablet-mode 限制，并给出可执行建议 |
| S2 | 冷启动 / 睡眠恢复后自动旋转失效 | 顶栏显示认领失败，一键可恢复 |
| S3 | 临时锁死方向 | 可查看/切换锁定状态，恢复操作不破坏原锁定状态 |
| S4 | 需要排查 | 一键复制完整诊断报告 |
| S5 | 拔盖后想自动旋转 | 确认 A 闸门解除、B 闸门是否正常 |

## 明确不做（本期）

- 不重复实现 GNOME 自带的 Auto Rotate 开关（避免双入口与状态不一致）。
- 不自动重启代理、不自动无限重试。
- 不提供无限制 sudo 通道。
- 不改内核 / Mutter / 打补丁。
- 不改写 `monitors.xml` 等持久显示配置。
- 不提供方向切换按钮（与 `touchup@mityax` 的浮动旋转按钮避免语义冲突）。

## 体验原则

- 分层图标，不做单一红绿灯；`S_LIMITED_BY_POLICY` 不是故障，不能用故障态图标/文案。
- 同一故障状态不重复提示；菜单打开即刷新。
- 恢复动作结果必须明确可见（success / partial / failure / skipped + 原因 + 下一步建议）。
- 探测只读、事件驱动、60 s 低频兜底，不干扰 Mutter 认领。
