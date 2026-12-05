# Hacker News · Show HN

**Title**（≤80 chars）：

```
Show HN: An auditable closing ledger for AI coding tasks (DSH plugin)
```

备选：

```
Show HN: Jiaozhang – let the plugin, not the model, decide if a task is done
```

**URL**：`https://github.com/abcdefg592/dsh-reconcile`

**正文（可不填，HN 里经常留空；填就用下面这段）**：

```
Jiaozhang (交账) is a DeepSeek Harness plugin that turns "done" into a ledger.

At the start of a task the model writes TASK.md: each acceptance item must be a checkable sentence plus
an evidence spec — command (exit code), file (contains/not-contains assertion), or manual (human only).
At the end the plugin runs those checks itself and renders one line outside the model reply:
"未达标: F · 未验证: U" — failures and unverified items reported separately.

Design choices that came out of reviewing my own earlier version:

- The model cannot write that closing line: it's rendered by the plugin in the chat tail.
- Another session's TASK.md is rejected (FOREIGN_TASK); an ownerless ledger is never auto-adopted —
  only the user can click "Adopt plan". The model has no adopt tool parameter.
- Turn-end auto-check never executes commands, and skips the whole ledger when it contains command items,
  so a previously green ledger isn't silently downgraded after one more file write.
- Session evidence for the "check facts first" path counts user-authored text only (tool results,
  injected notes and assistant messages excluded), and candidates must literally match the request.

Honest limits (in the README): the checklist is still authored by the model, and the quality gate is
shape-based, so the ceiling is governed by who writes the acceptance criteria — the next step is letting the
user pick/edit candidate items instead of confirming a model-written list.

Try it without installing anything: `node demo/check.mjs` (the same judgeAll code path, no network).

MIT, npm: dsh-reconcile@0.4.2
```

**首条评论（自己先占楼，补充背景）**：

```
Author here. Two things I'd especially like feedback on:

1) Splitting "fail" from "unverified" — earlier I lumped them into one "unmet" count, and read-only sandboxes
   or missing tooling made everything look broken, so people learned to ignore the line. Now:
   pass / fail / unverified, and only fail counts as unmet.

2) Ownership: TASK.md is per-workspace, not per-session. In a shared workspace a later session could run
   another task's commands and overwrite its evidence. Now ownership is checked (session: line), foreign
   ledgers are rejected, ownerless ones need an explicit user click to adopt.
```

**注意**：HN 对「Show HN」有自我推广比例要求；发之前先在 HN 互动几天。别用短链，别在标题写营销词。
