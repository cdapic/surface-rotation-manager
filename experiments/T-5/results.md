# T-5 临时旋转是否写盘（H5）— 结果

- 日期：2026-12-25 10:57:50–10:57:57（CST）
- 环境：Surface Go 2 / Fedora 45 / GNOME Shell 51.2 / mutter-51.2 / Wayland（内置屏 eDP-1 1920×1280@60）
- 方法：`experiments/T-5/t5-temporary-rotate.js`
  1. 记录 `~/.config/monitors.xml` 状态（存在性/大小/mtime/sha256）
  2. `GetCurrentState` → `ApplyMonitorsConfig(serial, method=1 temporary, logical_monitors transform=1 left-up, properties)` → 读回状态
  3. 2 s 后再读状态与 `monitors.xml`
  4. 同样方式 `transform=0` 还原，2 s 后复读
- 原始记录：`experiments/T-5/raw-t5.txt`

## 1. 结果

| 时点 | `GetCurrentState` transform | serial | `~/.config/monitors.xml` |
|---|---|---|---|
| 操作前 | 0（normal） | 1 | **不存在**（stat ENOENT） |
| `temporary` 应用 transform=1 后 | 1（left-up） | 1 | **不存在** |
| 保持 2 s | 1 | 1 | **不存在** |
| `temporary` 还原 transform=0 后 | 0 | 1 | **不存在** |
| 2 s 后 | 0 | 1 | **不存在** |

- 整个过程中 `~/.config/monitors.xml` 从未被创建（stat/sha256 均为“没有那个文件或目录”），无 mtime/hash 变化可言 → 无写入。
- transform 变化立即反映在 `GetCurrentState`；用同一 temporary 调用改回 0 即恢复。
- 用户目视确认（10:57:50–10:57:57）：内置屏确实旋转约 90° 并在还原后转回。

## 2. GNOME 51.2 API 细节（V0.4 实现必须注意）

- `GetCurrentState` 运行时实际返回的 logical monitors 类型是 **v2 布局**：
  `a(iiduba(ssss)a{sv})`（monitor 身份 4 元组 + 每 logical monitor 属性），而 introspect 声明仍写旧类型。
- `ApplyMonitorsConfig` 服务端仍只接受 **旧布局**：
  `(u serial, u method, a(iiduba(ssa{sv})) logical_monitors, a{sv} properties)`，其中每个 monitor 是 `(connector, mode_name, properties)`。
- 因此实现需：从 `GetCurrentState` 的 `monitors` 段按 `is-current=true` 取出当前 `mode_name`（本机 `eDP-1 → 1920x1280@60.000`），用旧布局重建 logical monitors（transform 填目标值，monitor properties 传 `{}`），再调 `ApplyMonitorsConfig(..., method=1)`。直接传 v2 类型会被 `InvalidArgs` 拒绝。

## 3. 结论

- **H5 成立**：`ApplyMonitorsConfig(method=temporary)` 不创建、不修改 `~/.config/monitors.xml`；旋转即时生效，可用同样的 temporary 调用还原。
- 局限/待补（V0.4 前）：
  - 未测临时配置在注销/会话切换/显示器插拔后的自动清除行为（temporary 本就不落盘，会话结束后应回默认；需真机确认）。
  - 未测旋转后触摸屏坐标映射、OSK/指针命中是否跟随（V0.4 交互验收项）。
  - `serial` 在 temporary 应用后保持 1 未变；并发修改时仍需每次操作前重新 `GetCurrentState` 取 serial。
