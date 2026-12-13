# 0.4.4：适配 DSH 0.3.0-rc.1

在运行版本 **DSH 0.3.0-rc.1**（`D:\...\app.asar\dsh\node_modules\@deepseek-ai\dsh@0.3.0-rc.1`）上核对过插件使用的每个宿主面，
没有发现被移除/改名后仍在用的调用；这版把其中唯一收窄的契约补上，并把上一轮的面板错误修复收进正式版本。

## 适配点

| 面 | 0.3 现状 | 本版处理 |
|---|---|---|
| `Agent` 公开契约 | `dsh-tools` 的公开 `Agent` 收窄为 `{ id }`，`agent.session` 不再是契约面（运行时仍在） | 新增 `sessionIdOf(agent)`：优先 `session.id`，回退 `agent.id`；全部 `stateOf(...)` / 面板 `sessionId` / 清单属主比对改走它 |
| `ctx.systemPrompt.section` | 未变（`name/order/text/interpolate/complete/replacement/retirement`） | 不改 |
| `ctx.tools.guard` | 未变（返回 `string \| { reason } \| undefined`） | 不改 |
| `ctx.on('tools/result')` | 未变（`(exec, result)`） | 不改 |
| `ctx.get('agents').get(id)` / `agent.inject(UserMessage)` | 未变 | 不改 |
| `ctx.get('llm').stream(GenerateOptions)` | 未变（`provider/model/system/messages/temperature/sessionId/purpose` 均保留） | 不改 |
| `connection.fetch.register({ path, methods, requestBody, fetch })` | 未变（`HostConnectionFetch`） | 不改 |
| 客户端槽位 | `conversation.chat.turnTail` / `conversation.composer.dock` / `conversation.hero.options` 都存在，三格均为 list 槽，`id/order/label` 注册项兼容；实测插件占据三格且 active | 不改 |
| `engines.dsh` | `>=0.2.2-rc.5`，0.3.0-rc.1 满足 | 不改 |

## 顺带修面板错误（上一轮本地改动，本版收编）

- 路由异常不再只回 `error`：同时回 `message`，客户端兜底显示 `data.error`，「HTTP 500」不再是唯一信息。
- 只读沙箱/权限拒绝（`FS_SANDBOX_DENIED` / `EACCES` / `EPERM`）映射成 **409 + 可读原因**，不再伪装成服务器故障。
- 路由异常堆栈落 `%TEMP%\dsh-reconcile-route-errors.log`（只含堆栈，不含用户内容）。

## 验证

```
node test/selfcheck.mjs        # 93/93
node test/audit.mjs            # 71/71
node test/client-smoke.mjs     # 17/17（槽位 3 个）
node test/acceptance-intake.mjs
```

## 已知限制

- 0.3 里 `dsh-session-store` 会在 append 前做无损 JSON 校验；长会话在压缩后重建 system prompt 时，若宿主侧产出非 JSON 载荷，
  会以 `session event "system/message" carries non-JSON-serializable data` 整轮失败。它不是本插件产生的（插件不写会话事件），
  本版也未绕过它；遇到时换新会话继续即可。
