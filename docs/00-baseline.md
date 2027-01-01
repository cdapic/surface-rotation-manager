# 基线：环境快照与已验证事实

> 本文记录 Surface Rotation Manager 开发所依赖的**全部事实基线**。
> 每条事实都标注了取证方式与取证时间。凡未标注"已验证"的，均为待验证假设。
>
> 取证环境：Surface Go 2 / Fedora 45 / GNOME Shell 51.2 / Wayland
> 基线快照时间：2026-12-24

---

## 1. 环境快照

| 项 | 值 | 取证 |
|---|---|---|
| 机型 | Surface Go 2 (Microsoft Corporation) | `/sys/class/dmi/id/product_name` |
| 发行版 | Fedora 45 | `dnf` |
| GNOME Shell | 51.2 | `gnome-shell --version` |
| Mutter | mutter-51.2-1.fc45.x86_64 | `rpm -q mutter` |
| 内核 | 7.3.9-300.fc45.x86_64 | `uname -r` |
| gnome-settings-daemon | 51.1-2.fc45 | `rpm -q gnome-settings-daemon` |
| iio-sensor-proxy | 3.9-3.fc45 | `rpm -q iio-sensor-proxy` |
| gnome-control-center | 51.2.1-2.fc45 | `rpm -q gnome-control-center` |
| 显示会话 | Wayland | 环境变量 `XDG_CURRENT_DESKTOP=GNOME` + 已知 GNOME 50+ 仅 Wayland |

### 已启用的相关扩展

```
touchup@mityax              # 上游扩展，含"自动旋转关闭时的浮动旋转按钮"
osk-gate-observer@local     # 本地自建，只读日志（本次项目的扩展基础）
```

---

## 2. 传感器层：硬件与内核（已验证）

### 2.1 IIO 设备清单

Intel ISH sensor hub 暴露 5 个 IIO 设备：

| sysfs 路径 | 类型 | 说明 |
|---|---|---|
| `iio:device0` | `gyro_3d` | 陀螺仪 |
| `iio:device1` | `dev_rotation` | 旋转向量 |
| `iio:device2` | `als` | 环境光 |
| **`iio:device3`** | **`accel_3d`** | **加速度计（本项目目标）** |
| `iio:device4` | `gravity` | 重力 |

### 识别设备

IIO 设备索引不固定（2026-12-24 本次启动：`accel_3d` = `iio:device1`、`trigger=accel_3d-dev1`），必须按 `name` 字段匹配，不得写死 `iio:device3`。

来源设备：
- `001F:8087:0AC2.0006` (hid-ishtp)
- `001F:8087:0AC3.0007` (hid-ishtp)

已加载模块：`hid_sensor_accel_3d`、`hid_sensor_rotation`、`hid_sensor_gyro_3d`、
`hid_sensor_als`、`hid_sensor_trigger`、`hid_sensor_iio_common`、`industrialio`、
`intel_ishtp_hid`、`intel_ishtp`、`intel_ish_ipc`。

### 2.2 关键事实

| 事实 | 值 | 取证 |
|---|---|---|
| `accel_3d` scale | `0.000009806` | `cat iio:device3/in_accel_scale` |
| `accel_3d` trigger | `accel_3d-dev3` | `cat iio:device3/trigger/current_trigger` |
| 原始值是否变化 | 是（x 在 16756–25736 间变动，y≈-795473，z≈-560841） | 连续 3 次采样 |
| `buffer/enable` | 认领后为 `1` | `cat iio:device3/buffer/enable` |

### 2.3 已知内核缺陷（每次启动必现）

```
hid-sensor-hub 001F:8087:0AC2.0006: hid_field_extract() called with n (192) > 32!
```

**意义**：这是 ISH sensor hub 解析 192 位字段时的已知缺陷，与"resume 后首个加速计采样迟迟不来"高度相关。
上游 iio-sensor-proxy README 亦明确列出同类问题：
> "kernel crashes on the Surface Pro, sensor failing to work after suspend on the Yoga Pro"

---

## 3. 代理层：iio-sensor-proxy 3.9（已验证）

| 事实 | 值 | 取证 |
|---|---|---|
| 服务状态 | `static` / `active`，D-Bus 激活，`BusName=net.hadess.SensorProxy` | `systemctl status` |
| 运行时长 | 本次启动 07:23:00 启动成功 | journal |
| `HasAccelerometer` | `true` | `gdbus call --system ... Properties.GetAll` |
| `AccelerometerOrientation` | `normal` | 同上 |
| `AccelerometerTilt` | `tilted-down` | 同上 |
| 认领延迟（独立 sender 实测） | **78 ms / 243 ms** | 自建探针 `claimtest.py` |
| 多 sender 并发认领 | **两个不同 sender 均成功**（contender 78ms，holder 243ms） | 同上 |
| polkit 策略 | `net.hadess.SensorProxy.claim-sensor`：`allow_active=yes`，`allow_inactive=no`，`allow_any=no` | `/usr/share/polkit-1/actions/net.hadess.SensorProxy.policy` |
| 当前用户 pkcheck | 通过（返回 `0`） | `pkcheck --process` |
| 启动竞态 | `Failed to subscribe to NameOwnerChanged signal for 'net.hadess.SensorProxy': Device or resource busy` | journal |

### 3.1 首个认领者的回包延迟机制（源码级）

上游 `iio-sensor-proxy` 源码 `iio-src.c:514-536`：

```c
if (driver_type_exists (data, driver_type)) {
    SensorDevice *sensor_device = DEVICE_FOR_TYPE(driver_type);

    /* No other clients for this sensor? Start it */
    if (g_hash_table_size (ht) == 1) {
        /* Return the dbus invocation only after we receive the first
         * reading from the sensor, so that the client has a valid
         * measurement to work with right after calling Claim(). */
        g_ptr_array_add (data->sensor_startup_dbus_invocations_delayed[driver_type], invocation);
        driver_set_polling (sensor_device, TRUE);
    } else if (...delayed 列表非空...) {
        /* Client added while the sensor is still starting up, add it to
         * the delayed invocation list. */
        g_ptr_array_add (data->sensor_startup_dbus_invocations_delayed[driver_type], invocation);
    } else {
        /* Client added while sensor is active already, can return the
         * invocation immediately. */
        g_dbus_method_invocation_return_value (invocation, NULL);
    }
}
```

**推论**：**首个认领者的 `Claim()` 回包会被推迟到"传感器首个采样到达"为止**。
若首个采样迟迟不来 → 回包挂死 → 客户端超时。
这解释了为何"独立 sender 实测 78ms 返回"（当时传感器已在运行），
却与"Mutter 认领超时 25 秒"并存。

### 3.2 已知缺陷：失败 sender 滞留 client 表

上游 `iio-src.c:497-503` 的 Claim 分支把 sender 写入 `clients[]` 哈希表后**才**处理延迟逻辑；
而 `client_release()`（`iio-src.c:397-420`）只在该 sender 显式调用 Release 时才移除。
**推论**：一次超时的认领会把 sender 永久留在表里，使后续认领继续走"传感器启动中"的延迟分支。

---

## 4. Mutter 层：GNOME Shell 51.2（已验证，源码级）

### 4.1 面板方向托管的判定式

`meta-monitor-manager.c:1162-1171`（mutter 51.2）：

```c
clutter_backend = meta_backend_get_clutter_backend (manager->backend);
seat = clutter_backend_get_default_seat (clutter_backend);
orientation_manager = meta_backend_get_orientation_manager (manager->backend);
builtin_monitor = meta_monitor_manager_get_builtin_monitor (manager);

panel_orientation_managed =
  (clutter_seat_get_touch_mode (seat) &&
   meta_orientation_manager_has_accelerometer (orientation_manager) &&
   builtin_monitor);
```

**三个条件缺一不可。**

### 4.2 touch-mode 的判定式

`meta-seat-impl.c:1963-1977`（mutter 51.2）：

```c
/* No touch mode if we don't have a touchscreen, easy */
if (!seat_impl->has_touchscreen)
    touch_mode = FALSE;
/* If we have a tablet mode switch, honor it being unset */
else if (seat_impl->has_tablet_switch && !seat_impl->tablet_mode_switch_state)
    touch_mode = FALSE;
/* If tablet mode is enabled, go for it */
else if (seat_impl->has_tablet_switch && seat_impl->tablet_mode_switch_state)
    touch_mode = TRUE;
/* If there is no tablet mode switch (eg. kiosk machines),
 * assume touch-mode is mutually exclusive with pointers.
 */
else
    touch_mode = !seat_impl->has_pointer;
```

`has_pointer` 判定（`meta-seat-impl.c:1904-1926`）：设备类型为
`CLUTTER_POINTER_DEVICE` 或 `CLUTTER_TOUCHPAD_DEVICE` 即计入。

### 4.3 本机走的是哪个分支（关键结论）

| 证据 | 值 | 取证 |
|---|---|---|
| `Intel HID switches` 的 switch 能力 | `B:SW=2` = **只有 SW_LID 位，无 SW_TABLET_MODE** | `/proc/bus/input/devices` |
| 该设备的 udev 属性 | `ID_INPUT=1`、`ID_INPUT_SWITCH=1`、`TAGS=:power-switch:` | `udevadm info --query=property` |
| Surface Aggregator ACPI 设备 | **`/sys/bus/acpi/devices/` 下无 MSHW0084** | `ls` + `grep -rl` |
| `surface_aggregator` / `surface_hid` 模块 | 文件存在但**未加载**，且无匹配的 ACPI 设备可挂 | `modinfo` / `lsmod` |
| MSFT 1006/1007/1008 HID 集合 | **不存在** | `/sys/bus/hid/devices/` 枚举 |
| 现有 HID 集合 | 仅 Surface Keyboard(045E:09B5)、ELAN 触摸屏、ISH sensor hub | 同上 |

**结论**：本机 `has_tablet_switch == FALSE` → 走 **`touch_mode = !has_pointer`** 分支。

### 4.4 实测 touch-mode 翻转与 Type Cover 的对应关系

来自 `osk-gate-observer@local` 的日志（`touchmode-watch.log`）：

| 时间 | 事件 | touch-mode |
|---|---|---|
| 00:42:14 | 恢复后，Type Cover 的指针设备尚未出现 | `true` |
| 01:01:29 | `Microsoft Surface Keyboard Mouse` + `Touchpad` 加入 | `false` |
| 01:02:00 / 01:02:02 | 短暂 `true` → `false`（设备重枚举抖动） | 抖动 |

**结论**：Type Cover 插着 → 存在 pointer 设备 → `has_pointer=true` → `touch_mode=false`。

### 4.5 Mutter 加速度计认领的状态机（源码级）

`meta-orientation-manager.c:291-320`：

```c
static void
sync_accelerometer_claimed (MetaOrientationManager *self)
{
  gboolean should_claim;
  should_claim = self->iio_proxy && self->inhibited_count == 0;
  if (self->should_claim == should_claim)
    return;                     /* ← 提前返回：状态不变就不重发 Claim */
  self->should_claim = should_claim;
  if (should_claim) {
    g_dbus_proxy_call (self->iio_proxy, "ClaimAccelerometer", NULL,
                       G_DBUS_CALL_FLAGS_NONE, -1, self->cancellable,
                       on_accelerometer_claimed, self);
  } else {
    ...
    g_dbus_proxy_call (self->iio_proxy, "ReleaseAccelerometer", ...);
  }
}
```

`on_accelerometer_claimed()` 失败分支（`meta-orientation-manager.c`）：

```c
v = g_dbus_proxy_call_finish (G_DBUS_PROXY (source), res, &error);
if (!v) {
  if (!g_error_matches (error, G_IO_ERROR, G_IO_ERROR_CANCELLED))
    g_warning ("Failed to claim accelerometer: %s", error->message);
  return;                        /* ← is_claimed 永远不置 TRUE，也不重试 */
}
self->is_claimed = TRUE;
```

`inhibited_count` 增减点（`meta-orientation-manager.c:521-537`）：

```c
void meta_orientation_manager_inhibit_tracking (MetaOrientationManager *self) {
  self->inhibited_count++;
  if (self->inhibited_count == 1) sync_accelerometer_claimed (self);
}
void meta_orientation_manager_uninhibit_tracking (MetaOrientationManager *self) {
  self->inhibited_count--;
  if (self->inhibited_count == 0) sync_accelerometer_claimed (self);
}
```

**结论**：认领失败后 `should_claim` 保持 `TRUE`、`is_claimed` 保持 `FALSE`，
`sync_accelerometer_claimed()` 因 `should_claim == should_claim` 提前返回 →
**Mutter 永不重发 Claim**。这是 B 闸门的核心机制。

### 4.6 orientation-lock 是唯一的用户态"重新触发"杠杆

`meta-orientation-manager.c` 中 `orientation_lock_changed` 回调：

```c
self->orientation_locked = orientation_locked;
if (self->orientation_locked)
  meta_orientation_manager_inhibit_tracking (self);
else
  meta_orientation_manager_uninhibit_tracking (self);
```

inhibit/unhibit 在 `inhibited_count` 跨过 1/0 边界时调用 `sync_accelerometer_claimed()`，
此时 `should_claim` 发生翻转 → 提前返回不成立 → **重新发出 Claim**。

**实测已验证**：2026-12-24 01:32 翻转 orientation-lock 后，
journal 中**再无任何 `Failed to claim accelerometer`**，
且 `iio:device3/buffer/enable == 1`。

### 4.7 Mutter 认领超时的实测时间线

| 时间 | 事件 |
|---|---|
| 2026-12-24 00:42:06 | `PM: resume exit`（resume 完成） |
| 2026-12-24 00:42:31 | `gnome-shell[1197]: Failed to claim accelerometer: 已到超时限制` |

**间隔 = 25 秒 = GDBus 默认 `g_dbus_proxy_call` 超时**（`timeout=-1` → 默认 25s）。
与 §3.1 的"首认领者回包延迟到首个采样"机制吻合。

历史同款证据：

| 日期 | 日志 |
|---|---|
| 2026-12-16 13:26:43 | `Failed to claim accelerometer: 已到超时限制` |
| 2026-12-19 15:18:06 | `Failed to claim accelerometer: AccessDenied: Not Authorized: Sensor claim not allowed` |
| 2026-12-20 00:16:30 | `Failed to release accelerometer: AccessDenied` |

### 4.8 GNOME 51 内置的 Auto Rotate 开关及其可见性条件（关键）

`js/ui/status/autoRotate.js`（GNOME Shell 51.2）：

```js
const RotationToggle = GObject.registerClass(
class RotationToggle extends QuickToggle {
    _init() {
        this._systemActions = new SystemActions.getDefault();
        super._init({ title: _('Auto Rotate'), });
        this._systemActions.bind_property('can-lock-orientation',
            this, 'visible', ...);
        this._systemActions.bind_property('orientation-lock-icon',
            this, 'icon-name', ...);
        this._settings = new Gio.Settings({
            schema_id: 'org.gnome.settings-daemon.peripherals.touchscreen',
        });
        this._settings.bind('orientation-lock', this, 'checked',
            Gio.SettingsBindFlags.INVERT_BOOLEAN);
        this.connect('clicked', () => this._systemActions.activateLockOrientation());
    }
});
```

`js/misc/systemActions.js`（GNOME Shell 51.2）：

```js
_updateOrientationLock () {
    const available = this._monitorManager.get_panel_orientation_managed();
    this._actions.get(LOCK_ORIENTATION_ACTION_ID).available = available;
    this.notify('can-lock-orientation');
}
```

**结论（对产品设计有直接影响）**：

- GNOME 51 的快速设置里**已存在** "Auto Rotate" 开关。
- 它的**可见性**绑定 `can-lock-orientation` = `panel_orientation_managed`。
- 而 `panel_orientation_managed` 要求 `touch_mode == true`。
- **⇒ Type Cover 插着时，GNOME 自带的 Auto Rotate 开关会整个从快速设置里消失。**

这解释了用户侧"自动旋转开关不见了"的直观体验，
也说明本项目**不应重复实现**一个 Auto Rotate 开关，
而应聚焦于"状态可见 + 故障恢复 + 引导"。

---

## 5. GNOME 51 可用 API 清单（已验证）

### 5.1 Mutter typelib（`/usr/lib64/mutter-51/Meta-51.typelib`）

| 符号/成员 | 位置 | 说明 |
|---|---|---|
| `get_monitor_manager` / `get_orientation_manager` | **`Meta.Backend`**（扩展内 `global.backend.get_monitor_manager()`；`global.backend.get_orientation_manager()`） | **不是** `Meta` 顶层函数；`Meta-51.typelib` 顶层无此二名（2026-12-24 用 `LD_LIBRARY_PATH=/usr/lib64/mutter-51 GI_TYPELIB_PATH=/usr/lib64/mutter-51 gjs -m` 枚举 `Object.keys(Meta)` 确认；`touchup@mityax` 也用 `global.backend.get_monitor_manager()`） |
| `get_panel_orientation_managed` / `panel_orientation_managed` | `Meta.MonitorManager` | 读取托管状态；属性 notify 为 `notify::panel-orientation-managed` |
| `get_orientation` / `has_accelerometer` / `inhibit_tracking` / `uninhibit_tracking` | `Meta.OrientationManager` | 方向与认领状态接口 |
| `orientation-changed` / `sensor-active` | `Meta.OrientationManager` 信号 | 方向/传感器事件 |

**⇒ 扩展通过 `global.backend.get_monitor_manager()` 访问托管状态，可 `import Meta from 'gi://Meta'` 使用类型与方法。**

### 5.2 Mutter DisplayConfig D-Bus 接口（session bus）

`org.gnome.Mutter.DisplayConfig` / `/org/gnome/Mutter/DisplayConfig`：

| 成员 | 说明 |
|---|---|
| `GetCurrentState` | 返回 (serial, monitors, properties)，含 builtin monitor 与当前 transform |
| `ApplyMonitorsConfig(serial, method, logical_monitors, properties)` | 应用显示器配置；`method` 为枚举 |
| `ApplyMonitorsConfigAllowed` (property) | 实测 `(true,)` |
| `ApplyConfiguration` / `ApplyMonitorsConfigAllowed` | 另有配置应用路径 |
| `GetResources` | 资源枚举 |
| `MonitorsChanged` (signal) | 显示器配置变化通知 |
| `PanelOrientationManaged` (property) | 实测 `(<false>,)` |

### 5.3 GSettings

| Schema | Key | 用途 |
|---|---|---|
| `org.gnome.settings-daemon.peripherals.touchscreen` | `orientation-lock` (bool) | 方向锁定；Mutter 的 `CONF_SCHEMA` 与 `ORIENTATION_LOCK_KEY` 即此二者 |

### 5.4 GNOME Shell 51 快速设置（`js/ui/status/autoRotate.js`）已存在

**不重复造轮子的依据。**

### 5.5 运行时与资源事实（已验证，2026-12-24）

| 事实 | 证据 |
|---|---|
| session bus `org.gnome.SessionManager` 无 `PrepareForSleep` | `gdbus introspect --session --dest org.gnome.SessionManager --object-path /org/gnome/SessionManager` 无该信号（成员仅为生命周期/Inhibit/SessionRunning 等） |
| 睡眠唤醒信号在 system bus `org.freedesktop.login1` | `gdbus introspect --system --dest org.freedesktop.login1 --object-path /org/freedesktop/login1` 含 `PrepareForSleep(b start)` |
| `Meta`/`Clutter` typelib 默认无法在独立 `gjs` 中加载 | 独立 `gjs -m` 导入 `gi://Meta` 报 `Typelib file for namespace 'Meta' (any version) not found`；加 `LD_LIBRARY_PATH=/usr/lib64/mutter-51 GI_TYPELIB_PATH=/usr/lib64/mutter-51` 后可加载 `Meta` 并可枚举 `Meta.Backend` 方法；`global.backend` 等运行态对象仍只在 gnome-shell 进程内存在 |
| 6 个状态图标在 Adwaita symbolic 主题中存在 | `find /usr/share/icons -name '<name>.svg'` 命中：`object-select-symbolic`、`rotation-locked-symbolic`、`dialog-warning-symbolic`、`dialog-error-symbolic`、`computer-fail-symbolic`、`preferences-system-symbolic` |
| 只读探测代理属性无需 Claim | `gdbus call --system --dest net.hadess.SensorProxy ... Properties.GetAll net.hadess.SensorProxy` 直接返回 `HasAccelerometer=<true>`、`AccelerometerOrientation=<'normal'>` |
| `orientation-lock` GSettings 可读 | `gjs -m` 独立进程中 `Gio.Settings` 读取 `org.gnome.settings-daemon.peripherals.touchscreen` 的 `orientation-lock` 返回 `false` |
| 认领失败日志可过滤 | `journalctl -b --no-pager -o short-iso -g 'Failed to claim accelerometer' _COMM=gnome-shell` 返回 3 条历史失败（14:41:59 / 15:30:40 / 15:30:41） |
| 可在隔离 headless GNOME Shell 中加载扩展 | `dbus-run-session` + `gnome-shell --headless --wayland --wayland-display=srm-test --virtual-monitor 1280x800`，临时 `XDG_DATA_HOME` 装扩展、`GSETTINGS_BACKEND=keyfile` + `gsettings set org.gnome.shell enabled-extensions`，`gnome-extensions info` 状态 `ACTIVE`（V0.1 实测；不触碰真实会话） |

---

## 6. 参考实现：Screen Rotate 扩展（路线 B 的可行性证据）

来源：`apebl/gnome-shell-extension-screen-autorotate`（上游，53★ / 29 fork），
`shyzus/...` 为活跃 fork（2026-12-14 仍有推送）。
描述即其定位："Enable screen rotation regardless of touch mode"。

### 6.1 它的做法（`extension.js`）

```js
class SensorProxy {
    constructor(rotate_cb) {
        this._watcher_id = Gio.bus_watch_name(
            Gio.BusType.SYSTEM, 'net.hadess.SensorProxy', ...);
    }
    enable() {
        this._proxy.call_sync('ClaimAccelerometer', null, Gio.DBusCallFlags.NONE, -1, null);
    }
    properties_changed(proxy, changed, invalidated) {
        for (let [name, value] of Object.entries(properties)) {
            if (name != 'AccelerometerOrientation') continue;
            this._rotate_cb(value.unpack());     // ← 自己认领、自己收方向
        }
    }
}

class ScreenAutorotate {
    _override_system_actions() {
        // 猴补丁：强制 "Lock Orientation" 动作永远 available
        this._system_actions._updateOrientationLock = function() {
            this._actions.get(SystemActions.LOCK_ORIENTATION_ACTION_ID).available = true;
            this.notify('can-lock-orientation');
        };
        this._system_actions._updateOrientationLock();
    }
    rotate_to(orientation) {
        let target = Orientation[orientation];    // normal/left-up/bottom-up/right-up
        GLib.spawn_async(Me.path, ['gjs', `${Me.path}/rotator.js`, `${target}`], ...);
    }
}
```

### 6.2 它的旋转落地方式（`rotator.js`）

```js
function rotate_to(transform) {
    let state = get_state();                      // GetCurrentState
    let builtin_monitor = state.builtin_monitor;
    let logical_monitor = state.get_logical_monitor_for(builtin_monitor.connector);
    logical_monitor.transform = transform;
    let variant = state.pack_to_apply(BusUtils.Methods['temporary']);  // ← temporary，不落盘
    call_dbus_method('ApplyMonitorsConfig', variant);
}
```

### 6.3 对本项目的三点启示

1. **路线 B 在架构上成立**：扩展自建 SensorProxy 认领、自收 `AccelerometerOrientation`，
   自调 `ApplyMonitorsConfig`（method = temporary）——全程不依赖 Mutter 的 touch-mode 判定。
2. **与 Mutter 存在"抢传感器"关系**：扩展与 Mutter 会同时向 `iio-sensor-proxy` 认领。
   本项目实测代理允许多 sender 并发认领（§3），因此二者可共存，
   但**必须实测扩展自建认领不会让 Mutter 的认领失败**。
3. **移植成本**：上游代码基于 GNOME 3.x 时代的 `imports.*` API，
   GNOME 51 需改写为 ESM（`import ... from 'gi://...'` / `resource:///...`）。
   `Main.panel.statusArea.aggregateMenu._system._systemActions` 这一路径在 51 的结构也需重新定位
   （GNOME 51 已改为 `SystemActions.getDefault()` 单例，见 §4.8）。

---

## 7. 尚未验证的假设（必须在开发中坐实）

| # | 假设 | 影响 | 验证手段 |
|---|---|---|---|
| H1 | 首个加速计采样在 resume 后延迟超过 25 秒，是认领超时的直接原因 | B 闸门根因定性 | **已验证（T-1，2026-12-24，见 §10）** |
| H2 | 拔掉 Type Cover 后，原生 Mutter 自动旋转可完全恢复 | A 闸门的产品结论 | **已验证（T-0，2026-12-24，见 §9）** |
| H3 | GNOME 自带 Auto Rotate 开关在 touch-mode 消失时确实不可见 | 交互设计依据 | **已验证（T-6，2026-12-24，见 §12）** |
| H4 | 扩展自建 SensorProxy 认领不会破坏 Mutter 的认领 | 路线 B 前置条件 | **已验证（T-4，2026-12-25，见 §15）** |
| H5 | `ApplyMonitorsConfig` 的 `temporary` 方法不会写 `monitors.xml` | 路线 B 副作用控制 | **已验证（T-5，2026-12-25，见 §14）** |

---

## 8. 权限模型基线

| 需求 | 是否需要 root | 依据 |
|---|---|---|
| 读 GSettings / D-Bus / sysfs / journal | 否 | 实测全部可读 |
| 翻转 `orientation-lock` | 否 | GSettings 用户级 |
| 扩展自建 SensorProxy 认领 | 否 | polkit `allow_active=yes`，实测独立 sender 认领成功 |
| `systemctl restart iio-sensor-proxy` | **是** | systemd 系统级服务 |

**⇒ 唯一需要提权的动作是重启代理。**
按 idea.md 的要求，必须用受限 Polkit 动作或专用 systemd 服务实现，
**禁止**在界面里出现无限制的 sudo 命令。

---

## 9. T-0 实验结果（2026-12-24，已验证）

原始数据与完整时间线：`experiments/T-0/results.md`、`raw.jsonl`、`phases.jsonl`、`T-0.x-collect-state.txt`。
采集方式：`scripts/probe-state.py` 1 Hz 采样 + `scripts/collect-state.sh` + `osk-gate-observer@local` 日志 + `journalctl -b`。

### 9.1 矩阵结果

| # | 条件 | touch-mode | PanelOrientationManaged | AccelerometerOrientation | transform | 指针设备 | buffer/enable | 新增认领失败 |
|---|---|---|---|---|---|---|---|---|
| T-0.1 | 插盖，横屏（normal），静止 | false | false | normal | 0 | 2 | 0 | 0 |
| T-0.2 | 插盖，竖屏（left-up），静止 | false | false | left-up | 0 | 2 | 0 | 0 |
| T-0.3 | 拔盖，竖屏（left-up），静止 | true | true | left-up | 1 | 0 | 1 | 0 |
| T-0.4 | 拔盖，横屏（normal），静止 | true | true | normal | 0 | 0 | 1 | 0 |
| T-0.5 | 拔盖，横屏，睡眠→唤醒 | true | true | normal | 0 | 0 | 1 | **1** |
| T-0.6 | 插盖，横屏，睡眠→唤醒 | false | false | normal | 0 | 2 | 0 | 0（唤醒后 >86 s） |

### 9.2 已验证结论

- **A 闸门成立**：插盖时 `touch-mode=false`、`PanelOrientationManaged=false`；设备由横屏转到竖屏，传感器方向已变为 `left-up`，但 `transform` 保持 0，原生自动旋转不生效。
- **H2 成立（本机单会话）**：拔盖后 `touch-mode=true`、`PanelOrientationManaged=true`、`buffer/enable=1`；`left-up → transform=1`，转回横屏 `normal → transform=0`，原生自动旋转恢复。
- **B 闸门在拔盖状态睡眠唤醒后复现**：T-0.5 于 14:41:24 suspend entry、14:41:34 resume exit、14:41:59 出现 `Failed to claim accelerometer: 已到超时限制`（resume 后 25 s）；期间 `PanelOrientationManaged=true`、`buffer/enable=1`，二者均不能证明认领成功。
- **T-0.6（插盖唤醒）未触发新的认领失败**：锁屏 14:46:08 扩展 disable；resume 14:46:29；解锁 14:46:33 扩展 enable（`touch-mode=false`、`buffer/enable=0`）；至 14:47:55 无新增 `Failed to claim accelerometer`。
- **T-0.2 瞬态（非可用路径）**：14:34:04.250–14:34:06.493 出现约 2.2 s `touch-mode=true / PanelOrientationManaged=true / transform=1`，随后回退；期间指针设备仍为 2，observer 无 seat 设备增删日志。机理待查。
- **扩展锁屏生命周期**：`session-modes: ["user"]` 的扩展在锁屏时 disable、解锁后 enable（14:41:15/42、14:46:08/33），扩展 enable 后必须重新探测，不能依赖旧缓存。
- **认领失败后的代理状态**：T-0.5 中 Mutter 认领超时后 `buffer/enable` 仍为 1（14:42:19 实测），与 §3.2「失败 sender 滞留 clients[]」推论一致。

---

## 10. T-1 实验结果（2026-12-24，已验证）

原始数据与完整时间线：`experiments/T-1/results.md`、`raw.jsonl`、`trial{1,2,3}-proxy.log`。
条件：拔盖、`G_MESSAGES_DEBUG=all`、proxy PID 69970、1 Hz 采样（含 `in_accel_*_raw`）。

### 10.1 试验结果

| 试验 | 挂起方式 | 睡眠时长 | resume 后首个 IIO buffer 样本 | Claim 超时 |
|---|---|---|---|---|
| 1 | 电源菜单（gnome-session-s） | 112.2 s | +12 ms | 无 |
| 2 | 电源菜单（gnome-session-s） | 482.3 s | +16 ms | 无 |
| 3 | 锁屏（菜单）→ 等 proxy 释放（15:29:20.465，`buffer/enable` 1→0）→ 电源键挂起（gsd-media-keys） | 45.6 s | **未出现（≥197 s 仍无）** | **两条：15:30:40.048、15:30:41.859** |

### 10.2 已验证结论

- **H1 成立**：Trial 3 复现认领超时；resume 后 proxy 持续 `No new data available on 'iio:device1'`，≥197 s 无 `Accel read from IIO`，超过 25 s 阈值。
- **复现前提**：挂起前加速度计已被释放（`buffer/enable=0`，锁屏后 proxy `ReleaseAccelerometer`）。Trial 1/2 未释放（`buffer/enable` 保持 1），resume 后首个样本 +12/+16 ms，Claim 立即成功。
- **精确化**：H1 中的「首个采样」指 iio-sensor-proxy 的 IIO buffer 样本，不是 sysfs 原始属性不可读——Trial 3 期间 `in_accel_x/y/z_raw` 每次读取仍在变化。
- **双超时**：挂起前 Claim（15:29:30.314）与 resume 后 Claim（15:30:16.923）各挂 25 s，故 `Failed to claim accelerometer` 出现两条（间隔约 1.8 s）。
- **failed Claim 后 buffer 仍为 1**：resume 后 `buffer/enable=1` 且超时后不变，支持 §3.2 的 `clients[]` 滞留推论。

---

## 11. T-2 实验结果（2026-12-24，已验证）

原始数据与时间线：`experiments/T-2/results.md`、`t2-proxy.log`、`raw.jsonl`。
前置：T-1 Trial 3 结束后的认领失败态（`claim_fail_count=3`，≥197 s 无 IIO buffer 样本，`buffer/enable=1`，拔盖，proxy PID 69970，debug 开启）。

| 项 | 结果 |
|---|---|
| 操作 | `sudo systemctl restart iio-sensor-proxy`（15:39:20.358 停旧 / 15:39:20.412 启新 PID 97512） |
| Mutter 重新 Claim | **是**：15:39:21.615 `ClaimAccelerometer` |
| 数据恢复 | 15:39:21.552 buffer 0.5 s 无数据 → 15:39:21.553 `Found IIO poll accelerometer` 回退 polling → 15:39:21.726 首条 `Accel read from IIO`，之后 ~0.7 s/次（至 15:41:16 共 132 条） |
| 是否再次超时 | **否**：至 15:41:16（Claim 后 115 s）无新增 `Failed to claim accelerometer`，`claim_fail_count` 仍为 3 |
| `buffer/enable` | **0**（polling 模式，未使用 IIO buffer） |
| 其他状态 | `touch-mode=true`、`PanelOrientationManaged=true`、`orientation=normal`、`transform=0`、`orientation_lock=false` |

**结论**：
- Q5：代理消失/重现后 Mutter 会自动重新认领；重启代理在本故障态有效（故障清除、数据恢复）。**V0.3 `restartSensorProxy` 保留**。
- 重启后的恢复路径是 proxy 的 IIO buffer 超时回退（polling）；因此 `buffer/enable` 不是有效健康判据，健康判定应看方向数据是否更新（C1/健康模型）。
- 局限：单次验证；未追加倾斜后的端到端 transform 验证；底层 IIO buffer 失效（§10）未被修复，只是被 polling 回退绕过。

---

## 12. T-6 实验结果（2026-12-24，已验证）

原始数据：`experiments/T-6/results.md`、`raw.jsonl`、`detached-state.json`、`final-state.json`。

| 条件 | touch-mode | PanelOrientationManaged | orientation-lock | 快速设置 Auto Rotate 开关 |
|---|---|---|---|---|
| 插着 Type Cover | false | false | false | **无** |
| 拔掉 Type Cover | true | true | false | **有** |

- **H3 成立**：开关可见性与 `PanelOrientationManaged` 同步（false → 无，true → 有）；插盖时开关从快速设置完全消失。
- 用户观察：「插盖无，拔盖有」。
- 期间触控板再次失灵（KI-1 第二次出现，已记录于 `docs/05-known-issues.md`）；本次无 `usbhid` 报错。

---

## 13. V0.3 提权通道与重启取证（2026-12-24，已验证）

| 事实 | 证据 |
|---|---|
| 受限 Polkit 规则已安装并生效 | `/etc/polkit-1/rules.d/50-surface-rotation-manager.rules`（root:root 0644，528 B，仅 `iio-sensor-proxy.service` + `restart` + `subject.local/active`）；安装后 `polkit.service` journal 无报错/无重启 |
| 扩展 `RestartUnit` 授权通过（无密码、无弹窗） | 23:44:54 `[surface-rotation-manager] privileged restartSensorProxy accepted`；systemd journal：`Stopping → Deactivated → Stopped → Starting → Started`；`MainPID 101371 → 179076`，`ActiveEnterTimestamp` 23:44:54 |
| 独立调用同样通过 | 23:48:04 直接调用 `privileged.js`（不经扩展）：`ok accepted`，`MainPID 179076 → 180561` |
| 扩展侧重启确认与判定 | 23:44:54.373 accepted → 23:44:54.378 状态 `S_LIMITED_BY_POLICY → S_DEGRADED_UNKNOWN`（代理下线窗口）→ 23:44:55.393 回到 `S_LIMITED_BY_POLICY`；结果 `partial`、耗时 1042 ms、剩余次数 3→2 |
| A 闸门态（`touch_mode=false`，插盖）重启后无认领客户端 | `AccelerometerOrientation='undefined'`（proxy 无数据哨兵，`strings /usr/libexec/iio-sensor-proxy` 含 `undefined`）；真实会话 Mutter 未重新 Claim，journal 无新增 `Failed to claim accelerometer`（count 保持 4 条历史） |
| 真实翻转 `orientation-lock` 可恢复方向输出 | 23:50:48 `orientation-lock` true（1 s）→ false（真实用户 GSettings）；23:50:49 起 `AccelerometerOrientation='normal'` 持续 ≥6 s，无新增 `Failed to claim accelerometer`（V0.2 重新认领动作在该态可恢复） |
| `'undefined'` 归因于「无认领 client」而非传感器故障 | 隔离 headless Shell（无指针设备 → `touch_mode=true`）运行期间同一 proxy 产出方向值（23:44:55 真实会话扩展快照 `sensor=live`）；该 Shell 退出（23:45:14）后回到 `'undefined'`；独立进程短暂 `ClaimAccelerometer` 后方向值恢复（23:46:5x），Release 后保留最后值 |
| 结论 | A 闸门限制态重启代理后 Mutter 未自动认领（方向值 `'undefined'`，不构成新故障）；真实翻转 `orientation-lock` 可触发认领并恢复方向输出；`'undefined'` 不作为方向值展示（`healthModel.describeLayers` 过滤） |
| 真机会话 UI 路径（重登后新代码） | 23:53:55 `RestartUnit` accepted（无密码），`MainPID 180561 → 185517`；结果行 `部分成功（S_DEGRADED_CLAIM → S_LIMITED_BY_POLICY）`、耗时 1212 ms、剩余 2/3；A 闸门态直接点击 `跳过` 且不消耗次数；期间无新增 `Failed to claim accelerometer`（总 count 4）；`AccelerometerOrientation='undefined'` 时菜单「方向数据」不再显示字面量 |

---

## 14. T-5 实验结果（2026-12-25，已验证）

原始数据：`experiments/T-5/results.md`、`raw-t5.txt`、`t5-temporary-rotate.js`。

- `~/.config/monitors.xml` 操作前不存在；`ApplyMonitorsConfig(serial=1, method=1 temporary, transform=1)` 后 `GetCurrentState` 立即报 transform=1，文件仍不存在；保持 2 s 仍不存在；再以 temporary 改回 transform=0 后恢复，文件始终未被创建（stat/sha256 全程 ENOENT）。**H5 成立**。
- GNOME 51.2 API 实况：`GetCurrentState` 运行时 logical monitors 为 v2 `a(iiduba(ssss)a{sv})`，而 `ApplyMonitorsConfig` 只接受旧布局 `a(iiduba(ssa{sv}))`（monitor=`(connector, mode_name, props)`）；当前 mode_name 需从 `monitors` 段 `is-current=true` 项取得（本机 `eDP-1 → 1920x1280@60.000`）。直接传 v2 被 `InvalidArgs` 拒绝。
- 待补：temporary 在注销/显示器变化后的自动清除、旋转后触摸坐标映射（V0.4 交互验收）。

---

## 15. T-4 实验结果（2026-12-25，已验证）

原始数据：`experiments/T-4/results.md`、`raw-A..D.jsonl`、`client-A..D.log`、`t4-client.js`。

| 阶段 | 条件 | 结果 |
|---|---|---|
| T-4.A | A 闸门（插盖）：`touch_mode=false`、`managed=false` | 独立 gjs sender `ClaimAccelerometer` 成功、持有 8 s 读到 `orientation=normal`、`ReleaseAccelerometer` 成功；`managed=false`、`transform=0`、`claim_fail_count=0` 不变 |
| T-4.B | 正常会话（拔盖）：`touch_mode=true`、`managed=true` | 基线转动 11:04:22 `orientation normal→left-up→normal`、`transform 0→1→0`、`fail=0`（Mutter 原生旋转正常） |
| T-4.D | 正常会话 + 我方并发认领（11:08:11–11:10:49 持有） | 11:09:56 我方客户端收到 `AccelerometerOrientation=left-up`，同时 `raw-D` 11:09:57 `orientation=left-up transform=1 managed=true`；11:10:07 回 `normal transform=0`；全程 `claim_fail_count=0`、`buffer/enable=1`；释放后 `managed=true`、`fail=0` |

- **H4 成立**：独立 sender 并发认领不会破坏 Mutter 的认领与旋转；代理允许多 sender 并发认领，Mutter 仍随方向变化执行 `transform` 切换。
- 限制：未直接读取代理内部 `clients[]`（debug 未开，行为证据判定）；单次转动/单个额外 sender；未覆盖多次 claim/release、锁屏/会话切换 release 生命周期与 B 闸门（`S_DEGRADED_CLAIM`）态下的扩展认领效果（建议 V0.4 实现前补 T-4.2）。

---

## 16. 顶栏位置设置用户会话验证（2026-12-28，已验证）

- 部署：用户副本 `~/.local/share/gnome-shell/extensions/surface-rotation-manager@local/` 含 `prefs.js`、`schemas/` 与 `glib-compile-schemas` 生成的 `gschemas.compiled`。
- 设置写入：`dconf read /org/gnome/shell/extensions/surface-rotation-manager/panel-position` → `'left'`（用户已从默认 `'right'` 切换）。
- 重登加载：`journalctl -b _COMM=gnome-shell`（PID 95094）16:05:55 `[surface-rotation-manager] enabled` 与状态探测行；无 `extension settings unavailable`、无 JS ERROR。
- 用户确认顶栏位置设置可用。
- 限制：未逐项记录锁屏/解锁重建与动作剩余次数复核结果。

---

## 17. 触摸板多点触控退化与 HID-BPF 修正（2026-12-31，已验证）

**事实**：

| 事实 | 证据 |
|---|---|
| Type Cover 在位时只支持单指指针（双指滚动、三指手势失效）的状态可由报告描述符判定 | sysfs `/sys/bus/hid/devices/0003:045E:09B5.000F/report_descriptor` 614 字节，偏移 530/578/597/599 = `0x00/0x00/0x00/0x00`；同设备 `ID_INPUT_TOUCHPAD=1`、event13 在位；`udevadm info` 无障碍读取（0444） |
| 根因：Input Mode 特征 usage (`0x52`) 被 BPF 屏蔽，`hid-multitouch` 无法把设备切到多点触控模式 | kernel `drivers/hid/hid-multitouch.c` `mt_need_to_apply_feature()`：`HID_DG_INPUTMODE` 字段不存在 → `inputmode_found` 恒 false → `mt_set_modes()` 不发 `SET_REPORT`；现象与源码一致（pointer 可用、multitouch 消失） |
| rebind `hid-multitouch` 单独无效；卸 BPF + rebind 立即恢复 | 11:27:56 rebind（新 input57/58，无报错）后用户确认仍单指；11:29:22 `udev-hid-bpf remove` + unbind/bind 后描述符 `0x60/0x52/0x57/0x58`，用户确认双指与三指手势恢复 |
| 挂起/唤醒不是本次退化的必要触发 | 12-29 16:06 挂起 → 12-31 11:14 唤醒（`usb 1-7: reset full-speed USB device`）、11:14:57 拔出、11:15:22 重插；该次启动无 `usb_submit_urb(ctrl) failed` / `usbhid suspend error -5` |
| 修正后的 BPF：只屏蔽 Report 7 (`0x60`) 与 Report 16 (`0x57`/`0x58`)，保留 Report 8 (`0x52`) | `scripts/hid-bpf/0090-Surface-TypeCover-Touchpad.bpf.c`；`install-hid-bpf.sh` 重新编译安装（12:36:51，安装时 Type Cover 未连接，接入后由 udev 附加） |
| 扩展旁路探测与提示 | `lib/probes/touchpadProbe.js`：偏移 578 `0x00` → `degraded`、`0x52` → `ok`、无 614 字节设备 → `absent`；退化时菜单两行 + 复制修复命令；`tests/touchpadProbe.test.js` 28 项；`scripts/check.sh` 通过 |

**待验证**（不得当结论引用）：

- 保留 Input Mode 后，open/close/suspend 的 `SET_REPORT(8)` 是否重新触发 ep0 卡死（死键、挂起 10 s、Caps Lock LED 失效）；回归则改 DKMS 路线（`mt_set_modes` 仅 probe 设 Input Mode）。
- 修正后 BPF 在 `--check` 中的实机状态（接入 Type Cover 后 `530=0x00, 578=0x52, 597=0x00, 599=0x00`）与扩展菜单两项在用户会话重登后的显示。

---

## 18. V0.4 路线 B 实现与隔离 headless 验证（2026-12-31）

### 18.1 实现（已验证）

| 事实 | 证据 |
|---|---|
| 路线 B 控制器模块 | `lib/rotationController.js`：`orientationToTransform`（`normal→0/left-up→1/bottom-up→2/right-up→3`）、`shouldActivate`、`buildTemporaryRotation`（v2→旧布局，仅单逻辑显示器）、注入式 `RotationController`（唯一 Claim/Release 与 `ApplyMonitorsConfig` 出口，串行 Promise 队列，无定时器） |
| 接入 | `extension.js` `_rotationInput` / `_updateRotationController`（每次探测刷新后调用，`Main.sessionMode` `updated` 重评）、`disable()` 调 `destroy()`；`indicator.js` 诊断详情「路线 B」行与接管文案/图标；`diagnostics.js` 追加「路线 B:」节 |
| 单测 | `tests/rotationController.test.js` 129 项；`./scripts/check.sh` 全绿（healthModel 64 / recovery 226 / privileged 31 / touchpadProbe 28 / rotationController 129）；Claude Code transcript `c566baa0-7326-48cf-ac13-f8c36653da27` 中核到实际执行输出 |
| 激活时同 transform 不 apply | `_activate()` 当 `orientationToTransform(orientation) === 当前 logical transform` 时跳过 `ApplyMonitorsConfig`（避免无谓 modeset），`appliedTransform=当前值` |

### 18.2 隔离 headless 验证（已验证）

方法：`dbus-run-session` + 临时 XDG 目录 + `GSETTINGS_BACKEND=keyfile` + 私有 system bus（`DBUS_SYSTEM_BUS_ADDRESS` 指向自建 `dbus-daemon`）+ mock `net.hadess.SensorProxy` + `gnome-shell --headless --wayland --wayland-display=srm-v04 --virtual-monitor 1280x800`；不触碰真实会话、已安装扩展副本、真实代理与 `~/.config/monitors.xml`。记录见 `experiments/V0.4-headless/results.md`。

| 场景 | 结果 | 证据（headless 日志） |
|---|---|---|
| user 模式加载 | 通过 | 扩展 `lookupState:"ACTIVE"`、`lookupError:""`；日志 `[surface-rotation-manager] enabled` |
| A 闸门态激活与认领 | 通过 | headless 本身 `touchMode=false`、`mutter=unmanaged`、`policy=blocked-by-touch-mode`、`S_LIMITED_BY_POLICY`；`rotationStatus: active:true, claimed:true, baseline:0, appliedTransform:0`；mock `CLAIM` 计数递增 |
| 方向事件 → temporary 旋转 | 通过 | mock 方向 `normal→left-up` 发 `PropertiesChanged`；`appliedTransform:1`；`gdbus GetCurrentState` 逻辑显示器 `transform=1` |
| 不写 `monitors.xml` | 通过 | 隔离 `$XDG_CONFIG_HOME/monitors.xml` 与真实 `/home/dingan/.config/monitors.xml` 全程不存在 |
| 锁屏（push `unlock-dialog`） | 通过 | 扩展停用；`saved rotationStatus: active:false, claimed:false, reason:"destroyed", appliedTransform:0`；mock `RELEASE`；transform 还原 `0` |
| 解锁恢复接管 | 通过 | 回到 `user` 模式后重新 `ACTIVE`，`appliedTransform:1`，transform 回到 `1` |
| `disableExtension` | 通过 | `lookupState:"INACTIVE"`；mock `RELEASE`；transform 还原 `0`；无残留 headless/mock/dbus 进程，隔离 runtime 无 wayland socket |

独立复验：Hermes 用同一 harness 重跑（`dbus-run-session -- bash /tmp/srm-v04-harness/run-full.sh`，16:13）得到相同状态序列与 transform `0→1→0→1→0`。

**未覆盖**：多逻辑显示器（headless 只有单虚拟显示器 `Meta-0`，仅单测覆盖拒绝路径）；真实 `iio-sensor-proxy`/加速度计方向变化；触摸坐标跟随；真实锁屏界面与睡眠唤醒。

### 18.3 待真机验证（不得当结论引用）

- 真机插盖旋转（Type Cover 在位、`自动旋转` 开启 → 旋转平板，屏幕跟随）与触摸坐标对应。
- 真机锁屏/解锁：路线 B 停用、release、transform 还原；解锁后重新接管。
- 真机拔盖：Mutter 接管，路线 B 停用还原，无双旋转。
- 真机方向锁定开关（菜单「自动旋转」）停用/恢复路线 B。
- 真机 `~/.config/monitors.xml` 不创建；外接屏时「未启用（多显示器未启用）」。
- 真机菜单呈现：诊断详情「路线 B」行、A 闸门接管时标题「（路线 B 接管）」与接管引导句、诊断报告「路线 B:」节。
- 可选 T-4.2：B 闸门态下独立 sender 认领（`experiments/T-4/t42-bgate-client.js`）。

### 18.4 部署与提交（2026-12-31）

- 分支 `feat/v0.4-route-b` 提交 `3ed758e`（未合入 main，未 push）；真机验收（§18.3）通过后合入。
- 用户副本已部署到 `~/.local/share/gnome-shell/extensions/surface-rotation-manager@local`，schema 已编译；与分支工作树逐文件一致（仅多 `gschemas.compiled`）。GNOME Shell 51 不热重载，需注销重登加载。

### 18.5 真机首轮反馈与修正（2026-12-31，待复测）

用户真机（重登加载 V0.4 后）反馈：

1. 菜单「自动旋转」关 → 开 之后拔掉 Type Cover，原生自动旋转失效，重新插拔一次才恢复。
2. 插 Type Cover 时屏幕不旋转（路线 B 未接管），TouchUp 在竖屏方向仍弹底部导航条。

当时的日志证据（`journalctl -b _COMM=gnome-shell`，会话 PID 106751）：

| 时间 | 行 |
|---|---|
| 16:35:11 | `Failed to claim accelerometer: 已到超时限制`（Mutter 自身的认领 25 s 超时） |
| 16:36:58 | `[surface-rotation-manager] rotation route B claim failed (1/3): 已到超时限制`（本扩展 5 s 超时） |
| 16:37:50 / 16:37:55 | 同上前缀 `(1/3)`、`(2/3)`（连续失败，触发 3 次停用） |
| 16:35:20 / 16:35:37 / 16:36:08 / 16:38:58 | `[touchup] [SensorProxy] Claiming accelerometer!`（TouchUp 在 `orientation-lock` 变化时也认领代理；`touchup@mityax` `floatingScreenRotateButtonFeature`） |
| 当时 `collect-state.sh` | mutter `managed=false`、`orientation-lock=false`、方向 `normal`、IIO `buffer/enable=1`；`ClaimAccelerometer` 单独实测 36 ms（`gjs`） |

判断与修正（已落代码 + 单测，198 项）：

- **拔盖后原生自动旋转失效**：路线 B 停用时会 `ApplyMonitorsConfig` 还原 baseline；若此时 Mutter 已接管（或拔盖后即将接管，`touch_mode=true` 先于 `mutter.managed=true` 到达），该还原会覆盖 Mutter 应用的 transform。修正：`_shouldSkipRestore`（`mutter.managed===true || policy.touchMode===true`）时跳过还原，只 release；`baseline` 每次激活重新捕获、停用后清空。
- **路线 B 认领超时导致停用**：iio-sensor-proxy 的 `ClaimAccelerometer` 在慢路径可显著延迟（Mutter 自身超时 25 s），原 5 s 超时太短；连续 3 次失败（相隔数秒）即把路线 B 停用到重登。修正：传感器调用超时 30 s；claim 返回后按最近输入复验 `shouldActivate`（等待期间失效则不 apply、成功认领则释放、不计失败）；claim 失败后 10 s 冷却内不重试。
- **日志**：新增 `route B: active (...) / apply transform=N / restore baseline=N / inactive (reason=..., restored=..., claimed=...)`，供真机取证。
- 菜单「插盖不旋转 + TouchUp 竖屏底部条」的首因是路线 B 未接管（上一项）；TouchUp 的竖屏条来自其自身在 `orientation-lock` 下的手势/浮层功能（不是本扩展），屏幕正确旋转后两者一致。若复测后仍不一致，另记已知问题。
- 隔离 headless harness 重跑仍通过（16:48）；`./scripts/check.sh` 全绿（rotationController 198）。

**待复测**：F-6.18（插盖旋转重新生效；「自动旋转」关→开 + 拔盖后原生自动旋转无需重插拔；无新的 `claim failed ... 已到超时限制`）。

### 18.6 真机二轮反馈与修正（2026-12-31，待复测）

第 2 轮真机（会话 PID 120556，重登加载 `a05aec4` 后）verified：插盖旋转（17:15:41 `apply transform=1`）、锁屏前路径、关/开切换、拔盖 `inactive (mutter-managed, restored=skipped-native)` 均按预期出现在日志；但用户在「插盖竖屏 → 关自动旋转（本扩展 `restore baseline=0` 回正）→ 开 → 拔盖竖屏」后发现**拔盖状态下自动旋转开着、屏幕不转**。

当轮日志要点：

| 时间 | 事件 |
|---|---|
| 17:14:00 | `claim failed (1/3): 已到超时限制` —— 30 s 超时仍超时一次（iio-sensor-proxy Claim 首次应答 >30 s）；17:14:30 冷却后重试 `active` |
| 17:16:05 | `apply transform=1`（插盖竖屏） |
| 17:16:07–08 | 自动旋转关 → `restore baseline=0` → `inactive (orientation-locked, restored=0)`（回正） |
| 17:16:15 | `state S_OK`（mutter managed=true, policy blocked-by-lock）—— 我们在 lock 关瞬时发了 temporary apply 0，Mutter 同一窗口已接管 |
| 17:16:16 | 拔盖（external-keyboard=false）；17:16:24 自动旋转开；用户竖屏手持 → 屏幕未转 |
| 17:16:39 | 插盖后 route B `active (orientation=normal, transform=0, baseline=0)` |
| 17:17:38 之后 | 再转竖屏 → `apply transform=1` 正常；拔盖 `skipped-native` 正常；关/开 `restore 0`/`apply 1` 正常 |

判断：路线 B 在 `orientation-lock=true` 时强制 `ApplyMonitorsConfig(0)` 回正，与 GNOME 原生语义（锁定=冻结当前朝向）不一致；且该 apply 发生在 Mutter 认领（orientation 管理状态切换）的同一时间窗口（17:16:08 apply 0，17:16:15 mutter managed 变 true，之后 lock 解除时 Mutter `OrientationManager` 认为朝向未变而不重新应用），造成拔盖原生路径不转。用户确认当时「拔盖、竖屏手持」。

修正：`_shouldSkipRestore` 增加一类 —— `orientation-lock=true` 时停用也跳过还原（`restored=skipped-locked`，只 release），与 GNOME 原生一致不再强制回正；原生接管/拔盖交接仍 `skipped-native`；仅在无接管方且未锁定时（锁屏/disable/健康异常）还原 baseline。单测 198 → 215；隔离 headless 重跑通过（17:31）。

**待复测**（F-6.19）：插盖竖屏 → 关自动旋转（应**冻结**当前朝向，不再回正）→ 开 → 拔盖竖屏：原生自动旋转立即生效、无需重插拔。

**遗留观察**：iio-sensor-proxy 的 Claim 首次应答仍可能 >30 s（17:14:00）；路线 B 有 10 s 冷却重试兜底，原生路径（Mutter 25 s 超时）偶发 B 闸门仍是平台侧风险；后续可用 T-4.2 补证。

### 18.7 真机三轮采样与 handoff grace 修正（2026-12-31，待复测）

第 3 轮（`c1e8a24` 加载后）：用户横屏拔盖后原生自动旋转仍失效。新增 300 ms 采样（`watch-rotate.js`，300 s：代理方向 + `GetCurrentState` transform），用户按序列拔盖→转竖屏→转横屏→插盖（17:50:37 拔盖、17:51:03 插盖）：

- 采样全程 `AccelerometerOrientation=normal`、`tilt=tilted-down`、`transform=0` 恒定——**代理完全没有输出方向变化**（同期 `/sys` 原始加速度值在变化）；路线 B 日志 `inactive (mutter-managed, restored=none)`（17:50:37）。即拔盖后原生路径拿不到方向数据。
- 同期 17:40:11 上一会话曾出现 `Failed to claim accelerometer: AccessDenied Not Authorized: Sensor claim not allowed`（polkit `net.hadess.SensorProxy.claim-sensor`：`allow_active=yes / allow_inactive=no`；当时正在注销/切换会话，属会话非 active 时的拒绝）。
- iio-sensor-proxy 源码（fork/3.9 结构，`/home/dingan/.hermes/cache/web/raw.githubusercontent.com-77723f7f26.md`）：
  - 无 client 持有 claim 时 `client_release` 停掉传感器（`driver_set_polling(FALSE)`）；新 `Claim` 走 `start_sensor`，**应答要等 first reading**（`maybe_notify_sensor_startup_finished` → `finish_start_attempt` → reply）；first reading 不来则 Claim 一直挂起（解释 17:14:00 的 30 s 超时）。
  - 传感器已被其他 client 持有时（`g_hash_table_size(ht) > 1` 且无 start attempt）→ 立即应答（"Client added while sensor is active already"）。
  - Mutter `meta-orientation-manager.c`：`on_accelerometer_claimed` 失败只警告、`is_claimed=false` 且 `should_claim` 仍为 true，**不重试**；`sync_state` 仅在 `should_claim && is_claimed` 时处理 PropertiesChanged。
- 竞态：拔盖时我们先 `Release` → 传感器被停 → Mutter 的 `Claim` 触发启动并等待 first reading → 可能无限挂起 → Mutter `is_claimed=false` 不重试；同时无活跃 claimant 时方向属性冻结 → 原生旋转死。

修正（`handoff grace`）：`_shouldSkipRestore==='skipped-native'`（mutter 托管/拔盖交接）停用时**不立即 release**，保留 claim 2 s（`RELEASE_GRACE_MS=2000`，定时器可注入），让 Mutter 的 Claim 作为「运行中传感器的新增 client」即时应答；到期后入队 release 并记 `route B: released claim (handoff grace)`；grace 期内重新激活则取消定时器、复用仍持有的 claim；destroy 仍立即 release。单测 215 → 257；隔离 headless 重跑通过。

**待复测**（F-6.20）：插盖→横屏/竖屏拔盖，原生自动旋转立即生效，无需重插拔或重登；日志应出现 `inactive (reason=mutter-managed, restored=..., claimed=true)` 后约 2 s 出现 `released claim (handoff grace)`。

**上游缺陷记录**：iio-sensor-proxy 停/启后 first reading 缺失导致 Claim 挂起 + Mutter 不重试，是本机「拔盖后偶发不旋转」的根因层（KI-2 候选）；扩展侧只能避免触发它（handoff grace），不能修复代理。

### 18.8 真机四轮取证（dbus-monitor）与 keep-claim 修正（2026-01-01，待复测）

`6049dea`（2 s handoff grace）加载后真机复测仍失败：拔盖后转竖屏屏幕不转（横屏原地不动）、插盖或开关一次自动旋转后恢复。

取证（14:45:31–14:47 系统总线 `dbus-monitor` + 300 ms 方向/transform 采样）：

| 时间 | 事实 |
|---|---|
| 14:45:31–14:48:28 | iio-sensor-proxy（`:1.4`）发出的 `PropertiesChanged` **仅 2 条**（14:48:28/29，且只有 `AccelerometerTilt`）；期间无任何方向更新，采样器 `AccelerometerOrientation` 恒为 `normal`、transform 恒 0 |
| 14:46:25.64 | 拔盖 `touch-mode=true` |
| 14:46:25.757 → .782 | Mutter `ClaimAccelerometer`（`:1.1545` → `:1.4`）发出并在 25 ms 内**成功返回**（此前我们的 claim 仍持有） |
| 14:46:27.813 | 我们的 handoff grace `ReleaseAccelerometer` |
| 14:46:25.78–14:46:56 | 用户拔盖→转竖屏→转横屏（30 s）：代理无任何 PropertiesChanged；`GetCurrentState` transform 恒 0 |
| 14:46:56 | 插回盖（`ReleaseAccelerometer`（Mutter inhibit）+ 我们 `ClaimAccelerometer`，0.18 s 内） |
| 14:48:28 | 代理才开始发读数（tilt `face-down`↔`tilted-down`）；方向仍 `normal` |

结论：拔盖前后 **iio-sensor-proxy 的读数管线已停**（自 14:42:15 后无任何方向更新；14:41:47–14:42:15 恰有 unplug/replug 引起的 release→re-claim 循环），代理不产出新读数时无论谁 claim 成功都不会旋转。Mutter claim 不是失败；失败的是代理输出。结合 T-1（release → 挂起 → claim 后 IIO buffer 无样本 ≥197 s）判断：**反复 Claim/Release 导致的传感器 stop/start 会把代理读数管线打进停摆状态**。

修正（keep-claim）：会话存续期间路线 B 不再主动 release。`skipped-native`（Mutter 托管/拔盖交接）与 `skipped-locked`（方向锁定）停用时保留 claim 为 dormant（只停 apply、取消方向订阅；下次激活复用，不重新 Claim）；只有 `destroy()`（锁屏/disable）、`failure-limit`、`multi-monitor`、传感器异常才立即 release。这样 Mutter 的 Claim 永远加入已在运行的传感器，且阻止 Mutter 在 plug/unplug 时把传感器 stop 掉；删除了 handoff grace 定时器机制。单测 257 → 242（删定时器相关、增 dormant 复用/立即 release 用例）；隔离 headless 重跑通过。

**待复测**（F-6.21）：会话内插/拔盖与转屏反复多次（含拔盖竖屏、横屏、插回），原生与路线 B 都能持续跟随；不再出现方向冻结；锁屏/解锁后也能恢复。

### 18.9 V0.4 真机收尾结论（2026-01-01）

- 真机通过：插盖旋转（F-6.9）；锁屏/解锁后插拔盖自动旋转正常（F-6.11）；拔盖让位/横竖屏原生跟随（F-6.12，keep-claim 后）；方向锁定关=冻结当前朝向、开=接管（F-6.13/F-6.19）。
- 部分通过：F-6.21——「竖屏转横屏」约 1/3 偶发不跟随（用户试 3 次 1 次失败），疑似竖屏下固件 `SW_TABLET_MODE` 短抖使 `touch_mode` 暂为 true、路线 B 让位给 Mutter 所致；后续复现时记时间点再定是否加去抖。
- 非本扩展问题（KI-3）：竖屏（side up）时 Type Cover 固件自停键盘/触摸板（背光灭），横屏恢复（linux-surface#735 `ABS_MISC` `0x53`）；libinput quirk 尝试无效已回滚（`/etc/libinput/local-overrides.quirks` 已删）。
- 代码/文档状态：分支 `feat/v0.4-route-b` 合入 main，两个仓库均 push；rotationController 单测 242，`check.sh` 全绿；用户副本已部署 V0.4（`902f5c1` 起）。
- 待补：F-6.10 触摸坐标、F-6.14 `monitors.xml`、F-6.15 多显示器、F-6.16 菜单目视、F-6.17 T-4.2。

