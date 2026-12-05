# Reddit · r/LocalLLaMA

**Title**：

```
I built a plugin that makes an AI coding task end with a checkable ledger instead of "done"
```

**Body**：

```
Context: I use DeepSeek Harness (DSH) a lot, and the recurring annoyance is "it says done, I still don't
believe it". So I wrote a plugin that moves the judgment out of the model's hands.

How it works:

1. At task start, the model writes TASK.md with acceptance items — each one a checkable sentence plus an
   evidence spec: `command` (real exit code), `file` (contains/not-contains assertion with line numbers), or
   `manual` (human-only).
2. At closing time the plugin runs those checks in the sandbox and renders one line outside the model reply:
   pass/fail/unverified, with failures reported separately from unverified (so a read-only sandbox doesn't read
   as "broken").
3. The line is rendered by the plugin in the chat tail — the model has no way to write it.

Things I had to fix after reviewing my own design:
– Other sessions' TASK.md is rejected; ownerless ledgers are never auto-adopted (user clicks "Adopt plan";
  the model has no adopt parameter).
– Turn-end auto-check never runs commands and skips ledgers containing command items, so a green ledger isn't
  downgraded by a later write.
– "Check facts first" candidates must literally match the request; session evidence counts user-authored text
  only (assistant tool traces are excluded).

Honest limits: the checklist is still written by the model, and the quality gate is shape-based (length,
anchors). The ceiling is who writes the acceptance criteria — next step is user-picked/edited items.

Try without installing DSH: `git clone` then `node demo/check.mjs`.
Repo: https://github.com/abcdefg592/dsh-reconcile (MIT). npm: dsh-reconcile@0.4.2
```

**置顶评论**：

```
For anyone wondering "how is this different from just asking the model to write tests": the model still writes
the checklist — that's the honest limit. What changes is that the plugin runs the checks itself and renders the
verdict, and it refuses to touch another session's ledger. The next step is making the user author the checklist,
which is a product decision, not a prompt tweak.
```

**注意**：r/LocalLLaMA 要求账号有一定 karma；标题别全大写；把 GIF 放正文（`docs/screenshots/demo-terminal.gif` 上传）。
