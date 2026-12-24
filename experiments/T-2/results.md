# T-2 代理重启后重新认领 — 结果

- 日期：2026-12-24 15:38–15:41（CST）
- 环境：Surface Go 2 / Fedora 45 / GNOME Shell 51.2 / mutter-51.2 / iio-sensor-proxy 3.9 / Wayland
- 前置故障态（T-1 Trial 3 结束后）：
  - Type Cover 已拔；`touch-mode=true`、`PanelOrientationManaged=true`
  - `claim_fail_count=3`（14:41:59、15:30:40、15:30:41）
  - 自 15:30:16 起无 `Accel read from IIO`（≥197 s），`buffer/enable=1`（失败 Claim 滞留）
  - proxy PID 69970，debug 已开启
- 操作：用户执行 `sudo systemctl restart iio-sensor-proxy`
- 数据：`experiments/T-2/raw.jsonl`、`t2-proxy.log`、`pre-restart-state.json`、`post-capture-state.json`、`gnome-shell-claim-failures.log`

## 1. 时间线

| 时间 | 事件 |
|---|---|
| 15:38:16 | 重启前快照：`claim_fail_count=3`、`buffer/enable=1`、`orientation=normal` |
| 15:39:20.358 | 旧 proxy 69970 退出，systemd 停止服务 |
| 15:39:20.412 | 新 proxy 97512 启动（debug 仍开启） |
| 15:39:21.552 | `Buffer '/dev/iio:device1' did not have data within 0.5s` |
| 15:39:21.553 | `Found IIO poll accelerometer at .../iio:device1` → proxy 退回 sysfs polling 模式 |
| 15:39:21.615 | `Handling driver refcounting method 'ClaimAccelerometer'`（Mutter 在新 proxy 上重新 Claim） |
| 15:39:21.726 | 首条 `Accel read from IIO on 'iio:device1'`（polling；Claim 后约 111 ms） |
| 之后 | 每约 0.7 s 一条 `Accel read from IIO`；至 15:41:16 共 132 条 |
| 至 15:41:16 | **无新增 `Failed to claim accelerometer`**（距 Claim 115 s，超过 25 s 超时窗口） |

## 2. 结果状态

| 项 | 值 |
|---|---|
| Mutter 是否重新 Claim | **是**（15:39:21.615） |
| 是否再次超时 | **否**（claim_fail_count 仍为 3） |
| 传感器数据 | 恢复（polling 模式，~0.7 s/次） |
| `buffer/enable` | **0**（未回到 1；proxy 未使用 IIO buffer，改用 polling） |
| `touch-mode` / `PanelOrientationManaged` | `true` / `true` |
| `orientation` / `transform` | `normal` / `0` |

## 3. 结论（回答 Q5）

- **代理重启后 Mutter 会自动重新认领**：新 proxy 启动后收到 `ClaimAccelerometer`，且未再出现 25 s 超时。
- **重启代理对本故障有效**：本故障态下，proxy 重启清除了失败 Claim 滞留并重新建立数据通路；T-2 判据为「Mutter 重新认领成功」→ **V0.3 `restartSensorProxy` 保留**。
- **机制细节**：重启后新 proxy 首次从 IIO buffer 取数在 0.5 s 内失败，自动回退到 `IIO poll accelerometer`（sysfs polling），并立即产出首个样本；因此 `buffer/enable` 保持 0 而数据已恢复。**不能把 `buffer/enable=1` 当作认领/健康判据**（与 C1 一致），健康判定应看向数据是否持续更新。
- 局限：单次验证；未追加「重启后倾斜设备确认 transform 变化」的端到端验证；底层 IIO buffer 失效（T-1）仍在，proxy 的 polling 回退掩盖了它。
