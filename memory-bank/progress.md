# Progress

## 已完成

- [x] 需求规格（`docs/01-requirements.md`）
- [x] 环境基线与源码级取证（`docs/00-baseline.md`）
- [x] 架构设计（`docs/02-architecture.md`）
- [x] 状态机设计（`docs/03-state-machine.md`）
- [x] 测试计划（`docs/04-test-plan.md`）
- [x] 项目骨架：`metadata.json`、`extension.js`、`lib/*`、`lib/probes/*`、`scripts/*`、`tests/`
- [x] memory-bank（6 个文件）
- [x] git 仓库初始化（`main`）
- [x] `scripts/probe-state.py` 只读采样器（单次 / JSONL 连续记录）
- [x] `CLAUDE.md` 项目铁律与根 README
- [x] T-0 A 闸门对照实验（6 个条件，结论见 `docs/00-baseline.md` §9 与 `experiments/T-0/results.md`）
- [x] T-1 认领超时根因（H1 成立，3 次试验，见 `docs/00-baseline.md` §10 与 `experiments/T-1/results.md`）
- [x] `scripts/t1-debug-on.sh` / `scripts/t1-debug-off.sh`（代理 debug 日志开关）
- [x] T-2 代理重启后重新认领（Q5 已答，见 `docs/00-baseline.md` §11 与 `experiments/T-2/results.md`）
- [x] 清理 debug drop-in（`t1-debug-off.sh`；Environment 为空）
- [x] T-6 Auto Rotate 开关可见性（H3 成立；插盖无、拔盖有；见 `docs/00-baseline.md` §12 与 `experiments/T-6/results.md`）
- [x] KI-1 第二次出现记录（T-6 期间，`docs/05-known-issues.md`）

- [x] V0.1 状态监控实现：`healthModel.js`（6 态归并 + 6 图标 + 文案）、`probes/*`（只读 D-Bus / `global.backend` / GSettings+seat）、`indicator.js`、`diagnostics.js`、`extension.js`（事件驱动 + 60 s 兜底 + 菜单打开刷新 + logind 唤醒）
- [x] `tests/healthModel.test.js`（41 项断言，`scripts/check.sh` 已接入）
- [x] 模块级实测：SensorProbe 真实只读/live→stale/失败降级；PolicyProbe；DiagnosticsCollector（认领失败 count=3）
- [x] 隔离 headless GNOME Shell 51.2 实测：扩展 `ACTIVE`，四层探测/归并/图标/菜单/诊断复制正常

## 待执行（按顺序）

- [x] V0.1 现场验收：F-1/F-3/F-4/F-5 全部通过（含真机挂起/唤醒 F-5.1），见 `experiments/V0.1/results.md`
- [x] V0.2 实现：`lib/recovery.js`（`setAutoRotate`/`toggleAutoRotate`、`reclaimAccelerometer` 原值保留/回滚/次数/冷却/结果结构）、`indicator.js`（自动旋转开关、重新认领动作、结果行、剩余次数、引导文案置底）、`extension.js`（装配动作与结果刷新、恢复后强制探测）；`tests/recovery.test.js` 115 项断言通过
- [x] V0.2 隔离 headless Shell 交互实测：开关切换 success、重认领 partial（A 闸门存在）、再次点击 skipped（60 s 冷却）、剩余次数 2/3、结果行 before→after 正常，无 JS 错误
- [x] V0.3 实现：`lib/privileged.js`（systemd D-Bus `RestartUnit('iio-sensor-proxy.service','replace')` 固定参数 + 错误分类 denied/no-unit/timeout/error）、`lib/recovery.js`（`restartSensorProxy`：前置状态/次数/冷却、总线名监视确认重启、有界稳定轮询、统一结果结构）、`lib/indicator.js`（「重启传感器代理」菜单项与每动作剩余次数）、`extension.js`（提权通道装配与回调）、`lib/diagnostics.js`（受限 Polkit 规则安装状态行）、`scripts/install-privileged.sh`（安装/卸载/检查 `/etc/polkit-1/rules.d/50-surface-rotation-manager.rules`）；`tests/privileged.test.js` 新增，`tests/recovery.test.js` 扩至 226 项断言，`scripts/check.sh` 接入
- [x] V0.3 隔离 headless Shell 51.2 实测（同代码副本 + 临时探针）：扩展加载、菜单「重启传感器代理」就位、规则未安装时 `denied`（不发 D-Bus）、A 闸门限制态 `skipped`、诊断报告含受限规则行；见 `experiments/V0.3/results.md`
- [x] V0.3 真机验收：管理员安装受限 Polkit 规则（`sudo ./scripts/install-privileged.sh`）→ 重登加载新扩展 → F-2.7/F-2.8/F-2.9/F-2.10 现场验收（含无规则拒绝路径与真实重启路径），记录 `experiments/V0.3/results.md`；真机发现 A 闸门态重启后方向值为 `'undefined'` 哨兵（Mutter 不自动认领，翻转锁可恢复），已修显示并写入 baseline §13
- [x] UI 文案收敛（V0.3 验收后）：层值与状态改用短标签（`正常 / 更新中 / 已接管 / 允许 / 策略限制 / 认领失败` 等）；引导文案改为短句；结果行改为 `动作：状态（前态 → 后态）` + 原因 + 建议（多行，前/后态用中文标签，重复建议省略）；剩余次数 `（本会话剩 N 次）`/`（已达本会话上限）`；`S_*` 码与日志只在诊断报告；单测同步通过（healthModel 46 + recovery 226 + privileged 31）
- [x] UI 分层重排（2026-12-25 用户反馈后）：一级菜单改为「状态图标+状态结论 → 一句动作引导（健康/无引导时隐藏）→ 操作」；四层指标与方向锁定收进「诊断详情」`PopupSubMenuMenuItem`，每层 `PopupImageMenuItem`（`describeLayerIcons`：图标只表状态类型，A 闸门用 `rotation-locked-symbolic` 不用故障图标）；引导压缩为动作句（如 `拔掉 Type Cover 即可恢复自动旋转。`）；隔离 Shell 实测菜单项/图标顺序与结果行正常；单测 healthModel 64 + recovery 226 + privileged 31 通过；用户确认观感舒适
- [x] T-5 临时旋转是否写盘（H5 成立，2026-12-25）：`ApplyMonitorsConfig(serial, method=1 temporary, transform=1)` 生效并可还原（用户目视屏幕旋转）；`~/.config/monitors.xml` 全程不存在（未创建）。发现 GNOME 51.2 API 实况：`GetCurrentState` v2 `a(iiduba(ssss)a{sv})` vs `ApplyMonitorsConfig` 旧布局 `a(iiduba(ssa{sv}))`。见 `docs/00-baseline.md` §14、`experiments/T-5/results.md`
- [x] T-4 路线 B 前置验证（H4 成立，2026-12-25）：A 闸门态独立 sender claim/release 成功且 `managed` 不变；正常会话（拔盖 `managed=true`）并发认领期间转动平板：客户端收 `left-up` 事件、Mutter 同步 `transform 0→1→0`、`claim_fail_count=0`、释放后正常。见 `docs/00-baseline.md` §15、`experiments/T-4/results.md`
- [x] 顶栏图标位置设置：schema `panel-position`（`left`/`right`，默认 `right`）、`metadata.json` `settings-schema`、`extension.js` `getSettings()` + 桥接信号重建 indicator（恢复快照/剩余次数）、`indicator.enable(box)`、`prefs.js`（Adw ComboRow「顶栏 → 图标位置」）、`.gitignore` 排除 `gschemas.compiled`、`check.sh` 增加 schema 严格校验；`check.sh` 通过
- [x] 顶栏图标位置设置部署与用户会话验证（2026-12-28）：用户副本编译 schema 并重登；`panel-position=left` 写入，扩展加载正常（dconf `'left'`；journal 16:05:55 enabled）；见 `docs/00-baseline.md` §16
- [x] KI-1 触摸板多点触控退化根因与 HID-BPF 修正（2026-12-31，baseline §17）：`0090-Surface-TypeCover-Touchpad.bpf.c` 去掉 Input Mode (0x52) 屏蔽（只屏蔽 Report 7/16），`install-hid-bpf.sh --check` 判据更新（已生效 = 530=0x00/578=0x52/597=0x00/599=0x00；退化 = 578=0x00），重新编译安装；扩展新增 `probes/touchpadProbe.js` 旁路探测、退化时菜单提示行 + 「复制触摸板修复命令」、诊断报告 `触摸板:` 节；`tests/touchpadProbe.test.js` 28 项接入 `check.sh`；文档同步
- [x] V0.4 路线 B 实现（2026-12-31，baseline §18）：`lib/rotationController.js`（`orientationToTransform` / `shouldActivate` / `buildTemporaryRotation` / 注入式 `RotationController`）、`extension.js` 接入与锁屏/会话模式联动、`indicator.js` 诊断详情「路线 B」行与接管文案/图标、`diagnostics.js`「路线 B:」节、`tests/rotationController.test.js` 129 项；`scripts/check.sh` 全绿（healthModel 64 / recovery 226 / privileged 31 / touchpadProbe 28 / rotationController 129）
- [x] V0.4 隔离 headless 验证（2026-12-31，baseline §18.2，`experiments/V0.4-headless/results.md`）：ACTIVE 加载、A 闸门激活并 Claim、方向事件 → temporary transform 0→1、不写 `monitors.xml`、锁屏/disable release+还原、解锁恢复接管；Hermes 独立重跑一致
- [x] V0.4 文档同步：`docs/01` §4.4（B1–B9）、`docs/02` §2/§6.4、`docs/03` §9（RB-1..10）、`docs/04` F-6 验收表与验收总表、`docs/00-baseline.md` §18、`README`、`memory-bank/*`
- [x] V0.4 真机首轮反馈修正（2026-12-31，baseline §18.5）：停用时若原生已接管或拔盖交接（`mutter.managed===true || touch_mode===true`）跳过 baseline 还原（`restored=skipped-native`）只 release，baseline 每次激活重捕获；传感器调用超时 5 s→30 s、claim 返回后按最近输入复验、claim 失败 10 s 冷却；状态迁移日志（active/apply/restore/inactive）；单测 129→198；`check.sh` 全绿
- [x] V0.4 真机二轮反馈修正（2026-12-31，baseline §18.6）：`orientation-lock=true` 停用不再还原 baseline（`restored=skipped-locked`，与 GNOME 原生「锁定=冻结朝向」一致，避免 lock 切换瞬间与 Mutter 认领竞争导致拔盖后原生不转）；单测 198→215；headless 重跑通过
- [x] V0.4 真机三轮采样与 handoff grace 修正（2026-12-31，baseline §18.7）：300 ms 采样证实拔盖后 `AccelerometerOrientation` 恒为 normal（代理停/启后 first reading 缺失→Claim 挂起；Mutter 失败后不重试）；原生交接停用时保留 claim 2 s（`RELEASE_GRACE_MS=2000`）再 release，让 Mutter Claim 落在运行中传感器上即时应答；grace 内重新激活复用 claim；单测 215→257
- [x] V0.4 真机四轮取证与 keep-claim 修正（2026-01-01，baseline §18.8）：dbus-monitor 证 14:46:25 Mutter claim 25 ms 成功、代理 14:45:31–14:48:28 无方向输出（读数停摆，疑 Claim/Release 循环触发）；改为会话存续期间保留 dormant claim（skipped-native / skipped-locked 停用不 release，仅 destroy/failure-limit/多屏/传感器异常 release），删除 handoff grace 定时器；单测 242
- [x] V0.4 真机结果汇总（2026-01-01，baseline §18.9）：插盖旋转（F-6.9）、锁屏解锁（F-6.11）、拔盖让位（F-6.12）、方向锁定冻结（F-6.13/F-6.19）均通过；F-6.21 部分通过（「竖屏转横屏」约 1/3 偶发不跟随，疑似固件 SW_TABLET_MODE 抖动，待观察）；竖屏插盖 Type Cover 键盘/触摸板失效确认为固件 side-up 停用（KI-3，非本扩展问题）
- [ ] V0.4 遗留（观察/待补）：F-6.10 触摸坐标、F-6.14 monitors.xml、F-6.15 多显示器、F-6.16 菜单目视、F-6.17 T-4.2；「竖屏转横屏」偶发 1/3（复现记时间点后决定是否给路线 B 对 touch-mode 抖动加去抖）
- [ ] 修正后 BPF 实机复核（接入 Type Cover 后 `install-hid-bpf.sh --check` 显示 `已生效`，双指/三指可用）与扩展新菜单项重登后显示；观察 `SET_REPORT(8)` 是否回归 ep0 卡死
- [ ] 顶栏位置设置残余复核（F-3.6）：锁屏/解锁后按位置重建与动作剩余次数逐项确认（用户会话左/右切换已实测）
- [x] V0.4 真机验收（F-6.9–F-6.21，2026-01-01，见 `docs/00-baseline.md` §18.9）：主要项通过（插盖旋转、锁屏解锁、拔盖让位、方向锁定冻结）；剩余为待补确认与偶发观察项（见上一行）
- [x] 用户副本已部署 V0.4 并经多轮真机重登验证（最新 `902f5c1` 起）

## 版本验收表

| 版本 | 必须通过 | 状态 |
|---|---|---|
| 前置研究 | T-0、T-2 | T-0 / T-1 / T-2 / T-4 / T-5 / T-6 全部已完成；debug drop-in 已清理（`Environment=` 为空，无 `iio-sensor-proxy.service.d`） |
| V0.1 | F-1、F-3.1/F-3.2/F-3.4、F-4.1、F-5.1/F-5.5；方向锁定状态查看 | **验收通过**（真机 + 隔离 Shell 同代码；含 F-5.5 锁屏禁用/解锁重启、F-1.2 真机 stale、F-5.1 真机挂起/唤醒），详情 `experiments/V0.1/results.md` |
| V0.2 | F-2.1–F-2.6、F-3.3/F-3.5、F-5.2；方向锁定切换 | **验收通过**（真机 V0.2 交互 + 单测；F-2.1 partial/F-2.2/F-2.5/F-2.6/F-3.5/F-4/F-5.2 真机通过，success/回滚/健康跳过由单测覆盖），详情 `experiments/V0.2/results.md` |
| V0.3 | F-2.7–F-2.10、T-2 结论落地；方向锁定与重认领动作保持 | **验收通过**（真机阶段 1+2：23:44/23:48/23:53 真实重启，无密码无弹窗；UI 结果行 partial/skipped/剩余 2；无新增认领失败；`success` 路径与冷却/上限由单测覆盖），详情 `experiments/V0.3/results.md` |
| V0.4 | F-6.1–F-6.21（单测 + 隔离 headless 通过；真机：插盖旋转/锁屏解锁/拔盖让位/方向锁定冻结通过） | **已交付（真机主要项通过）**：`lib/rotationController.js` + 接入 + 242 项单测 + keep-claim（会话存续保留 dormant claim，避免代理读数停摆）+ 隔离 headless（baseline §18）；遗留：竖屏转横屏约 1/3 偶发（疑似固件开关抖动）、F-6.10/14/15/16/17 待补确认；竖屏 Type Cover 停用为固件行为（KI-3） |

## 已知风险

- 代理重启可能再次超时 → T-2 验证，不成立则降级/移除该动作。
- 扩展自建认领干扰 Mutter → T-4 已验证不成立（并发认领下 Mutter 仍正常旋转，§15）。
- 恢复误改用户锁定状态 → 原值保留 + finally 回滚。
- 外接显示器旋转语义未定义 → 兼容性测试补充。
