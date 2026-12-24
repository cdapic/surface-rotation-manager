# Active Context

## 新会话启动

1. 读 `CLAUDE.md` 与 `memory-bank/progress.md`。
2. 读 `docs/00-baseline.md` §9–§12（T-0/T-1/T-2/T-6 已验证结论）。
3. V0.1 状态监控已实现；下一步是真机安装/重登现场验收或进入 V0.2（方向锁定切换 + 重新认领）。
4. T-4 / T-5 是 V0.4 路线 B 前置。
5. 无系统待清理改动；无采样进程；系统无 debug drop-in。

## 当前阶段

**V0.1、V0.2 均已实现并通过真机验收**（2026-12-24；记录 `experiments/V0.1/results.md`、`experiments/V0.2/results.md`）。
- V0.2 真机通过：方向锁定开关、重认领（当前 A 闸门态返回 partial）、原锁定保留、60 s 冷却、3 次上限、结果行反馈、禁用/重启用无残留；临时验收驱动已清理。
- 待办：UI 文案收敛（用户反馈啰嗦，功能稳定后统一精简）；下一步 V0.3 代理重启（受限 Polkit，F-2.7/F-2.8）。

## 已完成台架实验

**T-0、T-1、T-2、T-6 已完成（2026-12-24）**，结论见 `docs/00-baseline.md` §9–§12 与 `experiments/T-{0,1,2,6}/results.md`：
- T-0：插盖时 `touch-mode=false / managed=false` 不旋转；拔盖后 `touch-mode=true / managed=true` 自动旋转恢复；拔盖状态睡眠唤醒 25 s 认领超时。
- T-1：H1 成立。复现前提是挂起前加速度计已被释放（锁屏 → `buffer/enable=0`）；resume 后 IIO buffer ≥197 s 无样本，proxy 延迟回复 Claim → 25 s 超时（两条失败）。未先释放时 resume 后 +12/+16 ms 即出样本。
- T-2：代理重启后 Mutter 自动重新 Claim（15:39:21.615），认领成功；proxy 因 IIO buffer 0.5 s 无数据回退 sysfs polling，数据恢复（`buffer/enable=0`），至 15:41:16 无新增超时。Q5 已答：会重新认领；V0.3 `restartSensorProxy` 保留。
- T-6：H3 成立。插盖快速设置无「自动旋转」开关，拔盖有；开关可见性与 `PanelOrientationManaged` 同步。
- 精确化：T-1 的「无样本」指 iio-sensor-proxy 的 IIO buffer，不是 sysfs `in_accel_*_raw`。

## 下一步动作

1. UI 文案收敛：当前菜单偏啰嗦（用户反馈，测试期占位）；V0.2/V0.3 功能稳定后精简层标签与引导文案。
2. 进入 V0.3 代理重启（受限 Polkit，F-2.7/F-2.8）。

## 收尾时系统状态（2026-12-24 15:58）

- debug drop-in 已移除；`iio-sensor-proxy` 运行中（PID 101371），`Environment` 为空，无 `/etc/systemd/system/iio-sensor-proxy.service.d`。
- Type Cover 已拔；`touch-mode=true`、`PanelOrientationManaged=true`、`orientation-lock=false`、`buffer/enable=0`（proxy polling 模式）、`claim_fail_count=3`（历史值，无新增）。
- 采样器已停止；本轮实验数据在 `experiments/T-{0,1,2,6}/`。
- 无其他系统配置改动；`osk-gate-observer@local` 等扩展未修改。

## 实验采集

- 全量状态 JSON 采样：`scripts/probe-state.py`（单次 / `--watch --out`）
- 单次状态采集：`./scripts/collect-state.sh`
- touch-mode 日志来源：`osk-gate-observer@local` 写入的 scratch 日志（`touchmode-watch.log`）
- 认领失败：`journalctl -b --no-pager _COMM=gnome-shell | grep "Failed to claim accelerometer"`

## 决策状态

| # | 问题 | 状态 |
|---|---|---|
| Q1 | 新建扩展 vs 改造 observer | 已定：(a) 新建 `surface-rotation-manager@local` |
| Q2 | 重新认领的触发方式 | 已定：(a) 翻转 `orientation-lock` |
| Q3 | 代理重启提权通道 | 暂定：(b) `pkexec systemctl` 固定命令；V0.3 收敛为专用 systemd + polkit |
| Q4 | 方向数据是否更新判定 | 已定：(a) 连续 `AccelerometerOrientation` 取值对比 |
| Q5 | 代理重启后是否重新认领 | 已答（T-2）：会，Mutter 自动重新 Claim；重启代理有效 |

## 当前代码状态

- `healthModel.js`：完整归并/图标/文案/逐层描述（纯函数）。
- `probes/sensorProbe.js`：system bus `Properties.GetAll` 只读探测 + 新鲜度（60 s）+ 名称/属性事件。
- `probes/mutterProbe.js`：`global.backend.get_monitor_manager().get_panel_orientation_managed()` + notify/signal。
- `probes/policyProbe.js`：GSettings `orientation-lock` + seat `touch-mode`（支持注入测试）。
- `diagnostics.js`：纯文本诊断（版本/四层/代理/IIO buffer/认领失败/指针设备）。
- `indicator.js`：顶栏图标 + 四层/锁定行 + 引导文案 + 复制诊断结果行；菜单打开触发刷新。
- `extension.js`：装配、事件驱动刷新（idle 合并）、60 s 兜底、logind 唤醒、异常保留上次有效快照并归 `S_DEGRADED_UNKNOWN`、`disable()` 释放全部监听/定时器/proxy。
- `tests/healthModel.test.js` 41 项断言；`scripts/check.sh` 通过。
- git 已初始化（分支 `main`），尚无提交（本机无 git 身份配置）。

## 约束提醒

- 探测只读；不得 Claim/Release（除路线 B）。
- 恢复保留原 `orientation-lock`，失败回滚。
- 代理重启仅在用户显式触发时执行。
- 不预设「Type Cover 必须拔掉」为永久产品限制；那是原生路径的当前限制。

## 已知问题

- **KI-1**（`docs/05-known-issues.md`）：插盖睡眠唤醒后触控板失效、键盘正常，重插 Type Cover 恢复；内核日志 `usbhid 1-7:1.3: suspend error -5` / `hid-multitouch ... usb_submit_urb(ctrl) failed: -1`。T-6 反复插拔期间第二次出现，本次无 `usbhid` 报错，seat/sysfs 仍列出 Touchpad，原因待查；后续评估是否顺带提示/解决。
- IIO 设备索引不固定（本次启动 `accel_3d` = `iio:device1`），按 `name` 匹配。
