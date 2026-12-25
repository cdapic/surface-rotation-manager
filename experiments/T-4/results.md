# T-4 路线 B 前置验证（H4）— 结果

- 日期：2026-12-25 10:59–11:10（CST）
- 环境：Surface Go 2 / Fedora 45 / GNOME Shell 51.2 / mutter-51.2 / iio-sensor-proxy 3.9 / Wayland
- 方法：`experiments/T-4/t4-client.js`（独立 gjs 进程 = system bus 上的独立 sender：`ClaimAccelerometer` → 每秒 `GetAll` 读方向/tilt + 订阅 `PropertiesChanged` → `ReleaseAccelerometer`）；同时 `scripts/probe-state.py --watch --interval 1` 采样四层状态（`touch_mode`/`panel_orientation_managed`/`orientation`/`transform`/`claim_fail_count`/`accel_buffer_enabled`）。
- 原始数据：`raw-A.jsonl`、`raw-B.jsonl`、`raw-C.jsonl`、`raw-D.jsonl`；`client-A.log` … `client-D.log`。

## 1. A 闸门态（插盖，Mutter 未认领）— T-4.A（`raw-A` / `client-A`）

- 状态：`touch_mode=false`、`managed=false`、`orientation=normal`、`transform=0`、`claim_fail_count=0`。
- 10:59:43 `ClaimAccelerometer` 成功；持有 8 s 每秒读到 `orientation=normal tilt=tilted-down`；10:59:55 `ReleaseAccelerometer` 成功。
- 期间 `managed` 保持 `false`、`transform=0`、`fail=0`；无新增 `Failed to claim accelerometer`。
- 意义：路线 B 的目标态（A 闸门）下独立 sender 认领可行，且不改变 Mutter 状态。

## 2. 正常会话基线（拔盖，无我方认领）— T-4.B（`raw-B`）

- 拔盖后：`touch_mode=true`、`managed=true`、`buffer/enable=1`；Mutter 正常认领。
- 11:04:22 基线转动：`orientation normal→left-up→normal`，`transform 0→1→0`（11:04:22–11:04:26），`claim_fail_count=0` → Mutter 原生旋转正常（与 T-0 一致）。
- 说明：`client-B` 因脚本参数解析 bug（`ARGV` 从下标 1 起迭代，`--duration 600` 未生效退回默认 12 s）在 11:01:50–11:02:02 就释放，未覆盖 11:04:22 的转动；该轮不计入并发证据。`client-C` 同理（11:05:11–11:05:23 释放，转动在 11:06:19）。bug 已修（改为从下标 0 迭代，并用 `--duration 2` 自检：2 s 后释放）。

## 3. 正常会话 + 并发独立认领 — T-4.D（`raw-D` / `client-D`，有效证据）

| 时间 | 事件 | 证据 |
|---|---|---|
| 11:08:11 | 我方独立 sender `ClaimAccelerometer` 成功 | `client-D.log: CLAIM {"ok":true}`；同一时刻 Mutter 仍 `managed=true` |
| 11:09:56–11:09:57 | 平板转到 90°：我方客户端收到方向变化、Mutter 同步旋转 | `client-D EVENT {"AccelerometerOrientation":"left-up"}`；`raw-D` 11:09:57 `orientation=left-up transform=1`，`managed=true`，`fail=0` |
| 11:10:07 | 转回原方向：双方同步恢复 | `client-D EVENT normal`；`raw-D` `orientation=normal transform=0`，`fail=0` |
| 11:10:49 | 我方释放认领 | `client-D.log: RELEASE {"ok":true}` |
| 11:10:50+ | 释放后状态 | `managed=true`、`orientation=normal`、`transform=0`、`claim_fail_count=0`、`buffer/enable=1` |

- 全程 `touch_mode=true`、`panel_orientation_managed=true`、`claim_fail_count=0`、`accel_buffer_enabled=1`。
- 采样缺项：11:08:10 / 11:08:31 / 11:08:40 三行 `managed=None, transform=None`（gdbus 查询单次失败，下一行即恢复；不在转动窗口内）。
- 结论：并发认领期间 Mutter 的认领与旋转不受影响（`orientation` 变化即触发 `transform` 更新），我方客户端同时收到同一方向变化事件，无认领失败 → **H4 成立**。

## 4. 结论与遗留

- **H4 成立**：独立 sender 认领（路线 B 的形态）不会破坏 Mutter 的认领与旋转；代理允许多 sender 并发认领（本实验补充了「并发时 Mutter 仍正常旋转」的行为证据）。
- 限制/待补：
  - 未直接读取代理内部 `clients[]` 表（debug 未开）；以双方同时收到方向变化、Mutter 持续旋转与 0 失败间接判定。
  - 单次旋转、单个额外 sender；未覆盖多次 claim/release 抖动、锁屏/会话切换时路线 B 必做的 release 生命周期（V0.4 实现时随 F 验收回归）。
  - 未测 B 闸门（Mutter 卡死，`is_claimed` 异常）状态下扩展认领是否能恢复方向输出——建议作为 V0.4 实现前的小补验（T-4.2）。
- 实验后系统：用户已拔盖（`touch_mode=true`、Mutter 正常旋转）；所有后台采样/客户端已结束；无持久设置改动；用户可插回 Type Cover。
