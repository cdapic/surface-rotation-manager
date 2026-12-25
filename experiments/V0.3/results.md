# V0.3 验收记录（代理重启）

环境：Surface Go 2 / Fedora 45 / GNOME Shell 51.2 / Wayland
日期：2026-12-24
状态：**实现完成并真机验收通过**（2026-12-24；含离机与真机会话两阶段）

## 1. 已完成的验证

| 项 | 方式 | 结果 |
|---|---|---|
| 单元测试 | `./scripts/check.sh` | 通过：healthModel 41 + recovery 226（含 V0.3 restart 新增 111 项）+ privileged 31；metadata/JS 语法/shell 语法全部通过 |
| 隔离 headless GNOME Shell 51.2 | `dbus-run-session` + 临时 `XDG_DATA_HOME`/`XDG_CONFIG_HOME` + `GSETTINGS_BACKEND=keyfile` + `gnome-shell --headless --wayland --wayland-display=srm-v03 --virtual-monitor 1280x800`（同代码副本 + 临时探针扩展 `srm-v03-probe@local`，未触碰真实会话） | 扩展加载 `ACTIVE`、四层探测与归并正常；菜单项就位；规则未安装时 `privileged` 返回 `denied`（未发 D-Bus）；A 闸门限制态 `recovery.restartSensorProxy()` 返回 `skipped`；诊断报告含受限规则状态行；无新增 JS 错误 |

### 1.1 隔离 Shell 原始输出（节选）

```
[surface-rotation-manager] enabled
[surface-rotation-manager] state: none -> S_LIMITED_BY_POLICY (event; hardware=present sensor=live mutter=unmanaged policy=blocked-by-touch-mode lock=false)
[v03-probe] MENU ["整体状态：策略限制（非故障）","加速度计：正常（已检测到加速度计）","方向数据：数据在更新（normal）","Mutter 管理：未接管","策略：被 touch-mode 限制","方向锁定：关","自动旋转","重新认领加速度计","重启传感器代理","复制诊断报告","本机无 SW_TABLET_MODE 开关，GNOME 原生自动旋转需拔掉 Type Cover；重新认领不会解除该限制。"]
[v03-probe] RESTART_ITEM 重启传感器代理
[v03-probe] PRIVILEGED {"ok":false,"code":"denied","detail":"受限 Polkit 规则未安装（/etc/polkit-1/rules.d/50-surface-rotation-manager.rules）：请由管理员执行 scripts/install-privileged.sh。"}
[v03-probe] RECOVERY {"action":"restartSensorProxy","status":"skipped","detail":"受 touch-mode 策略限制（非代理故障），重启传感器代理不会解除该限制。","next":"请复制诊断报告。","before":"live","after":"live"}
[v03-probe] REMAINING 3
[v03-probe] DIAG_HAS_POLKIT_LINE true
```

对照验收项：
- F-2.7（未安装规则路径）：`PRIVILEGED` → `denied`，未发起 systemd D-Bus 调用（无认证框、无静默）；detail 指向安装脚本。
- F-2.10（A 闸门限制跳过）：`RECOVERY` → `skipped`，原因正确，剩余次数仍为 3。
- F-3.5 菜单项：`重启传感器代理` 位于 `重新认领加速度计` 之后。

## 2.5 真机阶段 1（规则安装后，2026-12-24 23:44–23:48）

此时真实会话仍运行 V0.2 扩展代码（未重登）；用相同仓库代码的隔离 headless Shell（指向真实 system bus）与独立 `gjs` 调用 `privileged.js` 完成真实重启验证：

| 项 | 结果 | 证据 |
|---|---|---|
| 规则安装 | 通过 | `install-privileged.sh --check` → 已安装，限定 `iio-sensor-proxy.service` 的 `restart`；root:root 0644；polkitd 无报错 |
| F-2.7 授权路径 | **通过（真机）** | 23:44:54 扩展路径 `privileged restartSensorProxy accepted`（无密码/无弹窗），systemd `Stopping…Stopped…Started`，`MainPID 101371→179076`；23:48:04 独立调用再次通过（→180561） |
| F-2.7 无规则拒绝路径 | 通过（隔离 Shell，规则安装前） | 23:38 `PRIVILEGED {"ok":false,"code":"denied"}`，无 D-Bus 调用；detail 指向 `install-privileged.sh` |
| F-2.8 结果与刷新 | **通过（真机，隔离 Shell 内新代码 + 真实 system bus）** | 动作返回 `partial`（1042 ms），扩展状态 23:44:54 `S_LIMITED_BY_POLICY→S_DEGRADED_UNKNOWN`、23:44:55 `→S_LIMITED_BY_POLICY`；`before/after` 快照齐全；剩余次数 3→2 |
| F-2.9 重启后验证（partial 路径） | **通过（真机机制 + 合成 before 态）** | 当前真机为 A 闸门态，`before` 以合成 `S_DEGRADED_CLAIM` 快照注入，动作与 `after` 均为真实系统结果：`after = S_LIMITED_BY_POLICY` → `partial`；`success` 路径仍由单测覆盖（真机 B 闸门需复现挂起/锁屏流程） |
| F-2.10 前置跳过（A 闸门） | **通过（隔离 Shell + 单测）** | `RECOVERY {"status":"skipped","detail":"受 touch-mode 策略限制（非代理故障）…"}`，剩余保持 3 |
| 真实重启后的系统状态 | 无新增认领失败 | 真实会话 `claim_fail_count` 保持 4（历史 14:41–17:23 四条），23:44 后无新增 `Failed to claim accelerometer` |
| 新发现：A 闸门态重启后方向值 `'undefined'` | 已归因、已修显示 | proxy 无认领客户端时输出哨兵 `'undefined'`；隔离 Shell（`touch_mode=true`）期间有方向值、退出后回到 `'undefined'`；真实会话 Mutter 未自动重新 Claim；真实翻转 `orientation-lock`（true 1 s → false）后 23:50:49 起 `normal` 恢复（重新认领有效）；`describeLayers` 已过滤该哨兵（补 5 项断言） |

## 2.6 真机阶段 2：重登后真实会话 UI 验收（2026-12-24 23:53–23:54）

重登后真实会话 `gnome-shell[184037]` 加载新扩展（`ACTIVE`，`GetExtensionErrors` 为空）；临时驱动 `srm-v03-ui@local` 通过菜单回调路径触发并在随后移除（`enabled-extensions` 恢复原 14 项、目录已删）。

| # | 项 | 结果 | 证据 |
|---|---|---|---|
| F-3.5 | 菜单项与引导文案 | **通过（真机）** | `[v03-ui] RESTART_ITEM "重启传感器代理"`；菜单顺序 `自动旋转 → 重新认领加速度计 → 重启传感器代理 → 复制诊断报告`；图标 `rotation-locked-symbolic`（A 闸门态） |
| F-2.10 | 健康/A 闸门/无硬件前置跳过 | **通过（真机 A 闸门 + 单测）** | 步骤 A：`重启传感器代理：跳过（S_LIMITED_BY_POLICY → S_LIMITED_BY_POLICY） — 受 touch-mode 策略限制（非代理故障），重启传感器代理不会解除该限制。；建议：请复制诊断报告。` 剩余次数保持 3，无重启调用 |
| F-2.7 | 授权路径（真实会话） | **通过（真机）** | 步骤 B：23:53:55 `privileged restartSensorProxy accepted`，无密码/无弹窗；systemd `Stopping…Stopped…Starting…Started`，`MainPID 180561 → 185517`，`ActiveEnterTimestamp 23:53:55` |
| F-2.8 | 结果行与前后快照 | **通过（真机）** | 结果行 `重启传感器代理：部分成功（S_DEGRADED_CLAIM → S_LIMITED_BY_POLICY） — 已重启传感器代理并恢复认领，但仍受 touch-mode 策略限制（原生自动旋转需拔掉 Type Cover）。；建议：拔掉 Type Cover 后原生自动旋转可用。`；`elapsedMs=1212`；`remaining=2`；菜单项更新为 `重启传感器代理（本会话剩余 2 次）` |
| F-2.9 | partial 路径（真实重启 + 真实 after） | **通过（真机 + 合成 before 态）** | 当前真机为 A 闸门态，驱动以合成 `S_DEGRADED_CLAIM` 快照注入 before；动作、总线监视、稳定轮询与 after 均为真实系统结果（`after=S_LIMITED_BY_POLICY`）。`success` 路径由单测覆盖（真机 B 闸门需锁屏+挂起复现） |
| 显示修正 | `'undefined'` 哨兵不显示 | **通过（真机）** | 步骤 B 后快照 `sensor.value='undefined'`，菜单行显示 `方向数据：数据在更新`（无字面量 `undefined`） |
| 清理 | 无残留 | **通过** | 驱动目录已删；`enabled-extensions` 恢复：`['background-logo@fedorahosted.org','touchup@mityax','kimpanel@kde.org','kimpanel-osk-bridge@chenxiex.github.io','appindicatorsupport@rgcjonas.gmail.com','apps-menu@gnome-shell-extensions.gcampax.github.com','launch-new-instance@gnome-shell-extensions.gcampax.github.com','user-theme@gnome-shell-extensions.gcampax.github.com','blur-my-shell@aunetx','clipboard-indicator@tudmotu.com','unite@hardpixel.eu','fildemGMenu@gonza.com','osk-gate-observer@local','surface-rotation-manager@local']`；扩展错误为空 |
| 系统安全 | 无新增认领失败 | **通过** | 23:44 后无新增 `Failed to claim accelerometer`（总 count 保持 4 条历史：14:41–17:23） |
| 步骤 C 备注 | 未触发冷却（因前置跳过优先） | 记录 | 步骤 C 立即再点在 A 闸门态被状态前置检查跳过（detail 同步骤 A），未走到冷却分支；同动作 60 s 冷却、3 次上限、与重认领共享全局 10 s 冷却由单测覆盖（含 busy 与次数路径） |

## 3. 残余与说明

- F-2.9 `success` 路径未在真机复现真实 B 闸门（需锁屏 + 挂起使 proxy 释放后 resume 触发认领超时）；该路径与回滚/上限/冷却由 `tests/recovery.test.js`（226 项）与 `tests/privileged.test.js`（31 项）覆盖。
- 真机 A 闸门态（插盖）重启代理后 `AccelerometerOrientation='undefined'`（Mutter 不自动认领）；真实翻转 `orientation-lock`（23:50:48 true→false）后 23:50:49 起恢复 `normal`（`docs/00-baseline.md` §13）。
- 观测到 A 闸门态重启后菜单「方向数据」按 `live`→`stale` 计时展示，数值哨兵已隐藏。

## 4. 复验说明

- 单测命令：`./scripts/check.sh`（healthModel 46 + recovery 226 + privileged 31）。
- 离机隔离 Shell 验证用仓库代码逐文件副本；真机阶段 2 用同步到 `~/.local/share/gnome-shell/extensions/surface-rotation-manager@local` 的同代码副本（`diff` 一致）。
