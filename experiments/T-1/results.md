# T-1 认领超时根因（H1）— 结果

- 日期：2026-12-24 15:04–15:33（CST）
- 环境：Surface Go 2 / Fedora 45 / GNOME Shell 51.2 / mutter-51.2 / iio-sensor-proxy 3.9 / 内核 7.3.9-300.fc45
- 实验设置：
  - `iio-sensor-proxy` 开启 `G_MESSAGES_DEBUG=all`（`scripts/t1-debug-on.sh`，PID 69970）
  - 拔掉 Type Cover（`touch_mode=true`，`PanelOrientationManaged=true`）
  - `scripts/probe-state.py --interval 1.0` 连续采样（含 `accel_raw`）→ `raw.jsonl`
  - proxy debug 日志：`trial1-proxy.log`、`trial2-proxy.log`、`trial3-proxy.log`
  - 阶段标记：`phases.jsonl`

## 1. 试验汇总

| 试验 | 挂起方式 | suspend entry | resume exit | 睡眠 | Resume 后首个 IIO buffer 样本 | Claim / Release 时间线 | `Failed to claim` | 结果 |
|---|---|---|---|---|---|---|---|---|
| 1 | 电源菜单（gnome-session-s） | 15:11:19.401 | 15:13:11.598 | 112.2 s | 15:13:11.610（+12 ms） | Release 11.657 / Claim 11.798 | 无 | 未复现 |
| 2 | 电源菜单（gnome-session-s） | 15:17:46.393 | 15:25:48.649 | 482.3 s | 15:25:48.665（+16 ms） | Release 48.725 / Claim 48.883 | 无 | 未复现 |
| 3 | 先锁屏（菜单，15:29:18）→ proxy 释放（15:29:20.465，buffer 1→0）→ 电源键挂起（gsd-media-keys） | 15:29:30.963 | 15:30:16.601 | 45.6 s | **未见**（至 15:33:34，≥197 s） | Claim 15:29:30.314 / Release 15:29:30.942 / Claim 15:30:16.923 | **15:30:40.048、15:30:41.859** | **复现** |

## 2. 关键证据（Trial 3）

- 15:29:18 observer `disable`（锁屏）；15:29:20.465 proxy `ReleaseAccelerometer`；`buffer/enable` 在 15:29:20.760 采样为 `0`。
- 15:29:30 电源键短按 → `gsd-media-keys` 请求挂起；15:29:30.963 suspend entry。
- 15:30:16.601 resume exit；15:30:16.923 proxy 记录 `ClaimAccelerometer`。
- 15:30:16 起 proxy 每约 0.7 s 记录 `No new data available on 'iio:device1'`；**没有任何** `Accel read from IIO`（至 15:33:34 仍为 0 条，≥197 s）。
- 15:30:40.048、15:30:41.859 两条 `Failed to claim accelerometer: 已到超时限制`。
  - 存在两个未完成的 Claim：挂起前 15:29:30.314 发出一个（挂起释放流程触发），resume 后 15:30:16.923 再发一个；二者各自触发 GDBus 25 s 超时，故日志相隔约 1.8 s。
- `buffer/enable` 在 resume 后回到 `1` 并保持为 `1`（15:30:17.750 起），即使认领已超时；与 baseline §3.2「失败 sender 滞留 `clients[]`」推论一致。
- 同期 sysfs 原始属性 `in_accel_x_raw` / `y_raw` / `z_raw` 每 1 s 采样仍在变化（例如 15:30:17.750 = 2855,-723826,-658162；15:33:34.031 = 9852,-721931,-660130）。**无新样本的是 iio-sensor-proxy 侧 IIO buffer，不是 sysfs 原始属性不可读。**

## 3. 与 Trial 1 / 2 的对照

- Trial 1/2 通过电源菜单挂起：锁屏与挂起几乎同时，`buffer/enable` 在整个挂起期间保持 `1`，Mutter 的认领未被释放；resume 后 sensor 立即出新数据（+12 ms / +16 ms），proxy 先 Release 再 Claim，Claim 立即成功，无超时。
- Trial 3 先锁屏并等待：锁屏导致 proxy 释放加速度计（`buffer/enable=0`）后挂起；resume 后的 Claim 等待 IIO buffer 首个样本，但在 ≥197 s 内没有任何 buffer 样本 → 25 s 超时。
- **复现前提**：挂起前加速度计已被释放（`buffer/enable=0`）。仅有「睡眠→唤醒」且 buffer 持续为 1 时，本次未复现。

## 4. H1 判定

`docs/04-test-plan.md` 判据：`T_first - T_resume > 25 s` → H1 成立。

- Trial 3 已复现认领超时；`T_first`（resume 后 proxy 首个 `Accel read from IIO`）未出现，观察窗口 ≥197 s > 25 s → **H1 成立**。
- 精确化表述：H1 中的「首个加速计采样」指 **iio-sensor-proxy 的 IIO buffer 采样**（`Accel read from IIO` / `process_scan_1`），不是 sysfs 原始属性值不可读。挂起前已释放（`buffer/enable=0`）、resume 后 sensor 无法在 25 s 内向 IIO buffer 交付首个样本，导致 proxy 延迟回复 `ClaimAccelerometer`，触发客户端 25 s 超时。
- 未验证：`in_accel_*_raw` 仍变化与 IIO buffer 无样本的驱动层原因（可能涉及 ISH sensor hub / hid-sensor-hub 的 resume 行为）；不在用户态修复范围。

## 5. 数据文件

| 文件 | 内容 |
|---|---|
| `raw.jsonl` | 三次试验的 1 Hz 状态采样（含 `accel_raw`） |
| `phases.jsonl` | 试验阶段标记与关键时间 |
| `trial{1,2,3}-proxy.log` | 对应时段的 iio-sensor-proxy debug 日志 |
| `trial3-state.json` / `trial3-collect-state.txt` | 故障态快照（`claim_fail_count=3`） |
