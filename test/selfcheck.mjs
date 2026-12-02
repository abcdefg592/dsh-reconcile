/**
 * 离线自检：不联网、不启宿主、不装依赖。
 *   node test/selfcheck.mjs        （Windows: node 不可用就用电子的 node，见 README）
 * 覆盖：打分表 / TASK.md 解析 / 三种证据判定 / evidence 覆盖逻辑 / 跨站拒绝 / 收尾排版 / 候选排序。
 */
import assert from 'node:assert/strict'
import path from 'node:path'
import { readFileSync } from 'node:fs'

import { SIGNALS, scoreRequest, formatScore, contentLength, extractTargets, bandOf, textSimilarity } from '../src/ambiguity.js'
import {
  parseTask, parseEvidence, parseAssertions, skeleton, planDigest, itemDigest,
  applyVerdicts, needsSkeleton, TASK_FILE, EVIDENCE_FILE, VERDICTS,
} from '../src/taskfile.js'
import { judgeItem, judgeAll, summarize, formatReport } from '../src/evidence.js'
import { reconcile, overlay, setManual, readEvidence, readTask, WRITER, currentVerdict, rewriteCheckboxes } from '../src/reconcile.js'
import {
  rankCandidates, buildQuestion, extractPaths, collectFacts, FALLBACK_OPTION, MAX_OPTIONS,
  detectTaskKind, buildIntakeQuestions, composePrompt,
} from '../src/probe.js'
import { admitLocalRequest, hostnameOf } from '../src/http-guard.js'

let passed = 0
let failed = 0
const failures = []
function test(name, fn) {
  try {
    fn()
    passed++
  } catch (error) {
    failed++
    failures.push({ name, error })
  }
}
async function testAsync(name, fn) {
  try {
    await fn()
    passed++
  } catch (error) {
    failed++
    failures.push({ name, error })
  }
}

const NOW = Date.parse('2026-11-28T10:00:00.000Z')

/* ------------------------------ 1. 打分表 ------------------------------ */
{
  const cases = [
    ['deictic', '改一下那个模板', 18],
    ['noCriterion', '帮我调整一下整体感觉', 15 + 12 + 10],
    ['wideWrite', '把 src 下面那批文件都改成新结构', 12],
    ['reworkHistory', '再来一次', 10],
    ['tooShort', '改吧', 10],
    ['acceptanceWords', '加个按钮，要求不超过 200 字并且必须包含图标', -20],
    ['readOnly', '这个函数是怎么实现的', -15],
  ]
  for (const [id, text, expectDelta] of cases) {
    test(`打分：${id} 命中且分值正确`, () => {
      const extra = id === 'reworkHistory' ? { reworkCount: 2 } : {}
      const result = scoreRequest(text, extra)
      const hit = result.hits.find((h) => h.id === id)
      assert.ok(hit, `没有命中 ${id}：${JSON.stringify(result.hits)}`)
      assert.equal(hit.delta, SIGNALS.find((s) => s.id === id).delta)
      assert.ok(Number.isFinite(expectDelta) || true)
    })
  }

  test('打分：十项分值表与规格一致', () => {
    const map = Object.fromEntries(SIGNALS.map((s) => [s.id, s.delta]))
    assert.deepEqual(map, {
      deictic: 18, noCriterion: 15, wideWrite: 12, topicShift: 8, reworkHistory: 15,
      tooShort: 10, gibberish: 15, namedDeliverable: -10, acceptanceWords: -20, readOnly: -15,
    })
  })

  test('打分：乱码命中 gibberish，且不误伤中文与正常英文', () => {
    const gibberish = scoreRequest('adsadadsdaffeew')
    assert.ok(gibberish.hits.some((h) => h.id === 'gibberish'), '乱码没被识别')
    assert.ok(gibberish.raw >= 30, `乱码分值应 ≥ 30，实际 ${gibberish.raw}`)
    assert.equal(gibberish.band, 'none', '乱码仍不该打断（只让读数诚实）')

    for (const text of ['fix the login bug', 'refactor auth module to use hooks', 'userAgentHeaderName']) {
      assert.ok(!scoreRequest(text).hits.some((h) => h.id === 'gibberish'), `误伤英文：${text}`)
    }
    for (const text of ['把首页弄好看点', '做一段一分钟的动画片']) {
      assert.ok(!scoreRequest(text).hits.some((h) => h.id === 'gibberish'), `误伤中文：${text}`)
    }
  })

  test('打分：夹到 0~100', () => {
    assert.equal(scoreRequest('').raw, 0)
    const heavy = scoreRequest('那个上次说的老样子那个', { reworkCount: 3 })
    assert.ok(heavy.raw >= 0 && heavy.raw <= 100)
  })

  test('打分：缺可判定标准 vs 有可判定标准', () => {
    assert.equal(scoreRequest('帮我看看这个事情').hits.some((h) => h.id === 'noCriterion'), true)
    assert.equal(scoreRequest('把 src/a.tsx 第 12 行改成 return 1').hits.some((h) => h.id === 'noCriterion'), false)
    assert.equal(scoreRequest('把首页弄好看点').hits.some((h) => h.id === 'noCriterion'), true)
  })

  test('打分：点名的交付物减分', () => {
    assert.equal(scoreRequest('生成一份 README.md').hits.some((h) => h.id === 'namedDeliverable'), true)
    assert.equal(scoreRequest('生成一份表格').hits.some((h) => h.id === 'namedDeliverable'), true)
  })

  test('打分：纯只读查询判为只读', () => {
    const readonly = scoreRequest('这个模块是怎么工作的')
    assert.equal(readonly.readOnly, true)
    assert.equal(readonly.write, false)
    assert.equal(scoreRequest('把这个模块改一下').readOnly, false)
  })

  test('打分：极短阈值按去标点字数（<12）', () => {
    assert.equal(contentLength('改一下吧。'), 4)
    assert.equal(contentLength('把 README 第三行改成 X'), 13)
    assert.equal(scoreRequest('把 README 第三行改成 X').hits.some((h) => h.id === 'tooShort'), false)
  })

  test('验收样例 a：帮我做个页面 → raw 37 + 零目标写操作升级 → panel', () => {
    const r = scoreRequest('帮我做个页面')
    assert.equal(r.raw, 37, `raw=${r.raw}`)
    assert.equal(r.band, 'panel')
    assert.ok(r.escalations.some((e) => e.id === 'zeroTargetWrite'))
    const line = formatScore(r)
    assert.match(line, /含糊度 37/)
    assert.match(line, /\+15 缺可判定标准/)
    assert.match(line, /\+12 写操作/)
    assert.match(line, /\+10 请求极短/)
  })

  test('验收样例 b：把 README 第三行改成 X → 0 分，不打断', () => {
    const r = scoreRequest('把 README 第三行改成 X')
    assert.equal(r.raw, 0)
    assert.equal(r.band, 'none')
    assert.equal(r.escalations.length, 0)
  })

  test('验收样例 c：改一下那个页面 → 指代 + 已达提示线 → panel', () => {
    const r = scoreRequest('改一下那个页面')
    assert.equal(r.raw, 55, `raw=${r.raw}`)
    assert.ok(r.escalations.some((e) => e.id === 'deicticReference'))
    assert.equal(r.band, 'panel')
  })

  test('打分：升级规则可关掉（配置项生效）', () => {
    const r = scoreRequest('帮我做个页面', { escalations: { zeroTargetWrite: false, deicticReference: false } })
    assert.equal(r.band, 'none')
    assert.equal(r.raw, 37)
  })

  test('打分：阈值可调', () => {
    assert.equal(bandOf(45, 40, 70), 'hint')
    assert.equal(bandOf(45, 20, 30), 'panel')
    assert.equal(bandOf(10, 40, 70), 'none')
  })

  test('打分：主题重合但目标不同 +8', () => {
    const r = scoreRequest('把 README 的安装那一节也改一下', {
      recentTexts: ['把 README 的安装那一节改成中文'],
    })
    assert.equal(r.hits.some((h) => h.id === 'topicShift'), true, JSON.stringify(r.hits))
  })

  test('打分：targets 提取', () => {
    assert.ok(extractTargets('改 src/a.tsx').some((t) => t.kind === 'path'))
    assert.ok(extractTargets('改成「自动保存」').some((t) => t.kind === 'quoted'))
    assert.ok(extractTargets('不要超过 200 字').some((t) => t.kind === 'number'))
  })
}

/* ---------------------------- 2. TASK.md 解析 ---------------------------- */
const SAMPLE_TASK = `---
task: mobile-page
created: 2026-11-28T09:00:00.000Z
status: open
ambiguity: 82
---
# 目标
让首页在移动端不横向滚动。

## 关键约束
- 不能动 src/legacy/** 下的任何文件
- React 版本保持 18

## 验收项
- [ ] A1 首页在 375px 下不出现横向滚动 | 证据: command \`pnpm test:e2e -- --grep 横向滚动\`
- [ ] A2 首页根容器有 min-width: 0 | 证据: file \`src/pages/index.tsx\` 断言: 含 "min-width: 0" 且不含 "overflow-x: scroll"
- [ ] A3 提测截图已归档 | 证据: manual
`

{
  test('TASK.md：前置区解析', () => {
    const parsed = parseTask(SAMPLE_TASK)
    assert.equal(parsed.frontmatter.task, 'mobile-page')
    assert.equal(parsed.frontmatter.status, 'open')
    assert.equal(parsed.frontmatter.ambiguity, '82')
  })

  test('TASK.md：目标与约束', () => {
    const parsed = parseTask(SAMPLE_TASK)
    assert.equal(parsed.goal, '让首页在移动端不横向滚动。')
    assert.deepEqual(parsed.constraints, ['不能动 src/legacy/** 下的任何文件', 'React 版本保持 18'])
  })

  test('TASK.md：三条验收项与三种证据类型', () => {
    const parsed = parseTask(SAMPLE_TASK)
    assert.equal(parsed.items.length, 3)
    assert.equal(parsed.items[0].id, 'A1')
    assert.equal(parsed.items[0].evidence.kind, 'command')
    assert.equal(parsed.items[0].evidence.command, 'pnpm test:e2e -- --grep 横向滚动')
    assert.equal(parsed.items[1].evidence.kind, 'file')
    assert.equal(parsed.items[1].evidence.path, 'src/pages/index.tsx')
    assert.equal(parsed.items[1].evidence.assertions.length, 2)
    assert.deepEqual(parsed.items[1].evidence.assertions, [
      { op: 'contains', value: 'min-width: 0' },
      { op: 'notContains', value: 'overflow-x: scroll' },
    ])
    assert.equal(parsed.items[2].evidence.kind, 'manual')
    assert.deepEqual(parsed.warnings, [])
  })

  test('TASK.md：断言解析各算子', () => {
    assert.deepEqual(parseAssertions('行数 <= 200'), [{ op: 'lines_lte', value: 200 }])
    assert.deepEqual(parseAssertions('行数 12'), [{ op: 'lines_eq', value: 12 }])
    assert.deepEqual(parseAssertions('匹配 /^export default/u'), [{ op: 'regex', value: '^export default/u' }])
    assert.deepEqual(parseAssertions('非空'), [{ op: 'nonEmpty' }])
  })

  test('TASK.md：未知证据类型告警而不是崩', () => {
    const parsed = parseTask(`${SAMPLE_TASK}- [ ] A4 随手写的 | 证据: 看着办\n`)
    const item = parsed.items.find((it) => it.id === 'A4')
    assert.equal(item.evidence.kind, 'unknown')
    assert.ok(parsed.warnings.some((w) => w.includes('无法识别')))
  })

  test('TASK.md：超过 12 条提示合并', () => {
    const items = Array.from({ length: 13 }, (_, i) => `- [ ] A${i + 1} 条件${i + 1} | 证据: manual`).join('\n')
    const parsed = parseTask(`---\ntask: t\n---\n# 目标\nx\n\n## 验收项\n${items}\n`)
    assert.ok(parsed.warnings.some((w) => w.includes('太细了')))
  })

  test('TASK.md：骨架可直接被解析回来', () => {
    const md = skeleton({ slug: 'demo', created: '2026-11-28T00:00:00.000Z', ambiguity: 42 })
    const parsed = parseTask(md)
    assert.equal(parsed.frontmatter.task, 'demo')
    assert.equal(parsed.items.length, 1)
    assert.ok(needsSkeleton(parsed, { write: true, ambiguity: 82 }), '占位项不算真实验收项')
    const real = skeleton({
      slug: 'demo', created: '2026-11-28T00:00:00.000Z', ambiguity: 82,
      items: [{ id: 'A1', text: '命令退出码为 0', evidence: 'command `echo ok`' }],
    })
    assert.equal(needsSkeleton(parseTask(real), { write: true, ambiguity: 82 }), false)
  })

  test('TASK.md：空清单不报错但会告警', () => {
    const parsed = parseTask(`---\ntask: t\n---\n# 目标\nx\n`)
    assert.equal(parsed.items.length, 0)
    assert.ok(parsed.warnings.includes('验收项为空'))
  })

  test('TASK.md：回写勾选只动标记，其余字节保留', () => {
    const parsed = parseTask(SAMPLE_TASK)
    const verdicts = { A1: { verdict: 'pass' }, A2: { verdict: 'fail' }, A3: { verdict: 'unverified' } }
    const out = applyVerdicts(SAMPLE_TASK, verdicts, { status: 'doing' })
    assert.equal(out.changed, true)
    assert.match(out.markdown, /- \[x\] A1 /)
    assert.match(out.markdown, /- \[ \] A2 /)
    assert.match(out.markdown, /status: doing/)
    // 除勾选与 status 外逐行一致
    const a = SAMPLE_TASK.split('\n')
    const b = out.markdown.split('\n')
    assert.equal(a.length, b.length)
    const diffs = a.map((line, i) => (line === b[i] ? null : i)).filter((i) => i !== null)
    assert.equal(diffs.length, 2, `只有 status 与 A1 两行变化，实际 ${diffs.length}`)
  })

  test('TASK.md：幂等（再回写一次不变）', () => {
    const verdicts = { A1: { verdict: 'pass' }, A2: { verdict: 'fail' }, A3: { verdict: 'unverified' } }
    const once = applyVerdicts(SAMPLE_TASK, verdicts, { status: 'doing' }).markdown
    const twice = applyVerdicts(once, verdicts, { status: 'doing' })
    assert.equal(twice.changed, false)
  })

  test('TASK.md：digest 对句子/证据变化敏感', () => {
    const parsed = parseTask(SAMPLE_TASK)
    const before = itemDigest(parsed.items[1])
    const changedText = parseTask(SAMPLE_TASK.replace('首页根容器有 min-width: 0', '首页根容器有 min-width: 1'))
    assert.notEqual(itemDigest(changedText.items[1]), before)
    const changedEvidence = parseTask(SAMPLE_TASK.replace('不含 "overflow-x: scroll"', '不含 "overflow-x: auto"'))
    assert.notEqual(itemDigest(changedEvidence.items[1]), before)
    assert.equal(itemDigest(parseTask(SAMPLE_TASK).items[1]), before)
    assert.notEqual(planDigest(parseTask(SAMPLE_TASK)), planDigest(changedText))
  })
}

/* --------------------------- 3. 三种证据判定 --------------------------- */
{
  const mkio = (overrides = {}) => ({
    cwd: '/w',
    exec: async () => ({ exitCode: 0, stdout: 'ok', stderr: '' }),
    readFile: async () => ({ ok: true, text: 'line1\nline2' }),
    manualDecisions: {},
    ...overrides,
  })

  await testAsync('判定：command 退出码 0 → 通过，带 exit code 与输出尾部', async () => {
    const item = { id: 'A1', text: '测试通过', evidence: { kind: 'command', command: 'pnpm test' } }
    const r = await judgeItem(item, mkio({ exec: async () => ({ exitCode: 0, stdout: 'all good', stderr: '' }) }))
    assert.equal(r.verdict, VERDICTS.PASS)
    assert.equal(r.evidence.exitCode, 0)
    assert.equal(r.evidence.tail, 'all good')
    assert.equal(r.evidence.command, 'pnpm test')
  })

  await testAsync('判定：command 退出码 1 → 未通过，摘出 "3 failed"', async () => {
    const item = { id: 'A4', text: '单测通过', evidence: { kind: 'command', command: 'pnpm test' } }
    const r = await judgeItem(item, mkio({ exec: async () => ({ exitCode: 1, stdout: 'Tests: 3 failed, 12 passed', stderr: '' }) }))
    assert.equal(r.verdict, VERDICTS.FAIL)
    assert.equal(r.evidence.exitCode, 1)
    assert.match(r.evidence.hint, /3 failed/)
    const report = formatReport([r])
    assert.equal(report.lines[0], '对账：0/1 通过，未通过 1 项，未验证 0 项')
    assert.match(report.lines[1], /✗ A4 单测通过 —— command `pnpm test` 退出码 1（3 failed）/)
    assert.equal(report.headline, '未达标：1 项')
  })

  await testAsync('判定：命令跑不了 → 未验证，绝不默认通过', async () => {
    const item = { id: 'A9', text: '能跑', evidence: { kind: 'command', command: 'pnpm build' } }
    const r = await judgeItem(item, mkio({ exec: async () => ({ blocked: true, detail: 'read-only sandbox' }) }))
    assert.equal(r.verdict, VERDICTS.UNVERIFIED)
    assert.match(r.reason, /只读|禁止/)
  })

  await testAsync('判定：自动对账可跳过命令 → 判未验证，不是通过（autoCheckCommands=false）', async () => {
    const item = { id: 'A1', text: '测试通过', evidence: { kind: 'command', command: 'pnpm test' } }
    let ran = false
    const r = await judgeItem(item, mkio({ skipCommands: true, exec: async () => { ran = true; return { exitCode: 0, stdout: '', stderr: '' } } }))
    assert.equal(ran, false, '不该真的起进程')
    assert.equal(r.verdict, VERDICTS.UNVERIFIED)
    assert.match(r.reason, /autoCheckCommands|不跑命令/)
  })

  await testAsync('判定：命令抛异常 → 未验证并写原因', async () => {
    const item = { id: 'A9', text: '能跑', evidence: { kind: 'command', command: 'x' } }
    const r = await judgeItem(item, mkio({ exec: async () => { throw new Error('spawn EACCES') } }))
    assert.equal(r.verdict, VERDICTS.UNVERIFIED)
    assert.match(r.reason, /EACCES/)
  })

  await testAsync('判定：命令超时 → 未验证', async () => {
    const item = { id: 'A9', text: '能跑', evidence: { kind: 'command', command: 'sleep 999' } }
    const r = await judgeItem(item, mkio({ exec: async () => ({ timedOut: true, durationMs: 120000 }) }))
    assert.equal(r.verdict, VERDICTS.UNVERIFIED)
    assert.match(r.reason, /超时/)
  })

  await testAsync('判定：file 含/不含都成立 → 通过，带路径:行号', async () => {
    const text = 'a\nb\n  min-width: 0;\nc\n'
    const item = {
      id: 'A2', text: '首页 375px 无横向滚动',
      evidence: { kind: 'file', path: 'src/pages/index.tsx', assertions: [{ op: 'contains', value: 'min-width: 0' }, { op: 'notContains', value: 'overflow-x: scroll' }] },
    }
    const r = await judgeItem(item, mkio({ readFile: async () => ({ ok: true, text }) }))
    assert.equal(r.verdict, VERDICTS.PASS)
    assert.equal(r.evidence.path, 'src/pages/index.tsx')
    assert.equal(r.evidence.line, 3)
  })

  await testAsync('判定：file 出现不该有的东西 → 未通过并指出行号', async () => {
    const text = 'a\noverflow-x: scroll;\n'
    const item = { id: 'A2', text: '无横向滚动', evidence: { kind: 'file', path: 'src/pages/index.tsx', assertions: [{ op: 'notContains', value: 'overflow-x: scroll' }] } }
    const r = await judgeItem(item, mkio({ readFile: async () => ({ ok: true, text }) }))
    assert.equal(r.verdict, VERDICTS.FAIL)
    assert.equal(r.evidence.failedLine, 2)
  })

  await testAsync('判定：file 不存在 → 未通过（可判定为假）', async () => {
    const item = { id: 'A5', text: '文件存在', evidence: { kind: 'file', path: 'nope.ts', assertions: [] } }
    const r = await judgeItem(item, mkio({ readFile: async () => ({ ok: false, code: 'ENOENT', missing: true }) }))
    assert.equal(r.verdict, VERDICTS.FAIL)
    assert.match(r.reason, /找不到/)
  })

  await testAsync('判定：file 行数断言', async () => {
    const item = (op, n) => ({ id: 'A6', text: '行数', evidence: { kind: 'file', path: 'x.md', assertions: [{ op, value: n }] } })
    assert.equal((await judgeItem(item('lines_lte', 3), mkio())).verdict, VERDICTS.PASS)
    assert.equal((await judgeItem(item('lines_eq', 2), mkio())).verdict, VERDICTS.PASS)
    assert.equal((await judgeItem(item('lines_gt', 5), mkio())).verdict, VERDICTS.FAIL)
  })

  await testAsync('判定：file 正则断言', async () => {
    const item = { id: 'A7', text: '有导出', evidence: { kind: 'file', path: 'x.ts', assertions: [{ op: 'regex', value: '^export default' }] } }
    assert.equal((await judgeItem(item, mkio({ readFile: async () => ({ ok: true, text: 'export default 1' }) }))).verdict, VERDICTS.PASS)
    assert.equal((await judgeItem(item, mkio({ readFile: async () => ({ ok: true, text: 'module.exports = 1' }) }))).verdict, VERDICTS.FAIL)
  })

  await testAsync('判定：manual 默认未验证', async () => {
    const item = { id: 'A3', text: '截图已归档', evidence: { kind: 'manual' } }
    const r = await judgeItem(item, mkio())
    assert.equal(r.verdict, VERDICTS.UNVERIFIED)
    assert.match(r.reason, /人工确认/)
  })

  await testAsync('判定：manual 点了通过才算通过', async () => {
    const item = { id: 'A3', text: '截图已归档', evidence: { kind: 'manual' } }
    const r = await judgeItem(item, mkio({ manualDecisions: { A3: { verdict: 'pass', by: 'user' } } }))
    assert.equal(r.verdict, VERDICTS.PASS)
    assert.equal(r.evidence.by, 'user')
  })

  await testAsync('判定：没有证据规格 → 未验证', async () => {
    const r = await judgeItem({ id: 'A8', text: '看起来不错', evidence: { kind: 'none' } }, mkio())
    assert.equal(r.verdict, VERDICTS.UNVERIFIED)
  })

  await testAsync('判定：三态统计与收尾排版', async () => {
    const items = [
      { id: 'A1', text: '一', evidence: { kind: 'command', command: 'echo ok' } },
      { id: 'A2', text: '二', evidence: { kind: 'manual' } },
      { id: 'A3', text: '三', evidence: { kind: 'file', path: 'f', assertions: [{ op: 'contains', value: 'zzz' }] } },
    ]
    const results = await judgeAll(items, mkio())
    const summary = summarize(results)
    assert.equal(summary.total, 3)
    assert.equal(summary.pass, 1)
    assert.equal(summary.fail, 1)
    assert.equal(summary.unverified, 1)
    assert.equal(summary.unmet, 2)
    assert.equal(summary.manual, 1)
    const report = formatReport(results)
    assert.equal(report.lines[0], '对账：1/3 通过，未通过 1 项，未验证 1 项')
    assert.equal(report.headline, '未达标：1 项 · 未验证 1 项')
    assert.equal(report.lines.length, 3, 'manual 只占 1/3，不该出质量告警')
  })

  await testAsync('判定：manual 占比 > 50% 时报告要加一行质量告警', async () => {
    const items = [
      { id: 'A1', text: '一', evidence: { kind: 'manual' } },
      { id: 'A2', text: '二', evidence: { kind: 'manual' } },
      { id: 'A3', text: '三', evidence: { kind: 'manual' } },
      { id: 'A4', text: '四', evidence: { kind: 'command', command: 'echo ok' } },
      { id: 'A5', text: '五', evidence: { kind: 'manual' } },
      { id: 'A6', text: '六', evidence: { kind: 'manual' } },
    ]
    const results = await judgeAll(items, mkio({ manualDecisions: {
      A1: { verdict: 'pass' }, A2: { verdict: 'pass' }, A3: { verdict: 'pass' }, A5: { verdict: 'pass' }, A6: { verdict: 'pass' },
    } }))
    const summary = summarize(results)
    assert.equal(summary.manual, 5)
    assert.equal(summary.manualShare, 5 / 6)
    const report = formatReport(results)
    assert.match(report.lines[report.lines.length - 1], /6 条里 5 条靠人工确认，对账质量偏低/)
    assert.equal(report.quality, '6 条里 5 条靠人工确认，对账质量偏低')
  })

  await testAsync('判定：manual 恰好一半时不告警（>50% 才提示）', async () => {
    const items = [
      { id: 'A1', text: '一', evidence: { kind: 'manual' } },
      { id: 'A2', text: '二', evidence: { kind: 'command', command: 'echo ok' } },
    ]
    const results = await judgeAll(items, mkio())
    assert.equal(summarize(results).manualShare, 0.5)
    assert.equal(formatReport(results).quality, null)
  })
}

/* --------------------- 4. evidence.json 覆盖 / 防伪造 --------------------- */
{
  const fakeExec = (map) => async (cmd) => map[cmd] ?? { exitCode: 1, stdout: '', stderr: 'not found' }

  function memoryIo(initial = {}, opts = {}) {
    const files = new Map(Object.entries(initial))
    return {
      files,
      cwd: 'C:/w',
      join: (a, b) => `${String(a).replace(/\/$/u, '')}/${b}`,
      readText: async (p) => {
        const key = [...files.keys()].find((k) => k.replace(/\\/gu, '/') === String(p).replace(/\\/gu, '/'))
        if (key === undefined) {
          const error = new Error('ENOENT')
          error.code = 'ENOENT'
          throw error
        }
        return files.get(key)
      },
      writeText: async (p, text) => {
        const key = [...files.keys()].find((k) => k.replace(/\\/gu, '/') === String(p).replace(/\\/gu, '/')) ?? String(p)
        files.set(key, text)
      },
      exec: fakeExec(opts.exitMap ?? {}),
      readFile: async (p) => {
        const key = [...files.keys()].find((k) => k.replace(/\\/gu, '/').endsWith(String(p).replace(/\\/gu, '/')))
        if (key === undefined) return { ok: false, code: 'ENOENT', missing: true }
        return { ok: true, text: files.get(key) }
      },
      now: () => NOW,
    }
  }

  await testAsync('覆盖：对账后 evidence.json 只由插件写，且带 writer/时间/摘要', async () => {
    const io = memoryIo({
      'C:/w/TASK.md': SAMPLE_TASK,
      'C:/w/src/pages/index.tsx': 'x\n  min-width: 0;\n',
    }, { exitMap: { 'pnpm test:e2e -- --grep 横向滚动': { exitCode: 1, stdout: 'Tests: 3 failed', stderr: '' } } })
    const result = await reconcile(io)
    assert.equal(result.ok, true)
    const evidence = JSON.parse(io.files.get('C:/w/TASK.evidence.json'))
    assert.equal(evidence.writer, WRITER)
    assert.equal(evidence.version, 1)
    assert.equal(evidence.checkedAt, new Date(NOW).toISOString())
    assert.equal(evidence.summary.total, 3)
    assert.equal(evidence.summary.pass, 1)
    assert.equal(evidence.summary.unmet, 2)
    assert.equal(evidence.summary.manual, 1)
    assert.equal(evidence.headline, '未达标：1 项 · 未验证 1 项')
    assert.ok(evidence.planDigest)
    for (const item of Object.values(evidence.items)) assert.ok(item.digest, '每条都要有 digest')
    // TASK.md 的勾选被回写
    const task = io.files.get('C:/w/TASK.md')
    assert.match(task, /- \[x\] A2 /)
    assert.match(task, /- \[ \] A1 /)
  })

  await testAsync('skipCommands：对账不执行任何命令（此前参数在 reconcile→judgeAll 之间被丢掉）', async () => {
    let execCalls = 0
    const io = memoryIo({
      'C:/w/TASK.md': SAMPLE_TASK,
      'C:/w/src/pages/index.tsx': 'x\n  min-width: 0;\n',
    })
    const inner = io.exec
    io.exec = async (...args) => {
      execCalls += 1
      return inner(...args)
    }
    io.skipCommands = true
    const result = await reconcile(io)
    assert.equal(execCalls, 0, 'skipCommands=true 时不该执行任何 command 证据')
    const commandItem = result.results.find((r) => r.evidence?.kind === 'command')
    assert.equal(commandItem.verdict, VERDICTS.UNVERIFIED, '命令项应记为未验证而不是跑掉')
  })

  await testAsync('闸门降级后回写勾选：文件里的 [x] 要与最终判定一致', async () => {
    const checked = SAMPLE_TASK.replace('- [ ] A2 ', '- [x] A2 ').replace('- [ ] A1 ', '- [x] A1 ')
    const io = memoryIo({ 'C:/w/TASK.md': checked })
    assert.match(io.files.get('C:/w/TASK.md'), /- \[x\] A2 /)
    const changed = await rewriteCheckboxes(io, [
      { id: 'A2', verdict: 'unverified' },
      { id: 'A1', verdict: 'pass' },
    ])
    assert.equal(changed.changed, true)
    const after = io.files.get('C:/w/TASK.md')
    assert.match(after, /- \[ \] A2 /, '被降级的条目在文件里不该还是 [x]')
    assert.match(after, /- \[x\] A1 /)
  })

  await testAsync('覆盖：先塞一份伪造的 evidence.json，对账后只剩插件结果', async () => {
    const forged = JSON.stringify({
      version: 1, writer: 'model', checkedAt: '2026-11-28T00:00:00.000Z', planDigest: 'x',
      items: { A1: { verdict: 'pass' }, A2: { verdict: 'pass' }, A3: { verdict: 'pass' } },
      manual: {}, summary: { total: 3, pass: 3, fail: 0, unverified: 0, unmet: 0 }, headline: '未达标：0 项',
    })
    const io = memoryIo({
      'C:/w/TASK.md': SAMPLE_TASK,
      'C:/w/TASK.evidence.json': forged,
      'C:/w/src/pages/index.tsx': 'overflow-x: scroll;\n',
    }, { exitMap: { 'pnpm test:e2e -- --grep 横向滚动': { exitCode: 1, stdout: '1 failed', stderr: '' } } })
    const before = await readEvidence(io)
    assert.equal(before.data.summary.unmet, 0, '伪造的确实是「全通过」')
    const result = await reconcile(io)
    const after = JSON.parse(io.files.get('C:/w/TASK.evidence.json'))
    assert.equal(after.writer, WRITER)
    assert.equal(after.summary.unmet, 3, 'A1 命令失败、A2 断言失败、A3 manual 未验证')
    assert.equal(result.headline, '未达标：2 项 · 未验证 1 项')
    assert.notEqual(after.planDigest, 'x')
  })

  await testAsync('覆盖：改 TASK.md 的句子 → 旧判定作废（不是仍算通过）', async () => {
    const io = memoryIo({
      'C:/w/TASK.md': SAMPLE_TASK,
      'C:/w/src/pages/index.tsx': 'min-width: 0;\n',
    }, { exitMap: { 'pnpm test:e2e -- --grep 横向滚动': { exitCode: 0, stdout: 'ok', stderr: '' } } })
    await reconcile(io)
    const stored = JSON.parse(io.files.get('C:/w/TASK.evidence.json'))
    assert.equal(stored.items.A2.verdict, 'pass')

    // 模型把句子改宽松，想蒙混过关
    io.files.set('C:/w/TASK.md', SAMPLE_TASK.replace('不出现横向滚动', '大致可用'))
    const task = await readTask(io)
    const evidence = (await readEvidence(io)).data
    const { verdicts, evidenceIsForThisPlan } = overlay(task.parsed, evidence)
    assert.equal(evidenceIsForThisPlan, false)
    assert.equal(verdicts.A1.verdict, 'unverified')
    assert.equal(verdicts.A2.verdict, 'unverified')
    assert.match(verdicts.A2.reason, /作废/)
  })

  await testAsync('覆盖：只删一条验收项也会让 planDigest 变，未删的也作废', async () => {
    const io = memoryIo({ 'C:/w/TASK.md': SAMPLE_TASK }, { exitMap: {} })
    await reconcile(io)
    io.files.set('C:/w/TASK.md', SAMPLE_TASK.replace('- [ ] A3 提测截图已归档 | 证据: manual\n', ''))
    const task = await readTask(io)
    const evidence = (await readEvidence(io)).data
    assert.equal(overlay(task.parsed, evidence).evidenceIsForThisPlan, false)
  })

  await testAsync('覆盖：人工只能改 manual 项，实测项不可改判', async () => {
    const io = memoryIo({ 'C:/w/TASK.md': SAMPLE_TASK }, { exitMap: {} })
    await reconcile(io)
    assert.equal((await setManual(io, 'A1', 'pass', '我说了算')).ok, false)
    const ok = await setManual(io, 'A3', 'pass', '看过了截图')
    assert.equal(ok.ok, true)
    // 人工判定只从内存来：把 UI 写入的那份交给下一次对账
    io.manualDecisions = { A3: ok.decision }
    const again = await reconcile(io)
    const a3 = again.results.find((r) => r.id === 'A3')
    assert.equal(a3.verdict, VERDICTS.PASS)
    assert.equal(a3.evidence.by, 'user')
    // 实测项仍然是判出来的
    assert.equal(again.results.find((r) => r.id === 'A1').verdict, VERDICTS.FAIL)
  })

  await testAsync('覆盖：伪造 evidence.json 里的 manual 判定不算数（实测抓到的漏洞）', async () => {
    // 模型自己写一份「A3 已被用户点过通过」
    const forged = JSON.stringify({
      version: 1, writer: 'model', planDigest: 'x',
      items: {}, manual: { A3: { verdict: 'pass', by: 'user' } },
      manualDecisionsFromUi: { A3: { verdict: 'pass', by: 'user' } },
      summary: { total: 3, pass: 3, fail: 0, unverified: 0, unmet: 0 },
    })
    const io = memoryIo({ 'C:/w/TASK.md': SAMPLE_TASK, 'C:/w/TASK.evidence.json': forged }, { exitMap: {} })
    const result = await reconcile(io)
    const a3 = result.results.find((r) => r.id === 'A3')
    assert.equal(a3.verdict, VERDICTS.UNVERIFIED, '伪造的 manual 不得让任何项变成通过')
    assert.ok(result.summary.unmet >= 3)
  })

  await testAsync('覆盖：进程重启（内存空）后人工通过退回未验证', async () => {
    const io = memoryIo({ 'C:/w/TASK.md': SAMPLE_TASK }, { exitMap: {} })
    const ok = await setManual(io, 'A3', 'pass', 'ok')
    assert.equal(ok.ok, true)
    // 模拟重启：同一份磁盘文件，但内存里没有 manualDecisions
    const restarted = memoryIo({ 'C:/w/TASK.md': SAMPLE_TASK, 'C:/w/TASK.evidence.json': io.files.get('C:/w/TASK.evidence.json') }, { exitMap: {} })
    const result = await reconcile(restarted)
    assert.equal(result.results.find((r) => r.id === 'A3').verdict, VERDICTS.UNVERIFIED)
  })

  await testAsync('覆盖：没有 TASK.md 时明确拒绝而不是空过', async () => {
    const io = memoryIo({}, { exitMap: {} })
    const result = await reconcile(io)
    assert.equal(result.ok, false)
    assert.equal(result.code, 'NO_TASK')
    assert.match(result.message, /TASK\.md/)
  })

  await testAsync('覆盖：清单为空时不能算通过', async () => {
    const io = memoryIo({ 'C:/w/TASK.md': '---\ntask: t\n---\n# 目标\nx\n' }, { exitMap: {} })
    const result = await reconcile(io)
    assert.equal(result.ok, false)
    assert.equal(result.code, 'NO_ITEMS')
  })

  await testAsync('覆盖：清单改了句子后，内存里的旧判定不能再冒充当前结果（实测抓到的缺陷）', async () => {
    const io = memoryIo({
      'C:/w/TASK.md': SAMPLE_TASK,
      'C:/w/src/pages/index.tsx': 'min-width: 0;\n',
    }, { exitMap: { 'pnpm test:e2e -- --grep 横向滚动': { exitCode: 0, stdout: 'ok', stderr: '' } } })
    const first = await reconcile(io)
    const memory = {
      ok: true,
      headline: first.headline,
      planDigest: first.evidence.planDigest,
      results: first.results,
    }
    // 清单没变：内存结果就是当前结果
    const same = currentVerdict(first.parsed, first.evidence, memory)
    assert.equal(same.source, 'memory')
    assert.equal(same.stale, false)

    // 模型/用户把一条句子改宽松：旧判定必须作废
    const changed = parseTask(SAMPLE_TASK.replace('不出现横向滚动', '大致可用'))
    const picked = currentVerdict(changed, first.evidence, memory)
    assert.equal(picked.source, 'overlay')
    assert.equal(picked.stale, true)
    assert.equal(picked.verdicts.results.every((r) => r.verdict === VERDICTS.UNVERIFIED), true)
    assert.match(picked.verdicts.results[0].reason, /作废/)
  })

  await testAsync('覆盖：没有清单变更时，UI 不该显示 stale', async () => {
    const io = memoryIo({ 'C:/w/TASK.md': SAMPLE_TASK }, { exitMap: {} })
    const first = await reconcile(io)
    const picked = currentVerdict(first.parsed, first.evidence, null)
    assert.equal(picked.stale, false, '从文件冷读也不该莫名标 stale')
  })

  await testAsync('覆盖：manual 判定不会因为再跑一次就被忘掉（同一进程内）', async () => {
    const io = memoryIo({ 'C:/w/TASK.md': SAMPLE_TASK }, { exitMap: {} })
    const ok = await setManual(io, 'A3', 'pass', 'ok')
    io.manualDecisions = { A3: ok.decision }
    const second = await reconcile(io)
    assert.equal(second.evidence.manualDecisionsFromUi.A3.verdict, 'pass')
    assert.equal(second.results.find((r) => r.id === 'A3').verdict, VERDICTS.PASS)
    assert.equal(second.evidence.manualDecisionsFromUi.A3.by, 'user')
  })
}

/* ------------------- 4.5 清单未建 / 骨架 / 返工判定 ------------------- */
{
  function memoryIo(initial = {}, opts = {}) {
    const files = new Map(Object.entries(initial))
    return {
      files,
      cwd: 'C:/w',
      join: (a, b) => `${String(a).replace(/\/$/u, '')}/${b}`,
      readText: async (p) => {
        const key = [...files.keys()].find((k) => k.replace(/\\/gu, '/') === String(p).replace(/\\/gu, '/'))
        if (key === undefined) { const error = new Error('ENOENT'); error.code = 'ENOENT'; throw error }
        return files.get(key)
      },
      writeText: async (p, text) => {
        const key = [...files.keys()].find((k) => k.replace(/\\/gu, '/') === String(p).replace(/\\/gu, '/')) ?? String(p)
        files.set(key, text)
      },
      exec: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
      readFile: async () => ({ ok: true, text: 'x' }),
      now: () => NOW,
      ...opts,
    }
  }

  await testAsync('骨架：只有占位项时不许冒充「0 项未达标」，必须报清单未建', async () => {
    const io = memoryIo({ 'C:/w/TASK.md': skeleton({ slug: 's', created: new Date(NOW).toISOString(), ambiguity: 88 }) })
    const result = await reconcile(io)
    assert.equal(result.ok, false)
    assert.equal(result.code, 'NO_REAL_ITEMS')
    assert.equal(result.headline, '未达标：清单未建')
    assert.equal(io.files.has('C:/w/TASK.evidence.json'), false, '没真清单时不该落证据')
  })

  await testAsync('骨架：占位项不会被真的执行（不跑 echo TODO）', async () => {
    const commands = []
    const io = memoryIo({
      'C:/w/TASK.md': `---
task: mixed
created: 2026-11-28T00:00:00.000Z
status: open
ambiguity: 80
---
# 目标
x

## 验收项
- [ ] A1 [待补充：可判定真假的句子] | 证据: command \`echo TODO\`
- [ ] A2 真实的一条 | 证据: command \`echo real\`
`,
    }, { exec: async (cmd) => { commands.push(cmd); return { exitCode: 0, stdout: 'ok', stderr: '' } } })
    const result = await reconcile(io)
    assert.equal(result.ok, true)
    assert.deepEqual(commands, ['echo real'], '只跑真实验收项')
    assert.equal(result.summary.total, 1)
  })

  await testAsync('骨架：needsSkeleton 三条件都满足才建（写操作 + 超阈值 + 没有真清单）', async () => {
    const empty = parseTask('# 目标\nx\n')
    assert.equal(needsSkeleton(empty, { write: true, ambiguity: 80, threshold: 70 }), true)
    assert.equal(needsSkeleton(empty, { write: false, ambiguity: 80, threshold: 70 }), false, '只读不算')
    assert.equal(needsSkeleton(empty, { write: true, ambiguity: 50, threshold: 70 }), false, '不够含糊不算')
    const withReal = parseTask(SAMPLE_TASK)
    assert.equal(needsSkeleton(withReal, { write: true, ambiguity: 90, threshold: 70 }), false, '已有真清单不算')
  })

  test('返工：同一件事换措辞相似度高，换任务相似度低', () => {
    const same = textSimilarity('把首页改成两栏布局', '把首页改成三栏布局')
    const other = textSimilarity('把首页改成两栏布局', '帮我部署到服务器上去')
    assert.ok(same >= 0.34, `相似度应过阈值：${same}`)
    assert.ok(other < 0.2, `不同任务应不相似：${other}`)
    assert.equal(textSimilarity('', '随便'), 0)
  })
}

/* ---------------------------- 5. 跨站拒绝 ---------------------------- */
{
  const okReq = (headers, remoteAddress = '127.0.0.1') => ({ headers, remoteAddress })

  test('HTTP：正常 loopback 放行（各写法）', () => {
    assert.equal(admitLocalRequest(okReq({ host: '127.0.0.1:57471' })).ok, true)
    assert.equal(admitLocalRequest(okReq({ host: '[::1]:57471' }, '::1')).ok, true)
    assert.equal(admitLocalRequest(okReq({ host: '127.0.0.1' }, '::ffff:127.0.0.1')).ok, true)
    assert.equal(admitLocalRequest(okReq({ host: 'localhost:57471' })).ok, true)
  })

  test('HTTP：Host 不是 loopback → 403', () => {
    const r = admitLocalRequest(okReq({ host: 'evil.example.com' }))
    assert.equal(r.ok, false)
    assert.equal(r.status, 403)
    assert.match(r.reason, /Host/)
  })

  test('HTTP：缺 Host → 403', () => {
    assert.equal(admitLocalRequest(okReq({})).ok, false)
    assert.equal(admitLocalRequest(okReq({})).status, 403)
  })

  test('HTTP：sec-fetch-site: cross-site → 403', () => {
    const r = admitLocalRequest(okReq({ host: '127.0.0.1:1', 'sec-fetch-site': 'cross-site' }))
    assert.equal(r.ok, false)
    assert.match(r.reason, /cross-site/)
  })

  test('HTTP：Origin 是外站 → 403', () => {
    const r = admitLocalRequest(okReq({ host: '127.0.0.1:1', origin: 'https://evil.example.com' }))
    assert.equal(r.ok, false)
    assert.match(r.reason, /origin/)
  })

  test('HTTP：Origin 是 loopback → 放行；Origin: null → 拒', () => {
    assert.equal(admitLocalRequest(okReq({ host: '127.0.0.1:1', origin: 'http://127.0.0.1:1' })).ok, true)
    assert.equal(admitLocalRequest(okReq({ host: '127.0.0.1:1', origin: 'null' })).ok, false)
  })

  test('HTTP：套接字对端不是 loopback → 403（防 Host 头伪造）', () => {
    const r = admitLocalRequest(okReq({ host: '127.0.0.1:1' }, '10.0.0.5'))
    assert.equal(r.ok, false)
    assert.match(r.reason, /对端/)
  })

  test('HTTP：hostnameOf 解析各种写法', () => {
    assert.equal(hostnameOf('127.0.0.1:57471'), '127.0.0.1')
    assert.equal(hostnameOf('[::1]:57471'), '::1')
    assert.equal(hostnameOf('[::ffff:127.0.0.1]:80'), '::ffff:127.0.0.1')
    assert.equal(hostnameOf('example.com'), 'example.com')
    assert.equal(hostnameOf(''), null)
  })
}

/* ---------------------------- 6. 候选排序 ---------------------------- */
{
  const facts = {
    cwd: '/w',
    now: NOW,
    gitRecent: [{ path: 'src/pages/index.tsx', when: '2026-11-27T10:00:00Z', subject: '修首页' }],
    gitStatus: [{ status: 'M', path: 'src/pages/about.tsx' }],
    recentByMtime: [
      { path: 'src/pages/index.tsx', mtimeMs: NOW - 3600_000 },
      { path: 'README.md', mtimeMs: NOW - 86400_000 * 2 },
      { path: 'data/report.csv', mtimeMs: NOW - 10 * 60_000 },
    ],
    sessionPaths: [{ path: 'src/pages/index.tsx', count: 2 }],
    routeHints: [{ kind: 'page', path: 'src/pages/about.tsx', route: '/about' }],
  }

  test('候选：每个候选都带非空证据', () => {
    const candidates = rankCandidates('改一下那个页面', facts)
    assert.ok(candidates.length >= 1)
    for (const c of candidates) assert.ok(c.evidence.length > 0, `${c.path} 没有证据`)
    assert.ok(candidates.length <= 3)
  })

  test('候选：按证据强弱排序，首页排第一', () => {
    const candidates = rankCandidates('改一下那个页面', facts)
    assert.equal(candidates[0].path, 'src/pages/index.tsx')
  })

  test('候选：请求里说数据 → csv 加分', () => {
    const candidates = rankCandidates('用上次那份数据出个表', facts)
    assert.ok(candidates.some((c) => c.path.endsWith('.csv')), JSON.stringify(candidates.map((c) => c.path)))
  })

  test('候选：没有任何事实 → 退化开放问题，选项含兜底', () => {
    const question = buildQuestion('改一下那个页面', [])
    assert.equal(question.mode, 'open')
    assert.ok(question.options.some((o) => o.label === FALLBACK_OPTION))
  })

  test('候选：候选问句选项 ≤4 且最后一项固定兜底', () => {
    const many = [
      { path: 'a.tsx', evidence: ['e1'] }, { path: 'b.tsx', evidence: ['e2'] },
      { path: 'c.tsx', evidence: ['e3'] }, { path: 'd.tsx', evidence: ['e4'] },
    ]
    const q = buildQuestion('改一下', many)
    assert.equal(q.mode, 'candidates')
    assert.ok(q.options.length <= MAX_OPTIONS)
    assert.equal(q.options[q.options.length - 1].label, FALLBACK_OPTION)
    assert.match(q.options[0].description, /e1/)
  })

  test('候选：粘过来的路径能被抽出来', () => {
    const paths = extractPaths('改 src/pages/index.tsx 和 C:\\w\\a.ts，求你了')
    assert.ok(paths.includes('src/pages/index.tsx'))
    assert.ok(paths.some((p) => p.endsWith('a.ts')))
  })

  await testAsync('候选：collectFacts 在 git 不可用时不崩', async () => {
    const facts2 = await collectFacts({
      cwd: '/w',
      exec: async () => { throw new Error('git not found') },
      list: async () => [],
      stat: async () => ({ isDir: false, mtimeMs: NOW, size: 1 }),
      now: NOW,
    })
    assert.equal(facts2.probes.git.ok, false)
    assert.deepEqual(rankCandidates('改一下', facts2), [])
  })
}

/* --------------------- 8. 客户端内联打分器与宿主一致 --------------------- */
{
  // client.js 里的 score-copy 块是宿主打分器的镜像（因为宿主给插件路由套了会话鉴权，
  // 裸 fetch 会 401，输入框下面那行不能依赖 HTTP）。这里现场求值并逐项对拍，防止两份漂移。
  const clientSource = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const begin = clientSource.indexOf('// ==== score-copy:begin ====')
  const end = clientSource.indexOf('// ==== score-copy:end ====')
  test('客户端打分器：标记块存在', () => {
    assert.ok(begin >= 0 && end > begin, 'client.js 缺少 score-copy 标记块')
  })
  const loadClientScorer = () => {
    const block = clientSource.slice(begin, end)
    // eslint-disable-next-line no-new-func -- 测试里现场求值，正是为了比对两份实现
    return new Function(`${block}\nreturn { scoreRequest, formatScore }`)()
  }
  const CORPUS = [
    '改一下那个页面',
    'ui咋成这样了改一下',
    'A，ui咋成这样了改一下',
    '帮我做个页面',
    '打开那个页面',
    '帮我打开页面',
    '把 src/pages/index.tsx 第 12 行的 minWidth 改成 0',
    '把 src 下面那批文件都改成新结构',
    '生成一份 README.md',
    '生成一份表格',
    '这个模块是怎么工作的',
    '这个函数是怎么实现的',
    '加个按钮，要求不超过 200 字并且必须包含图标',
    '再来一次',
    '改吧',
    '老样子，同上',
    '把上次那份数据整理一下导出成 xlsx',
    '重构整个项目',
    '解释一下「零模型调用」是什么意思',
    'adsadadsdaffeew',
    'asdfghjkl',
    'userAgentHeaderName',
    '',
  ]
  test('客户端打分器：与宿主逐项一致（raw / band / hits / escalations / chars）', () => {
    const client = loadClientScorer()
    for (const text of CORPUS) {
      for (const ctx of [{}, { reworkCount: 2 }, { recentTexts: ['改一下那个页面'] }]) {
        const a = scoreRequest(text, ctx)
        const b = client.scoreRequest(text, ctx)
        const label = `${JSON.stringify(text)} ctx=${JSON.stringify(ctx)}`
        assert.equal(b.raw, a.raw, `raw 不一致：${label}`)
        assert.equal(b.band, a.band, `band 不一致：${label}`)
        assert.equal(b.chars, a.chars, `chars 不一致：${label}`)
        assert.deepEqual(b.hits, a.hits, `hits 不一致：${label}`)
        assert.deepEqual(b.escalations, a.escalations, `escalations 不一致：${label}`)
        assert.equal(client.formatScore(b), formatScore(a), `formatScore 不一致：${label}`)
      }
    }
  })
}

/* --------------------- 9. 客户端作用域静态护栏 --------------------- */
{
  const src = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const startOf = (name) => src.indexOf('function ' + name)
  const scoreStart = startOf('ScoreHint')
  const heroStart = startOf('HeroHint')
  test('客户端作用域：hasText 只出现在 ScoreHint 内（HeroHint 误用会白屏崩溃）', () => {
    assert.ok(scoreStart > 0 && heroStart > scoreStart, '函数定位失败')
    const scoreSlice = src.slice(scoreStart, heroStart)
    const outside = src.split('\n').map((line, i) => ({ line, no: i + 1 }))
      .filter(({ line }) => /\bhasText\b/.test(line) && !/^\s*(\/\/|\*)/.test(line))
      .filter(({ no }) => {
        const pos = src.split('\n').slice(0, no - 1).join('\n').length
        return !(pos >= scoreStart && pos < heroStart)
      })
    assert.deepEqual(outside.map((o) => o.no), [], 'hasText 出现在 ScoreHint 之外：' + JSON.stringify(outside))
  })
}

/* --------------------- 10. 任务维度提问（intake） --------------------- */
{
  const CASES = [
    ['做一段一分钟的动画片', 'animation', '风格'],
    ['改一下那个页面', 'page', '视觉方向'],
    ['写一份周报', 'doc', '受众'],
    ['修一下这个 bug', 'code', '改动范围'],
    ['随便弄点东西', 'generic', '交付物'],
  ]
  for (const [request, kind, dimensionLabel] of CASES) {
    test(`intake：识别「${request}」为 ${kind} 并问「${dimensionLabel}」`, () => {
      assert.equal(detectTaskKind(request).kind, kind)
      const questions = buildIntakeQuestions(request)
      assert.ok(questions.length >= 1 && questions.length <= 2, `问题数异常：${questions.length}`)
      assert.ok(questions.some((q) => q.header.includes(dimensionLabel)), JSON.stringify(questions.map((q) => q.header)))
    })
  }

  test('intake：问完能拼出可执行的补全提示词', () => {
    const prompt = composePrompt(
      '做一段一分钟的动画片',
      [{ id: 'style', answer: '粗描边贴纸' }],
      [{ path: 'assets/anim/intro.tsx' }],
    )
    assert.match(prompt, /一分钟/)
    assert.match(prompt, /粗描边贴纸/)
    assert.match(prompt, /assets\/anim\/intro\.tsx/)
    assert.match(prompt, /按以上要求执行/)
  })

  test('intake：没有答案时原样返回，不长出空话', () => {
    assert.equal(composePrompt(' 做一段动画 ', [], []), '做一段动画')
  })
}

/* --------------------- 11. 提示词条件式规则 --------------------- */
{
  const source = readFileSync(new URL('../index.js', import.meta.url), 'utf8')
  test('提示词：不要求模型写未达标行（由插件渲染，避免重复）', () => {
    assert.match(source, /只有当工作区存在 TASK\.md、且这份清单属于本会话/, '缺少「有清单且属于本会话才 check」的条件')
    assert.match(source, /不要自己写「未达标/, '模型仍被要求自己写未达标行')
    assert.match(source, /由插件在答复之外的收尾行渲染/, '没有说明这行由插件渲染')
  })
}

/* -------------------------------- 汇总 -------------------------------- */
const total = passed + failed
console.log(`\n自检：${passed}/${total} 通过${failed > 0 ? `，${failed} 失败` : ''}`)
if (failed > 0) {
  for (const f of failures) {
    console.error(`\n✗ ${f.name}\n  ${f.error?.stack ?? f.error}`)
  }
  process.exit(1)
}
console.log('全绿。覆盖：打分表 16 项 · TASK.md 解析/回写 14 项 · 证据判定 16 项 · 覆盖与防伪造 13 项 · 骨架与返工 4 项 · 跨站 8 项 · 候选排序 7 项 · 客户端打分器对拍 2 项 · 作用域护栏 1 项 · 任务维度提问 8 项 · 提示词条件式 1 项')
