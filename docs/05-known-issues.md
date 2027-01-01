# 已知问题

记录开发与实验过程中发现、但不在当前版本范围内的设备/系统问题。

---

## KI-1 睡眠唤醒后 Type Cover 触控板失效（键盘仍可用）

- 发现时间：2026-12-24（T-0.6 实验期间）
- 状态：待调查（疑似内核 usbhid / hid-multitouch 恢复问题）
- 环境：Surface Go 2 / Fedora 45 / 内核 7.3.9-300.fc45 / GNOME Shell 51.2 / Wayland

### 现象

Type Cover 插着状态下执行「挂起 → 唤醒」后：

- 键盘可以正常打字；
- 触控板（以及鼠标指针输入）不可用；
- 重新拔插 Type Cover 后恢复。

### 证据

T-0.6 条件：插盖、横屏、睡眠 14:46:10 → 唤醒 14:46:29（s2idle）。
唤醒后内核日志（`experiments/T-0/T-0.6-kernel-wake.txt`）：

```
hid-multitouch 0003:045E:09B5.000F: usb_submit_urb(ctrl) failed: -1
usbhid 1-7:1.3: suspend error -5
PM: suspend devices took 10.351 seconds
WARNING: kernel/power/suspend_test.c:53 at suspend_test_finish
```

对应设备枚举（14:45:56 插回 Type Cover 时）：

```
hid-multitouch 0003:045E:09B5.000F: input,hiddev98,hidraw3: USB HID v1.11 Mouse [Microsoft Surface Keyboard] on usb-0000:00:14.0-7/input3
input: Microsoft Surface Keyboard Touchpad ... /1-7:1.3/0003:045E:09B5.000F/input/input50
input: Microsoft Surface Keyboard Mouse ... /1-7:1.3/0003:045E:09B5.000F/input/input49
```

- 失效的接口：`usb 1-7:1.3`（`Microsoft Surface Keyboard Mouse` / `Touchpad`，hid-multitouch）。
- 键盘接口 `1-7:1.0` / `1-7:1.1` 未报错，与「键盘可用、触控板失效」一致。

### 条件与边界

- T-0.5（拔盖睡眠唤醒）无此问题（Type Cover 不在位）。
- T-0.6 之前插拔 Type Cover 数次（T-0.2→T-0.3→T-0.6），未做单独复现实验。
- T-0 实验脚本全部只读（`collect-state.sh`、`probe-state.py`），未修改任何设置；睡眠由用户通过电源菜单触发。
- 复现方式：插着 Type Cover 挂起再唤醒，观察触控板与 `journalctl -b -k` 的 `usbhid 1-7:1.3: suspend error -5`。

### 临时规避

重新拔插 Type Cover。

### 第二次出现（T-6，2026-12-24 15:46–15:51）

- 场景：T-6 反复插拔 Type Cover 期间（15:46:33 插回；15:49:20 拔；15:49:37 插；15:49:50 拔；15:50:05 插）。用户报告触控板再次失灵，键盘可输入。
- 日志：本次**无** `usb_submit_urb(ctrl) failed` / `usbhid ... suspend error`；15:50:05 最后一次枚举 `hid-multitouch 0003:045E:09B5.0028` 正常绑定 Touchpad/Mouse，15:51 probe 时 sysfs 与 seat 均显示 Mouse + Touchpad 在位。
- 待查：是热插拔后触控板输入事件未生效（输入层/合成器），还是设备在枚举后仍不可用；与 T-0.6 睡眠唤醒是否同一根因未确认。
- 影响：触发条件不限于睡眠唤醒；重复插拔也可能出现。临时规避仍为重插 Type Cover。

### 第三次出现与排查（2026-12-25 00:00）

- 场景：23:23:56 内核 `hid-multitouch 0003:045E:09B5.0030: usb_submit_urb(ctrl) failed: -1` / `usbhid 1-7:1.3: suspend error -5`（挂起恢复）；随后 23:24 与 23:53 两次登录会话，用户报告触控板失效、键盘正常；**重插 Type Cover 两次未恢复**（23:57:53 设备号 15、00:00:23 设备号 16 均为完整重新枚举）。
- 当前只读排查（00:02–00:06）：
  - 内核：`0003:045E:09B5.0038` 绑定 `hid-multitouch`；`input110`（Mouse，`event7`）与 `input111`（Touchpad，`event8`）均已创建；`in_accel` 无关。
  - udev：`event8` 存在（root:input 0660），`ID_INPUT_TOUCHPAD=1`、`ID_INPUT_TOUCHPAD_INTEGRATION=internal`、`ID_INPUT_WIDTH_MM=94`、`ID_INPUT_HEIGHT_MM=52`。
  - GNOME Shell：`osk-gate-observer` 记录 `device-added name=Microsoft Surface Keyboard Touchpad type=5 node=/dev/input/event8`、`Mouse type=0`（00:00:24）；`surface-rotation-manager` 正常探测（`touch_mode=false`）；`libinput` 仅 00:00:24 两条短暂 lag 警告，无设备拒绝日志。
  - 设置：`org.gnome.desktop.peripherals.touchpad send-events='enabled'`，`disable-while-typing=true`，其余默认。
  - 供电：USB 设备 `1-7` `runtime_status=active`，HID/input `runtime_status=unsupported`。
- 已排除：接线/枚举失败、驱动未绑定、udev 未识别、seat 未添加设备、触控板被 GSettings 禁用。
- **用户实测 `sudo evtest /dev/input/event8`**：滑动/轻点触控板完全没有事件——事件未从 HID 层发出，问题在设备/驱动侧，不在 libinput 或 GNOME Shell。
- **根因定位（与上游 linux-surface#2382 一致）**：`hid-multitouch` 在 input open/close（登录/锁屏/会话切换）与 suspend 时，经 USB ep0 发送 `SET_REPORT(Feature)`（Report 7 Latency Mode、8 Input Mode、16 Surface/Button Switch）。该 Type Cover (`045e:09b5`) 固件偶发不完成控制传输，ep0 卡住后触控板停止上报；suspend 路径即表现为 `usb_submit_urb(ctrl) failed: -1` + `usbhid 1-7:1.3: suspend error -5`（10 s 超时）。重插/重新登录会再次触发 `mt_set_modes()`，可能立即再次卡住。
- 上游参考：<https://github.com/linux-surface/linux-surface/issues/2382>（同机型同期、同日志行；`hidraw3` 0 字节、evdev 0 字节）。
- **恢复手段**：`sudo usbreset 045e:09b5`（系统自带 `/usr/sbin/usbreset`）本机实测可恢复指针，但**手势失效**（上游亦记录 reset-resume 会再次走模式切换）；随后 `hid-multitouch` 驱动 rebind（`echo 0003:045E:09B5.0038 > /sys/bus/hid/drivers/hid-multitouch/unbind` → `bind`）恢复触控板与手势。两次操作均未产生新的内核报错（复位窗口另有 `usb_submit_urb(ctrl) failed: -1` 属预期）。
- **采用的长期规避（2026-12-31 修正：屏蔽清单剔除 Input Mode，见下节）**：`scripts/install-hid-bpf.sh` + `scripts/hid-bpf/0090-Surface-TypeCover-Touchpad.bpf.c`（BPF 程序源自 NNBR1 / linux-surface#2382，针对 `045e:09b5`；本机触摸板报告描述符 614 字节，偏移 530/578/597/599 = `0x60/0x52/0x57/0x58` 已校验一致）。脚本安装 Fedora 仓库的 `udev-hid-bpf-2.2.0.20251121-5.fc45`、`clang`、`bpftool`、`libbpf-devel`，编译并安装官方 `udev-hid-bpf install` 产物后触发附加；`--check`（含描述符状态与 root 提示）/ `--uninstall` 可用。
- **安装结果（2026-12-25 00:48–00:50）**：
  - 程序 `/etc/udev-hid-bpf/0090-Surface-TypeCover-Touchpad.bpf.o`（933,912 B，root 0644）；规则 `/etc/udev/rules.d/99-hid-bpf-0090-Surface-TypeCover-Touchpad.rules`（匹配 modalias `hid:b0003g0004v0000045Ep000009B5`，仅触摸板接口 group 0004；键盘/消费控制/系统控制接口为 g0001，不受影响）。
  - 安装后触发 rebind（00:48:21–22 观察者记录设备 removed/added）；00:48:53 重插后设备 `0003:045E:09B5.003C`（设备号 17）。其 sysfs `report_descriptor` 614 字节在偏移 530/578/597/599 已为 `0x00`（安装前 `.0038` 为 `0x60/0x52/0x57/0x58`），表明 BPF `hid_rdesc_fixup` 已生效。
  - 输入节点 `input122/123`、`event7/8` 重建，GNOME seat 重新加入 Mouse(type=0)+Touchpad(type=5)；kernel 无新增错误，`usb_submit_urb(ctrl) failed` 未再出现。
  - `/sys/fs/bpf/hid/` 需 root 查看（`sudo ./scripts/install-hid-bpf.sh --check`）；`install-hid-bpf.sh --check` 已加入描述符状态显示。
- 其他候选（未选）：DKMS 打补丁的 `hid-multitouch`（可同时覆盖 attach 时的 probe 模式切换，但需自行维护内核模块）；systemd-sleep hook（只覆盖 suspend 路径）。
- 待观察：触摸板+手势长期稳定性、冷启动、注销重登、挂起/唤醒无 10 s stall；注意上游 Symptom B——登录内热插拔时首次 `mt_probe()` 早于 udev BPF 附加，仍可能偶发一次死键/自动重枚举（若频繁出现则改 DKMS 模块方案）。

### 第四次出现：多点触控退化与 HID-BPF 修正（2026-12-31）

- 现象：Type Cover 在位，指针可移动、轻点可用，但双指滚动与三指（概览/切工作区）手势全部无效——触摸板停在默认单指指针模式。
- 现场状态：`0003:045E:09B5.000F` 在位且 `ID_INPUT_TOUCHPAD=1`；sysfs `report_descriptor` 614 字节，偏移 530/578/597/599 = `0x00/0x00/0x00/0x00`（Input Mode 0x52 也被清零）；当次启动（12-29 15:40 开机 → 12-31 11:14 唤醒）日志无 `usb_submit_urb(ctrl) failed`、无 `usbhid suspend error`；唤醒时内核 `usb 1-7: reset full-speed USB device`，11:14:57 拔出、11:15:22 重插，均未恢复手势。
- 排除：`hid-multitouch` rebind（11:27:56，新 input57/58）后仍单指 —— 重绑无法恢复。
- 根因：BPF 补丁把 Report 8 Input Mode 的特征 usage (`0x52`) 一并抹成 Undefined；`hid-multitouch` 的 `mt_need_to_apply_feature()` 找不到 `HID_DG_INPUTMODE` 字段（`inputmode_found` 恒 false），`mt_set_modes()` 不再发 `SET_REPORT(8)`，设备留在开机默认的单指指针模式（kernel `drivers/hid/hid-multitouch.c`；上游 Yoga Book 9 的同类 fixup 也明确保留 Input Mode）。
- 对照实测：`udev-hid-bpf remove /sys/devices/pci0000:00/0000:00:14.0/usb1/1-7/1-7:1.3/0003:045E:09B5.000F` + `hid-multitouch` unbind/bind 后，描述符恢复 `0x60/0x52/0x57/0x58`，双指滚动与三指手势立即恢复（用户现场确认）。
- 修正：BPF 改为只屏蔽 Report 7 Latency Mode（`0x60`）与 Report 16 Surface/Button Switch（`0x57`/`0x58`），保留 Report 8 Input Mode（`0x52`）；`install-hid-bpf.sh --check` 的“已生效”判据改为 `530=0x00, 578=0x52, 597=0x00, 599=0x00`，并单独报“退化（578=0x00）”。2026-12-31 重新编译并安装（`install-hid-bpf.sh`，安装时 Type Cover 未连接，接入后由 udev 附加）。
- 扩展配套：`surface-rotation-manager` 新增只读探测 `lib/probes/touchpadProbe.js`（读 sysfs 描述符偏移 578：`0x00` = 退化，`0x52` = 正常，无 614 字节设备 = 未连接）；退化时菜单显示 “触摸板：多点触控退化（仅单指）” 与 “复制触摸板修复命令”（复制 remove + unbind/bind 单行命令），诊断报告增加 `触摸板:` 节。该提示为旁路提示，不进入四层健康模型，不影响恢复动作。
- 待观察：取消 Input Mode 屏蔽后，open/close/suspend 时的 `SET_REPORT(8)` 是否重新引发 ep0 卡死（死键、挂起 10 s、Caps Lock LED 失效）。若回归，改 DKMS 打补丁的 `hid-multitouch` 路线：只在 probe 时设 Input Mode。

### 后续方向（不在 V0.x 范围）

- 确认是否每次插盖唤醒必现，或与 USB 枚举状态/热插拔次数相关。
- 评估 `usbhid` / `hid-multitouch` 的 reset、unbind-rebind（需 root）或内核参数是否可规避。
- 本工具后续可在状态探测中识别「Type Cover 键盘在位但 Mouse/Touchpad 缺失」并提示用户重插；不在 V0.x 自动修复。

---

## KI-2 iio-sensor-proxy 读数管线停摆 / Claim 挂起（平台缺陷，2026-12-31 起多轮取证）

- 现象：Type Cover 插/拔或转屏后，屏幕不再随方向旋转（原生与路线 B 都不转）；「插盖」或「开关一次自动旋转」可恢复。
- 证据：
  - 系统总线 `dbus-monitor`（2026-01-01 14:45:31–14:48:28）：拔盖时 Mutter `ClaimAccelerometer` 25 ms 内成功返回，但该窗口内 iio-sensor-proxy **无任何 `AccelerometerOrientation` 的 PropertiesChanged**；300 ms 采样方向恒 `normal`、transform 恒 0；直到 14:48:28 才恢复读数（仅 `AccelerometerTilt`）。
  - T-1（`experiments/T-1/results.md`）：锁屏释放 → 挂起 → 唤醒后 IIO buffer ≥197 s 无样本，Claim 等 first reading 至 25 s 超时。
  - 源码（iio-sensor-proxy）：无 client 时 `client_release` 停传感器；新 Claim 走 `start_sensor` 并等 first reading 才应答；已有 client 时 Claim 立即应答。Mutter `meta-orientation-manager.c`：Claim 失败只警告、`is_claimed=false`，`should_claim` 不变则不重试。
- 扩展侧缓解（V0.4，`902f5c1`）：会话存续期间保留 dormant claim（原生交接/方向锁定停用不 release，只有 destroy/failure-limit/多屏/传感器异常才 release），避免 Claim/Release 循环把读数管线打进停摆。
- 未根治：代理侧停摆本身；若再复现，用 `dbus-monitor --system` + `watch-rotate` 采样定位是否又进入停摆。

---

## KI-3 竖屏插盖时 Type Cover 键盘失效 / 平板模式开关抖动（平台行为）

- 现象：竖屏（portrait）时插回 Type Cover，键盘不工作（触控、触屏正常）；横屏插盖则正常；且竖屏使用期间 seat `touch-mode`（来自 `Intel HID switches` `SW_TABLET_MODE`）会短时抖动为 `true` 再回落。
- 证据（2026-01-01，`libinput debug-events --verbose` + journal）：
  - 竖屏插盖后按键盘：`event3 Microsoft Surface Keyboard KEYBOARD_KEY *** (-1) pressed/released` —— libinput 在 tablet-mode 下**挂起内部键盘**，按键被过滤（`tablet-mode: suspending device`）；内核枚举正常（`input: Microsoft Surface Keyboard as .../1-7:1.0/...`，无 USB 报错）。
  - `/usr/share/libinput/30-vendor-microsoft.quirks` 的 `[Microsoft Surface Keyboard]` 把 `Microsoft Surface *Keyboard` 标为 `AttrKeyboardIntegration=internal`，因此受 SW_TABLET_MODE 挂起影响。
  - journal：无 Type Cover 拔插事件时仍出现 `notify::touch-mode=true`（如 15:07:36、15:08:31、15:08:55），随后数秒回落 `false` —— 固件 `VGBS`（Intel HID）在竖屏/平板姿态下报 tablet 模式并在 `SW_TABLET_MODE` 上抖动。
- 与本扩展关系：非 V0.4 代码引起；但 `touch-mode=true` 抖动会让路线 B 按设计（要求 `touch_mode=false`）让位给 Mutter，可能导致偶发「竖屏转不回横屏」。
- 可选规避（已实施，2026-01-01 20:00，用户同意）：`/etc/libinput/local-overrides.quirks` 增加 `[Microsoft Surface Keyboard: do not suspend in tablet mode]` / `MatchName=Microsoft Surface *Keyboard` / `ModelTabletModeNoSuspend=1`；`libinput quirks list /dev/input/event3` 已确认 `ModelTabletModeNoSuspend=1` 生效。待用户重登后验证竖屏插盖键盘可用；不改 `touch-mode` 本身，仅让 libinput 不挂起该键盘。
