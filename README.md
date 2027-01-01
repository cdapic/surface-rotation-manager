# Surface Rotation Manager

GNOME Shell 扩展，用于诊断和恢复 Surface 平板在 Linux 下的屏幕自动旋转故障。

目标环境：Surface Go 2 / Fedora 45 / GNOME Shell 51.2 / Wayland。

它把「自动旋转为什么不管用」拆解成可读的四层状态，并提供用户显式触发、可验证、保留原始设置的安全恢复动作。它不是又一个 Auto Rotate 开关，也不会在后台自动改系统状态。

## 解决什么问题

Surface Go 2 在 GNOME 下自动旋转失效有两个独立原因：

| 闸门 | 现象 | 根因 |
|---|---|---|
| A. touch-mode 策略限制 | 插着 Type Cover 时自动旋转不可用 | Surface Go 2 没有 `SW_TABLET_MODE` 开关，插盖时 Mutter 判定 `touch_mode=false` |
| B. 加速度计认领失败 | 拔盖后仍无法旋转，且重启也不一定恢复 | Mutter 首次 Claim 超时（约 25 s）后状态机不再重试 |

GNOME 自带界面的问题在于两者表现相同：快速设置里的 Auto Rotate 开关会直接消失，用户无法判断是传感器坏了、被策略限制，还是 Mutter 卡住了。

本扩展把硬件、传感器数据、Mutter 托管状态、Policy 四层分别展示，并针对「可恢复的认领失败」提供显式恢复动作。

## 功能

- **四层健康模型**：Hardware / Sensor / Mutter / Policy 独立归并，不把策略限制误报成故障。
- **顶栏状态图标**：用不同图标区分正常、策略限制、认领失败、传感器异常、硬件缺失、状态未知。
- **下拉菜单**：状态图标 + 状态结论 + 一句动作引导，四层指标与方向锁定收在「诊断详情」子菜单，另有最近一次动作结果。
- **自动旋转开关**：切换 `orientation-lock`，即 GNOME 的自动旋转锁定设置。
- **路线 B（V0.4）**：插着 Type Cover（A 闸门限制）时，扩展自行认领加速度计并按方向用临时配置旋转内建屏——「自动旋转」开关保持开启即可，不需要额外开关；锁屏、拔盖交给 Mutter、或多显示器时不启用。
- **重新认领加速度计**：短暂翻转并还原 `orientation-lock`，触发 Mutter 重新 Claim 加速度计；保留用户原始锁定状态，失败自动回滚。
- **重启传感器代理**：经受限 Polkit 规则调用 systemd `RestartUnit` 重启 `iio-sensor-proxy.service`，用于认领失败卡死或传感器无数据；不用 `pkexec`、不弹密码，有界等待重连并验证结果。
- **诊断报告**：一键复制纯文本报告，包含版本、journal 认领失败记录、四层状态、SensorProxy 属性、IIO buffer 和指针设备。
- **事件驱动刷新**：传感器/代理/策略变化、菜单打开、睡眠唤醒后立即刷新；另有 60 s 低频兜底探测。
- **安全限制**：恢复动作仅用户触发；每会话每动作最多 3 次、同动作冷却 60 s、全局冷却 10 s，计数仅在内存中维护。

## 健康状态

| 状态 | 含义 | 顶栏图标 |
|---|---|---|
| `S_OK` | 自动旋转正常 | `object-select-symbolic` |
| `S_LIMITED_BY_POLICY` | 受 touch-mode 策略限制，不是故障 | `rotation-locked-symbolic` |
| `S_DEGRADED_CLAIM` | Mutter 加速度计认领失败，通常可重新认领 | `dialog-warning-symbolic` |
| `S_BROKEN_SENSOR` | 存在加速度计但无方向数据输出 | `dialog-error-symbolic` |
| `S_BROKEN_HARDWARE` | 未检测到加速度计 | `computer-fail-symbolic` |
| `S_DEGRADED_UNKNOWN` | 探测不完整或失败 | `preferences-system-symbolic` |

归并规则和动作状态机见 [docs/02-architecture.md](docs/02-architecture.md) 与 [docs/03-state-machine.md](docs/03-state-machine.md)。

## 环境要求

- GNOME Shell 51，Wayland 会话
- GJS ESM（无需 npm、打包器或额外运行时依赖）
- glib2 的 `glib-compile-schemas`（用于编译本扩展设置 schema；未编译时设置不可用，扩展按默认右侧运行并记录错误）
- `iio-sensor-proxy` 系统服务
- GSettings schema `org.gnome.settings-daemon.peripherals.touchscreen`
- 扩展以 `session-modes: ["user"]` 运行，锁屏时由 GNOME 正常禁用

当前只在 Surface Go 2 / Fedora 45 / GNOME Shell 51.2 上开发与验证。其他带加速度计和 `touch-mode` 的设备可能可用，但 API 与状态阈值按 GNOME 51 验证结果设定。

## 安装

```bash
git clone https://github.com/cdapic/surface-rotation-manager.git
mkdir -p ~/.local/share/gnome-shell/extensions
rm -rf ~/.local/share/gnome-shell/extensions/surface-rotation-manager@local
mkdir -p ~/.local/share/gnome-shell/extensions/surface-rotation-manager@local
cp -a surface-rotation-manager/. ~/.local/share/gnome-shell/extensions/surface-rotation-manager@local/
glib-compile-schemas ~/.local/share/gnome-shell/extensions/surface-rotation-manager@local/schemas
gnome-extensions enable surface-rotation-manager@local
```

然后注销并重新登录。GNOME Shell 51 不支持热重载扩展（`ReloadExtension` 已不可用），直接重登或重启会话即可加载。

「重启传感器代理」需要一次性安装受限 Polkit 规则（仅允许本地活动会话用户对 `iio-sensor-proxy.service` 执行 `restart`）：

```bash
sudo ./scripts/install-privileged.sh            # 安装
./scripts/install-privileged.sh --check         # 检查
sudo ./scripts/install-privileged.sh --uninstall  # 移除
```

未安装规则时该动作会明确失败并给出安装提示，不会静默或弹密码框。

## 使用

点击顶栏图标打开菜单。

顶栏图标默认在右侧，可在设置中切换为左侧或右侧，切换立即生效（无需重登）：打开扩展应用的设置（或执行 `gnome-extensions prefs surface-rotation-manager@local`），在「顶栏 → 图标位置」选择。

菜单内容：

- 菜单分两层：顶部一行「状态图标 + 整体状态」与一句动作引导（健康态隐藏），其下是自动旋转开关、重新认领、重启代理；四层指标与方向锁定收进「诊断详情」子菜单，每行「状态图标 + 层名：值」。
- **自动旋转**开关对应 GNOME 的 `orientation-lock`。关闭自动旋转即开启方向锁定；该操作是用户直接设置，不受恢复次数限制。
- **重新认领加速度计**用于 `S_DEGRADED_CLAIM` 状态：尝试让 Mutter 重新认领加速度计。结果为 `success`、`partial`、`failure` 或 `skipped`，原因和建议显示在结果行。
- **重启传感器代理**用于 `S_DEGRADED_CLAIM`、`S_BROKEN_SENSOR`、`S_DEGRADED_UNKNOWN`：请求 systemd 重启代理，等待代理重新出现后重新探测（最长约 5 s 轮询）；健康、A 闸门限制、无硬件时直接 `skipped`。
- **复制诊断报告**把当前状态、日志摘要和设备信息复制到剪贴板。
- 菜单里的触摸板提示只在 Type Cover 触摸板退化时出现：「触摸板：多点触控退化（仅单指）」提示行 + 「复制触摸板修复命令」项，复制一条终端命令（移除 HID-BPF 附加并重绑 `hid-multitouch`）用于恢复双指/三指手势；该项不做任何提权或自动执行。
- 动作结果行用中文状态标签展示前后态，原因与建议各占一行；技术细节留在诊断报告。

恢复动作的次数与冷却：

- 同一动作会话上限 3 次，超限返回 `skipped`；
- 同一动作 60 s 冷却，全局 10 s 冷却；
- 计数只保存在内存，重新登录或重载扩展后清零；
- 动作执行前读取原始 `orientation-lock`，成功或失败都以原始值为回滚目标。

## 安全边界

- 探测只读：不 Claim / Release 传感器，不发送模拟输入。唯一例外是路线 B 控制器：只在 A 闸门态激活期间认领，停用/锁屏/卸载时先还原屏幕朝向再释放。
- 不自动恢复、不自动重试、不循环重启服务。
- 不修改 `monitors.xml`，不写持久状态。
- 不修改内核、Mutter 或系统配置。
- 状态检测、方向锁定切换、重新认领都不需要 root。
- 代理重启走受限 Polkit 规则 + systemd D-Bus `RestartUnit`：唯一额外系统改动是 `/etc/polkit-1/rules.d/50-surface-rotation-manager.rules`（只授权 `iio-sensor-proxy.service` 的 `restart`），不使用 `pkexec`，不缓存凭据。

## 已知限制

- 插着 Type Cover 时原生自动旋转受 A 闸门限制（`S_LIMITED_BY_POLICY`）；V0.4 路线 B 会在满足条件时接管旋转（`touch-mode=false`、Mutter 未托管、未锁定、会话未锁屏）。路线 B 目前只在单逻辑显示器下启用：接外接屏时不会旋转，菜单与诊断报告显示「多显示器未启用」。
- 竖屏（左右侧朝上）时 Type Cover **固件自身停用键盘/触摸板**（背光熄灭），横屏即恢复——这是 Surface 固件姿态规则，非本扩展或 Linux 问题；竖屏如需输入请用外接键盘。见 `docs/05-known-issues.md` KI-3。
- 竖屏转回横屏偶发不跟随（约 1/3，疑似固件 tablet-mode 开关抖动引起路线 B 短暂让位，见 KI-3），后续按需加去抖/观察。
- 认领失败恢复只针对 B 闸门；若传感器无数据、硬件缺失或代理异常，需要查看诊断报告或参考 [docs/05-known-issues.md](docs/05-known-issues.md)。
- 睡眠唤醒后可能出现 Type Cover 触控板失效（`usbhid` suspend error），这是已知设备问题，与本扩展无关，重插盖可恢复；见 `docs/05-known-issues.md` 的 KI-1。触摸板只支持单指指针（双指滚动、三指手势失效）时，菜单会给出「复制触摸板修复命令」。

## 项目结构

```
extension.js          扩展入口与刷新编排
prefs.js              设置界面（顶栏图标位置）
metadata.json         扩展元数据
schemas/              GSettings schema（panel-position）
lib/
  indicator.js        顶栏图标与下拉菜单
  healthModel.js      四层健康模型、归并、图标与文案
  recovery.js         恢复动作、原值保留、次数与冷却
  rotationController.js  路线 B：自建认领 + 方向映射 + ApplyMonitorsConfig(temporary)
  diagnostics.js      诊断报告文本生成
  privileged.js       受限提权出口（systemd RestartUnit，Polkit 规则限定单 unit）
  probes/
    sensorProbe.js    SensorProxy 与 IIO 状态只读探测
    mutterProbe.js    Mutter 面板方向托管状态探测
    policyProbe.js    orientation-lock 与 touch-mode 探测
    touchpadProbe.js  Type Cover 触摸板描述符退化旁路探测
scripts/
  check.sh            元数据/schema/语法/单元测试检查
  collect-state.sh    单次完整状态采集
  probe-state.py      只读 JSON 状态采样
  install-privileged.sh  安装/卸载/检查受限 Polkit 规则
tests/                健康模型与恢复逻辑单元测试
docs/                 基线、需求、架构、状态机、测试计划、已知问题
experiments/          T 系列台架实验数据与 V0.1/V0.2 验收记录
memory-bank/          项目上下文与决策记忆
```

## 开发与测试

```bash
./scripts/check.sh          # 元数据 + schema 校验 + JS 语法 + shell 语法 + 全部单元测试
./scripts/collect-state.sh  # 采集一次完整系统状态（只读）
./scripts/probe-state.py    # 输出当前状态 JSON（只读）
```

测试覆盖：

- `tests/healthModel.test.js`：状态归并、图标映射、层描述与引导文案。
- `tests/recovery.test.js`：原值保留、失败回滚、幂等、冷却、会话上限、结果结构、代理重启验证与失败路径。
- `tests/privileged.test.js`：受限提权调用的固定参数、错误分类（拒绝/无单元/超时/其他）与不抛异常。

代码约束和架构边界见 [CLAUDE.md](CLAUDE.md) 与 [docs/02-architecture.md](docs/02-architecture.md)。文档索引见 [docs/README.md](docs/README.md)。

## 文档

| 文档 | 内容 |
|---|---|
| [docs/00-baseline.md](docs/00-baseline.md) | 环境快照与已验证事实（含证据） |
| [docs/01-requirements.md](docs/01-requirements.md) | 产品定位、功能范围、交互规格、验收标准 |
| [docs/02-architecture.md](docs/02-architecture.md) | 模块分层、探测策略、健康模型、恢复动作设计 |
| [docs/03-state-machine.md](docs/03-state-machine.md) | 健康状态机、恢复动作状态机、限制 |
| [docs/04-test-plan.md](docs/04-test-plan.md) | T 系列台架实验与 F 系列验收项 |
| [docs/05-known-issues.md](docs/05-known-issues.md) | 已知设备/系统问题 |

## 许可证

本项目采用 MIT License，详见 [LICENSE](LICENSE)。
