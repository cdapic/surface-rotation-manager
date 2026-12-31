# Tech Context

## 环境基线

| 项 | 值 |
|---|---|
| 机型 | Surface Go 2 |
| 系统 | Fedora 45，内核 7.3.9-300.fc45 |
| GNOME Shell | 51.2，Wayland |
| Mutter | mutter-51.2 |
| iio-sensor-proxy | 3.9 |
| 扩展运行时 | GJS（ESM：`import ... from 'gi://...'` / `resource:///`） |
| 扩展 UUID | `surface-rotation-manager@local` |

已启用相关扩展：`touchup@mityax`（含浮动旋转按钮）、`osk-gate-observer@local`（只读日志，基础参考）。

## 关键 API

| 用途 | 接口 |
|---|---|
| 代理属性（只读） | system bus `net.hadess.SensorProxy`，`Properties.GetAll` |
| 代理认领（仅路线 B） | `ClaimAccelerometer` / `ReleaseAccelerometer`，polkit `allow_active=yes` |
| Mutter 托管 | `global.backend.get_monitor_manager().get_panel_orientation_managed()`；DisplayConfig `PanelOrientationManaged` | 
| 方向信号 | `global.backend.get_orientation_manager()` 的 `orientation-changed`、`sensor-active` |
| touch-mode | `seat.get_touch_mode()`、`seat.connect('notify::touch-mode')` |
| 显示配置 | session bus `org.gnome.Mutter.DisplayConfig`：`GetCurrentState`、`ApplyMonitorsConfig(temporary)` |
| 方向锁定 | GSettings `org.gnome.settings-daemon.peripherals.touchscreen` `orientation-lock` |
| 本扩展设置 | `this.getSettings()`（schema `org.gnome.shell.extensions.surface-rotation-manager`，扩展目录 `schemas/` 需 `glib-compile-schemas`；未编译时异常兜底为 `null`、按默认 `right` 运行并记错误）；key `panel-position`（`left`/`right`，默认 `right`） |
| 设置界面 | `prefs.js`：`ExtensionPreferences.fillPreferencesWindow(window)` + libadwaita `Adw.PreferencesPage/PreferencesGroup/ComboRow` |
| 睡眠事件 | system bus `org.freedesktop.login1` 信号 `PrepareForSleep(b start)`（GNOME 51 session bus `org.gnome.SessionManager` 无此信号） |
| 日志 | `journalctl -b`：`Failed to claim accelerometer`（25 s 超时）/ `Failed to release accelerometer` |
| 代理重启（唯一提权动作） | system bus `org.freedesktop.systemd1.Manager.RestartUnit('iio-sensor-proxy.service','replace')`；授权来自 `/etc/polkit-1/rules.d/50-surface-rotation-manager.rules`（`manage-units` + `unit` + `verb=restart` + `subject.local/active`） |

## GNOME 51 / GJS 坑

- `Clutter-51` typelib 无 `seat.has_touchscreen()`、无 `device.get_name()`（用 `device.name` / `get_device_type()` 等）。
- `Meta-51.typelib` 顶层没有 `get_monitor_manager` / `get_orientation_manager`（在 shell 外可加 `GI_TYPELIB_PATH=/usr/lib64/mutter-51 LD_LIBRARY_PATH=/usr/lib64/mutter-51` 枚举验证）；改为 `global.backend.get_monitor_manager()` / `get_orientation_manager()`。`Meta`/`Clutter` typelib 无法在普通独立 gjs 进程中直接加载。
- 状态图标全部使用 Adwaita symbolic 标准名（6 个已验证存在），不打包图标资产。
- 无 `GLib.FileCreateFlags.APPEND`、无 `Gio.File.append()`；追加日志用读-改-写 `Gio.File.replace_contents`。
- GJS 缓存 ES 模块：改扩展代码后需注销重登；`ReloadExtension` 在 GNOME 51 已废弃（返回 NotSupported）。
- `session-modes: ["user"]` 扩展在锁屏时 disable、解锁后 enable（T-0.5/T-0.6 实测：14:41:15→42、14:46:08→33）；`enable()` 必须做首次完整探测，不依赖旧缓存。
- 普通用户可用 `udevadm monitor --kernel`；`--udev` 需 root。
- 锁屏会让 Mutter 释放加速度计（T-1 trial3：锁屏 15:29:18 → `ReleaseAccelerometer` 15:29:20.465，`buffer/enable` 1→0）；电源菜单挂起若未先释放，`buffer/enable` 保持 1 跨睡眠。挂起前是否释放决定 resume 后是否超时。
- resume 后 `iio-sensor-proxy` 的 IIO buffer 可能长时间无样本（T-1 ≥197 s），同时 sysfs `in_accel_*_raw` 每次读取仍在变化；H1 的「首个采样」指 buffer 样本。
- 代理重启（T-2）：Mutter 会自动重新 Claim；新 proxy 若 0.5 s 内 buffer 无数据会回退 `IIO poll accelerometer`（sysfs polling），数据恢复但 `buffer/enable=0`。不能用 `buffer/enable` 作为认领/健康判据。
- A 闸门态（`touch_mode=false`，插盖）下 Mutter 不会自动认领加速度计：重启 proxy 后 `AccelerometerOrientation='undefined'`（proxy 无数据哨兵字符串）；真实翻转 `orientation-lock`（V0.2 重新认领）后方向值恢复 `normal`；`healthModel.describeLayers` 过滤该字面量不展示。
- Mutter 托管判定还要求 `builtin_monitor`；外接显示器场景需单独验证旋转语义。

## 权限模型

| 操作 | root | 通道 |
|---|---|---|
| 读 GSettings / D-Bus / sysfs / journal | 否 | 用户态 |
| 写 `orientation-lock` | 否 | GSettings |
| 自建 SensorProxy 认领（路线 B） | 否 | polkit `allow_active=yes` |
| 重启 `iio-sensor-proxy` | 否（规则一次性安装需 root） | 限定 polkit 规则文件 + systemd D-Bus `RestartUnit`；无 `pkexec` |

## 开发脚本

- `scripts/collect-state.sh`：单次采集四层相关原始状态（时间/版本/Mutter 托管/代理属性/orientation-lock/IIO 原始值/指针设备/认领失败日志）。
- `scripts/probe-state.py`：输出单次状态 JSON，或 `--watch --interval 1 --out <jsonl>` 连续记录（T 系列取证）。
- `scripts/check.sh`：`metadata.json` 校验（含 `settings-schema`）+ `glib-compile-schemas --strict --dry-run schemas` + 所有 `.js` 的 ESM 语法检查 + `bash -n` 全部 shell 脚本 + `gjs -m tests/{healthModel,recovery,privileged,touchpadProbe,rotationController}.test.js`（当前计数：healthModel 64、recovery 226、privileged 31、touchpadProbe 28、rotationController 129）。
- `scripts/install-privileged.sh`：安装/卸载/检查受限 Polkit 规则（安装与卸载需 sudo）。
- `scripts/install-hid-bpf.sh` + `scripts/hid-bpf/0090-Surface-TypeCover-Touchpad.bpf.c`：KI-1 HID-BPF 修复的安装/检查/卸载（安装需 sudo + dnf 依赖 `udev-hid-bpf clang bpftool libbpf-devel`）。只屏蔽 Report 7/16（`0x60`/`0x57`/`0x58`），保留 Report 8 Input Mode（`0x52`）——屏蔽 Input Mode 会使触摸板停在单指指针模式（baseline §17）。`--check` 退化判据：偏移 578 = `0x00`。

## 源码锚点

| 主题 | 位置 |
|---|---|
| 面板方向托管判定式 | mutter `meta-monitor-manager.c:1168` |
| touch-mode 判定 | mutter `meta-seat-impl.c:1963-1977` |
| 加速计认领状态机 | mutter `meta-orientation-manager.c:291-320`, `:521-537` |
| 代理首个认领者回包延迟 | iio-sensor-proxy `iio-src.c:514-536` |
| 代理 Release 逻辑 | iio-sensor-proxy `iio-src.c:397-420` |
| GNOME Auto Rotate 开关 | gnome-shell `js/ui/status/autoRotate.js` |
| 锁定方向动作可见性 | gnome-shell `js/misc/systemActions.js` |
| 路线 B 参考实现 | `apebl/gnome-shell-extension-screen-autorotate` |

## 待验证假设（见 `docs/00-baseline.md` §7）

H1 首个采样延迟是认领超时根因（**已验证**，T-1，见 baseline §10；指 IIO buffer 样本）; H2 拔盖后原生自动旋转恢复（**已验证**，T-0，见 baseline §9）；H3 插盖时 Auto Rotate 开关消失（**已验证**，T-6，见 baseline §12）；H4 扩展自建认领不影响 Mutter（**已验证**，T-4，见 baseline §15）；H5 `ApplyMonitorsConfig(temporary)` 不写 `monitors.xml`（**已验证**，T-5，见 baseline §14）。
