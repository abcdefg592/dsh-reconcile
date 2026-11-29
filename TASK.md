---
task: intake-and-gibberish
created: 2026-11-29T01:26:41.589Z
status: closed
ambiguity: 22
---

# 目标
给含糊度打分加「疑似乱码/无实际意图」信号（不改打断行为），并把 probe_intent 的提问从「只问目标」升级为按任务类型问关键维度（风格/时长/用途等），问完把用户提示词补全成可执行的一段话。

## 关键约束
- 打分表改动必须同步客户端内联版（否则对拍测试红）
- 不误伤正常英文请求：有常见英文词、有中文都不判乱码
- 问问题最多 3 个（target + 2 个任务维度），不做长问卷
- 问完必须产出可直接执行的补全提示词，而不只是收集答案

## 验收项
- [x] A1 所有改动的源文件通过语法检查（退出码 0） | 证据: command `node --check src/ambiguity.js; if ($LASTEXITCODE -ne 0) { exit 1 }; node --check src/probe.js; if ($LASTEXITCODE -ne 0) { exit 1 }; node --check index.js; if ($LASTEXITCODE -ne 0) { exit 1 }; node --check client.js`
- [x] A2 离线自检全绿，包含乱码信号与任务维度提问的新用例（退出码 0） | 证据: command `node test/selfcheck.mjs`
- [x] A3 客户端冒烟 10/10 不回归（退出码 0） | 证据: command `node test/client-smoke.mjs`
- [x] A4 乱码命中新信号且不误伤英文/中文请求 | 证据: command `node test/acceptance-intake.mjs --scoring`
- [x] A5 按任务类型识别维度、生成问题、问完能拼出补全提示词 | 证据: command `node test/acceptance-intake.mjs --intake`
