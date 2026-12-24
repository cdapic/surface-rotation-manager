# Project Brief

## 定位

Surface Rotation Manager：GNOME / Fedora 平板设备的屏幕旋转**状态监控、故障恢复与用户引导**工具。
把「自动旋转为什么不管用」从玄学变成可读状态 + 一键可执行的恢复。

产品形态：GNOME Shell 扩展 `surface-rotation-manager@local`（GNOME Shell 51 / Wayland）。
唯一目标用户：本机所有者（Surface Go 2 + Fedora 45 + GNOME 51）。

## 范围

| 版本 | 目标 |
|---|---|
| V0.1 | 顶栏分层图标 + 菜单：四层健康状态、orientation-lock 查看/切换、诊断报告（只读，无副作用） |
| V0.2 | 安全恢复：`reclaimAccelerometer`（翻转 `orientation-lock` 并保留原值）、次数/冷却限制、结果反馈 |
| V0.3 | `restartSensorProxy`（受限 Polkit 提权）+ 恢复后验证 + 诊断报告复制 |
| V0.4 | 路线 B：扩展自建 SensorProxy 认领 + 自管方向，Type Cover 插着也能自动旋转 |
| V1.0 | 完整平板旋转管理器（旋转策略、多显示器等） |

## 硬性约束

- C1：`HasAccelerometer=true` ≠ Mutter 已成功认领。
- C2：`PanelOrientationManaged=false` ≠ 传感器故障；必须同时呈现 Policy 层。
- C3：恢复操作必须保留用户原始 `orientation-lock`，失败路径也要回滚。
- C4：禁止无限自动重试 / 无限重启服务；每动作会话上限 3 次，冷却 60 s。
- C5：所有恢复操作返回结构化结果（success / partial / failure / skipped）+ 原因。
- C6：状态检测与 `orientation-lock` 操作不得需要 root。
- C7：代理重启走受限 Polkit / 专用 systemd 服务，禁止无限制 sudo。
- C8：不得把缺少 `SW_TABLET_MODE` 写成「第三方扩展绝对无法实现自动旋转」。

## 文档真相源

| 文档 | 角色 |
|---|---|
| `docs/00-baseline.md` | 环境快照与已验证事实的唯一出处 |
| `docs/01-requirements.md` | 需求、交互规格、验收标准 |
| `docs/02-architecture.md` | 分层、模块、探测、恢复、决策记录 |
| `docs/03-state-machine.md` | 健康状态机、恢复动作状态机、限制 |
| `docs/04-test-plan.md` | T 系列台架实验、F 系列功能验收、兼容性矩阵 |
| `docs/_archive/idea.md` | 历史讨论归档，不新增结论 |

## 当前状态

文档、项目骨架、memory-bank 就绪。**编码前必须完成 T 系列实验（T-0 最高优先级）**。
