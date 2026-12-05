# X / 即刻 / 少数派

## X（Twitter）——单条

```
AI says "done", you still don't believe it.

So I moved the judgment out of the model's hands: a DSH plugin that writes acceptance criteria into TASK.md,
runs the commands and file assertions itself, and renders one closing line the model can't write.

pass · fail · unverified. MIT.
https://github.com/abcdefg592/dsh-reconcile
```

## X —— thread（4 条）

```
1/ AI coding's real pain isn't codegen. It's the sentence "已完成" with nothing to check.
   I built a plugin that makes every task end with a ledger: TASK.md in, executed checks out.

2/ Each acceptance item needs a checkable sentence + evidence spec: command exit code, file assertion, or human-only.
   The plugin runs them in the sandbox and renders "pass / fail / unverified" — failures reported apart from unverified.

3/ Hard-won details: another session's TASK.md is rejected; ownerless ledgers need an explicit user click to adopt;
   turn-end auto-check never runs commands and skips command-ledgers so a green ledger isn't silently downgraded.

4/ Honest limit: the checklist is still written by the model. Next step is user-authored criteria — that's the ceiling.
   Try: node demo/check.mjs (no install). MIT. github.com/abcdefg592/dsh-reconcile
```

## 即刻

```
给 AI 的「做完了」装了一份能被复查的账。

验收清单写进 TASK.md，命令退出码和文件断言由插件自己跑；收尾一行是「未达标：F 项 · 未验证 U 项」，
模型自述不算数。别人的清单会拒绝执行，出题权还在模型——这点我也写在 README 里了。

开源 MIT：github.com/abcdefg592/dsh-reconcile
```

## 少数派

**标题**：让 AI 的「做完了」变成一份能查的账：我用 DSH 写了个收尾对账插件

**开头 3 段**：

```
和 AI 协作时最耗神的不是写代码，是它说「已完成」之后你那十分钟的将信将疑。

于是我试着把「判定」从模型手里拿走：开工时把验收标准写成清单，收工时由插件自己跑命令、读文件做断言，
给出通过/未通过/未验证三态——而这一行，模型改不了。

这是「交账」，一个给 DeepSeek Harness 的任务插件，MIT 开源。
```

**配图**：`03-tail-row.png`（首图）、`01-hint.png`、`demo-terminal.gif`
**文末**：仓库 + 安装命令
