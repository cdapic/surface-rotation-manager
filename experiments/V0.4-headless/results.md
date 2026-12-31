# V0.4 路线 B 隔离 headless 验证 — 结果

- 日期：2026-12-31 16:11–16:11（CST）
- 环境：Fedora 45 / GNOME Shell 51.2 / mutter 51.2 / Wayland（headless 虚拟显示器 `Meta-0` 1280×800@60，GetCurrentState serial=2）
- 分支/代码：`feat/v0.4-route-b` 当前工作树（复制到临时 XDG_DATA_HOME 后编译 schema；验证过程中未修改仓库源码）
- 临时目录：`/tmp/srm-v04-headless.9FSU4V`（完整日志 `shell.out`、`mock-proxy.log`、`gdbus-stage*.txt`）；临时探针/harness：`/tmp/srm-v04-harness/`

## 1. 方法

全程隔离，不触碰真实用户会话、`~/.local/share/gnome-shell/extensions` 已安装副本、真实 `iio-sensor-proxy`、`~/.config/monitors.xml`；未使用 sudo、未重启任何服务。

1. `dbus-run-session` 提供隔离 session bus；额外启动私有 system bus（`dbus-daemon --session --address=unix:path=$TMP/system_bus`），并以 `DBUS_SYSTEM_BUS_ADDRESS` 指向它，使扩展的 `net.hadess.SensorProxy` 访问落到 mock 服务，不触达真实系统总线。
2. 隔离环境变量：
   - `XDG_DATA_HOME=$TMP/data`、`XDG_CONFIG_HOME=$TMP/config`、`XDG_CACHE_HOME=$TMP/cache`、`XDG_STATE_HOME=$TMP/state`、`XDG_RUNTIME_DIR=$TMP/runtime`、`HOME=$TMP/home`
   - `GSETTINGS_BACKEND=keyfile`
3. 仓库代码副本放入 `$XDG_DATA_HOME/gnome-shell/extensions/surface-rotation-manager@local`，执行 `glib-compile-schemas <copy>/schemas`；仅用 `gsettings` 在临时 keyfile 中启用扩展。
4. 临时探针扩展 `srm-v04-probe@local`（只存在于临时 XDG_DATA_HOME，`session-modes: ["user","unlock-dialog"]`）：
   - 通过 `Main.extensionManager.lookup('surface-rotation-manager@local')` 读取扩展状态、`stateObj._snapshot`、`stateObj._rotationController.getStatus()`，打印 `[v04-probe] STATUS ...`
   - 通过控制文件触发 `Main.sessionMode.pushMode('unlock-dialog')` / `popMode('unlock-dialog')` / `Main.extensionManager.disableExtension(...)`
   - 每 200ms 轮询控制文件；不向仓库写入任何文件
5. Mock `net.hadess.SensorProxy`（临时 gjs 脚本，注册在私有 system bus）：
   - `HasAccelerometer=true`、`AccelerometerOrientation` 从 `$TMP/ctrl/orientation` 读取，默认 `normal`
   - 实现 `ClaimAccelerometer` / `ReleaseAccelerometer` 并记录计数；方向文件变化时发 `PropertiesChanged`
6. 启动：
   `gnome-shell --headless --wayland --wayland-display=srm-v04 --virtual-monitor 1280x800`
7. 读取 DisplayConfig：
   `gdbus call --session --dest org.gnome.Mutter.DisplayConfig --object-path /org/gnome/Mutter/DisplayConfig --method org.gnome.Mutter.DisplayConfig.GetCurrentState`
   （并用 gjs 解析同类型 `(ua((ssss)a(siiddada{sv})a{sv})a(iiduba(ssss)a{sv})a{sv})` 校验输出）
8. 结束后 trap 终止 shell、mock 与私有 dbus-daemon，检查残留进程/wayland socket。

### 关键命令

```bash
TMP=/tmp/srm-v04-headless.9FSU4V
dbus-run-session -- bash /tmp/srm-v04-harness/run-full.sh

# run-full.sh 内部关键步骤
export XDG_DATA_HOME=$TMP/data XDG_CONFIG_HOME=$TMP/config XDG_CACHE_HOME=$TMP/cache \
       XDG_STATE_HOME=$TMP/state XDG_RUNTIME_DIR=$TMP/runtime HOME=$TMP/home \
       GSETTINGS_BACKEND=keyfile SRM_CTRL_DIR=$TMP/ctrl
glib-compile-schemas $TMP/data/gnome-shell/extensions/surface-rotation-manager@local/schemas
gsettings set org.gnome.shell enabled-extensions "['surface-rotation-manager@local', 'srm-v04-probe@local']"
dbus-daemon --session --nopidfile --nosyslog --address=unix:path=$TMP/system_bus --fork --print-pid
export DBUS_SYSTEM_BUS_ADDRESS=unix:path=$TMP/system_bus
gjs -m /tmp/srm-v04-harness/mock-sensor-proxy.js &
gnome-shell --headless --wayland --wayland-display=srm-v04 --virtual-monitor 1280x800 &
gdbus call --session --dest org.gnome.Mutter.DisplayConfig \
  --object-path /org/gnome/Mutter/DisplayConfig \
  --method org.gnome.Mutter.DisplayConfig.GetCurrentState
```

## 2. 验证结果

| # | 场景 | 结果 | 证据 |
|---|---|---|---|
| 1 | user 模式加载 | **已验证（通过）**：扩展 `ACTIVE`，无扩展 JS 错误 | `status1`: `lookupState:"ACTIVE"`, `lookupError:""`；Shell 日志 `[surface-rotation-manager] enabled` |
| 2a | A 闸门态激活与 ClaimAccelerometer | **已验证（通过）**：headless 本身 `touch_mode=false`、`mutter=unmanaged`；路线 B 激活并认领 | `status1`: `snapshot.policy="blocked-by-touch-mode"`, `touchMode:false`, `mutter:"unmanaged"`, `health=S_LIMITED_BY_POLICY`；`rotationStatus`: `active:true, claimed:true, baseline:0, appliedTransform:0`；mock `CLAIM count=2`（16:11:16.618，紧接 16:11:16.476 enabled） |
| 2b | 方向变化 → temporary apply；不写 monitors.xml；transform 反映目标值 | **已验证（通过）** | 方向文件 `normal→left-up`；mock 发 `ORIENTATION left-up`；`status2`: `appliedTransform:1, baseline:0, active:true, claimed:true`；`gdbus GetCurrentState` 逻辑显示器 `transform=uint32 1`；隔离 `$XDG_CONFIG_HOME/monitors.xml` 不存在，真实 `/home/dingan/.config/monitors.xml` 全程不存在 |
| 2c | 锁屏（push `unlock-dialog`）后停用/release/还原 | **已验证（通过）** | `LOCK before=user → after=unlock-dialog`；Shell `[surface-rotation-manager] disabled`；`status3`: `lookupState:"INACTIVE"`, `saved rotationStatus.active:false, claimed:false, reason:"destroyed", appliedTransform:0, baseline:0`；mock `RELEASE count=2`（16:11:21.873）；`gdbus GetCurrentState` transform 由 1 还原为 `uint32 0` |
| 2c' | 解锁后重新启用，方向仍为 left-up | **已验证（补充）** | `UNLOCK before=unlock-dialog → after=user`；扩展重新 `enabled`/`ACTIVE`；`status4`: `active:true, claimed:true, appliedTransform:1, baseline:0`；`gdbus GetCurrentState` transform=`uint32 1`；mock `CLAIM count=3`（16:11:24.366） |
| 2c'' | `disableExtension` 路径停用/release/还原 | **已验证（通过）** | `DISABLE result=true`；Shell `[surface-rotation-manager] disabled`；`status5`: `lookupState:"INACTIVE"`, `saved rotationStatus.active:false, claimed:false, reason:"destroyed", appliedTransform:0, baseline:0`；mock `RELEASE count=3`（16:11:27.485）；`gdbus GetCurrentState` transform 由 1 还原为 `uint32 0` |
| 2d | 多逻辑显示器场景 | **未覆盖（headless 仅单虚拟显示器 Meta-0）** | 本次 headless 未能创建多逻辑显示器；`buildTemporaryRotation` 的 `{error:'multi-monitor'}` 拒绝由 `tests/rotationController.test.js` 单测覆盖（本次未新增 headless 验证） |

### Mock 认领计数归因说明

mock 日志在扩展启用前出现一次 `CLAIM count=1` / `RELEASE count=1`（16:11:13.672 / 16:11:13.891，早于扩展 `enabled` 16:11:16.476），不是路线 B 行为（疑似隔离 Shell/Mutter 启动期自身访问 SensorProxy）。扩展启用后的 `CLAIM count=2`（16:11:16.618）与 `status1` 的 `claimed:true` 对应路线 B 认领；锁屏/disable 时 `RELEASE count=2/3` 与 `claimed:false` 及 transform 还原对应。

## 3. 关键日志摘录

### Shell/扩展日志（隔离 headless 的 stdout/stderr，等价 journal 捕获）

```text
16:11:16.350 [v04-probe] ENABLED mode=user target=undefined
16:11:16.476 [surface-rotation-manager] enabled
16:11:16.613 [surface-rotation-manager] state: none -> S_LIMITED_BY_POLICY (event; hardware=present sensor=live mutter=unmanaged policy=blocked-by-touch-mode lock=false)
16:11:18.586 [v04-probe] STATUS {"tag":"status1","sessionMode":"user","lookupPresent":true,"lookupState":"ACTIVE","lookupError":"","lookupErrors":null,"lookupHasStateObj":true,"currentStateObjController":"present","savedLastHealthState":"S_LIMITED_BY_POLICY","snapshot":{"hardware":"present","sensor":"live","sensorValue":"normal","mutter":"unmanaged","policy":"blocked-by-touch-mode","lock":false,"touchMode":false},"rotationStatus":{"active":true,"claimed":true,"reason":null,"lastError":null,"appliedTransform":0,"baseline":0,"failureCount":0,"stoppedReason":null}}
16:11:21.412 [v04-probe] STATUS {"tag":"status2","sessionMode":"user","lookupPresent":true,"lookupState":"ACTIVE","lookupError":"","lookupErrors":null,"lookupHasStateObj":true,"currentStateObjController":"present","savedLastHealthState":"S_LIMITED_BY_POLICY","snapshot":{"hardware":"present","sensor":"live","sensorValue":"left-up","mutter":"unmanaged","policy":"blocked-by-touch-mode","lock":false,"touchMode":false},"rotationStatus":{"active":true,"claimed":true,"reason":null,"lastError":null,"appliedTransform":1,"baseline":0,"failureCount":0,"stoppedReason":null}}
16:11:21.812 [v04-probe] LOCK before=user
16:11:21.839 [v04-probe] LOCK after=unlock-dialog
16:11:21.844 [surface-rotation-manager] disabled
16:11:23.852 [v04-probe] STATUS {"tag":"status3","sessionMode":"unlock-dialog","lookupPresent":true,"lookupState":"INACTIVE","lookupError":"","lookupErrors":null,"lookupHasStateObj":true,"currentStateObjController":"null","savedLastHealthState":"S_LIMITED_BY_POLICY","snapshot":{"hardware":"present","sensor":"live","sensorValue":"left-up","mutter":"unmanaged","policy":"blocked-by-touch-mode","lock":false,"touchMode":false},"rotationStatus":{"active":false,"claimed":false,"reason":"destroyed","lastError":null,"appliedTransform":0,"baseline":0,"failureCount":0,"stoppedReason":null}}
16:11:24.248 [v04-probe] UNLOCK before=unlock-dialog
16:11:24.294 [v04-probe] UNLOCK after=user
16:11:24.315 [surface-rotation-manager] enabled
16:11:24.365 [surface-rotation-manager] state: none -> S_LIMITED_BY_POLICY (event; hardware=present sensor=live mutter=unmanaged policy=blocked-by-touch-mode lock=false)
16:11:27.261 [v04-probe] STATUS {"tag":"status4","sessionMode":"user","lookupPresent":true,"lookupState":"ACTIVE","lookupError":"","lookupErrors":null,"lookupHasStateObj":true,"currentStateObjController":"present","savedLastHealthState":"S_LIMITED_BY_POLICY","snapshot":{"hardware":"present","sensor":"live","sensorValue":"left-up","mutter":"unmanaged","policy":"blocked-by-touch-mode","lock":false,"touchMode":false},"rotationStatus":{"active":true,"claimed":true,"reason":null,"lastError":null,"appliedTransform":1,"baseline":0,"failureCount":0,"stoppedReason":null}}
16:11:27.460 [v04-probe] DISABLE before=ACTIVE mode=user
16:11:27.462 [v04-probe] DISABLE result=true
16:11:27.469 [surface-rotation-manager] disabled
16:11:30.070 [v04-probe] STATUS {"tag":"status5","sessionMode":"user","lookupPresent":true,"lookupState":"INACTIVE","lookupError":"","lookupErrors":null,"lookupHasStateObj":true,"currentStateObjController":"null","savedLastHealthState":"S_LIMITED_BY_POLICY","snapshot":{"hardware":"present","sensor":"live","sensorValue":"left-up","mutter":"unmanaged","policy":"blocked-by-touch-mode","lock":false,"touchMode":false},"rotationStatus":{"active":false,"claimed":false,"reason":"destroyed","lastError":null,"appliedTransform":0,"baseline":0,"failureCount":0,"stoppedReason":null}}
```

扩展相关日志中未见 `JS ERROR` / `TypeError` / `ReferenceError` 或扩展加载错误；`lookupError` 为空字符串。

### Mock SensorProxy 日志

```text
[16:11:13.672531] [mock-proxy] CLAIM count=1 orientation=normal
[16:11:13.891116] [mock-proxy] RELEASE count=1 orientation=normal
[16:11:16.618042] [mock-proxy] CLAIM count=2 orientation=normal
[16:11:18.869533] [mock-proxy] ORIENTATION left-up claims=2 releases=1
[16:11:21.873923] [mock-proxy] RELEASE count=2 orientation=left-up
[16:11:24.366743] [mock-proxy] CLAIM count=3 orientation=left-up
[16:11:27.485842] [mock-proxy] RELEASE count=3 orientation=left-up
```

### `gdbus` GetCurrentState

stage0（初始，normal）与 stage2（锁屏后）及 stage4（disable 后）逻辑显示器 transform 为 `uint32 0`；stage1（方向 left-up）与 stage3（解锁重启用）为 `uint32 1`。

```text
# stage1
(uint32 2, [(('Meta-0', 'MetaVendor', 'MetaVirtualMonitor', '0x00'), [('1280x800@60.000', 1280, 800, 60.0, 1.0, [1.0, 1.25, 1.3333333730697632, 1.6666666269302368], {'is-current': <true>, 'is-preferred': <true>})], {...})], [(0, 0, 1.0, uint32 1, true, [('Meta-0', 'MetaVendor', 'MetaVirtualMonitor', '0x00')], @a{sv} {})], {...})
# 解析结果
{"serial":2,"logicalMonitors":[{"x":0,"y":0,"scale":1,"transform":1,"primary":true,"connectors":["Meta-0"]}]}
```

### 隔离与清理确认

```text
# monitors.xml（临时 XDG_CONFIG_HOME 与真实 ~/.config 均不存在）
ls: 无法访问 '/tmp/srm-v04-headless.9FSU4V/config/monitors.xml': 没有那个文件或目录
ls: 无法访问 '/home/dingan/.config/monitors.xml': 没有那个文件或目录

# 结束清理后
CLEANUP: wayland sockets remaining:
(空)
CLEANUP: remaining harness/dbus/gnome-shell processes:
(无 shell/mock/harness 残留)
ps -p <shell-pid> => shell process gone
```

注：`/tmp/srm-v04-headless.9FSU4V` 与 `/tmp/srm-v04-harness/` 为本次实验临时文件，仅位于 `/tmp`；未写入仓库（本文件除外）。隔离 Shell 启动前期的 `org.freedesktop.login1` / GDM / Polkit / portal 告警属于无真实会话服务的预期环境噪声，与本扩展无关。

## 4. 结论

### 已验证（隔离 headless）
- V0.4 路线 B 代码复制到临时 XDG_DATA_HOME 后，在 `user` 模式被 Shell 加载为 `ACTIVE`，日志有 `[surface-rotation-manager] enabled`，无扩展 JS 错误。
- headless A 闸门态（`touch_mode=false`、Mutter 未托管、Policy `blocked-by-touch-mode`、`S_LIMITED_BY_POLICY`）下，路线 B 自动激活并 `ClaimAccelerometer` 成功（`active:true, claimed:true`）。
- 收到 `PropertiesChanged` 方向 `normal → left-up` 后，应用 temporary 布局，`GetCurrentState` transform 变为 `uint32 1`；`monitors.xml` 在隔离配置目录与真实 `~/.config` 均未创建（全程不存在，无哈希变化）。
- 锁屏（push `unlock-dialog`，Shell 因 `session-modes: ["user"]` 停用扩展）与显式 `disableExtension` 两条路径均使路线 B 停用：`active:false, claimed:false`, mock 收到 `ReleaseAccelerometer`，DisplayConfig transform 由 1 还原为 0。
- 解锁回到 user 后扩展重新启用，路线 B 再次激活并应用 left-up transform 1。
- 清理后无残留 headless shell/mock/私有 dbus 进程，隔离 XDG_RUNTIME_DIR 内无 wayland socket 残留。

### 未覆盖 / 待真机
- **多逻辑显示器**：headless 仅创建单虚拟显示器 `Meta-0`，未覆盖多屏场景；仅由单测 `buildTemporaryRotation`（`multi-monitor` 拒绝）覆盖。
- **真实硬件传感器方向变化与触摸坐标映射**：本隔离验证用 mock SensorProxy 驱动方向，未接真实 `iio-sensor-proxy` / 加速度计；旋转后触摸屏坐标、OSK/指针命中、真实物理旋转仍需真机 F 系列验收。
- **真实锁屏 UI 与真实会话生命周期**：本次通过 `Main.sessionMode.pushMode('unlock-dialog')` 模拟锁屏模式并触发 Shell 扩展停用；真机锁屏/挂起/唤醒及真实 iio-sensor-proxy 并发认领行为仍待真机回归（T-4 已另证并发认领不破坏 Mutter）。

### 缺陷
本次隔离 headless 验证未发现路线 B 功能缺陷；无需修改仓库代码（仅新增本结果文件）。
