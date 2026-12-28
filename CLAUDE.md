# CLAUDE.md — Surface Rotation Manager 铁律

本文件约束在本仓库工作的一切编码代理。冲突时，以 `docs/00-baseline.md` 的已验证事实与本文件为准。

## 1. 项目定位与范围

- 产品：GNOME Shell 扩展 `surface-rotation-manager@local`，目标环境 Fedora 45 / GNOME Shell 51.2 / Wayland / Surface Go 2。
- 定位：屏幕旋转的**状态监控 + 故障恢复 + 用户引导**。不是「又一个 Auto Rotate 开关」。
- 版本：V0.1 状态监控（只读）→ V0.2 安全恢复 → V0.3 代理重启 → V0.4 路线 B（自建 SensorProxy 认领 + 自管方向）。
- 明确不做：重复实现 GNOME 自带 Auto Rotate 开关；方向切换按钮；自动恢复/自动重试；无限制 sudo；改内核/Mutter/打补丁；改写 `monitors.xml`；本期引入 Argos。
- **当前阶段：T 系列台架实验**。T-0/T-2 结论落盘前，不得进入 V0.1 功能实现，不得定稿引导文案。
- 独立扩展，不改造 `osk-gate-observer@local`（保留为调研工具）。

## 2. 事实与证据

- `docs/00-baseline.md` 是已验证事实的唯一出处。未标注「已验证」的均为待验证假设（H1–H5），不得当结论引用。
- `docs/_archive/idea.md` 仅归档，不产生新结论。
- 任何结论必须带证据：命令输出、日志原文、源码文件:行号、实测时间。
- 禁止编造或推测实验结果；未完成、失败、异常都要如实记录。
- 新事实先写入 `docs/00-baseline.md`（含取证方式），再改代码或文案。

## 3. 技术栈与 GNOME 51 API 纪律

- 纯 GJS ESM：`import ... from 'gi://...'`、`resource:///org/gnome/shell/...`。不引入打包器、npm 运行时依赖或框架。
- 仅面向 GNOME Shell 51（`metadata.json` 的 `shell-version: ["51"]`）与 Wayland；不兼容旧版 API。
- 只使用已验证 API（baseline §5）：`global.backend.get_monitor_manager()` / `get_orientation_manager()`、Mutter DisplayConfig `GetCurrentState` / `ApplyMonitorsConfig`、`seat.get_touch_mode()` / `notify::touch-mode`、system bus `net.hadess.SensorProxy`。
- GNOME 51 坑（已验证）：
  - 无 `seat.has_touchscreen()`、无 `device.get_name()`（用 `device.name`）。
  - 无 `Gio.File.append()` / `GLib.FileCreateFlags.APPEND`；追加日志用 `Gio.File.replace_contents` 读-改-写。
  - GJS 缓存 ES 模块：改扩展代码后需注销重登；`ReloadExtension` 已废弃（返回 NotSupported）。
  - D-Bus 调用不得同步阻塞主循环；探测全部异步。
- 生产代码禁止写死 `/home/...` 或 scratch 路径。

## 4. 架构边界（docs/02-architecture.md）

| 模块 | 允许做什么 | 禁止做什么 |
|---|---|---|
| `indicator.js` | 渲染图标与菜单、把用户动作路由到 recovery；按传入位置挂到顶栏 | 探测逻辑、直接碰 D-Bus、直接读 GSettings |
| `prefs.js` | 设置界面（顶栏图标位置），读写本扩展 GSettings | 探测逻辑、提权、系统状态写操作 |
| `schemas/` | 本扩展 GSettings schema（`panel-position`） | 提交编译产物 `gschemas.compiled` |
| `healthModel.js` | 四层状态定义、归并、建议（纯函数） | 副作用、I/O、读系统状态 |
| `probes/*` | 只读探测各自一层 | 写状态；调用 `ClaimAccelerometer` / `ReleaseAccelerometer`（V0.4 明确实现除外） |
| `recovery.js` | 所有写操作的唯一入口；原值保留、失败回滚、结果结构 | 无限重试、自动触发、落盘计数 |
| `privileged.js` | 唯一提权出口，仅暴露 `restartSensorProxy()` | 用户输入拼接命令、暴露 sudo、缓存凭据 |
| `diagnostics.js` | 四层状态 + 版本 + 关键日志 → 纯文本 | 写系统状态、依赖外部格式化依赖 |

- 新增模块必须归入上述分层，并同步 `docs/02-architecture.md` §2 与 `memory-bank/systemPatterns.md`。
- 探测策略：事件驱动 + 60 s 低频兜底；菜单打开立即刷新；动作后立即刷新；禁止高频轮询。
- 扩展 `disable()` 必须释放全部 proxy、信号、定时器、认领与引用；`session-modes: ["user"]`。

## 5. 健康模型与恢复铁律

- C1：`HasAccelerometer=true` ≠ Mutter 已认领。
- C2：`PanelOrientationManaged=false` ≠ 传感器故障；必须同时呈现 Policy 层。
- C3：恢复操作必须保留用户原始 `orientation-lock`；失败路径同样回滚。
- C4：禁止无限自动重试 / 无限重启；每动作每会话上限 3 次，同动作冷却 60 s，全局冷却 10 s；计数仅在内存。
- C5：每个动作返回固定结构 `{action, status, detail, before, after, nextSuggestion}`；`status ∈ success | partial | failure | skipped`；健康态执行返回 `skipped`。
- C6：状态检测与 `orientation-lock` 操作不得需要 root。
- C7：代理重启仅走受限 Polkit / 专用 systemd；命令与参数写死在 `privileged.js`。
- C8：不得把「缺少 `SW_TABLET_MODE`」表述为「第三方扩展绝对无法实现自动旋转」。
- 状态只能由四层快照推导（`docs/03-state-machine.md` §1 的取值与归并），不得由动作结果直接设定；动作后必须重跑探测。
- `S_LIMITED_BY_POLICY` 不是故障态，不得使用故障图标或故障文案。
- `reclaimAccelerometer` 流程固定：读 `OLD` → 写 `!OLD` → 等 ≥300 ms → 写回 `OLD` → 等 ≥300 ms → 验证；`finally` 保证回到 `OLD`，还原失败必须报 `failure` 并说明状态已被改变。
- 探测失败不覆盖上次有效快照，归入 `S_DEGRADED_UNKNOWN`。
- 睡眠唤醒（`prepare-for-sleep` false）后只做一次完整探测，不自动恢复。
- 同一故障状态不重复提示。

## 6. UI 铁律

- 顶栏：单图标 + 下拉菜单，`Main.panel.addToStatusArea(..., box)` 默认 `box='right'`，可由设置 `panel-position` 在 `left` / `right` 间切换；图标语义按 `docs/01-requirements.md` §6.1 分层，不做单一红绿灯。
- 菜单每次打开立即强制刷新一次；动作结果显示在菜单结果行，不弹通知。
- 文案必须区分两类状态：
  - A 闸门限制：说明无 `SW_TABLET_MODE`、原生路径需拔 Type Cover；注明重新认领无效。
  - B 闸门故障：说明 Mutter 认领失败已卡死，重新认领可恢复。
- 不得把「Type Cover 必须拔掉」写成永久限制（V0.4 路线 B 要绕过它）。
- 不提供方向切换按钮，避免与 `touchup@mityax` 的浮动旋转按钮语义冲突。

## 7. 测试与验证

- 顺序：T-0 → T-1 / T-2 / T-6 → V0.1 → V0.2 → V0.3 → V0.4；T-0 决定 V0.x 定位与文案。
- 改动后必须运行 `./scripts/check.sh`；shell 脚本改动运行 `bash -n`；保持 `scripts/collect-state.sh` 可用。
- 验收对照 `docs/04-test-plan.md`（T/F 系列）与 `docs/03-state-machine.md` §8（SM-1..SM-12）；无实测证据不得声称通过。
- 实验结果落盘到 `experiments/<实验号>/`（原始数据 + 结论）；结论同步 `docs/00-baseline.md` §7、`docs/README.md` 状态与 `memory-bank/progress.md`。
- 发现与假设不符：先记录，再修订方案；禁止为了自洽修改测试或忽略反例。
- 复验要求：任何外派或脚本产出视为自述，必须独立重跑核对。

## 8. 工程纪律

- 单一职责、小步变更；不留半成品（骨架阶段显式 `not implemented` 除外）。
- 不修改 `~/.local/share/gnome-shell/extensions/` 下的其他扩展（含 `osk-gate-observer@local`、`touchup@mityax`）。
- 未经用户明确授权，不安装/启用扩展、不重启 `iio-sensor-proxy`、不修改系统配置。
- 不提交凭据、密钥、个人路径；不写入无关生成物。
- 契约变更同步：`docs/`、`README.md`、`memory-bank/{systemPatterns,techContext,activeContext,progress}.md`。
- 注释只写 Why（防真实失败的约束），不复述代码功能；交付物不写过程对白与修订痕迹。

## 9. 跑偏自检（出现任一即停手重读本文件）

- 又把 `PanelOrientationManaged=false` 当成传感器故障或健康灯。
- 为「修好旋转」自动重启代理、循环重试或加隐藏兜底。
- 探测时 Claim 传感器；在 indicator 里直接调 D-Bus。
- 引入 Argos / 新依赖 / 新框架 / 修改内核或 Mutter。
- 改写 `monitors.xml` 或引入其他持久状态。
- 写死绝对路径或将日志写到临时目录。
- 把假设写成基线事实，或未做实验就写结论性文案。
- 改动范围外的文件或用户其他扩展。
