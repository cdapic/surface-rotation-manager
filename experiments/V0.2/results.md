# V0.2 现场验收记录（2026-12-24）

环境：Surface Go 2 / Fedora 45 / GNOME Shell 51.2 Wayland（会话 9；重新登录后 gnome-shell PID 153286）
安装：`~/.local/share/gnome-shell/extensions/surface-rotation-manager@local`（与仓库文件逐项一致）
原始日志：`experiments/V0.2/acceptance-raw.log`（本地生成，不纳入版本控制；关键证据见下表与 `SRM_ACCEPT` 行）
验收方式：登录后由临时验收驱动 `srm-acceptance-driver@local` 在真实 Shell 内调用菜单项信号（打开菜单、切换开关、点击「重新认领加速度计」）并读取菜单行；驱动已禁用并从扩展目录与 enabled-extensions 移除。

## 安装与加载

- 登出/重登后：`gnome-extensions info` → 已启用 是 / 状态 `ACTIVE`；`GetExtensionErrors` → `(@as [],)`
- 17:23:30 `[surface-rotation-manager] enabled`；初始探测：`hardware=present sensor=live mutter=unmanaged policy=blocked-by-touch-mode lock=false` → `S_LIMITED_BY_POLICY`
- 初始菜单（驱动读取）：图标 `rotation-locked-symbolic`；行「整体状态/加速度计/方向数据/Mutter 管理/策略/方向锁定」+「自动旋转」开关（state=true）+「重新认领加速度计」+「复制诊断报告」+ 底部引导文案

## V0.2 验收项

| # | 验收项 | 结果 | 真机证据/说明 |
|---|---|---|---|
| F-4 | 方向锁定切换 | **通过（真机）** | `TOGGLE_OFF`：lock=true、开关 state=false、结果行 `自动旋转：成功（S_LIMITED_BY_POLICY → S_LIMITED_BY_POLICY） — 自动旋转已关闭（方向锁定已开启）…`；`TOGGLE_ON`：lock=false、开关 state=true、结果行成功；方向锁定行同步（开/关） |
| F-2.1 | 重认领生效 | **通过（真机 partial 路径 + 单测 success 路径）** | 当前真机为 A 闸门限制态（touch_mode=false / mutter unmanaged），三次执行均返回 `partial`：`已触发重新认领，但仍受 touch-mode 策略限制`；动作后无新增 `Failed to claim accelerometer`（17:23:30 后无失败；17:23:23 的一条 `AccessDenied` 来自登录切换瞬间的旧/欢迎屏 gnome-shell[151143]，早于扩展加载）。B 闸门故障下 `S_OK → success` 由单测 SM-10/F-2.4 覆盖 |
| F-2.2 | 保留原锁定状态 | **通过（真机）** | 先关闭自动旋转（lock=true），执行重认领 `RECLAIM_LOCKED` 后 lock 仍为 true、开关 state=false，结果 partial；原锁定状态未被改变 |
| F-2.3 | 回滚 | **通过（单测模拟）** | `tests/recovery.test.js` SM-11（第二次写失败一次 → finally 还原为 true）与 SM-11b（还原也失败 → detail 明确「回滚失败：方向锁定状态可能已被改变」）；真机未人为制造写失败 |
| F-2.4 | 幂等（健康态跳过） | **通过（单测）** | 单测 F-2.4：成功后再次点击 → `skipped`「当前状态健康，无需重新认领」，无额外写入、剩余次数保持 2 |
| F-2.5 | 冷却（60 s） | **通过（真机）** | 首次重认领后立即再次点击 `RECLAIM_COOLDOWN`：`skipped — 同一动作冷却中，请稍后再试（还需 60 s）。`；剩余次数保持 `2`，无新增写入 |
| F-2.6 | 次数上限（3 次） | **通过（真机）** | 间隔 >60 s 执行 3 次 partial（剩余次数行依次 `本会话剩余 2 次`→`1 次`→`已达本会话上限`）；第 4 次立即点击 `RECLAIM_4_LIMIT`：`skipped — 已达本会话恢复次数上限（3/3）…` |
| F-3.1 | 图标分层 | **通过（真机）** | 驱动读取 `icon=rotation-locked-symbolic`（`S_LIMITED_BY_POLICY`），未使用故障类图标 |
| F-3.2 | 引导文案 | **通过（真机）** | 菜单底部文案：`本机无 SW_TABLET_MODE 开关，GNOME 原生自动旋转需拔掉 Type Cover；重新认领不会解除该限制。` |
| F-3.3 | 相同故障不重复提示 | **通过（设计 + 真机无通知）** | 扩展不弹通知（无 Notify 调用），动作结果只更新菜单结果行；重复点击仅返回 skipped 结果行，不产生重复提示 |
| F-3.4 | 菜单打开即刷新 | **通过（真机 + 隔离 Shell）** | 驱动调用 `menu.open()` 后读取 `MENU_OPEN` 菜单行一致；隔离 Shell 日志验证 `menu-open` 触发刷新 |
| F-3.5 | 动作结果反馈 | **通过（真机）** | 各动作结果行均含 status（成功/部分成功/跳过）+ 原因 + `before → after` + 建议；见 `TOGGLE_OFF`/`RECLAIM_LOCKED`/`RECLAIM_COOLDOWN`/`RECLAIM_2`/`RECLAIM_3`/`RECLAIM_4_LIMIT` |
| F-5.2 | 扩展禁用无残留 | **通过（真机）** | `gnome-extensions disable` → 状态 `INACTIVE`，journal `disabled`，`GetExtensionErrors` 为空，lock 保持 false，无新增认领失败；`gnome-extensions enable` → `ACTIVE` + `enabled` + 立即完整探测 `S_LIMITED_BY_POLICY`；临时验收驱动已移除 |

## 备注

- 真机 17:23:23 出现 1 条 `Failed to claim accelerometer: AccessDenied`（gnome-shell[151143]，新会话扩展加载前），属于登录切换瞬态，非本扩展动作导致；17:23:30 后所有动作期间无新增失败。
- 真机当前处于 A 闸门限制态（Type Cover 插着），因此重认领结果均为 `partial`；`success`/健康态 `skipped`/回滚均由单测覆盖。
- 用户反馈菜单文案啰嗦，验收通过后再统一收敛（`memory-bank/progress.md` 待办）。
