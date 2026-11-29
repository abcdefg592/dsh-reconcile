---
task: plugin-hardening
created: 2026-11-29T01:15:09.115Z
status: closed
ambiguity: 18
---

# 目标
修掉 dsh-reconcile 插件主文件（index.js/client.js）与配置文件（cordis.patch.yml/package.json）里的 bug，补齐关键路径日志，保证启动与核心功能不报错、现有测试全过。

## 关键约束
- 不改插件对外行为（工具名、路由路径、面板交互保持不变）
- 不引入任何第三方依赖（宿主 profile 的 node_modules 里没有 @deepseek-ai 包）
- 保持零配置可用：没有配置时也能正常加载

## 验收项
- [x] A1 两个主文件通过语法检查（退出码 0） | 证据: command `node --check index.js; if ($LASTEXITCODE -ne 0) { exit 1 }; node --check client.js`
- [x] A2 离线自检全部通过（退出码 0） | 证据: command `node test/selfcheck.mjs`
- [x] A3 三个客户端组件在桩环境里能渲染、不抛异常（新加的冒烟测试退出码 0） | 证据: command `node test/client-smoke.mjs`
- [x] A4 cordis.patch.yml 是合法的 loader 补丁（insert 一个 id 为 dsh-reconcile 的条目） | 证据: file `cordis.patch.yml` 断言: 含 "id: dsh-reconcile" 且含 "insert:"
- [x] A5 关键路径有结构化日志：apply 完成、路由挂载、对账开始/结束、失败分支都写日志 | 证据: file `index.js` 断言: 含 "routes mounted" 且含 "log('error', 'reconcile failed'"
