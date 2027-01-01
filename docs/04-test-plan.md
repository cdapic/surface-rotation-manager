# 测试计划

> 本计划分两类：
> **T 系列 = 台架/对照实验**（在开发前完成，用于坐实假设）
> **F 系列 = 功能验收**（每个版本开发完成后执行）

---

## 1. T 系列：台架与对照实验

### T-0【最高优先级】A 闸门对照实验

**目的**：坐实 H2——拔掉 Type Cover 后，GNOME 原生自动旋转是否真的完全恢复。

**这是全项目的关键实验**：如果拔盖后原生路径完全正常，
那么本项目 V0.x 的定位就非常清晰（"状态监控 + 恢复 + 引导"）；
如果拔盖后**仍然**不转，说明还有第三个未知因素，方案需重估。

**前置**：充电（避免再次耗尽）。

**实验矩阵**：

| # | Type Cover | 场景 | 采集项 | 期望 |
|---|---|---|---|---|
| T-0.1 | 插着 | 静止 | touch-mode / PanelOrientationManaged / AccelerometerOrientation / 是否旋转 | touch-mode=false；Managed=false；不转 |
| T-0.2 | 插着 | 倾斜 90° | 同上 | 仍不转 |
| T-0.3 | **拔掉** | 静止 | 同上 | **touch-mode=true**；Managed=? |
| T-0.4 | **拔掉** | 倾斜 90° | 同上 | **是否旋转？** |
| T-0.5 | **拔掉** | 睡眠→唤醒 | 同上 | 认领是否失败？ |
| T-0.6 | 插着 | 睡眠→唤醒 | 同上 | 认领失败复现？ |

**采集命令**（每次采样执行一遍）：

```bash
# touch-mode（从扩展日志读，或用 observer 扩展）
tail -f ~/.cache/surface-rotation-manager/touchmode.log

# Mutter 托管状态
gdbus call --session --dest org.gnome.Mutter.DisplayConfig \
  --object-path /org/gnome/Mutter/DisplayConfig \
  --method org.freedesktop.DBus.Properties.Get \
  org.gnome.Mutter.DisplayConfig PanelOrientationManaged

# 传感器方向
gdbus call --system --dest net.hadess.SensorProxy \
  --object-path /net/hadess/SensorProxy \
  --method org.freedesktop.DBus.Properties.GetAll net.hadess.SensorProxy

# 当前 transform
gdbus call --session --dest org.gnome.Mutter.DisplayConfig \
  --object-path /org/gnome/Mutter/DisplayConfig \
  --method org.gnome.Mutter.DisplayConfig.GetCurrentState

# 认领失败
journalctl -b | grep -c "Failed to claim accelerometer"
```

**判据**：

| 结果 | 结论 | 对方案的影响 |
|---|---|---|
| T-0.4 旋转了 | A 闸门是唯一障碍，拔盖即恢复 | V0.x 定位成立；引导文案明确写"拔盖" |
| T-0.4 不转 | 有第三因素 | 需在 T-0.4 后追加诊断，方案需增补 |
| T-0.3 Managed=false | touch-mode 变了但仍未托管 | 说明还有别的闸门，需深挖 |

**关联**：T-0.5/T-0.6 同时验证 B 闸门在 resume 时的复现率。

---

### T-1 认领超时根因（坐实 H1）

**目的**：确认"首个采样延迟"是否真是 25 秒超时的原因。

**步骤**：

1. 开启代理 debug 日志：
   ```bash
   sudo systemctl edit iio-sensor-proxy
   # [Service]
   # Environment=G_MESSAGES_DEBUG=all
   sudo systemctl daemon-reload && sudo systemctl restart iio-sensor-proxy
   ```
2. 记录 resume 时刻 `T_resume`
3. 每次 resume 后，每 1 s 采样一次 `in_accel_x_raw` 与 `in_accel_z_raw`，记录首次变化时刻 `T_first`
4. 记录 `Failed to claim accelerometer` 时刻 `T_fail`
5. 判定：
   - `T_first - T_resume > 25s` → **H1 成立**
   - `T_first - T_resume <= 25s` 但仍超时 → H1 **不成立**，需另找原因

**同时观察**代理日志中 `Buffer '/dev/iio:device3' did not have data within 0.5s` 类消息。

**产出**：写入 baseline 的 §7，作为 B 闸门的定性结论。

---

### T-2 代理重启后能否恢复认领（回答 Q5）

**步骤**：

1. 复现故障会话（有认领失败日志）
2. `sudo systemctl restart iio-sensor-proxy`
3. 观察 Mutter 是否重新认领：
   - 代理日志中是否出现 Mutter 的新 Claim
   - `Failed to claim` 是否再次出现
   - `buffer/enable` 是否变为 1

**判据**：

| 结果 | 含义 | UI 动作 |
|---|---|---|
| Mutter 重新认领成功 | 重启代理有效 | 保留该动作 |
| Mutter 再次超时 | 重启代理**对本故障无效** | 该动作须标注"仅在代理自身异常时有用"，或移除 |

---

### T-3 代理重启后的自动认领路径（mutter 源码验证）

**目的**：确认 `iio_sensor_vanished_cb` → `iio_sensor_appeared_cb` 是否真的导致重新 Claim。

**步骤**：源码已确认 `should_claim` 会翻转（`03-state-machine.md` §4.1）。
但代理侧是**全新进程**，首个认领者会走"回包延迟"分支 → 需实测是否又超时。

**与 T-2 合并执行。**

---

### T-4 路线 B 前置验证（坐实 H4）— 已验证（2026-12-25，结果见 `docs/00-baseline.md` §15 与 `experiments/T-4/results.md`）

**目的**：确认扩展自建 SensorProxy 认领不会破坏 Mutter 的认领。

**步骤**：

1. 正常会话（认领成功），记录 Mutter 的认领状态
2. 写一个最小测试扩展：自建 `Gio.DBusProxy`（system bus）→ `ClaimAccelerometer`
3. 观察：
   - Mutter 是否仍能正常旋转（拔盖状态下倾斜屏幕）
   - 代理 `clients[]` 表中是否同时存在两个 sender
   - Mutter 的 `orientation-changed` 信号是否仍在触发

**判据**：Mutter 认领不受影响 → 路线 B 可行。

---

### T-5 临时旋转是否写盘（坐实 H5）— 已验证（2026-12-25，结果见 `docs/00-baseline.md` §14 与 `experiments/T-5/results.md`）

**附加判据（实现时）**：GNOME 51.2 `GetCurrentState` 返回 v2 logical monitors 类型（`a(iiduba(ssss)a{sv})`），`ApplyMonitorsConfig` 只接受旧布局 `a(iiduba(ssa{sv}))`；monitor 的 `mode_name` 从 `monitors` 段 `is-current=true` 项取。临时旋转后需确认触摸坐标跟随（V0.4 交互验收）。

**步骤**：

1. 记录 `~/.config/monitors.xml` 的 mtime 与内容 hash
2. 执行一次 `ApplyMonitorsConfig(method=temporary)`
3. 再检查 mtime 与 hash

**判据**：不变 → temporary 模式安全。

---

### T-6 GNOME Auto Rotate 开关可见性（坐实 H3）

**步骤**：拔/插 Type Cover，打开快速设置，观察 "Auto Rotate" 项是否出现/消失。

**判据**：插盖时消失 → 确认。可据此优化引导文案（"该开关因 tablet-mode 不可用而隐藏"）。

---

## 2. F 系列：功能验收

### F-1 状态探测正确性

| # | 用例 | 步骤 | 期望 |
|---|---|---|---|
| F-1.1 | 四层状态一致 | 扩展显示的每一项 vs 命令行直查 | 逐项相同 |
| F-1.2 | 方向数据新鲜度 | 静置 60 s 后观察 | Sensor 层显示 `stale`（60 s 未变化）；整体状态按归并规则（Mutter=managed 时仍 `S_OK`） |
| F-1.3 | 探测不干扰 | 探测期间 Mutter 认领状态 | 不变 |
| F-1.4 | 探测失败降级 | 断开代理 / 制造异常 | `DEGRADED_UNKNOWN`，保留上次快照 |

### F-2 恢复动作

| # | 用例 | 期望 |
|---|---|---|
| F-2.1 | 重认领生效 | 在已复现故障的会话中执行后，无新增认领失败（历史 journal 计数不回溯清零）；整体状态改善为 `S_OK` 且方向数据恢复（受 A 闸门限制时为 `partial`） |
| F-2.2 | 保留原锁定状态 | 预置 `orientation-lock=true` → 恢复后仍为 `true` |
| F-2.3 | 回滚 | 人为制造中途失败 → `orientation-lock` 回到原值 |
| F-2.4 | 幂等 | 连续执行两次 → 第二次返回 `skipped`（状态已健康） |
| F-2.5 | 冷却 | 60 s 内重复点击 → `skipped` |
| F-2.6 | 次数上限 | 第 4 次 → `skipped` 且提示上限 |
| F-2.7 | 代理重启授权 | 受限 Polkit：规则未安装 → 本地预检直接 `failure`（不发 D-Bus、不弹认证框、含安装脚本指引）；已安装但会话非 active → `failure`；已安装且 active → 无密码弹窗成功重启 |
| F-2.8 | 恢复后验证 | 执行后自动刷新并展示 before/after；重启路径按有界轮询判定最终状态 |
| F-2.9 | 代理重启路径 | `DEGRADED_CLAIM`/`BROKEN_SENSOR`/`DEGRADED_UNKNOWN` 下重启后 Mutter 重新认领 → `success`（拔盖）/ `partial`（插盖 A 闸门）；代理 12 s 内未重新出现 → `failure` |
| F-2.10 | 代理重启前置跳过 | `S_OK` / `S_LIMITED_BY_POLICY` / `S_BROKEN_HARDWARE` 点击 → `skipped`，无 D-Bus 调用；次数上限 3、同动作 60 s、与重认领共享全局 10 s 冷却 |

### F-3 UI

| # | 用例 | 期望 |
|---|---|---|
| F-3.1 | 图标分层 | 6 种整体状态 → 6 个图标（见 `01-requirements.md` §6.1；不混淆故障与限制）；诊断详情层图标只表状态类型（受限/正常/警示/错误/未知） |
| F-3.2 | 引导文案 | 一级显示一句动作（`LIMITED_BY_POLICY`：`拔掉 Type Cover 即可恢复自动旋转。`），健康态隐藏；长解释不进菜单；无效动作由结果行告知 |
| F-3.3 | 不重复打扰 | 同一故障状态不重复弹提示 |
| F-3.4 | 菜单打开即刷新 | 打开瞬间显示最新状态 |
| F-3.5 | 结果反馈 | 每个动作后显示 success/partial/failure/skipped + 前/后态中文标签 + 原因 + 建议（多行）；一级菜单为两层结构（诊断详情可折叠） |
| F-3.6 | 顶栏位置设置 | prefs 窗口「顶栏 → 图标位置」提供左侧/右侧，默认右侧；选择后立即写入并切换顶栏位置，无需重登；重建指示器后状态图标、菜单与动作剩余次数保持正确，无残留旧按钮。状态（2026-12-28）：用户会话切换与重登加载已实测通过（见 `00-baseline.md` §16）；锁屏/解锁重建与动作剩余次数随全量验收复核 |

### F-4 诊断报告

| # | 用例 | 期望 |
|---|---|---|
| F-4.1 | 完整性 | 报告含四层状态、版本、认领失败日志、代理状态、指针设备列表 |
| F-4.2 | 可粘贴 | 纯文本，粘贴到 issue 无格式破坏 |
| F-4.3 | 隐私 | 不含用户路径以外的敏感信息（当前无网络交互） |

### F-5 生命周期与稳定性

| # | 用例 | 期望 |
|---|---|---|
| F-5.1 | 睡眠唤醒 | 唤醒后立即重新评估状态（system bus `org.freedesktop.login1` `PrepareForSleep(false)` 触发） |
| F-5.2 | 扩展禁用无残留 | 禁用后无遗留 proxy 认领、无异常日志 |
| F-5.3 | 扩展重启 | 禁用再启用后状态正确 |
| F-5.4 | 长时间运行 | 24 h 无内存增长、无卡顿 |
| F-5.5 | 锁屏/解锁 | `session-modes` 正确声明，锁屏时不误报 |

### F-6 路线 B（V0.4）

验收分三层：单测（自动）、隔离 headless（自动）、真机（需用户动手）。

| # | 用例 | 期望 | 状态 |
|---|---|---|---|
| F-6.1 | 方向映射 | `orientationToTransform`：`normal→0`、`left-up→1`、`bottom-up→2`、`right-up→3`、未知→`null` | 单测通过（RB-1） |
| F-6.2 | 激活条件矩阵 | `shouldActivate` 六条件逐条不满足 → 不激活并给对应 `reason` | 单测通过（RB-2 / RB-10） |
| F-6.3 | v2→旧布局 | `buildTemporaryRotation` 单屏重建字段正确；多逻辑显示器返回 `multi-monitor`；无 `is-current` 回退第一 mode；非法 transform 拒绝 | 单测通过（RB-9） |
| F-6.4 | 激活不重复 apply | 目标 transform 等于当前 transform → 不发 `ApplyMonitorsConfig`，`active` 且 `appliedTransform` 正确 | 单测通过（RB-3） |
| F-6.5 | 激活 / 方向跟随 | 激活时 apply 一次；方向事件 `left-up→normal` 依次 apply 1、0；相同 transform 不重复 apply | 单测通过（RB-4 / RB-5） |
| F-6.6 | 停用顺序 | 无接管方且未锁定时先 apply 还原 baseline 再 `ReleaseAccelerometer`；`mutter.managed=true` / `touch_mode=true` → `skipped-native`、`orientation-lock=true` → `skipped-locked`，两者停用时保留 dormant claim（不 release，下次激活复用）；destroy / failure-limit / multi-monitor / broken 立即 release；还原失败不抛出 | 单测通过（RB-6 / RB-7 / RB-11 / RB-14 / RB-15 / RB-16） |
| F-6.7 | 失败上限 | claim / apply 连续失败 3 次 → `stoppedReason='failure-limit'`，后续 `update` 不再尝试 | 单测通过（RB-8） |
| F-6.8 | 隔离 headless | 扩展加载 ACTIVE、无 JS 错误；路线 B 状态可见；未触碰真实会话 | 见 `experiments/V0.4-headless/results.md` |
| F-6.9 | 真机：插盖旋转 | Type Cover 在位、自动旋转开启 → 旋转平板，屏幕按方向旋转 | 通过（真机 `apply transform=1`、屏幕跟随） |
| F-6.10 | 真机：触摸坐标跟随 | 旋转后触摸位置与屏幕内容对应 | 待补充确认 |
| F-6.11 | 真机：锁屏/解锁 | 锁屏时路线 B 停用并释放、transform 还原；解锁后重新接管 | 通过（用户确认锁屏解锁后插拔盖自动旋转正常） |
| F-6.12 | 真机：拔盖让位 | 拔盖后 Mutter 接管，路线 B 停用并跳过还原（不双旋转、不覆盖 Mutter transform） | 通过（横/竖屏拔盖原生跟随，多轮复测） |
| F-6.13 | 真机：方向锁定 | 菜单「自动旋转」关闭 → 停用并冻结当前朝向（不强制回正，与 GNOME 原生一致）；重新打开 → 接管 | 通过（二轮修正后用户确认关→冻结、开→接管可用） |
| F-6.14 | 真机：不写 `monitors.xml` | 全流程 `~/.config/monitors.xml` 不创建 / 哈希不变 | 待复核 |
| F-6.15 | 多显示器 | 接外接屏时路线 B 不启用，菜单显示「未启用（多显示器未启用）」 | 待真机（有条件时） |
| F-6.16 | 真机：菜单与诊断呈现 | 诊断详情出现「路线 B」行；A 闸门接管时标题含「（路线 B 接管）」、引导句为接管说明；诊断报告含「路线 B:」节 | 待目视确认 |
| F-6.17 | T-4.2（可选补验） | B 闸门态下独立 sender 认领能读方向并 apply 临时旋转 | 待真机，脚本 `experiments/T-4/t42-bgate-client.js` |
| F-6.18 | 真机首轮回归复测 | (a) 插盖旋转重新生效；(b) 菜单「自动旋转」关→开 + 拔盖后原生自动旋转仍有效、无需重插拔；(c) 无 `claim failed (…): 已到超时限制` 连续失败 | 部分通过（插盖旋转、关开切换、拔盖都走通）；见 §18.6 |
| F-6.19 | 真机二轮复测 | 插盖旋转到竖屏 → 关自动旋转（冻结，不回正）→ 开 → 拔盖竖屏：原生自动旋转立即生效、无需重插拔；无 `skipped-native` 之外的异常 | 通过（冻结语义 + 后续 keep-claim 修复合入） |
| F-6.20 | 真机三轮复测 | 插盖状态下拔盖→（横/竖屏）原生自动旋转立即生效（`handoff grace` 期后 `released claim (handoff grace)`），无需重插拔、无需重登 | 未通过：拔盖后横→竖不旋转；dbus-monitor 证 Mutter claim 25 ms 成功、代理 30 s 无 PropertiesChanged（读数停摆）→ 改为 keep-claim（§18.8） |
| F-6.21 | 真机四轮复测 | 会话内拔盖/转屏/插回反复多次：原生与路线 B 均能持续跟随；不再出现方向冻结；锁屏/解锁后恢复 | 部分通过：锁屏解锁后正常、大多轮次正常；「竖屏转横屏」约 1/3 偶发不跟随（疑似竖屏固件 SW_TABLET_MODE 抖动，见 KI-3，待观察） |

---

## 3. 兼容性测试矩阵

| 维度 | 取值 | 备注 |
|---|---|---|
| GNOME Shell | 51.2 | 本期唯一目标 |
| 会话类型 | Wayland | GNOME 50+ 仅 Wayland |
| Type Cover | 插 / 拔 | A 闸门的核心变量 |
| 显示器 | 仅内置 eDP-1 / 外接 | 外接时旋转语义不同，需在 F-3 补充用例 |
| 睡眠 | s2idle | 本机实际使用的模式 |

**外接显示器场景**（易被忽略，需专门验证）：
外接显示器接入时，内置屏是否应随倾斜旋转？GNOME 的原生行为是
只旋转 builtin monitor。本项目在有外接显示器时的期望需明确，否则会出现
"接了显示器就疯狂旋转"的投诉。

---

## 4. 测试数据采集脚本

为降低手工成本，建议实现一个开发用脚本（不属于产品）：

```bash
#!/usr/bin/env bash
# collect-state.sh —— 采集一次完整状态，供测试与诊断报告复用
set -uo pipefail

echo "=== 时间 ==="; date -Is
echo "=== 版本 ==="
gnome-shell --version; uname -r
rpm -q mutter iio-sensor-proxy 2>/dev/null

echo "=== Mutter 托管 ==="
gdbus call --session --dest org.gnome.Mutter.DisplayConfig \
  --object-path /org/gnome/Mutter/DisplayConfig \
  --method org.freedesktop.DBus.Properties.Get \
  org.gnome.Mutter.DisplayConfig PanelOrientationManaged 2>&1

echo "=== 代理属性 ==="
gdbus call --system --dest net.hadess.SensorProxy \
  --object-path /net/hadess/SensorProxy \
  --method org.freedesktop.DBus.Properties.GetAll net.hadess.SensorProxy 2>&1

echo "=== orientation-lock ==="
gsettings get org.gnome.settings-daemon.peripherals.touchscreen orientation-lock 2>&1

echo "=== IIO 原始值 ==="
for i in 1 2 3; do
  echo "  $(cat /sys/bus/iio/devices/iio:device3/in_accel_x_raw 2>/dev/null) $(cat /sys/bus/iio/devices/iio:device3/in_accel_y_raw 2>/dev/null) $(cat /sys/bus/iio/devices/iio:device3/in_accel_z_raw 2>/dev/null)"
  sleep 1
done
echo "  buffer/enable=$(cat /sys/bus/iio/devices/iio:device3/buffer/enable 2>/dev/null)"

echo "=== 指针设备（tablet-mode 兜底判定）==="
for e in /sys/class/input/event*; do
  n=$(cat "$e/device/name" 2>/dev/null)
  case "$n" in *"Surface Keyboard Mouse"*|*"Surface Keyboard Touchpad"*) echo "  $n";; esac
done

echo "=== 认领失败 ==="
journalctl -b --no-pager 2>/dev/null | grep "Failed to claim accelerometer" | tail -5
echo "  count=$(journalctl -b --no-pager 2>/dev/null | grep -c 'Failed to claim accelerometer')"
```

**这个脚本同时是诊断报告的数据来源**，避免两处逻辑漂移。

---

## 5. 验收总表

| 版本 | 必须通过 | 关联 |
|---|---|---|
| **前置研究** | T-0、T-2 | 决定 V0.x 范围与文案 |
| **V0.1**（状态监控） | F-1、F-3.1/F-3.2/F-3.4、F-4.1、F-5.1/F-5.5；方向锁定状态查看 | 只读探测（仅复制诊断时写剪贴板） |
| **V0.2**（安全恢复） | F-2.1–F-2.6、F-3.3/F-3.5、F-5.2；方向锁定切换 | 核心价值 |
| **V0.3**（代理重启） | F-2.7–F-2.10、T-2 结论落地 | 需 T-2 支撑；受限 Polkit 规则一次性安装 |
| **V0.4**（路线 B） | F-6.1–F-6.17（单测/headless 已完成部分 + 真机项）；F 系列回归 | 前置 T-4/T-5 已验证；真机项待用户 |

---

## 6. 已知风险与对应测试

| 风险 | 影响 | 缓解 | 验证 |
|---|---|---|---|
| 代理重启反而让认领再超时 | 用户白折腾 | T-2 先验证；不成立则降级该动作 | T-2 |
| 扩展自建认领干扰 Mutter | 路线 B 不可行 | T-4 先验证 | T-4 |
| 恢复操作误改用户锁定状态 | 比原故障更糟 | 读-翻转-还原 + finally 回滚 | F-2.2/F-2.3 |
| 引导文案误导用户反复重试 | 信任崩塌 | 明确区分故障/限制；限制次数 | F-3.2、F-2.6 |
| 外接显示器时旋转异常 | 投诉 | 明确产品语义 | 兼容性矩阵 |
| 频繁探测造成开销 | 体验差 | 事件驱动 + 60 s 兜底 | F-5.4 |
