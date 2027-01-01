# Active Context

## 新会话启动

1. 读 `CLAUDE.md` 与 `memory-bank/progress.md`。
2. 读 `docs/00-baseline.md` §9–§15、§18（T 系列与 V0.4 已验证结论）。
3. V0.1–V0.3 已验收；V0.4 路线 B 已实现并真机验证主要项通过（`docs/00-baseline.md` §18），遗留偶发「竖屏转横屏 1/3」观察项与几项待补确认（见下一步）；v0.4 收尾后已合入 main 并 push。
4. 无系统待清理改动；无采样进程；系统无 debug drop-in。

## 当前阶段

**V0.1、V0.2 均已实现并通过真机验收**（2026-12-24；记录 `experiments/V0.1/results.md`、`experiments/V0.2/results.md`）。
**V0.3（代理重启）验收通过**（2026-12-24；`experiments/V0.3/results.md`、baseline §13）：
- Q3 (a) 已落地：`/etc/polkit-1/rules.d/50-surface-rotation-manager.rules` 仅允许本地活动会话用户对 `iio-sensor-proxy.service` 执行 `restart`；扩展走 systemd D-Bus `RestartUnit`，不用 `pkexec`、无密码弹窗。
- 真机：23:44/23:48/23:53 三次真实重启均授权通过（无密码），`MainPID 101371→179076→180561→185517`，无新增 `Failed to claim accelerometer`（总 count 4 条历史）；真实会话菜单路径：A 闸门态点击 → `skipped`（不消耗次数），合成 `S_DEGRADED_CLAIM` 前态 → 真实重启 → `partial`（1212 ms、剩余 2/3）、菜单项显示「本会话剩余 2 次」。
- 真机发现：A 闸门态重启后 `AccelerometerOrientation='undefined'`（Mutter 不自动认领；真实翻转 `orientation-lock` 可恢复 `normal`）；`describeLayers` 已过滤该哨兵（healthModel 46 项）。
- `success` 路径、冷却/上限由单测覆盖（未复现真机 B 闸门挂起流程）。
- UI 文案收敛与分层重排已完成（2026-12-25），用户重登确认观感舒适。
- 顶栏图标位置设置（2026-12-28）：prefs 写入 `panel-position`（`left`/`right`），indicator 按位置重建；部署后用户会话重登加载正常（dconf `left`；journal 16:05:55），见 `docs/00-baseline.md` §16。
- T-4/T-5（路线 B 前置）已验证（2026-12-25，baseline §14–§15）。

## 已完成台架实验

**T-0、T-1、T-2、T-4、T-5、T-6 已完成**，结论见 `docs/00-baseline.md` §9–§15 与 `experiments/T-{0,1,2,4,5,6}/results.md`：
- T-0：插盖时 `touch-mode=false / managed=false` 不旋转；拔盖后 `touch-mode=true / managed=true` 自动旋转恢复；拔盖状态睡眠唤醒 25 s 认领超时。
- T-1：H1 成立。复现前提是挂起前加速度计已被释放（锁屏 → `buffer/enable=0`）；resume 后 IIO buffer ≥197 s 无样本，proxy 延迟回复 Claim → 25 s 超时（两条失败）。未先释放时 resume 后 +12/+16 ms 即出样本。
- T-2：代理重启后 Mutter 自动重新 Claim（15:39:21.615），认领成功；proxy 因 IIO buffer 0.5 s 无数据回退 sysfs polling，数据恢复（`buffer/enable=0`），至 15:41:16 无新增超时。Q5 已答：会重新认领；V0.3 `restartSensorProxy` 保留。
- T-6：H3 成立。插盖快速设置无「自动旋转」开关，拔盖有；开关可见性与 `PanelOrientationManaged` 同步。
- T-4：H4 成立。A 闸门态（插盖、Mutter 未认领）独立 sender Claim/Release 成功、Mutter 状态不变；正常会话（拔盖、`managed=true`）并发认领期间转动平板，我方客户端收到 left-up 事件、Mutter 同步 `transform 0→1→0`、`claim_fail_count=0`、释放后正常。未直接读代理 `clients[]`；未测 B 闸门态扩展认领效果（建议 T-4.2 补验）。
- T-5：H5 成立。`ApplyMonitorsConfig(method=temporary)` transform 1↔0 生效并还原（用户目视确认），`~/.config/monitors.xml` 全程不存在。GNOME 51.2 API：`GetCurrentState` 返 v2 `a(iiduba(ssss)a{sv})`，`ApplyMonitorsConfig` 只收旧布局 `a(iiduba(ssa{sv}))`。
- 精确化：T-1 的「无样本」指 iio-sensor-proxy 的 IIO buffer，不是 sysfs `in_accel_*_raw`。

## 下一步动作

1. V0.4 遗留观察：竖屏转横屏约 1/3 偶发不跟随（疑似竖屏下固件 `SW_TABLET_MODE` 抖动使 `touch_mode` 短时为 true、路线 B 让位给 Mutter；复现时记时间点，看 journal 后决定是否加去抖）。
2. 待补真机确认：F-6.10 触摸坐标、F-6.14 `monitors.xml`、F-6.15 多显示器、F-6.16 菜单目视；可选 T-4.2（`experiments/T-4/t42-bgate-client.js`）。
3. 可选补验：真机复现 B 闸门（锁屏 + 挂起/唤醒）以实测 V0.3 F-2.9 `success` 路径（当前由单测覆盖）。
4. 顶栏图标位置设置已部署并在用户会话实测（2026-12-28，F-3.6）：`panel-position=left` 写入，重登后加载正常（`docs/00-baseline.md` §16）；残余复核为锁屏/解锁重建与动作剩余次数。
5. 系统现状：受限 Polkit 规则已安装（`install-privileged.sh --check` 可查）；临时验收驱动已移除；KI-1 HID-BPF 已安装生效（`install-hid-bpf.sh --check` 可查）。当前 T-4 后为拔盖态（`touch_mode=true`/`managed=true`），用户可插回。
5. KI-1 触控板 HID-BPF 修复 2026-12-31 修正：屏蔽清单去掉 Report 8 Input Mode（`0x52`），只保留 Report 7/16（`0x60`/`0x57`/`0x58`）——屏蔽 Input Mode 会让 `hid-multitouch` 无法切到多点触控模式（仅单指）。已重新编译安装（`install-hid-bpf.sh`）；接入后 `sudo ./scripts/install-hid-bpf.sh --check` 应显示 530=0x00 / 578=0x52 / 597=0x00 / 599=0x00。观察期：`SET_REPORT(8)` 是否回归卡 ep0（死键/挂起 10 s）。见 `docs/00-baseline.md` §17、`docs/05-known-issues.md`。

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
| Q3 | 代理重启提权通道 | 已定：(a) 受限 Polkit 规则（仅 `iio-sensor-proxy.service` 的 `restart`）+ systemd D-Bus `RestartUnit`，不用 pkexec |
| Q4 | 方向数据是否更新判定 | 已定：(a) 连续 `AccelerometerOrientation` 取值对比 |
| Q5 | 代理重启后是否重新认领 | 已答（T-2）：会，Mutter 自动重新 Claim；重启代理有效 |

## 当前代码状态

- `healthModel.js`：完整归并/图标/文案/逐层描述（纯函数）。
- `probes/sensorProbe.js`：system bus `Properties.GetAll` 只读探测 + 新鲜度（60 s）+ 名称/属性事件。
- `probes/mutterProbe.js`：`global.backend.get_monitor_manager().get_panel_orientation_managed()` + notify/signal。
- `probes/policyProbe.js`：GSettings `orientation-lock` + seat `touch-mode`（支持注入测试）。
- `diagnostics.js`：纯文本诊断（版本/四层/代理/IIO buffer/认领失败/指针设备/受限 Polkit 规则安装状态）。
- `privileged.js`：唯一提权出口；system bus `org.freedesktop.systemd1.Manager.RestartUnit('iio-sensor-proxy.service','replace')`，参数写死；错误分类 denied/no-unit/timeout/error/no-bus。
- `recovery.js`：新增 `restartSensorProxy()`（前置状态集 {DEGRADED_CLAIM, BROKEN_SENSOR, DEGRADED_UNKNOWN}；总线名监视确认重启 ≤12 s；有界稳定轮询 500 ms×10；success/partial/failure 判定）；`_limitSkip` 为两恢复动作共享次数/冷却。
- `indicator.js`：`enable(box = 'right')` 按传入位置调用 `Main.panel.addToStatusArea`；「重启传感器代理」项与按动作剩余次数（`updateRemaining(action, remaining)`）；触摸板退化时显示提示行「触摸板：多点触控退化（仅单指）」+「复制触摸板修复命令」（`refresh(snapshot, health, touchpad)`）。
- `probes/touchpadProbe.js`：只读 sysfs 报告描述符偏移 578（`0x00` 退化 / `0x52` 正常 / 无 614 字节设备 `absent`）；`classifyTouchpadDescriptor`、`buildTouchpadFixCommand` 纯函数 + 可注入 `probe()`。
- `diagnostics.js`：报告末尾加 `触摸板:` 节（state，退化时含 hidId 与修复命令）。
- `extension.js`：`_extensionSettings = this.getSettings()`（与方向锁 `_settings` 分开）；监听 `changed::panel-position`，先 disable 旧 indicator 再重建并恢复快照/剩余次数；`disable()` 断开设置信号并置空。装配 `PrivilegedActions` 与 `onRestartSensorProxy`；`_updateRemaining()` 刷新两动作次数。
- `prefs.js` + `schemas/`：顶栏图标位置设置（左侧/右侧，默认右侧），选择即写入生效；`metadata.json` 含 `settings-schema`；编译产物 `gschemas.compiled` 已 gitignore。
- `scripts/install-privileged.sh`：安装/卸载/检查受限 Polkit 规则（需管理员）。
- `tests/healthModel.test.js` 64 项；`tests/recovery.test.js` 226 项；`tests/privileged.test.js` 31 项；`tests/touchpadProbe.test.js` 28 项；`tests/rotationController.test.js` 242 项；`scripts/check.sh` 通过。
- `lib/rotationController.js`（V0.4 路线 B）：纯函数 `orientationToTransform` / `shouldActivate` / `buildTemporaryRotation` + 注入式 `RotationController`（唯一 Claim/Release 与 `ApplyMonitorsConfig` 出口，异步，串行 Promise 队列，无定时器）；`extension.js` `_rotationInput` / `_updateRotationController` / `Main.sessionMode` `updated` 监听，`disable()` 调 `destroy()`；`indicator.js` 诊断详情「路线 B」行与接管文案/图标；`diagnostics.js` 追加「路线 B:」节。
- git 已初始化（分支 `main`）。

## 约束提醒

- 探测只读；不得 Claim/Release（除路线 B）。
- 恢复保留原 `orientation-lock`，失败回滚。
- 代理重启仅在用户显式触发时执行。
- 不预设「Type Cover 必须拔掉」为永久产品限制；那是原生路径的当前限制。

## 已知问题

- **KI-1**（`docs/05-known-issues.md`）：插盖睡眠唤醒后触控板失效、键盘正常，重插 Type Cover 恢复；内核日志 `usbhid 1-7:1.3: suspend error -5` / `hid-multitouch ... usb_submit_urb(ctrl) failed: -1`。T-6 反复插拔期间第二次出现，本次无 `usbhid` 报错，seat/sysfs 仍列出 Touchpad，原因待查；后续评估是否顺带提示/解决。2026-12-31 第四次：单指可用、双指/三指失效，根因=BPF 屏蔽 Input Mode，已修（baseline §17）；扩展加旁路探测 + 复制修复命令。
- IIO 设备索引不固定（本次启动 `accel_3d` = `iio:device1`），按 `name` 匹配。
