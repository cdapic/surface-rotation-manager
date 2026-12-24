# T-0 A 闸门对照实验 — 结果

- 日期：2026-12-24 14:33–14:48（CST）
- 环境：Surface Go 2 / Fedora 45 / GNOME Shell 51.2 / Wayland / mutter-51.2 / iio-sensor-proxy-3.9
- 采集：
  - `scripts/probe-state.py --interval 1.0` 连续采样 → `raw.jsonl`（827 条，14:33:04–14:48:19）
  - `scripts/collect-state.sh` 每阶段快照 → `T-0.x-collect-state.txt`
  - 阶段标记 → `phases.jsonl`
  - `osk-gate-observer@local` → `touchmode-watch.log`（经 `--touchlog`/`SRM_TOUCHLOG` 传入）
  - `journalctl -b`（pm / gnome-shell）

## 1. 实验矩阵结果

| # | 条件 | touch-mode | PanelOrientationManaged | AccelerometerOrientation | transform | 指针设备 | buffer/enable | 新增认领失败 |
|---|---|---|---|---|---|---|---|---|
| T-0.1 | 插盖，横屏（normal），静止 | false | false | normal | 0 | 2 | 0 | 0 |
| T-0.2 | 插盖，竖屏（left-up），静止 | false | false | left-up | 0 | 2 | 0 | 0 |
| T-0.3 | 拔盖，竖屏（left-up），静止 | true | true | left-up | 1 | 0 | 1 | 0 |
| T-0.4 | 拔盖，横屏（normal），静止 | true | true | normal | 0 | 0 | 1 | 0 |
| T-0.5 | 拔盖，横屏，睡眠→唤醒 | true | true | normal | 0 | 0 | 1 | **1** |
| T-0.6 | 插盖，横屏，睡眠→唤醒 | false | false | normal | 0 | 2 | 0 | 0（唤醒后 >86 s 观察） |

注：transform `0` = 横屏，`1` = 竖屏（90°）；`指针设备` 指 `Microsoft Surface Keyboard Mouse` / `Touchpad`。

## 2. 关键时间线

| 时间 | 事件 |
|---|---|
| 14:33:04 | 开始 1 Hz 采样。T-0.1 稳定态：`tm=false managed=false orient=normal transform=0` |
| 14:34:03 / 14:34:06 | observer：`notify::touch-mode=true` → `notify::touch-mode=false` |
| 14:34:04.250–14:34:06.493 | **瞬态**：`tm=true managed=true orient=left-up transform=1 buffer=1`（约 2.2 s）；期间指针设备仍为 2，observer 无 seat 设备增删记录；随后全部回退为 false/false/0/0 |
| 14:36:04 | 拔盖：observer 记录 `device-removed Microsoft Surface Keyboard Mouse / Touchpad`，`notify::touch-mode=true` |
| 14:36:06.696 | 方向 `left-up`，`transform=1`，`buffer/enable=1` |
| 14:37:13.712 | 转回横屏：方向 `normal`，`transform=0` |
| 14:41:15 | 锁屏：observer `disable`；`buffer/enable` 1→0（在 suspend entry 之前 9 s） |
| 14:41:24 / 14:41:34 | suspend entry / resume exit（s2idle，10 s） |
| 14:41:34.604 | resume 后 `buffer/enable=1` |
| 14:41:42 | 解锁：observer `enable: touch-mode=true` |
| 14:41:59 | `Failed to claim accelerometer: 已到超时限制`（= resume + 25 s）；`claim_fail_count=1`，`buffer/enable` 仍为 1 |
| 14:45:56–14:45:57 | 插回 Type Cover：Mouse / Touchpad / Keyboard 等设备加入，`touch-mode=false`，`managed=false`，`buffer/enable=0` |
| 14:46:08 | 锁屏：observer `disable` |
| 14:46:10 / 14:46:29 | suspend entry / resume exit（s2idle，19 s） |
| 14:46:33 | 解锁：observer `enable: touch-mode=false` |
| 14:46:29 → 14:47:55 | 无新增 `Failed to claim accelerometer`（>86 s），`buffer/enable=0` |

## 3. 结论

1. **A 闸门成立（插盖）**：T-0.1/T-0.2 中 `touch-mode=false`、`PanelOrientationManaged=false`；设备从横屏转到竖屏时传感器方向已变为 `left-up`，但 `transform` 保持 0，原生自动旋转不生效。
2. **拔盖后原生自动旋转恢复（H2 成立，本机单会话）**：T-0.3/T-0.4 中拔盖后 `touch-mode=true`、`PanelOrientationManaged=true`、`buffer/enable=1`；`left-up → transform=1`、`normal → transform=0`，方向变化驱动屏幕旋转。
3. **睡眠唤醒复现 B 闸门**：T-0.5（拔盖）resume 后 25 s（GDBus 默认超时）出现 `Failed to claim accelerometer: 已到超时限制`；`PanelOrientationManaged` 仍为 true、`buffer/enable` 仍为 1，说明这两个标志不能证明认领成功。T-0.6（插盖）唤醒后未触发新的认领失败（`touch-mode=false`、`buffer/enable=0`，无 Claim 尝试迹象）。
4. **T-0.2 瞬态不可作为可用路径**：插盖旋转过程中曾约 2.2 s 出现 `tm=true managed=true transform=1`，随后回退；未伴随 seat 设备增删日志，机理未验证。
5. **扩展锁屏行为**：`session-modes: ["user"]` 扩展在锁屏时 `disable`、解锁后 `enable`（14:41:15/42、14:46:08/33）。扩展必须在 `enable()` 后完成首次状态探测，不能依赖禁用前的缓存。

## 4. 对 V0.x 的影响

- V0.x「状态监控 + 恢复 + 引导」定位成立：A 闸门限制是稳定且可预测的；拔盖后原生路径正常。
- 引导文案需明确：插盖状态下原生自动旋转不可用，需拔掉 Type Cover；重新认领不能解除 A 闸门。
- 拔盖状态下睡眠唤醒会使 Mutter 认领超时且不再重试 → 恢复动作（翻转 `orientation-lock`）有实际价值。
- 未验证项：T-0.5 唤醒后未追加倾斜测试，未直接测量「唤醒后倾斜不旋转」的用户可见结果；认领触发与超时的更细机制留给 T-1（代理 debug 日志）与 T-2（重启代理）。

## 5. 数据文件

| 文件 | 内容 |
|---|---|
| `raw.jsonl` | 1 Hz 全量状态采样（四层 + transform + 认领失败计数） |
| `phases.jsonl` | 各阶段标记与条件 |
| `T-0.1-collect-state.txt` … `T-0.6-collect-state.txt` | 每阶段人工可读快照 |
