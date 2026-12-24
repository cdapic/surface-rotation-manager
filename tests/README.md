# tests

自动化测试目录。用例映射见 `docs/03-state-machine.md` §8（SM 系列）与 `docs/04-test-plan.md`（F 系列）。

- `healthModel.test.js`：健康模型纯函数测试（SM-1..SM-6、SM-13..SM-16、图标/文案/层描述）。
- `recovery.test.js`：恢复动作与锁定切换测试（SM-7..SM-12、F-2.1–F-2.6、原值保留/回滚/冷却/上限/busy/结果结构）。
- 运行：`gjs -m tests/<file>.js`（均已接入 `scripts/check.sh`）。
- 探测层与 UI 的现场验收需要装入 GNOME Shell 会话；`tests/` 不模拟 Shell 进程。
