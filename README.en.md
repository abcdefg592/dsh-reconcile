# Jiaozhang (交账) · dsh-reconcile

[![npm](https://img.shields.io/npm/v/dsh-reconcile)](https://www.npmjs.com/package/dsh-reconcile)
[![license](https://img.shields.io/github/license/abcdefg592/dsh-reconcile)](LICENSE)

> **An auditable closing ledger for AI tasks.**
> The acceptance checklist lives in `TASK.md`; the plugin runs the commands and asserts the files itself,
> so "done" is not something the model gets to declare. It does **not** judge whether your requirements are right —
> the model still writes the checklist. The plugin makes the ledger and every change to it visible.

![Real reconciliation output (produced by demo/check.mjs)](docs/screenshots/demo-terminal.gif)

- **The plugin judges, not the model.** command exit codes / file assertions / human confirmations.
  Three states only: **pass · fail · unverified**.
- **The closing line is rendered outside the reply** (`未达标：F 项 · 未验证 U 项`): failures and unverified items are
  reported separately, so an unrun command never reads as "broken".
- **Other sessions' ledgers are off limits.** A `TASK.md` owned by another session returns `FOREIGN_TASK`;
  an ownerless one returns `UNCLAIMED_TASK` and is never auto-adopted — the user has to click "Adopt plan".
- **Green results are not erased.** Turn-end auto-check never executes commands, and skips the whole ledger
  when it contains command items, keeping the last full check intact.

Try it in 30 seconds (no DSH, no network):

```bash
node demo/check.mjs      # runs demo/TASK.md through the same judgeAll code path
node demo/make-gif.mjs   # regenerates the image above (requires ffmpeg)
```

Install: `dsh plugin add dsh-reconcile` · or `github:abcdefg592/dsh-reconcile`

## What it looks like

Every turn ends with one plugin-rendered line — it is not in the model's output, and the model has no way to write it:

```
交账 · demo-checkout-flow   未达标：2 项 · 未验证 1 项
  ✗  A1 首页在 375px 下没有横向滚动 —— file `demo/fixtures/page.css` 不含「overflow-x: hidden」
  ✗  A2 单元测试全部通过 —— command `node demo/fixtures/test.mjs` 退出码 1（1 failed）
  ✓  A3 构建产物包含 built 标记
  ?  A4 发布说明已由人确认 —— 未验证：需要人工确认
```

Live ambiguity scoring under the composer — zero model calls, every hit listed:

![Ambiguity hint](docs/screenshots/01-hint.png)

Evidence-backed candidates after "check facts first" (git / mtime / page routes), always ending with "I don't know, you decide":

![Candidate panel](docs/screenshots/02-candidates.png)

## Why

There are already a dozen plugins that "ask better questions". This one treats asking as the starting point:
before asking, it checks git / modification times / the session's own references, and candidates must carry evidence.
The real investment is at **closing time**: write down what "done" means, then let the plugin run the checks.

## Honest limits

- The quality gate is **shape-based** (length, anchors, ambiguity signals). A model can learn to write longer criteria
  with a number in them. It keeps the obviously-loose ones out; you are the final check at "Confirm plan".
- Part of the enforcement lives in the system prompt; runtime guarantees start at "a plan exists".
- **Checklist authorship is still the model's.** The next step is a product one: the user picks/edits candidate
  acceptance items instead of confirming a model-written list.
- `command` evidence is written by the model and executed by the plugin on explicit `check`; auto-check never runs it.

## Docs

- Chinese README (full): [README.md](README.md)
- Design & data format: [docs/DETAIL.md](docs/DETAIL.md)
- Publishing notes: [docs/PUBLISH.md](docs/PUBLISH.md)

MIT © 2026
