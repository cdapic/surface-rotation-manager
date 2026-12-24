# T-6 GNOME Auto Rotate 开关可见性 — 结果

- 日期：2026-12-24 15:47–15:51（CST）
- 方法：用户打开右上角快速设置观察；`scripts/probe-state.py` 1 Hz 同步记录状态；未切换任何开关。
- 数据：`raw.jsonl`、`detached-state.json`、`final-state.json`、`phases.jsonl`

## 1. 结果

| 条件 | touch-mode | PanelOrientationManaged | orientation-lock | 快速设置「自动旋转 / Auto Rotate」开关 |
|---|---|---|---|---|
| 插着 Type Cover | false | false | false | **无** |
| 拔掉 Type Cover | true | true | false | **有** |

用户观察原话：「插盖无，拔盖有。」

## 2. 状态时间线

| 时间 | 状态 |
|---|---|
| 15:47:25 | 起始状态：插盖，`tm=false`、`managed=false`、pointer=2（用户观察：无开关） |
| 15:49:20 → 15:49:21.733 | 拔盖：`tm=true`、`managed=true`、pointer=[]（用户观察：有开关） |
| 15:49:37 → 15:49:38.499 | 快速插回：`tm=true`、`managed=true`、pointer=2（未表示稳定态，随后 15:49:50 再次拔盖） |
| 15:49:50 → 15:49:50.755 | 再次拔盖：`tm=true`、`managed=true`、pointer=[] |
| 15:50:05 → 15:50:06.194 | 插回：`tm=false`、`managed=false`、pointer=2 |

## 3. 结论

- **H3 成立**：插着 Type Cover 时，快速设置中的「自动旋转」开关不显示；拔掉后显示。
- 开关可见性与 `PanelOrientationManaged` 同步：`false` 时无，`true` 时有。用户无法从 UI 区分「被隐藏」与「故障」，验证了需求文档中「开关从 UI 消失」的体验问题。
- 引导文案必须明确：插盖状态下 GNOME 原生自动旋转受限，开关本身不会出现。

## 4. 附注

- 15:49:37 快速插回后至 15:49:50 再次拔盖前，采样显示 pointer 已回位但 `touch-mode` 仍为 `true`/`managed=true`；未等待该瞬态稳定，不作为结论。
- T-6 期间用户报告触控板再次失灵（键盘可用）：已记录到 `docs/05-known-issues.md` KI-1「第二次出现」。
