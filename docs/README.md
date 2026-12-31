# 文档索引

**Surface Rotation Manager**
GNOME / Fedora 平板设备的屏幕旋转状态监控、故障恢复与用户引导工具。

---

## 文档

| 文档 | 内容 | 读者 |
|---|---|---|
| [00-baseline.md](00-baseline.md) | 环境快照、已验证事实（含源码级证据与取证方式）、待验证假设 | 所有人；事实的唯一出处 |
| [01-requirements.md](01-requirements.md) | 项目定位、问题陈述、目标场景、功能范围、硬性约束、交互规格、验收标准 | 产品 / 设计 / 开发 |
| [02-architecture.md](02-architecture.md) | 分层架构、模块划分、四层健康模型、探测策略、恢复动作设计、技术决策记录 | 开发 |
| [03-state-machine.md](03-state-machine.md) | 健康状态机、恢复动作状态机、原值保留、次数限制、睡眠处理 | 开发 / 测试 |
| [04-test-plan.md](04-test-plan.md) | 台架对照实验（T 系列）、功能验收（F 系列）、兼容性矩阵、风险对应 | 测试 / 开发 |
| [05-known-issues.md](05-known-issues.md) | 已知设备/系统问题（KI 系列），含证据与规避 | 开发 / 测试 |

---

## 一页速览

### 问题

Mutter 托管面板方向需要三个条件同时成立（mutter 51.2）：

```
panel_orientation_managed = touch_mode && has_accelerometer && builtin_monitor
```

本机有两个**独立**的闸门：

| 闸门 | 现象 | 根因 | 可修复性 |
|---|---|---|---|
| **A. touch-mode** | 恒为 false | 本机无 `SW_TABLET_MODE` 开关（`Intel HID switches` 只有 `SW_LID`；无 Surface Aggregator），Mutter 落入 `touch_mode = !has_pointer` 兜底 → Type Cover 插着即 false | 用户态**不可**修复（路线 B 可绕过） |
| **B. 加速计认领** | 失败后永不重试 | Mutter 首次 Claim 超时（25 s）后 `should_claim` 停在 TRUE、`is_claimed` 停在 FALSE，`sync_accelerometer_claimed()` 提前返回 | **可**修复（翻转 `orientation-lock`） |

叠加效应：GNOME 51 自带的 "Auto Rotate" 快速开关可见性绑定
`can-lock-orientation` = `panel_orientation_managed`
⇒ **插盖时该开关从 UI 整个消失**，用户无从判断是坏了还是被隐藏。

### 工具的定位

不是"又一个 Auto Rotate 开关"（GNOME 51 已有），
而是**把"自动旋转为什么不管用"从玄学变成可读状态 + 一键可执行的恢复**。

### 范围

**V0.x**：状态监控（四层健康模型）+ 安全恢复（保留原锁定状态）+ 用户引导 + 诊断报告。
**V0.4**：路线 B —— 自建 SensorProxy 认领 + 自管方向，**Type Cover 插着也能自动旋转**。

### 关键约束（摘自 idea.md）

1. 不得把 `HasAccelerometer=true` 当作"Mutter 已认领"
2. 不得把 `PanelOrientationManaged=false` 当作传感器故障
3. 恢复操作必须保留用户原有 `orientation-lock`
4. 禁止无限自动重试 / 无限重启服务
5. 所有恢复操作必须有明确执行结果
6. 状态检测与 `orientation-lock` 操作不得需要 root
7. 代理重启走受限 Polkit，禁止无限制 sudo
8. 不得把"缺 SW_TABLET_MODE"写成"第三方扩展绝对无法实现自动旋转"

---

## 开发前置动作

在写代码之前，必须完成（见 [04-test-plan.md](04-test-plan.md) §1）：

| # | 实验 | 决定什么 |
|---|---|---|
| **T-0**（✅ 已完成，见 00-baseline §9） | A 闸门对照实验（拔/插 Type Cover × 静止/倾斜/睡眠） | 拔盖后原生自动旋转是否真的恢复 → 决定 V0.x 的产品结论与文案 |
| **T-2**（✅ 已完成，见 00-baseline §11） | 代理重启后能否恢复认领 | "重启代理"这个动作是否该保留 |
| **T-1**（✅ 已完成，见 00-baseline §10） | 认领超时根因 | B 闸门的定性结论（写回 baseline §7） |

**T-0 是最高优先级**：它决定整个 V0.x 范围的定位是否成立。

---

## 当前状态

```
需求确认        ✅ 已完成（01-requirements.md）
基线            ✅ 已完成（00-baseline.md，含源码级证据）
架构设计        ✅ 已完成（02-architecture.md）
状态机          ✅ 已完成（03-state-machine.md）
测试计划        ✅ 已完成（04-test-plan.md）
台架实验        ✅ T-0 / T-1 / T-2 / T-4 / T-5 / T-6 已完成（00-baseline.md §9–§12、§14–§15）；V0.4 前置条件具备
编码            ✅ V0.1/V0.2/V0.3 验收通过；顶栏图标位置设置已实现并通过用户会话实测（F-3.6，2026-12-28）；KI-1 触摸板退化旁路提示与 HID-BPF 修正（2026-12-31，00-baseline §17）
```

---

## 关键源码锚点

出问题时直接查这里：

| 主题 | 位置 |
|---|---|
| 面板方向托管判定式 | mutter `src/backends/meta/monitor/meta-monitor-manager.c:1168` |
| touch-mode 判定式 | mutter `src/backends/meta/meta-seat-impl.c:1963-1977` |
| 加速计认领状态机 | mutter `src/backends/meta/meta-orientation-manager.c:291-320`（sync）、`:521-537`（inhibit/uninhibit） |
| 代理首个认领者回包延迟 | iio-sensor-proxy `iio-src.c:514-536` |
| 代理 Release 逻辑 | iio-sensor-proxy `iio-src.c:397-420` |
| GNOME Auto Rotate 开关 | gnome-shell `js/ui/status/autoRotate.js` |
| GNOME 锁定方向动作可见性 | gnome-shell `js/misc/systemActions.js`（`_updateOrientationLock`） |
| 路线 B 参考实现 | `apebl/gnome-shell-extension-screen-autorotate`（`extension.js` + `rotator.js`） |
