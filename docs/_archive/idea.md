我看完了。先说结论：**你的 Agent 这次排查的技术方向是有价值的，而且已经定位到比较深的 GNOME/Mutter 内部机制。我的建议是，不要继续把精力放在反复重启传感器服务上，而是做一个 GNOME 顶栏的「自动旋转管理器」，把检测、恢复和手动控制整合起来。**

这个想法完全可行，而且我认为比单纯修复某一个 Mutter Bug 更实用。

结合你的 Surface Go 2 + Fedora GNOME 平板使用场景，我建议分成两个问题来看。

## **一、先把 Agent 的诊断翻译成人话**

它实际上发现了两个互相独立的问题。

**问题 1：GNOME 不愿意自动旋转。**

你的 Surface 有加速度计，传感器也在工作，但 GNOME 有一道判断：

> 当前是不是处于平板模式？如果不是，就不允许自动旋转。

而 GNOME 判断平板模式时，遇到了一个问题：

- 拔掉 Type Cover：没有触控板、鼠标等指针设备，GNOME 认为进入平板模式。
- 插上 Type Cover：出现触控板，GNOME 就认为退出平板模式。
- 但你的设备并没有向 GNOME 提供可靠的键盘盖状态。

所以，**即使你把 Surface Go 2 当成平板使用，只要 Type Cover 插着，GNOME 就可能拒绝自动旋转。**

这属于逻辑判断问题，不是传感器坏了。

**问题 2：GNOME 有时候会永久失去加速度计控制权。**

这就更麻烦了。

启动时，Mutter 向 `iio-sensor-proxy` 请求使用加速度计。如果第一次请求超时：

- Mutter 认为认领失败。
- 内部状态没有正确恢复。
- 后续不会主动重新尝试。
- 即使传感器后来恢复正常，Mutter 也可能一直不再使用它。

这属于状态恢复机制的问题。

可以把它理解成：传感器本来是好的，但 GNOME 启动时第一次连接失败，之后就一直认为自己没有连接成功。

## **二、这个问题会不会复现？**

有较高复现风险

我认为至少存在两种复现路径：

| 场景                      | 复现可能性   | 原因                                  |
| ------------------------- | ------------ | ------------------------------------- |
| Type Cover 始终连接       | 高           | touch-mode 判定可能始终阻止旋转       |
| 冷启动                    | 中高         | 首次传感器认领可能超时                |
| 从睡眠恢复                | 中高         | Surface 的 ISH 传感器恢复存在已知问题 |
| 拔掉 Type Cover           | 较高概率恢复 | 可能重新进入 touch-mode               |
| 手动切换 orientation-lock | 有机会恢复   | 可能触发重新认领                      |
| 重启 iio-sensor-proxy     | 有机会恢复   | 重新建立 D-Bus 代理和认领状态         |

这里需要区分：

- **Type Cover 导致的旋转不工作**：按照 Agent 提供的源码逻辑，这是可以预测的。
- **传感器认领超时**：有日志证据，但首个采样为什么没有及时到达，目前还没有完全坐实。

因此，不能说每次启动都会坏，但也不能把它当成偶发且不会再发生的问题。

尤其是睡眠恢复，我会重点关注。你的设备是平板形态，频繁休眠、唤醒，恰好容易碰到这类状态恢复问题。

## **三、我查了一下，已经有一个与你的想法非常接近的开源项目**

这点很重要：你不一定需要从零开发。

[Auto screen rotation - accelerometer not working in Linux - UBook X - CHUWI | Official Forum](https://images.openai.com/static-rsc-4/Xk2N0egOQUb4QXvwSNHqD9ZrTFUH7bnBO1tRzAQijka81BJTgc5TyXP7_DQaspHETrYtIURCIDmvjCkrdLX5gq-1dVDbpAK1r9gDaY1a0gx4Hl0vn5DsyvaK-50oFR4EoaTWDsibOosZWROLdSsL5vtuHc154HhUTmyC_AUmRUs?purpose=inline)

[**gnome-shell-extension-screen-autorotate**](https://github.com/shyzus/gnome-shell-extension-screen-autorotate?utm_source=chatgpt.com)

值得优先研究

GNOME Shell Extension · JavaScript · iio-sensor-proxy

它的目标就是：不论 GNOME 是否处于 touch mode，都允许屏幕自动旋转。

它使用 Mutter 的 D-Bus API，而不是简单地修改 GNOME 设置。项目原始版本和后续 fork 都值得研究。

[image](https://www.google.com/s2/favicons?domain=https://github.com\&sz=32)

GitHub+1

这恰好击中了你的第一个问题：

- 不再依赖 GNOME 自动判断平板模式。
- Type Cover 插着也可以尝试自动旋转。
- 不必通过拔键盘盖来欺骗 GNOME 进入 tablet mode。

但要注意：它主要解决的是自动旋转的启用条件，**不能据此认为它已经修复了 Mutter 的加速度计认领超时问题**。

另外，我建议把它作为技术参考，而不是直接认定它兼容你现在的 GNOME 版本。GNOME Shell 版本升级可能带来扩展 API 兼容性问题。

## **四、基于 Argos 做顶栏控制，能不能实现？**

可以实现

[Argos](https://www.linuxuprising.com/2019/06/argos-is-like-bitbar-for-gnome-shell-it.html?utm_source=chatgpt.com) 的工作方式很适合这种小工具：

- 一个 Shell 脚本输出顶栏文字和菜单。
- 菜单项目可以执行命令。
- 可以定时刷新状态。
- 可以通过脚本调用 `gsettings`、`busctl`、`systemctl` 等系统工具。

我建议不要把它做成一个简单的开关，而是做成一个小型的 **Surface Rotation Control**。

### **我设想的顶栏界面**

**Rotation**

传感器正常

**自动旋转**

开启

当前方向

**Normal**

Mutter 托管

未托管

加速度计

可用

自动旋转：开启 / 关闭

重新初始化旋转

重新认领加速度计

锁定当前屏幕方向

诊断：iio-sensor-proxy / Mutter / Touch Mode

这是建议的界面原型，不代表已经连接到你的系统。

### **我建议设计四个核心功能**

| 功能       | 实际操作                | 用途                 |
| ---------- | ----------------------- | -------------------- |
| 自动旋转   | 修改 `orientation-lock` | 开启/关闭自动旋转    |
| 重新认领   | 切换 lock 状态          | 触发 Mutter 重新同步 |
| 重启传感器 | 重启 `iio-sensor-proxy` | 修复代理异常         |
| 方向锁定   | 临时关闭自动旋转        | 防止误旋转           |

其中，重新初始化不能简单等同于重启服务。

我建议按照由轻到重的顺序恢复：

1. 检查传感器是否可用。
2. 检查 Mutter 是否托管屏幕方向。
3. 切换 `orientation-lock`，触发重新认领。
4. 如果仍然失败，再重启 `iio-sensor-proxy`。
5. 最后重新检测状态，明确告诉用户恢复成功还是失败。

这样就不会每次点一下 Reset 都直接执行 `sudo systemctl restart`。

## **五、不过，我更推荐 Argos + 独立恢复脚本，而不是把所有逻辑写进 Argos**

建议采用这样的架构：

**Argos 顶栏菜单**

状态展示、用户操作、恢复按钮

**Rotation Manager**

Shell / Python / Bash 恢复控制脚本

**Mutter**

显示方向管理

**iio-sensor-proxy**

加速度计认领

**Surface Go 2 硬件**

Intel ISH / IIO Accelerometer

这样有几个好处：

1. Argos 只负责界面，不承担复杂的恢复逻辑。
2. 恢复脚本可以独立测试，也可以在终端执行。
3. 将来可以换成原生 GNOME Shell Extension，不必重写底层逻辑。
4. 能够记录每次失败原因，方便以后真正修复 Mutter 或 iio-sensor-proxy。

### **有一个必须注意的安全问题**

重启 `iio-sensor-proxy` 需要管理员权限。

不要在 Argos 里直接写一个无限制的 sudo 命令，也不要让用户每次都输入密码。

可以设计一个受限的 Polkit 授权操作，或者一个只允许执行指定恢复操作的 systemd 服务。普通的旋转开关不应该需要 root 权限。

## **六、我建议的实际开发顺序**

不要一开始就写完整工具，分三个阶段比较稳妥。

**阶段 1：验证现成扩展**

安装测试 [Screen Rotate](https://github.com/shyzus/gnome-shell-extension-screen-autorotate?utm_source=chatgpt.com)，重点验证：

- Type Cover 插着能否自动旋转。
- Type Cover 拔掉能否正常旋转。
- 锁屏、唤醒之后能否继续旋转。
- 冷启动后能否自动旋转。

如果第一项成功，基本就证明 touch-mode 是一个可以绕过的障碍。

**阶段 2：开发 Argos 插件**

先实现：

- 当前旋转锁定状态。
- 当前传感器方向。
- `PanelOrientationManaged` 状态。
- 自动旋转开关。
- Reset 按钮。

此阶段不需要修改系统底层代码。

**阶段 3：实现智能恢复**

增加：

- Mutter 状态异常检测。
- 加速度计认领失败检测。
- 自动重新认领。
- 必要时重启 iio-sensor-proxy。
- 恢复结果反馈。
- 睡眠唤醒后的状态检查。

特别建议增加一个恢复次数限制，避免进入「恢复失败 → 重启服务 → 恢复失败」的无限循环。

## **七、我的最终建议**

我认为这个项目值得做，而且不只是一个临时补丁。

不过有一个设计选择需要提前确定：

**不要让自动旋转依赖 GNOME 的 touch-mode 状态。**

你的 Surface Go 2 完全可能长期插着 Type Cover 使用触控屏，也可能拔掉键盘当纯平板使用。自动旋转应该由用户决定，而不是 GNOME 根据有没有鼠标或触控板替用户决定。

我会把项目定位为：

# **Surface Rotation Manager**

GNOME / Fedora · Surface Go 2

一个针对 Linux 平板设备的 GNOME 自动旋转管理工具。

- 不依赖 touch-mode 自动判断。
- 支持自动旋转和方向锁定。
- 提供一键重新认领传感器。
- 提供一键恢复传感器服务。
- 支持睡眠唤醒后的健康检查。
- 提供直观的顶栏诊断信息。

还有一个值得优先验证的细节：Screen Rotate 扩展究竟是如何处理 `PanelOrientationManaged=false` 的。这个结果决定我们应该直接复用它，还是需要进一步开发自己的 Mutter D-Bus 控制逻辑。

**我的建议是先做阶段 1，然后再开发 Argos 插件。** 这样不会把两个不同问题混在一起，也避免写出一个看起来能修复、实际上只是反复切换设置的工具。

如果你准备让 Agent 开发，我可以进一步给你一份完整的开发任务书，包括 Argos 菜单设计、状态检测接口、恢复状态机、权限设计和验收测试。



---

我看完了。这次 Agent 的补充分析非常关键，我认为需要对之前提出的 **Surface Rotation Manager** 做一次架构调整。

最重要的变化是：

**我们不应该再把它设计成一个能够修复所有自动旋转故障的工具，而应该把它设计成一个「自动旋转状态监控 + 故障恢复 + 用户引导」工具。**

原因是 Agent 已经把两个问题的边界进一步厘清了：

- A 闸门：硬件和 GNOME 的平板模式判定问题，普通用户态脚本无法直接修复。
- B 闸门：Mutter 加速度计认领状态异常，可以通过重新切换 `orientation-lock` 恢复。

因此，我赞成 Agent 的判断：**优先扩展你现有的&#x20;**`osk-gate-observer@local`**，暂时不引入 Argos。**

这不是说 Argos 不好，而是你已经有一个 GNOME Shell 扩展开发基础，增加一个面板按钮比再安装、维护一套扩展依赖更合理。

## **一、先修正项目定位**

之前的设计：

> Surface Rotation Manager：自动旋转控制与修复工具。

我建议改成：

> Surface Rotation Manager：GNOME 平板设备的屏幕旋转状态监控和故障恢复工具。

功能边界明确如下：

| 功能                      | 是否支持 | 说明                         |
| ------------------------- | -------- | ---------------------------- |
| 自动旋转开关              | 支持     | 修改 orientation-lock        |
| 屏幕方向锁定              | 支持     | 使用 GNOME 原生机制          |
| 加速度计状态检测          | 支持     | 查询 iio-sensor-proxy        |
| Mutter 托管状态检测       | 支持     | 查询 PanelOrientationManaged |
| 加速度计重新认领          | 支持     | 翻转 orientation-lock        |
| 重启传感器代理            | 支持     | Polkit 授权                  |
| 自动切换 touch-mode       | 暂不支持 | 目前缺少可靠硬件状态来源     |
| Type Cover 插着时强制旋转 | 暂不支持 | 需要更深入的 Mutter 层方案   |

特别注意最后两项：目前证据支持脚本无法直接改变 `touch-mode`，但不等于 GNOME Shell 扩展永远无法实现绕过。前面提到的 Screen Rotate 一类扩展仍值得研究。

## **二、我认为还需要修正三个技术细节**

这三个地方值得在交给 Agent 开发之前明确。

### **1. A 闸门不能修复，不等于自动旋转不能绕过**

这是我对 Agent 结论唯一比较大的保留意见。

它证明的是：

- Surface Go 2 没有向当前 GNOME 提供可用的 `SW_TABLET_MODE`。
- Mutter 因为存在指针设备而将 touch-mode 判定为 false。
- 普通的 `gsettings` 操作不能改变这个判定。

但它没有证明：

**第三方 GNOME Shell 扩展不能自行实现自动旋转。**

理论上存在两条路线：

**路线 A：修正 GNOME 的判断**

让 Mutter 认可设备处于 tablet mode。

需要底层适配

**路线 B：绕过 GNOME 的判断**

扩展自行监听 `iio-sensor-proxy` 的方向变化，再通过 Mutter DisplayConfig 接口调整屏幕方向。

值得研究

路线 B 的难度更高，需要处理屏幕方向、旋转锁定、显示器配置、传感器认领和休眠恢复。

但它可能让 Type Cover 插着时也能旋转。

所以，我建议暂时不要把「Type Cover 必须拔掉」写死为产品限制，而是标记为当前原生 Mutter 自动旋转路径的限制。

### **2. Reset 必须保留用户原来的锁定状态**

Agent 给出的命令：

```bash
gsettings set ... orientation-lock true
sleep 0.3
gsettings set ... orientation-lock false
```

有一个容易忽略的问题。

假设用户原本就开启了方向锁定，执行 Reset 后就会被强制解除锁定。

这不是一个合格的恢复操作。

建议改成：

1. 读取原始 `orientation-lock`。
2. 临时切换到相反状态。
3. 等待 Mutter 完成状态同步。
4. 恢复原始状态。
5. 重新检查认领状态。

示意脚本：

```bash
KEY="org.gnome.settings-daemon.peripherals.touchscreen"
OLD=$(gsettings get "$KEY" orientation-lock)

if [ "$OLD" = "true" ]; then
    TEMP=false
else
    TEMP=true
fi

gsettings set "$KEY" orientation-lock "$TEMP"
sleep 0.5
gsettings set "$KEY" orientation-lock "$OLD"
```

正式版本还应该加入错误处理，确保中途失败也能恢复原值，并防止连续触发。

### **3. 健康状态不能只看 PanelOrientationManaged**

Agent 的四项检测基本合理，但状态展示需要更精确。

例如：

- `HasAccelerometer=true` 只表示代理检测到了加速度计。
- 不代表 Mutter 已经成功认领。
- `PanelOrientationManaged=false` 也不一定代表传感器故障，而可能只是 touch-mode 不满足。

我建议增加一项：**实际传感器方向是否持续更新**。

最终状态应该拆成四层：

| 层级     | 检测内容                 | 代表什么               |
| -------- | ------------------------ | ---------------------- |
| Hardware | HasAccelerometer         | 传感器存在             |
| Sensor   | AccelerometerOrientation | 传感器是否正常输出方向 |
| Mutter   | PanelOrientationManaged  | GNOME 是否接管方向     |
| Policy   | touch-mode               | GNOME 是否允许自动旋转 |

另外，Mutter 的认领状态目前似乎没有直接公开的可靠查询接口。不要把 `accel buffer/enable=1` 当成 Mutter 已成功认领的充分证据，应该结合日志和传感器实际行为判断。

## **三、调整后的 Surface Rotation Manager 架构**

我建议最终做成三个层次：

## **Surface Rotation Manager**

GNOME Shell Extension · Fedora 45 / GNOME 51

**1. Status Monitor**

- 加速度计是否存在

- 方向数据是否更新

- Mutter 是否托管屏幕方向

- touch-mode 状态

- 最近一次认领失败记录

  **2. Recovery Manager**

- Toggle orientation-lock

- 重新认领加速度计

- 重启 iio-sensor-proxy

- 恢复后验证

  **3. Rotation Controller（未来版本）**

- 独立监听传感器方向

- 绕过 touch-mode 限制

- 自行控制屏幕方向

- 支持 Type Cover 连接状态下旋转

### **顶栏交互也建议调整**

不要简单使用红绿灯，因为传感器正常、Mutter 不托管时，用户容易误以为整个设备坏了。

我更倾向于这样的菜单：

**屏幕旋转**

受限

加速度计

正常

Mutter 管理

未启用

Tablet Mode

未检测到

**自动旋转**

自动旋转开关

开启

**恢复操作**

重新认领加速度计

重启传感器代理

复制诊断报告

提示：当前 GNOME 自动旋转受到 Tablet Mode 判断限制。尝试重新认领不会解除此限制。

界面示意。

## **四、开发路线：我建议这样安排**

| 版本 | 目标                               | 优先级 |
| ---- | ---------------------------------- | ------ |
| V0.1 | 在现有扩展中增加顶栏状态和诊断     | 最高   |
| V0.2 | 实现安全的重新认领和 Reset         | 最高   |
| V0.3 | 增加传感器代理重启和恢复验证       | 高     |
| V0.4 | 研究绕过 touch-mode 的独立旋转控制 | 中     |
| V1.0 | 完整平板旋转管理器                 | 后续   |

还有一件事值得先做：让 Agent 完成一次严格的 A 闸门对照实验。

分别测试：

- Type Cover 插着时：touch-mode、PanelOrientationManaged、传感器方向。
- Type Cover 拔掉时：同样四项。
- 两种状态下分别进行一次睡眠唤醒。

这样可以确认拔掉 Type Cover 后是否真的恢复原生自动旋转，而不是只确认 touch-mode 发生了变化。

## **五、给你的 Agent 的下一步任务**

我建议暂时不要让它直接写代码，先让它做一次架构修订。下面这段可以直接交给它：

基于最新的故障分析，调整 Surface Rotation Manager 的开发方案。

**一、项目定位**

将项目定位为 GNOME 平板设备的屏幕旋转状态监控与故障恢复工具，而不是单纯的 Reset 脚本。

**二、技术实现**

优先扩展现有 `osk-gate-observer@local`，暂不引入 Argos。

第一阶段实现：

1. 顶栏旋转状态指示。
2. 自动旋转开关。
3. 当前 orientation-lock 状态。
4. 加速度计可用性及方向数据检测。
5. PanelOrientationManaged 状态。
6. touch-mode 状态。
7. 最近一次 Mutter 认领失败日志。

第二阶段实现：

1. 安全的加速度计重新认领操作。
2. 保留用户原始 orientation-lock 状态。
3. 重启 iio-sensor-proxy（Polkit 授权）。
4. 操作后自动验证恢复结果。
5. 提供诊断报告复制功能。

**三、重要技术要求**

1. 不要将 HasAccelerometer=true 等同于 Mutter 已成功认领。
2. 不要将 PanelOrientationManaged=false 直接判定为传感器故障。
3. Reset 必须保留用户原来的方向锁定状态。
4. 不允许无限自动重试或无限重启服务。
5. 所有恢复操作必须有明确的执行结果。
6. 普通状态检测和 orientation-lock 操作不需要 root。

**四、未来研究方向**

单独评估不依赖 Mutter touch-mode 的自动旋转实现：

- 直接监听 iio-sensor-proxy 的 AccelerometerOrientation。
- 通过 Mutter DisplayConfig API 控制显示方向。
- 研究现有 Screen Rotate 扩展的实现。
- 验证 Type Cover 插着时能否实现自动旋转。
- 研究与 GNOME 原生方向锁定、显示器配置的兼容性。

注意：不要把缺少 SW_TABLET_MODE 解释为第三方扩展绝对无法实现自动旋转。

**五、交付要求**

先提交修订后的架构设计、接口清单、状态机和测试计划，暂不修改系统配置或直接部署。待方案确认后再实施。

**最后说说我的判断：**

我认为这件事真正值得投入的不是那个 Reset 按钮，而是 V0.4 的独立旋转控制。

因为你的 Surface Go 2 是一台真正需要触控和平板体验的设备。如果每次插上 Type Cover 就失去自动旋转，即使 Reset 做得再好，也没有解决根本体验问题。

短期先把 B 闸门修复工具做好，长期尝试绕过 A 闸门。这样项目才有持续价值。
