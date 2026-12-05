---
task: demo-checkout-flow
created: 2026-12-05T00:00:00.000Z
status: doing
ambiguity: 30
---

# 目标

把演示项目的结账流程补完，让首页在 375px 下不横向滚动、单测全绿、构建产物落盘。

## 关键约束

- 不能改 `fixtures/` 以外的文件
- 不引入新的依赖

## 验收项

- [ ] A1 首页在 375px 下没有横向滚动 | 证据: file `demo/fixtures/page.css` 断言: 含 "overflow-x: hidden"
- [ ] A2 单元测试全部通过 | 证据: command `node demo/fixtures/test.mjs`
- [ ] A3 构建产物包含 built 标记 | 证据: file `demo/fixtures/dist.txt` 断言: 含 "built"
- [ ] A4 发布说明已由人确认 | 证据: manual
