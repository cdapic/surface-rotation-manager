# Surface Rotation Manager

GNOME / Fedora 平板设备的屏幕旋转**状态监控、故障恢复与用户引导**工具。
GNOME Shell 扩展 `surface-rotation-manager@local`，目标环境：Surface Go 2 / Fedora 45 / GNOME Shell 51.2 / Wayland。

## 问题

Mutter 51.2 托管面板方向需要三个条件同时成立：

```
panel_orientation_managed = touch_mode && has_accelerometer && builtin_monitor
```

本机存在两个独立闸门：

| 闸门 | 现象 | 根因 | 用户态可修复 |
|---|---|---|---|
| A. touch-mode | Type Cover 插着时恒为 false | Surface Go 2 无 `SW_TABLET_MODE` 开关，Mutter 走 `touch_mode = !has_pointer` 兜底 | 否（V0.4 路线 B 绕过） |
| B. 加速计认领 | 失败后永不重试 | Mutter 首次 Claim 超时（25 s）后状态机卡死，`sync_accelerometer_claimed()` 提前返回 | 是（翻转 `orientation-lock`） |

叠加体验：GNOME 51 快速设置里的 Auto Rotate 开关可见性绑定 `panel_orientation_managed`，插盖时整个开关消失，用户无法区分「坏了」还是「被隐藏」。

本项目不重复实现 Auto Rotate 开关，而是把状态分层呈现，并提供可执行、可验证、保留用户原锁定状态的恢复动作。

## 功能范围

| 版本 | 功能 |
|---|---|
| V0.1 | 顶栏分层图标 + 菜单：四层健康状态（只读）、方向锁定状态查看、引导文案、复制诊断报告 |
| V0.2 | 方向锁定切换；安全恢复：重新认领加速度计（翻转 `orientation-lock` 并保留原值）、次数/冷却限制、结果反馈 |
| V0.3 | 重启传感器代理（受限 Polkit）+ 恢复后验证 |
| V0.4 | 路线 B：扩展自建 SensorProxy 认领 + 自管方向，Type Cover 插着也能自动旋转 |

四层健康模型：Hardware / Sensor / Mutter / Policy，归并状态见 `docs/02-architecture.md` §3。

## 当前状态

- 文档：基线、需求、架构、状态机、测试计划已完成（`docs/`）。
- 项目骨架：`metadata.json`、`extension.js`、`lib/*`（契约骨架，方法 `not implemented`）、`scripts/*`、`tests/`。
- 项目记忆：`memory-bank/`（6 个文件）。
- **实验阶段：T-0、T-1、T-2、T-6 已完成**（结论见 `docs/00-baseline.md` §9–§12，数据在 `experiments/`）；下一步 V0.1 状态监控。
- T-0：插盖时原生自动旋转不可用；拔盖后恢复（横竖屏自动切换）；拔盖状态睡眠唤醒复现 25 s 认领超时。
- T-1：复现前提是挂起前加速度计已被释放（`buffer/enable=0`）；resume 后 IIO buffer ≥197 s 无样本，导致 Claim 25 s 超时（H1 成立）。
- T-2：代理重启后 Mutter 自动重新 Claim（15:39:21.615），proxy 回退 sysfs polling 恢复数据（`buffer/enable=0`），无新增超时；「重启传感器代理」动作保留（V0.3）。
- T-6：插盖时快速设置无「自动旋转」开关，拔盖后有（H3 成立）。
- 已安装到真实会话的 `~/.local/share/gnome-shell/extensions/surface-rotation-manager@local`。
- **V0.1 状态监控已实现**（2026-12-24）：`healthModel.js` + 三个只读 probe + `indicator.js`（顶栏图标/菜单/引导/复制诊断）+ `diagnostics.js` + `extension.js`（事件驱动 + 60 s 兜底 + logind 唤醒）；`tests/healthModel.test.js` 41 项断言通过。
- 实测：独立 `gjs` 验证 SensorProbe（真实只读、live→stale、失败降级）、PolicyProbe（GSettings）、DiagnosticsCollector（版本/三层状态/认领失败 count=3/指针列表）；隔离 headless GNOME Shell 51.2 中扩展 `ACTIVE`，四层探测、归并（`S_LIMITED_BY_POLICY`）、图标、菜单行、诊断复制均正常，无错误日志。
- **V0.1 已安装到真实会话并重登验收**（`~/.local/share/gnome-shell/extensions/surface-rotation-manager@local`；`gnome-extensions info`：已启用/ACTIVE，错误列表空）；验收结果 `experiments/V0.1/results.md`。
- 真机通过：F-1.1 四层一致、F-1.3 不干扰 Mutter（认领失败计数保持 3）；锁屏时按 `session-modes` 正确禁用。
- 隔离 headless Shell 同代码通过：图标/菜单行/引导文案（F-3.1/F-3.2）、菜单打开刷新（F-3.4）、60 s 新鲜度 stale（F-1.2/F-3.4）、诊断报告完整性（F-4.1）。
- 待补：无阻塞项；可选真机点击「复制诊断报告」目视确认（避免覆盖用户剪贴板）。
- **V0.1 验收通过**（含 16:54:30–16:55:32 真机挂起/唤醒：resume 后解锁 `enabled` 立即完整探测 `S_LIMITED_BY_POLICY`，认领失败计数保持 3）。
- **V0.2 已实现并真机验收通过**（2026-12-24，记录 `experiments/V0.2/results.md`）：`lib/recovery.js`（方向锁定切换开关 + 重新认领：原值保留/回滚/3 次上限/60 s 冷却/10 s 全局冷却/统一结果结构）、`indicator.js`（开关、动作、结果行、剩余次数、引导文案置底）、`extension.js` 动作装配；`tests/recovery.test.js` 115 项断言通过；真机通过 F-4 开关、F-2.2 保留锁定、F-2.5 冷却、F-2.6 上限、F-3.5 结果反馈、F-5.2 禁用无残留；F-2.1 partial 真机 + success/回滚/健康跳过单测。

## 目录结构

```
CLAUDE.md              项目铁律（编码代理必读）
README.md
metadata.json          扩展元数据
extension.js           Extension 生命周期入口
lib/
  indicator.js         面板图标 + 菜单
  healthModel.js       四层健康模型与归并
  recovery.js          恢复动作、原值保留、次数限制
  privileged.js        唯一提权出口
  diagnostics.js       诊断报告
  probes/
    sensorProbe.js     代理层 + 传感器层（只读）
    mutterProbe.js     Mutter 托管状态 + 方向数据新鲜度
    policyProbe.js     orientation-lock + touch-mode + 日志
scripts/
  collect-state.sh     单次完整状态采集（人工阅读）
  probe-state.py       单次/持续 JSON 状态采样（实验取证）
  check.sh             元数据校验 + JS 语法检查
experiments/           T 系列实验原始数据与结论
tests/                 自动化测试
docs/                  设计文档与事实基线
memory-bank/           项目记忆
```

## 开发命令

```bash
./scripts/check.sh          # 元数据 JSON + 全部 JS 语法检查
./scripts/collect-state.sh  # 采集一次系统状态（只读）
./scripts/probe-state.py    # 输出当前状态 JSON（只读）
```

## 文档

| 文档 | 内容 |
|---|---|
| [docs/README.md](docs/README.md) | 文档索引与一页速览 |
| [docs/00-baseline.md](docs/00-baseline.md) | 环境快照、已验证事实（含源码级证据）、待验证假设；**事实唯一出处** |
| [docs/01-requirements.md](docs/01-requirements.md) | 定位、问题陈述、功能范围、硬性约束、交互规格、验收标准 |
| [docs/02-architecture.md](docs/02-architecture.md) | 分层、模块、四层健康模型、探测策略、恢复动作、决策记录 |
| [docs/03-state-machine.md](docs/03-state-machine.md) | 健康状态机、恢复动作状态机、原值保留、次数限制、睡眠处理 |
| [docs/04-test-plan.md](docs/04-test-plan.md) | T 系列台架实验、F 系列验收、兼容性矩阵、风险对应 |
| [docs/05-known-issues.md](docs/05-known-issues.md) | 已知设备/系统问题（KI-1：唤醒后 Type Cover 触控板失效） |
| [CLAUDE.md](CLAUDE.md) | 项目铁律与跑偏自检 |
| [memory-bank/](memory-bank/) | 项目记忆（brief / product / patterns / tech / active / progress） |

## 关键约束

- `HasAccelerometer=true` ≠ Mutter 已认领；`PanelOrientationManaged=false` ≠ 传感器故障。
- 恢复操作保留用户原始 `orientation-lock`，失败必须回滚。
- 禁止无限自动重试与自动恢复；每动作会话上限 3 次，冷却 60 s。
- 状态检测与 `orientation-lock` 操作不需要 root；唯一提权动作是重启 `iio-sensor-proxy`，走受限通道。
- 探测只读，不 Claim/Release 传感器。
- 不写 `monitors.xml`，不引入持久状态。
