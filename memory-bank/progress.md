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
- [ ] UI 文案收敛：用户反馈当前菜单文字啰嗦（测试期占位）；V0.2/V0.3 功能稳定后精简层标签与引导文案，详细内容收进诊断报告
- [x] V0.2 真机重新登录验收通过：F-4 开关真机；F-2.2 保留锁定、F-2.5 冷却、F-2.6 3 次上限、F-3.5 结果行、F-5.2 禁用/重启用均真机通过；F-2.1 partial 真机 + success/回滚/健康跳过单测；临时验收驱动已移除；记录 `experiments/V0.2/results.md`
- [ ] V0.3：代理重启（F-2.7/F-2.8，T-2 结论已落地）
- [ ] V0.4：路线 B（依赖 T-4、T-5；F 系列全通过 + 插盖旋转）

## 版本验收表

| 版本 | 必须通过 | 状态 |
|---|---|---|
| 前置研究 | T-0、T-2 | T-0 / T-1 / T-2 / T-6 已完成；debug drop-in 已清理（`Environment=` 为空，无 `iio-sensor-proxy.service.d`） |
| V0.1 | F-1、F-3.1/F-3.2/F-3.4、F-4.1、F-5.1/F-5.5；方向锁定状态查看 | **验收通过**（真机 + 隔离 Shell 同代码；含 F-5.5 锁屏禁用/解锁重启、F-1.2 真机 stale、F-5.1 真机挂起/唤醒），详情 `experiments/V0.1/results.md` |
| V0.2 | F-2.1–F-2.6、F-3.3/F-3.5、F-5.2；方向锁定切换 | **验收通过**（真机 V0.2 交互 + 单测；F-2.1 partial/F-2.2/F-2.5/F-2.6/F-3.5/F-4/F-5.2 真机通过，success/回滚/健康跳过由单测覆盖），详情 `experiments/V0.2/results.md` |
| V0.3 | F-2.7/F-2.8、T-2 结论落地 | 未开始 |
| V0.4 | T-4、T-5、F 系列 + 插盖旋转 | 未开始 |

## 已知风险

- 代理重启可能再次超时 → T-2 验证，不成立则降级/移除该动作。
- 扩展自建认领干扰 Mutter → T-4 验证。
- 恢复误改用户锁定状态 → 原值保留 + finally 回滚。
- 外接显示器旋转语义未定义 → 兼容性测试补充。
