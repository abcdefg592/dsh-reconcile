---
task: code-audit
created: 2026-11-29T13:27:06.569Z
status: closed
ambiguity: 15
session: session-c68ebb69-1a38-4a93-afd6-9d26a2664885
confirmed: true
---

# 目标
对 dsh-reconcile 做一轮代码审计：找出真 bug（不是风格问题）并修掉，补齐缺失的防护，保证现有测试全绿，并把新发现的规则写进测试。

## 关键约束
- 不改工具名、路由路径、面板交互
- 所有改动必须有可执行证据（测试或断言）
- 不引入第三方依赖

## 验收项
- [x] A1 离线自检全绿（含本轮新增用例） | 证据: command `node test/selfcheck.mjs`
- [x] A2 客户端冒烟 17 个场景全部通过 | 证据: command `node test/client-smoke.mjs`
- [x] A3 审计脚本 36 项全部通过：对账回写不丢清单属主、LRU 不误驱逐活跃会话、工具描述与规则一致、提问被取消不崩 | 证据: command `node test/audit.mjs`
- [x] A4 乱码信号 3 项与维度提问 8 项验收不回归 | 证据: command `node test/acceptance-intake.mjs`
