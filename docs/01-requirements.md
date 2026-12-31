# 需求规格

> 项目代号：**Surface Rotation Manager**
> 定位：GNOME / Fedora 平板设备的**屏幕旋转状态监控、故障恢复与用户引导**工具。

---

## 1. 项目定位（一句话）

在 Linux 平板设备上，把"自动旋转为什么不管用"从**玄学**变成**可读的状态与一键可执行的恢复动作**。

## 2. 问题陈述

### 2.1 两个独立闸门

Mutter 托管面板方向的判定式（mutter 51.2，`meta-monitor-manager.c:1168`）：

```
panel_orientation_managed = touch_mode && has_accelerometer && builtin_monitor
```

| 闸门 | 判定来源 | 本机现状 | 用户态可修复性 |
|---|---|---|---|
| **A. touch-mode** | Mutter 对 seat 的判定 | 恒为 `false`（Type Cover 插着） | **否**（硬件层缺 tablet-mode 开关） |
| **B. 加速计认领** | Mutter 内部 `is_claimed` | 失败后**永不重试** | **是**（翻转 `orientation-lock`） |

### 2.2 A 闸门的根因（本机特有）

Surface Go 2 没有向 GNOME 提供可用的 `SW_TABLET_MODE`：

- `Intel HID switches` 只有 `SW_LID` 位（`B:SW=2`）
- 无 Surface Aggregator ACPI 设备（`MSHW0084`），`surface_aggregator`/`surface_hid` 模块未加载且无处可挂
- 无 MSFT 1006/1007/1008 HID 集合

⇒ Mutter 落入兜底分支 `touch_mode = !has_pointer`
⇒ Type Cover 插着（带 Touchpad + Mouse）→ `has_pointer=true` → `touch_mode=false`
⇒ **GNOME 原生自动旋转路径在插盖状态下不可用**

### 2.3 B 闸门的根因

Mutter 首次 `ClaimAccelerometer` 超时（25s = GDBus 默认）后，
`should_claim` 停在 `TRUE`、`is_claimed` 停在 `FALSE`，
`sync_accelerometer_claimed()` 因提前返回而**永不重发**。
代理侧首个认领者的回包被推迟到"首个采样到达"为止，而 ISH sensor hub
在 resume 后存在已知采样延迟（内核 `hid_field_extract() n(192) > 32!`）。

### 2.4 叠加的用户体验问题

GNOME 51 快速设置里的 "Auto Rotate" 开关可见性绑定
`can-lock-orientation` = `panel_orientation_managed`。
⇒ **插盖状态下该开关从 UI 中整个消失**，用户无从判断"是坏了还是被隐藏了"。

---

## 3. 目标用户与场景

**唯一目标用户**：本机所有者（Surface Go 2 + Fedora 45 + GNOME 51）。
设计假设：单人使用、愿意读懂一份诊断报告。

| 场景 | 期望 |
|---|---|
| S1 设备插盖正常使用，屏幕不转 | 顶栏能看出"被 tablet-mode 限制"，并给出可执行建议 |
| S2 冷启动 / 睡眠恢复后自动旋转失效 | 顶栏能看出"认领失败"，一键可恢复 |
| S3 想临时锁死方向 | 能查看并切换锁定状态，且**恢复操作不破坏原有锁定状态** |
| S4 需要排查 | 一键复制完整诊断报告（可直接贴给别人） |
| S5 拔盖后想自动旋转 | 能确认 A 闸门已解除、B 闸门是否正常 |

---

## 4. 功能范围

### 4.1 V0.x 范围（本期）

| # | 功能 | 实现手段 | 需 root | 版本 |
|---|---|---|---|---|
| F1 | 顶栏旋转状态指示 | GNOME Shell 扩展 panel indicator | 否 | V0.1 |
| F2 | 四层健康状态展示 | 组合探测（见 `02-architecture.md` §3） | 否 | V0.1 |
| F3 | 方向锁定状态查看 | GSettings `orientation-lock` | 否 | V0.1 |
| F4 | 方向锁定切换 | 同上 | 否 | V0.2 |
| F5 | 加速度计重新认领 | 翻转 `orientation-lock`（**保留原值**） | 否 | V0.2 |
| F6 | 重启传感器代理 | 受限 Polkit 规则 + systemd D-Bus `RestartUnit`（规则一次性安装需 root） | 否（规则安装除外） | V0.3 |
| F7 | 恢复后结果验证与反馈 | 恢复动作后重跑健康检查 | 否 | V0.2 |
| F8 | 诊断报告复制 | 采集四层状态 + 关键日志，输出到剪贴板 | 否 | V0.1 |
| F9 | 用户引导文案 | 针对 A/B 闸门分别给出可执行建议 | 否 | V0.1 |

### 4.2 明确不做（本期）

| 不做 | 理由 |
|---|---|
| 不重复实现 GNOME 自带的 Auto Rotate 开关 | GNOME 51 已有（`js/ui/status/autoRotate.js`），重复会造成双入口与状态不一致 |
| 不自动重启代理 / 不自动无限重试 | 禁止无限循环；恢复必须由用户显式触发 |
| 不做无限制 sudo 通道 | 提权仅限代理重启一项，且走受限 Polkit |
| 不改内核、不改 Mutter、不打补丁 | 超出工具定位 |
| 不做显示器配置文件（`monitors.xml`）的永久性改写 | 避免留下难懂的持久状态 |

### 4.3 后续版本范围（不在本期，但需预留接口）

| 版本 | 目标 |
|---|---|
| V0.4 | 路线 B：扩展自建 SensorProxy 认领 + 自管方向，**Type Cover 插着也能自动旋转**（需求见 §4.4） |
| V1.0 | 完整平板旋转管理器：旋转策略（角度阈值、方向过滤）、多显示器、跨设备同步 |

### 4.4 V0.4 路线 B（本期）

| # | 需求 |
|---|---|
| B1 | 激活条件（全部满足）：会话为 `user`、非锁屏、健康态非 `S_BROKEN_HARDWARE` / `S_BROKEN_SENSOR`、`PanelOrientationManaged=false`、`orientation-lock=false`、`touch-mode=false`（A 闸门态） |
| B2 | 激活时以独立 sender 向 `net.hadess.SensorProxy` 认领加速度计，读取 `AccelerometerOrientation`，按 `normal→0`、`left-up→1`、`bottom-up→2`、`right-up→3` 映射调用 Mutter `ApplyMonitorsConfig(method=1 temporary)` |
| B3 | 方向变化跟随旋转；与当前 transform 相同不重复 apply；激活时 transform 已等于目标值也不发 apply |
| B4 | 停用（条件不再满足、锁屏、`disable()`）：先还原激活前的 baseline transform，再 `ReleaseAccelerometer`；还原失败只记录不抛出 |
| B5 | 失败（认领 / 读状态 / apply）不立即重试；同会话连续失败 3 次后本会话停用路线 B 并记录原因 |
| B6 | 仅单逻辑显示器生效；多逻辑显示器（外接屏）不启用，诊断/菜单显示「多显示器未启用」 |
| B7 | 不新增开关：菜单里的「自动旋转」开关写 `orientation-lock`，锁定即同时停用路线 B（用户意图最终裁决） |
| B8 | 不改六态健康模型（状态只由四层探测推导）；不改写 `monitors.xml`；不持久化 transform；不引入轮询定时器 |
| B9 | 菜单「诊断详情」新增「路线 B」行（`原生` / `接管中` / `未启用（原因）`）；路线 B 在 A 闸门态接管时，状态结论与图标改为接管语义，不再引导用户拔 Type Cover；诊断报告增加「路线 B:」段 |

---

## 5. 硬性技术约束

来自 idea.md §三，逐条落到设计：

| # | 约束 | 落地方式 |
|---|---|---|
| C1 | 不得把 `HasAccelerometer=true` 等同于"Mutter 已成功认领" | 四层模型把 Hardware / Sensor / Mutter / Policy 分开呈现（`01-architecture.md` §3） |
| C2 | 不得把 `PanelOrientationManaged=false` 直接判为传感器故障 | 同上；且 `PanelOrientationManaged=false` 时**必须**同时呈现 Policy 层状态 |
| C3 | 恢复操作必须保留用户原始 `orientation-lock` | 读-翻转-恢复三段式，失败路径也要回滚（`02-state-machine.md` §4） |
| C4 | 禁止无限自动重试 / 无限重启服务 | 单次恢复动作有明确次数上限与冷却窗口（`02-state-machine.md` §5） |
| C5 | 所有恢复操作必须有明确执行结果 | 每个动作返回结构化结果（成功/失败/部分成功 + 原因），UI 必须反馈 |
| C6 | 状态检测与 `orientation-lock` 操作不得需要 root | 全部走用户态 API |

补充约束（来自 idea.md §五）：

| # | 约束 |
|---|---|
| C7 | 代理重启必须用受限 Polkit 动作或专用 systemd 服务，禁止无限制 sudo |
| C8 | 不得把"缺少 SW_TABLET_MODE"写成"第三方扩展绝对无法实现自动旋转"——V0.4 正是要证伪这一点 |

---

## 6. 交互规格

### 6.1 面板指示器

- 位置：默认右上角（`Main.panel.addToStatusArea`，`box='right'`），可由设置 `panel-position` 切换为左上角（`box='left'`），切换立即生效
- 形态：单图标 + 下拉菜单（不常驻文字，避免顶栏噪声）
- 图标语义：**分层，不做单一红绿灯**

| 图标（Adwaita symbolic） | 含义 | 覆盖状态 |
|---|---|---|
| `object-select-symbolic` | 全链路健康 | `S_OK` |
| `rotation-locked-symbolic` | A 闸门限制：tablet-mode 未开 / 被策略锁定（**非故障**） | `S_LIMITED_BY_POLICY` |
| `dialog-warning-symbolic` | B 闸门异常：Mutter 认领失败（可恢复） | `S_DEGRADED_CLAIM` |
| `dialog-error-symbolic` | 传感器存在但无方向数据输出 | `S_BROKEN_SENSOR` |
| `computer-fail-symbolic` | 未检测到加速度计 | `S_BROKEN_HARDWARE` |
| `preferences-system-symbolic` | 状态未知（探测失败/不完整） | `S_DEGRADED_UNKNOWN` |

六个图标名称均已在 Fedora 45 本机 Adwaita symbolic 主题中验证存在（`docs/00-baseline.md` §5.5），不随扩展打包资产。
图标严格按整体状态一一对应；`S_LIMITED_BY_POLICY` 不得使用故障类图标。

### 6.2 菜单结构

菜单分两层：一级只放**状态结论 + 一句动作引导 + 操作**；四层指标与方向锁定收进「诊断详情」子菜单。
V0.1 起有状态行与诊断；方向锁定切换与恢复动作自 V0.2 出现；V0.3 加入代理重启；V0.3 验收后重排为下列层级。

```
屏幕旋转                        [图标]
─────────────────────────────
[状态图标] 策略限制              ← 一级：整体状态结论（图标同顶栏状态图标）
拔掉 Type Cover 即可恢复自动旋转。 ← 有动作时显示一句引导；健康态隐藏
─────────────────────────────
自动旋转          [开关]        ← V0.2，开 = orientation-lock=false（直接用户设置）
重新认领加速度计               ← V0.2，动作；消耗后显示本会话剩余次数
重启传感器代理                 ← V0.3，动作；消耗后显示本会话剩余次数
─────────────────────────────
诊断详情 ▸                     ← 子菜单：每层「状态图标 + 层名：短值」
  加速度计：正常
  方向数据：更新中（normal）
  Mutter 管理：未接管
  策略：touch-mode 限制
  方向锁定：关
─────────────────────────────
复制诊断报告                   ← V0.1
结果行（动作/复制结果）        ← V0.2 动作前隐藏；状态 + 前后态/原因/建议（多行）
```

方向锁定切换与「重新认领」（同一 GSettings key 的不同操作）合并为开关 + 恢复动作两项，
不再重复提供「锁定当前方向」独立按钮；「重启传感器代理」置于「重新认领」之后。

**图标规则**：图标只表达状态类型（正常 `object-select-symbolic` / 受限 `rotation-locked-symbolic` /
警示 `dialog-warning-symbolic` / 错误 `dialog-error-symbolic` / 无硬件 `computer-fail-symbolic` /
未知 `preferences-system-symbolic`），层名与取值始终用文字；不得用图标替代层名，`S_LIMITED_BY_POLICY`
及其相关层（touch-mode 限制）不得使用故障类图标。诊断详情层行不可交互。

**引导文案**：一级**只保留一句动作**，随状态变化，健康态隐藏；不写长解释，也不做 hover 提示：

- A 闸门限制：`拔掉 Type Cover 即可恢复自动旋转。`（重新认领/重启代理在 A 闸门无效，由动作结果行告知）
- B 闸门异常：`点「重新认领加速度计」恢复。`（锁定态追加“并保留方向锁定”）
- 传感器无输出：`点「重启传感器代理」重试。`

结果行格式：`动作：状态（前态 → 后态）`，下一行原因，再下一行 `建议：…`；状态与层值使用中文短标签（`正常 / 策略限制 / 认领失败 / 传感器无输出 / 无加速度计 / 状态未知`），技术细节（`S_*` 代码、日志、版本）留在诊断报告。

### 6.3 反馈

- 恢复动作完成后：菜单内显示结果行（成功 / 失败 + 原因），不弹通知（避免打扰）
- 失败时：结果行 + 可执行的下一步建议
- 状态变化时：图标即时更新（事件驱动，见架构 §4）

---

## 7. 非功能需求

| # | 需求 | 指标 |
|---|---|---|
| N1 | 状态探测不产生可感知卡顿 | 全部探测在 UI 线程外完成，单次 < 200ms |
| N2 | 探测不干扰 Mutter | 不得频繁 Claim/Release 代理（会与 Mutter 抢） |
| N3 | 扩展禁用后不留残留 | 释放所有 GDBus proxy、定时器、代理认领 |
| N4 | 顶栏常驻开销 | 空闲时不轮询；靠信号 + 低频兜底轮询 |
| N5 | 日志可追溯 | 每次状态变化与恢复动作记入扩展日志 |
| N6 | 兼容 GNOME 51 | ESM API；`shell-version: ["51"]` |
| N7 | 诊断报告自包含 | 单次复制即包含复现所需全部信息 |

---

## 8. 验收标准（本期）

| # | 验收项 | 判定方法 |
|---|---|---|
| A1 | 顶栏图标正确反映四层状态 | 构造 4 种状态逐一比对（见 `03-test-plan.md` T-1） |
| A2 | 菜单显示的每一项都与实际系统状态一致 | 与命令行直查结果逐项比对 |
| A3 | "重新认领加速度计"能恢复 B 闸门 | 在已复现故障的会话中执行后，`Failed to claim` 计数归零且方向数据恢复更新 |
| A4 | 恢复操作不改变用户原有锁定状态 | 预置 `orientation-lock=true`，执行恢复后仍为 `true` |
| A5 | 代理重启走 Polkit 授权 | 无 polkit agent 时明确报错；不静默失败 |
| A6 | 无无限重试 | 连续触发恢复动作，日志显示次数受限 |
| A7 | 诊断报告可用 | 粘贴后可直接复现全部四层状态与关键错误 |
| A8 | 扩展可安全禁用 | 禁用后无残留 proxy 认领、无异常日志 |

---

## 9. 与既有工作的关系

| 既有资产 | 关系 |
|---|---|
| `osk-gate-observer@local`（本机自建，136 行） | **本项目的基础**。已具备 GNOME 51 ESM 扩展骨架、seat 设备枚举、touch-mode 监听、日志写入。改造为新扩展而非从零起 |
| `touchup@mityax`（上游扩展） | 已含"自动旋转关闭时的浮动旋转按钮"，**存在功能邻接**。本项目定位不同（状态监控 + 恢复 + 引导），但需在 UI 上避免与它的旋转按钮语义冲突 |
| `~/dev/fcitx5-tablet-osk-plan/` | 已有 `SURFACE-GO-2-PLAN.md`，记录 Type Cover 与 tablet-mode 的既有调研结论。本项目不重复该调研，直接引用其结论 |
| `gnome-shell-extension-screen-autorotate`（上游） | **路线 B 的参考实现**，非依赖。研究其 `rotator.js` 的 `ApplyMonitorsConfig(temporary)` 用法 |
| Argos | **本期不引入**。理由：需要额外安装且 GNOME 51 兼容性存疑（Fedora RPM 的 `shell-version` 仅到 49），而本机已有扩展开发基础 |

---

## 10. 开放问题（需在 V0.2 前决策）

| # | 问题 | 选项 | 建议 |
|---|---|---|---|
| Q1 | 扩展新建还是改造 `osk-gate-observer@local`？ | (a) 新建 `surface-rotation-manager@local`，observer 保留为调研工具；(b) 直接改造 observer | **(a)**。observer 的日志路径写死到 scratch 目录、职责单一；新项目应独立成扩展，observer 降级为可选诊断工具 |
| Q2 | "重新认领"是否用 GSettings 翻转，还是直接向 Mutter 发 D-Bus？ | (a) 翻 `orientation-lock`（走 Mutter 官方 inhibit/unhibit 路径）；(b) 自行调 Mutter 私有接口 | **(a)**。公开、稳定、且已实测有效 |
| Q3 | 代理重启的提权通道 | (a) 限定 polkit 规则 + systemd D-Bus `RestartUnit`；(b) `pkexec` 固定命令 | **(a)** `/etc/polkit-1/rules.d/50-surface-rotation-manager.rules` 只允许本地活动会话用户对 `iio-sensor-proxy.service` 执行 `restart`；不使用 `pkexec`，无密码弹窗，不新增 systemd unit |
| Q4 | 状态探测的"方向数据是否在更新"如何判定？ | (a) 连续两次 `AccelerometerOrientation` 取值对比；(b) 观察 `in_accel_*_raw` 变化 | **(a)**，直接对应用户可感知的"传感器活着吗"；(b) 作为诊断报告的补充 |
| Q5 | 代理重启后是否需要重新 Claim？ | — | 已答（T-2）：Mutter 会自动重新 Claim；重启代理有效 |
