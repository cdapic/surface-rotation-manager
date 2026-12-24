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

### 后续方向（不在 V0.x 范围）

- 确认是否每次插盖唤醒必现，或与 USB 枚举状态/热插拔次数相关。
- 评估 `usbhid` / `hid-multitouch` 的 reset、unbind-rebind（需 root）或内核参数是否可规避。
- 本工具后续可在状态探测中识别「Type Cover 键盘在位但 Mouse/Touchpad 缺失」并提示用户重插；不在 V0.x 自动修复。
