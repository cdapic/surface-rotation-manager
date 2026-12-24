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
- **下拉菜单**：展示四层状态、`orientation-lock`、最近一次动作结果和当前状态的处理建议。
- **自动旋转开关**：切换 `orientation-lock`，即 GNOME 的自动旋转锁定设置。
- **重新认领加速度计**：短暂翻转并还原 `orientation-lock`，触发 Mutter 重新 Claim 加速度计；保留用户原始锁定状态，失败自动回滚。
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
- `iio-sensor-proxy` 系统服务
- GSettings schema `org.gnome.settings-daemon.peripherals.touchscreen`
- 扩展以 `session-modes: ["user"]` 运行，锁屏时由 GNOME 正常禁用

当前只在 Surface Go 2 / Fedora 45 / GNOME Shell 51.2 上开发与验证。其他带加速度计和 `touch-mode` 的设备可能可用，但 API 与状态阈值按 GNOME 51 验证结果设定。

## 安装

```bash
git clone https://github.com/cdapic/surface-rotation-manager.git
mkdir -p ~/.local/share/gnome-shell/extensions
cp -r surface-rotation-manager ~/.local/share/gnome-shell/extensions/surface-rotation-manager@local
gnome-extensions enable surface-rotation-manager@local
```

然后注销并重新登录。GNOME Shell 51 不支持热重载扩展（`ReloadExtension` 已不可用），直接重登或重启会话即可加载。

## 使用

点击顶栏图标打开菜单：

- 上半部分展示整体状态、加速度计、方向数据、Mutter 管理、策略、方向锁定六行。
- **自动旋转**开关对应 GNOME 的 `orientation-lock`。关闭自动旋转即开启方向锁定；该操作是用户直接设置，不受恢复次数限制。
- **重新认领加速度计**用于 `S_DEGRADED_CLAIM` 状态：尝试让 Mutter 重新认领加速度计。结果为 `success`、`partial`、`failure` 或 `skipped`，原因和建议显示在结果行。
- **复制诊断报告**把当前状态、日志摘要和设备信息复制到剪贴板。
- 底部引导文案说明当前状态该做什么，例如策略限制时提示原生自动旋转需要拔掉 Type Cover，且重新认领不会解除该限制。

恢复动作的次数与冷却：

- 同一动作会话上限 3 次，超限返回 `skipped`；
- 同一动作 60 s 冷却，全局 10 s 冷却；
- 计数只保存在内存，重新登录或重载扩展后清零；
- 动作执行前读取原始 `orientation-lock`，成功或失败都以原始值为回滚目标。

## 安全边界

- 探测只读：不 Claim / Release 传感器，不发送模拟输入。
- 不自动恢复、不自动重试、不循环重启服务。
- 不修改 `monitors.xml`，不写持久状态。
- 不修改内核、Mutter 或系统配置。
- V0.2 的状态检测、方向锁定切换和重新认领都不需要 root。
- V0.3 的代理重启将走受限 Polkit 通道，目前尚未实现；`lib/privileged.js` 为保留入口。

## 已知限制

- 插着 Type Cover 时属于 A 闸门限制（`S_LIMITED_BY_POLICY`），重新认领会返回 `partial`；原生自动旋转需要拔掉 Type Cover。要绕过这一限制需要自建 SensorProxy 认领与方向管理（规划中的 V0.4）。
- 认领失败恢复只针对 B 闸门；若传感器无数据、硬件缺失或代理异常，需要查看诊断报告或参考 [docs/05-known-issues.md](docs/05-known-issues.md)。
- 睡眠唤醒后可能出现 Type Cover 触控板失效（`usbhid` suspend error），这是已知设备问题，与本扩展无关，重插盖可恢复；见 `docs/05-known-issues.md` 的 KI-1。

## 项目结构

```
extension.js          扩展入口与刷新编排
metadata.json         扩展元数据
lib/
  indicator.js        顶栏图标与下拉菜单
  healthModel.js      四层健康模型、归并、图标与文案
  recovery.js         恢复动作、原值保留、次数与冷却
  diagnostics.js      诊断报告文本生成
  privileged.js       受限提权入口（V0.3 代理重启保留）
  probes/
    sensorProbe.js    SensorProxy 与 IIO 状态只读探测
    mutterProbe.js    Mutter 面板方向托管状态探测
    policyProbe.js    orientation-lock 与 touch-mode 探测
scripts/
  check.sh            元数据/语法/单元测试检查
  collect-state.sh    单次完整状态采集
  probe-state.py      只读 JSON 状态采样
tests/                健康模型与恢复逻辑单元测试
docs/                 基线、需求、架构、状态机、测试计划、已知问题
experiments/          T 系列台架实验数据与 V0.1/V0.2 验收记录
memory-bank/          项目上下文与决策记忆
```

## 开发与测试

```bash
./scripts/check.sh          # 元数据 + JS 语法 + shell 语法 + 全部单元测试
./scripts/collect-state.sh  # 采集一次完整系统状态（只读）
./scripts/probe-state.py    # 输出当前状态 JSON（只读）
```

测试覆盖：

- `tests/healthModel.test.js`：状态归并、图标映射、层描述与引导文案。
- `tests/recovery.test.js`：原值保留、失败回滚、幂等、冷却、会话上限、结果结构。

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
