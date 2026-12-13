/**
 * 审计测试：把这一轮代码审计里发现的「容易回归的点」固定成断言。
 *
 * 覆盖四件事：
 *  1. reconcile open 的覆盖保护（别把另一个对话/另一个任务的清单静默毁掉）
 *  2. 对账回写（applyVerdicts）不能丢清单属主 `session:`，否则收尾行归属会飘
 *  3. 提问被取消时 probe_intent 不能抛异常（要返回可执行的降级结果）
 *  4. 会话状态表是 LRU，不是无序 FIFO（长跑里不能把正在用的会话挤掉）
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

import { skeleton, parseTask, applyVerdicts, openConflict, itemDigest, isPlanConfirmed, confirmPlan, claimPlan, hasRealItems, VERDICTS } from '../src/taskfile.js'
import { archivePlanFiles } from '../src/archive.js'
import { diffPlan, applyPlanDrift, evidenceLooksForeign, evidenceWriterKind, classifyTaskOwner, overlay, WRITER } from '../src/reconcile.js'
import { describeAge } from '../src/freshness.js'
import { shimExecResult } from '../demo/exec-shim.mjs'
import { rankCandidates } from '../src/probe.js'
import { collectSessionPaths } from '../src/session-paths.js'
import { headlineForCounts } from '../src/evidence.js'
import { checkPlanQuality, applyQualityGates } from '../src/quality.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const indexSource = readFileSync(path.join(here, '..', 'index.js'), 'utf8')

let passed = 0
const failures = []
function check(name, fn) {
  try {
    fn()
    passed++
    console.log(`  ✓ ${name}`)
  } catch (error) {
    failures.push(`${name}: ${error?.message ?? error}`)
    console.error(`  ✗ ${name}: ${error?.message ?? error}`)
  }
}

/* ------------------------- 1. open 覆盖保护 ------------------------- */
console.log('open 覆盖保护：')
check('没有现存清单 → 允许写', () => {
  assert.equal(openConflict(null, { slug: 'a', session: 's1' }), null)
})
check('同一任务同一会话 → 允许写', () => {
  assert.equal(openConflict({ slug: 'a', session: 's1' }, { slug: 'a', session: 's1' }), null)
})
check('别的任务 → 拒绝', () => {
  const conflict = openConflict({ slug: 'other', session: null }, { slug: 'mine', session: 's1' })
  assert.ok(conflict, '应当拒绝')
  assert.match(conflict.reason, /不同的任务清单/)
})
check('别的会话 → 拒绝并点名会话', () => {
  const conflict = openConflict({ slug: 'mine', session: 's-other' }, { slug: 'mine', session: 's1' })
  assert.ok(conflict, '应当拒绝')
  assert.match(conflict.reason, /另一个会话/)
  assert.equal(conflict.existingSession, 's-other')
})
check('force:true 只能覆盖**本会话**的任务，不能覆盖别人会话的', () => {
  assert.equal(openConflict({ slug: 'other', session: 's1' }, { slug: 'mine', session: 's1', force: true }), null)
  const foreign = openConflict({ slug: 'other', session: 's-other' }, { slug: 'mine', session: 's1', force: true })
  assert.ok(foreign, 'foreign 清单即使 force 也必须拒绝')
  assert.equal(foreign.foreign, true)
})
check('老清单没有 session 字段 → 按任务名判断，不误报会话冲突', () => {
  assert.equal(openConflict({ slug: 'mine', session: null }, { slug: 'mine', session: 's1' }), null)
})

/* --------------------- 2. 对账回写保留清单属主 --------------------- */
console.log('对账回写：')
check('skeleton 写入 session，parseTask 能读回', () => {
  const md = skeleton({ slug: 't', created: '2026-11-29T00:00:00Z', session: 'session-abc' })
  const parsed = parseTask(md)
  assert.equal(parsed.frontmatter.session, 'session-abc')
})
check('applyVerdicts 勾选+改 status 后，session 行仍在', () => {
  const md = skeleton({
    slug: 't',
    created: '2026-11-29T00:00:00Z',
    session: 'session-abc',
    items: [{ id: 'A1', text: '可判定的句子', evidence: 'command `echo ok`' }],
  })
  const applied = applyVerdicts(md, { A1: { verdict: 'pass' } }, { status: 'closed' })
  assert.equal(applied.changed, true, '回写应该发生了变化')
  const parsed = parseTask(applied.markdown)
  assert.equal(parsed.frontmatter.session, 'session-abc', 'session 行被丢了 → 归属会飘')
  assert.equal(parsed.frontmatter.status, 'closed')
  assert.match(applied.markdown, /- \[x\] A1/u)
})

/* ---------------------- 3/4. index.js 结构护栏 ---------------------- */
console.log('结构护栏：')
check('probe_intent 提问被取消时返回降级结果而不是抛异常', () => {
  assert.match(indexSource, /code: 'ASK_CANCELLED'/, '缺少 ASK_CANCELLED 降级分支')
  assert.match(indexSource, /probe ask cancelled/, '缺少取消日志')
})
check('会话状态表是 LRU（访问刷新顺序）', () => {
  assert.match(indexSource, /LRU：访问即刷新顺序/, '缺少 LRU 注释/实现')
  assert.match(indexSource, /state\.delete\(key\)\s*\n\s*state\.set\(key, entry\)/, '缺少 LRU 重排实现')
})
check('open 有覆盖保护且工具描述是条件式的', () => {
  assert.match(indexSource, /openConflict\(/, 'open 没有调用覆盖保护')
  assert.match(indexSource, /只有当工作区存在 TASK\.md 且这份清单属于本会话时，收工前才必须调用 action=check/, '工具描述仍是无条件要求')
})
check('present 不再被写操作 gate 拦截（它不是文件写）', () => {
  const block = /const WRITE_TOOLS = new Set\(\[([\s\S]*?)\]\)/u.exec(indexSource)
  assert.ok(block, '找不到 WRITE_TOOLS')
  assert.ok(!/'present'/.test(block[1]), "WRITE_TOOLS 里不该有 'present'")
})

/* ---------------------- 清单漂移（改清单留痕） ---------------------- */
console.log('清单漂移：')
check('确认记忆是 decision 对象时也要算确认（真 bug 回归）', () => {
  const applied = applyPlanDrift(
    [{ id: 'A1', text: 'x', verdict: 'pass' }],
    { edited: ['A1'], removed: [], added: [], count: 1 },
    { A1: { verdict: 'pass', by: 'user', at: 't' } },
    [{ id: 'A1', text: 'x' }],
  )
  assert.equal(applied.results[0].verdict, 'pass', '点了确认却被降级 = 确认通道失效')
  assert.equal(applied.changed, false)
})
check('确认记忆是字符串 pass 时兼容', () => {
  const applied = applyPlanDrift(
    [{ id: 'A1', text: 'x', verdict: 'pass' }],
    { edited: ['A1'], removed: [], added: [], count: 1 },
    { A1: 'pass' },
    [{ id: 'A1', text: 'x' }],
  )
  assert.equal(applied.results[0].verdict, 'pass')
})
check('读不到清单时不把现有判定全降级', () => {
  assert.match(indexSource, /if \(!parsed\) \{/, '缺少 parsed 空值护栏（IO 抖动会让全部条目变未验证）')
})

/* ---------------------- 清单漂移明细 ---------------------- */
console.log('清单漂移：')
check('原文没变 → 无漂移', () => {
  const drift = diffPlan([{ id: 'A1', text: 'x' }], [{ id: 'A1', text: 'x' }])
  assert.equal(drift.count, 0)
})
check('改软某条 → 记 edited', () => {
  const drift = diffPlan([{ id: 'A1', text: '首页无横向滚动' }], [{ id: 'A1', text: '首页有入口' }])
  assert.deepEqual(drift.edited, ['A1'])
  assert.equal(drift.count, 1)
})
check('删掉某条 → 记 removed', () => {
  const drift = diffPlan([{ id: 'A1', text: 'x' }, { id: 'A2', text: 'y' }], [{ id: 'A1', text: 'x' }])
  assert.deepEqual(drift.removed, ['A2'])
  assert.equal(drift.count, 1)
})
check('新增条目不算漂移（补清单是好事）', () => {
  const drift = diffPlan([{ id: 'A1', text: 'x' }], [{ id: 'A1', text: 'x' }, { id: 'A9', text: 'z' }])
  assert.deepEqual(drift.added, ['A9'])
  assert.equal(drift.count, 0)
})
check('只改证据命令（句子没变）也算漂移', () => {
  const original = parseTask(skeleton({
    slug: 't',
    created: '2026-11-30T00:00:00Z',
    items: [{ id: 'A1', text: '审计脚本全过', evidence: 'command `node test/audit.mjs`' }],
  }))
  const tampered = parseTask(skeleton({
    slug: 't',
    created: '2026-11-30T00:00:00Z',
    items: [{ id: 'A1', text: '审计脚本全过', evidence: 'command `node -e "process.exit(0)"`' }],
  }))
  const drift = diffPlan(
    original.items.map((item) => ({ id: item.id, text: item.text, digest: itemDigest(item) })),
    tampered.items.map((item) => ({ id: item.id, text: item.text, digest: itemDigest(item) })),
  )
  assert.deepEqual(drift.edited, ['A1'], '改证据命令必须算漂移，否则「把校验改弱」就拦不住')
})
check('首次对账前没有快照 → 不算漂移', () => {
  assert.equal(diffPlan(null, [{ id: 'A1', text: 'x' }]).count, 0)
})

/* ------------------ B 模式：改过的条目强制降级 ------------------ */
console.log('B 模式（改清单必须人确认）：')
check('改软的条目 → 强制未验证，并标记 downgraded', () => {
  const applied = applyPlanDrift(
    [{ id: 'A1', text: 'x', verdict: 'pass' }, { id: 'A2', text: 'y', verdict: 'pass' }],
    { edited: ['A1'], removed: [], added: [], count: 1 },
    {},
    [{ id: 'A1', text: 'x' }, { id: 'A2', text: 'y' }],
  )
  assert.equal(applied.results.find((r) => r.id === 'A1').verdict, 'unverified')
  assert.equal(applied.results.find((r) => r.id === 'A1').downgraded, 'edited')
  assert.equal(applied.results.find((r) => r.id === 'A2').verdict, 'pass', '没改的条目不该受影响')
})
check('删掉的条目 → 以未验证补回来（删掉不会让未达标变少）', () => {
  const applied = applyPlanDrift(
    [{ id: 'A1', text: 'x', verdict: 'pass' }],
    { edited: [], removed: ['A3'], added: [], count: 1 },
    {},
    [{ id: 'A1', text: 'x' }, { id: 'A3', text: '原来的第三条' }],
  )
  const restored = applied.results.find((r) => r.id === 'A3')
  assert.ok(restored, '被删的条目必须补回来')
  assert.equal(restored.verdict, 'unverified')
  assert.equal(restored.text, '原来的第三条')
  assert.equal(applied.results.filter((r) => r.verdict !== 'pass').length, 1)
})
check('用户点确认后恢复原判定', () => {
  const applied = applyPlanDrift(
    [{ id: 'A1', text: 'x', verdict: 'pass' }],
    { edited: ['A1'], removed: ['A3'], added: [], count: 2 },
    { A1: 'pass', A3: 'pass' },
    [{ id: 'A1', text: 'x' }, { id: 'A3', text: 'z' }],
  )
  assert.equal(applied.changed, false, '确认过就不该再降级')
  assert.equal(applied.results.filter((r) => r.verdict !== 'pass').length, 0)
})
check('只新增条目不算漂移', () => {
  const applied = applyPlanDrift(
    [{ id: 'A1', text: 'x', verdict: 'pass' }],
    { edited: [], removed: [], added: ['A9'], count: 0 },
    {},
    [{ id: 'A1', text: 'x' }],
  )
  assert.equal(applied.changed, false)
})
check('确认通道是受控的（confirmPlanChange 只在显式传 true 时放宽）', () => {
  assert.match(indexSource, /confirmPlanChange: body\.confirmChange === true/, '路由没有透传确认标记')
  const reconcileSource = readFileSync(path.join(here, '..', 'src', 'reconcile.js'), 'utf8')
  assert.match(reconcileSource, /planChangeDecisions/, '确认记录没有独立留痕段')
  assert.match(reconcileSource, /confirmPlanChange = false/, 'setManual 默认没有保持严格')
})

/* ---------------------- 清单质量门槛 ---------------------- */
console.log('清单质量门槛：')
check('合格清单 → ok', () => {
  const parsed = parseTask(skeleton({
    slug: 't',
    created: 'x',
    items: [
      { id: 'A1', text: '首页在 375px 下没有横向滚动', evidence: 'command `node test.mjs`' },
      { id: 'A2', text: 'README 含「## 安装」一节', evidence: 'file `README.md` 断言: 含 "## 安装"' },
      { id: 'A3', text: '构建命令退出码为 0', evidence: 'command `pnpm build`' },
    ],
  }))
  const quality = checkPlanQuality(parsed)
  assert.equal(quality.ok, true, quality.blocking.map((i) => i.message).join('；'))
})
check('短句 → 判不合格（不能算通过）', () => {
  const parsed = parseTask(skeleton({
    slug: 't',
    created: 'x',
    items: [{ id: 'A1', text: '有入口', evidence: 'command `echo 1`' }],
  }))
  const quality = checkPlanQuality(parsed)
  assert.equal(quality.ok, false)
  assert.ok(quality.blockedIds.includes('A1'))
})
check('缺命令/缺路径 → 判不合格', () => {
  const parsed = parseTask(skeleton({
    slug: 't',
    created: 'x',
    items: [
      { id: 'A1', text: '构建命令退出码为 0', evidence: 'command ' },
      { id: 'A2', text: 'README 有对应章节', evidence: 'file ' },
    ],
  }))
  const quality = checkPlanQuality(parsed)
  assert.ok(quality.blocking.some((i) => i.code === 'no-evidence'))
})
check('「看着合格但很松」的句子 → 判不合格（复用含糊度信号 + 锚点检查）', () => {
  for (const text of ['页面流畅就行', '体验优化一下', '那个页面改一下', '测试全部通过']) {
    const parsed = parseTask(skeleton({
      slug: 't',
      created: 'x',
      items: [{ id: 'A1', text, evidence: 'manual' }],
    }))
    const quality = checkPlanQuality(parsed)
    assert.equal(quality.ok, false, `「${text}」应当判不合格`)
    assert.ok(quality.blockedIds.includes('A1'), `「${text}」应当被降级`)
  }
})
check('有可判定锚点的句子不误伤', () => {
  for (const [text, evidence] of [
    ['首页在 375px 下没有横向滚动', 'command `node test.mjs`'],
    ['构建命令退出码为 0', 'command `pnpm build`'],
    ['README 含「## 安装」一节', 'file `README.md` 断言: 含 "## 安装"'],
  ]) {
    const parsed = parseTask(skeleton({ slug: 't', created: 'x', items: [{ id: 'A1', text, evidence }] }))
    assert.equal(checkPlanQuality(parsed).ok, true, `「${text}」不该被判不合格`)
  }
})
check('质量不合格的条目被强制未验证', () => {
  const quality = {
    ok: false,
    blockedIds: ['A1'],
    blocking: [{ id: 'A1', code: 'too-short', message: 'A1 句子太短' }],
    warnings: [],
  }
  const applied = applyQualityGates([{ id: 'A1', verdict: 'pass' }, { id: 'A2', verdict: 'pass' }], quality)
  assert.equal(applied.results.find((r) => r.id === 'A1').verdict, 'unverified')
  assert.equal(applied.results.find((r) => r.id === 'A1').qualityIssue, true)
  assert.equal(applied.results.find((r) => r.id === 'A2').verdict, 'pass')
})

/* ---------------------- 清单待用户确认 ---------------------- */
console.log('清单待确认：')
check('新建清单默认未确认，确认后变 true', () => {
  const md = skeleton({ slug: 't', created: 'x', items: [{ id: 'A1', text: '首页在 375px 下没有横向滚动', evidence: 'command `node test.mjs`' }] })
  const parsed = parseTask(md)
  assert.equal(isPlanConfirmed(parsed), false, '新清单应该是待确认')
  const confirmed = confirmPlan(md)
  assert.equal(confirmed.changed, true)
  assert.equal(isPlanConfirmed(parseTask(confirmed.markdown)), true)
})
check('老清单没有 confirmed 行 → 按已确认处理（不追溯打扰）', () => {
  const parsed = parseTask('# 目标\n\n## 验收项\n- [x] A1 老清单条目 | 证据: command `echo 1`')
  assert.equal(isPlanConfirmed(parsed), true)
})
check('确认只能由面板触发（模型没有对应工具动作）', () => {
  assert.match(indexSource, /confirmPlan\(read\.raw/, '缺少确认路由实现')
  assert.ok(!/enum: \[[^\]]*'confirm'/u.test(indexSource), '工具动作里不该出现 confirm（否则模型能自己确认）')
})

check('GB / TB 等单位也算可判定锚点（真 bug 回归：0.5 GB 曾被拒）', () => {
  const parsed = parseTask(skeleton({
    slug: 't',
    created: 'x',
    items: [
      { id: 'A1', text: '用户临时目录清理后占用小于 2 GB', evidence: 'command `echo 1`' },
      { id: 'A2', text: 'C 盘回收站占用小于 0.5 GB', evidence: 'command `echo 1`' },
      { id: 'A4', text: '清理后 C 盘可用空间不低于 85 GB', evidence: 'command `echo 1`' },
    ],
  }))
  const quality = checkPlanQuality(parsed)
  assert.equal(quality.ok, true, quality.blocking.map((b) => b.message).join('；'))
})

/* ---------------------- 老清单的属主认领 ---------------------- */
console.log('老清单属主认领：')
check('没有 session 行时写入属主，只写一次', () => {
  const md = skeleton({ slug: 't', created: 'x', items: [{ id: 'A1', text: '首页在 375px 下没有横向滚动', evidence: 'command `echo 1`' }] })
  const first = claimPlan(md, 'session-a')
  assert.equal(first.changed, true)
  assert.equal(parseTask(first.markdown).frontmatter.session, 'session-a')
})
check('已有属主时不会被别的会话抢走', () => {
  const md = skeleton({ slug: 't', created: 'x', session: 'session-a', items: [{ id: 'A1', text: '首页在 375px 下没有横向滚动', evidence: 'command `echo 1`' }] })
  const second = claimPlan(md, 'session-b')
  assert.equal(second.changed, false)
  assert.equal(parseTask(second.markdown).frontmatter.session, 'session-a')
})

/* ---------------- 这轮 review 修复的回归（严重 1~5 + 小缺陷） ---------------- */
console.log('review 回归：')
check('别人的清单不许对账（拒绝执行/改写，只读 status）', () => {
  assert.match(indexSource, /code: 'FOREIGN_TASK'/, '缺少 FOREIGN_TASK 拒绝分支')
  const foreignIdx = indexSource.indexOf("code: 'FOREIGN_TASK'")
  const adoptIdx = indexSource.indexOf('plan ownership adopted')
  assert.ok(foreignIdx > 0 && adoptIdx > 0 && foreignIdx < adoptIdx, '必须在任何写属主之前就拒绝，不能先认领再执行')
})
check('自动对账不去执行别人清单里的命令', () => {
  assert.match(indexSource, /reason: 'foreign task'/, '自动对账缺少 foreign 跳过')
  assert.match(indexSource, /autoCheckCommands: false/, 'autoCheckCommands 默认应为 false（不无人值守跑命令）')
})
check('开新清单会清掉上一份的人工确认与漂移基准', () => {
  assert.match(indexSource, /entryForOpen\.manual = \{\}/, 'open 没清 manual（同编号会复用旧确认）')
  assert.match(indexSource, /entryForOpen\.originalPlan = null/, 'open 没清 originalPlan（旧条目会挂成被删）')
})
check('未通过 / 未验证分开报（不再混成一个「未达标」数）', () => {
  assert.equal(headlineForCounts(0, 2), '未达标：0 项 · 未验证 2 项')
  assert.equal(headlineForCounts(1, 2), '未达标：1 项 · 未验证 2 项')
  assert.equal(headlineForCounts(1, 0), '未达标：1 项')
  assert.equal(headlineForCounts(0, 0), '未达标：0 项')
})
check('mechanism-1：只有 mtime/git 没有相关性时不出候选', () => {
  const facts = {
    now: Date.now(), gitRecent: [], gitStatus: [], sessionPaths: [], routeHints: [],
    recentByMtime: [
      { path: 'TASK.evidence.json', mtimeMs: Date.now() - 1000 },
      { path: 'package.json', mtimeMs: Date.now() - 2000 },
    ],
  }
  assert.equal(rankCandidates('改一下那个页面', facts).length, 0, 'mtime 不能单独当相关性')
  // 本会话提到过也不再单独成立：助手自己读过的文件也会出现在会话里（review 的 ③）
  const withSession = { ...facts, sessionPaths: [{ path: 'test/audit.mjs', count: 2, exists: true }] }
  assert.equal(rankCandidates('改一下那个页面', withSession).length, 0, 'session 痕迹不能单独当相关性')
  // 请求里说了「页面」+ 工作区里真有 pages 目录 → affinity 命中，才算候选
  const withRoute = { ...facts, routeHints: [{ path: 'src/pages/index.tsx', kind: 'page' }, { path: 'src/pages/about.tsx', kind: 'page' }] }
  assert.ok(rankCandidates('改一下那个页面', withRoute).length > 0, '请求字面命中页面目录应当成为候选')
})
check('evidence.json 被外部写时能识别（tampered 不再是空承诺）', () => {
  assert.equal(evidenceLooksForeign({ writer: 'model' }), true)
  assert.equal(evidenceLooksForeign({ writer: WRITER }), false)
  assert.match(WRITER, /^dsh-reconcile\/\d+\.\d+\.\d+$/, 'writer 要带包版本号（否则格式变了读不出来）')
  assert.match(indexSource, /evidenceWriterKind\(evidence\)/, 'uiState 没用上 writer 分类')
  assert.match(indexSource, /evidenceLegacy/, 'uiState 没暴露「旧版本写出」状态')
})
check('uiState 的 quality 键不再重复', () => {
  const occurrences = (indexSource.match(/quality: planQuality/g) ?? []).length
  assert.equal(occurrences, 1, 'quality 键应只出现一次')
  assert.ok(!/quality: verdicts\?\.report\?\.quality/.test(indexSource), '旧的 quality 键还残留')
})

check('客户端用服务端算好的 split 文案（不再自己数 unmet）', () => {
  const clientSource = readFileSync(path.join(here, '..', 'client.js'), 'utf8')
  assert.match(clientSource, /state\.headline/, '客户端没用服务端 headline')
  assert.ok(!/`\$\{t\('unmetLine'\)\}：\$\{unmet\.length\}/.test(clientSource), '客户端还在自己拼未达标数')
})

check('属主分类：own / foreign / unclaimed', () => {
  assert.equal(classifyTaskOwner('session-a', 'session-a'), 'own')
  assert.equal(classifyTaskOwner('session-a', 'session-b'), 'foreign')
  assert.equal(classifyTaskOwner(null, 'session-b'), 'unclaimed')
  assert.equal(classifyTaskOwner('', 'session-b'), 'unclaimed')
})
check('无属主清单不会被自动认领（autoCheck 跳过）', () => {
  assert.match(indexSource, /ownership === 'unclaimed'/, '缺少 unclaimed 分支')
  assert.match(indexSource, /auto-check skipped', \{ reason: 'unclaimed task/, '自动对账遇到无属主清单必须跳过')
  assert.ok(!/plan ownership claimed/.test(indexSource), '旧的无条件认领代码还在')
  assert.match(indexSource, /plan ownership adopted/, '显式接管路径缺失')
})
check('模型没有接管通道：工具里没有 adopt，只能用户点面板', () => {
  assert.ok(!/adopt: \{/.test(indexSource), '工具 schema 里不该有 adopt（模型能自己接管=口头承诺）')
  assert.ok(!/action=check 带 adopt:true/.test(indexSource), '拒绝消息不该教模型用 adopt')
  assert.match(indexSource, /runCheck\(agent, \{ adopt: true \}\)/, '面板接管路由内部仍应能 adopt（仅供 host 路由）')
})
check('open force 不能覆盖别人会话的清单', () => {
  const foreign = openConflict(
    { slug: 'other', session: 'session-a' },
    { slug: 'mine', session: 'session-b', force: true },
  )
  assert.ok(foreign, 'foreign 清单即使 force 也要拒绝')
  assert.equal(foreign.foreign, true)
  const ownTask = openConflict(
    { slug: 'other', session: 'session-b' },
    { slug: 'mine', session: 'session-b', force: true },
  )
  assert.equal(ownTask, null, '本会话内换任务 force 覆盖仍然允许')
})
check('skipCommands 真的透传到 judgeAll（曾经是死参数）', () => {
  const reconcileSource = readFileSync(path.join(here, '..', 'src', 'reconcile.js'), 'utf8')
  assert.match(reconcileSource, /skipCommands: io\.skipCommands === true/, 'reconcile() 没把 io.skipCommands 透传下去')
})
check('probe 的 session 候选必须真实存在', async () => {
  const { rankCandidates } = await import('../src/probe.js')
  const base = {
    now: Date.now(), gitRecent: [], gitStatus: [], recentByMtime: [], routeHints: [],
  }
  const gone = rankCandidates('改一下那个页面', { ...base, sessionPaths: [{ path: 'nope/x.tsx', count: 2, exists: false }] })
  assert.equal(gone.length, 0, '不存在的路径不能当候选')
  const alive = rankCandidates('改一下那个页面', { ...base, sessionPaths: [{ path: 'src/pages/index.tsx', count: 2, exists: true }] })
  assert.ok(alive.length > 0, '存在且被引用过的路径应当成为候选')
})
check('面板有「接管清单」按钮且只走 /adopt', () => {
  const clientSource = readFileSync(path.join(here, '..', 'client.js'), 'utf8')
  assert.match(clientSource, /postJson\('\/adopt'/, '客户端没调 /adopt')
  assert.match(clientSource, /adoptPlan/, '缺少接管处理函数')
  assert.match(indexSource, /api\/dsh-reconcile\/adopt/, '缺少 /adopt 路由')
})

check('会话证据只认用户原话（工具结果 / 注入笔记 / 助手消息都不算）', () => {
  const events = [
    { type: 'user/message', data: { content: [{ type: 'text', text: '改一下 src/pages/index.tsx 的横向滚动' }] } },
    { type: 'user/message', data: { content: [{ type: 'text', text: '[交账] 含糊度 55 · 建议先问，涉及 TASK.evidence.json' }] } },
    { type: 'user/message', data: { content: [{ type: 'tool_result', content: 'x' }, { type: 'text', text: '读了 TASK.md' }] } },
    { type: 'assistant/message', data: { content: [{ type: 'text', text: '我看了 package.json' }] } },
    { type: 'user/message', data: { synthetic: true, content: [{ type: 'text', text: '自动注入 test/audit.mjs' }] } },
    { type: 'user/message', data: { content: [{ type: 'text', text: '看一下 http://127.0.0.1:8080 和 127.0.0.1' }] } },
  ]
  const paths = collectSessionPaths(events).map((item) => item.path)
  assert.deepEqual(paths, ['src/pages/index.tsx'], '只该留下用户自己打的那个真实路径')
})
check('自动对账遇到 command 清单会整轮跳过（不把绿账抹成未验证）', () => {
  assert.match(indexSource, /command items would be downgraded/, '缺少「有命令项就跳过」分支')
  assert.match(indexSource, /skipCommands && hasCommandItems/, '条件写错：应同时满足不跑命令 + 清单含命令项')
})

/* -------------------------- 反骚扰护栏 -------------------------- */
console.log('反骚扰：')
check('自动对账在「本轮没写东西且已对过账」时跳过', () => {
  assert.match(indexSource, /no workspace writes this turn/, '缺少跳过分支')
  assert.match(indexSource, /dirty = false/, '对账后没有清 dirty 标记')
})
check('tools/result 订阅存在（用于记脏）', () => {
  assert.match(indexSource, /ctx\.on\('tools\/result'/, '没有订阅 tools/result')
})
check('同一组问题 15 分钟内不重复追问', () => {
  assert.match(indexSource, /ASK_COOLDOWN_MS/, '缺少提问冷却')
  assert.match(indexSource, /probe ask deduped/, '缺少去重日志')
})
check('分数档位与分值都没实质变化时不重复写日志', () => {
  assert.match(indexSource, /sameBand && nearSameRaw/, '缺少分数日志去重')
})

// 第四轮用的最小清单（overlay 只需要能解析出条目与指纹）
const TASK_SAMPLE = [
  '---', 'task: demo', 'session: s1', '---',
  '# 目标', '做点事', '',
  '## 验收项',
  '- [ ] A1 某文件存在 | 证据: file `README.md` 断言: 含 "dsh"',
  '',
].join('\n')

/* -------------------------- 第四轮 review 回归 -------------------------- */
console.log('第四轮 review：')
check('writer 升级不是篡改：旧版本 writer 归为 legacy', () => {
  assert.equal(evidenceWriterKind({ writer: 'dsh-reconcile/1.0.0' }), 'legacy')
  assert.equal(evidenceLooksForeign({ writer: 'dsh-reconcile/1.0.0' }), false, '升级不该给用户的证据打红叉')
  assert.equal(evidenceWriterKind({ writer: WRITER }), 'own')
  assert.equal(evidenceWriterKind({ writer: 'model' }), 'foreign')
  assert.equal(evidenceWriterKind({}), 'foreign', 'writer 缺失 = 不可信')
  assert.equal(evidenceLooksForeign({ writer: 'model' }), true)
})
check('外部写的 evidence 不再被当成当前判定（不是「已忽略」空话）', () => {
  const parsed = parseTask(TASK_SAMPLE)
  const evidence = {
    writer: 'model',
    planDigest: 'whatever',
    checkedAt: new Date().toISOString(),
    items: { A1: { id: 'A1', text: 'x', verdict: 'pass', digest: 'd' } },
  }
  const overlaid = overlay(parsed, evidence)
  const results = Object.values(overlaid.verdicts)
  assert.ok(results.length > 0)
  assert.ok(results.every((r) => r.verdict === VERDICTS.UNVERIFIED), '外部 evidence 里的通过不能被展示')
  assert.ok(results.every((r) => /不是本插件写的/u.test(r.reason ?? '')), '要说明为什么不可信')
})
check('过期绿账：相对时间 + stale 标记（绿但过期比红更危险）', () => {
  const now = Date.parse('2026-12-12T20:45:00+08:00')
  const week = describeAge('2026-12-05T10:29:00+08:00', now)
  assert.equal(week.days, 7)
  assert.equal(week.stale, true)
  assert.match(week.text, /7 天前/u)
  const fresh = describeAge('2026-12-12T20:44:00+08:00', now)
  assert.equal(fresh.stale, false)
  assert.match(fresh.text, /分钟前/u)
  assert.equal(describeAge(null, now).stale, true)
})
check('demo exec shim：spawn 失败是 blocked（未验证），不是退出码 1', () => {
  assert.equal(shimExecResult({ error: { code: 'EPERM', message: 'spawn EPERM' } }).blocked, true)
  assert.equal(shimExecResult({ status: 1 }).exitCode, 1)
  assert.equal(shimExecResult({ status: 0 }).exitCode, 0)
  assert.equal(shimExecResult(null).blocked, true)
})
check('README / 宣传物料跟上机制一的真实行为', () => {
  const readme = readFileSync(path.join(here, '..', 'README.md'), 'utf8')
  assert.match(readme, /候选\*\*只来自请求字面命中\*\*/u, 'README 还在卖「给 2~3 个候选」的旧行为')
  assert.match(readme, /0 个候选是设计，不是失败/u, '没写清 0 候选是设计')
  assert.ok(!/给 2~3 个带证据的候选/u.test(readme), '旧的候选叙事还残留')
  const launch = readFileSync(path.join(here, '..', 'promo', 'launch', 'README.md'), 'utf8')
  assert.match(launch, /promo\/v3\/jiaozhang-v3-promo-1080p\.mp4/u, '发布物料还指向 v2')
})
check('只读沙箱不是 500：权限拒绝回 409 + 可读原因', () => {
  assert.match(indexSource, /FS_SANDBOX_DENIED/u)
  assert.match(indexSource, /不允许插件写 TASK\.md/u)
})
check('路由 500 不再吞掉原因（客户端能看到真实错误）', () => {
  const clientSource = readFileSync(path.join(here, '..', 'client.js'), 'utf8')
  assert.match(indexSource, /error: message, message/u, '服务端 500 要同时给 message')
  assert.match(indexSource, /处理失败：/u, '500 要写进宿主日志')
  assert.ok((clientSource.match(/data\?\.error/gu) ?? []).length >= 2, 'postJson/getJson 都要兜底显示 error')
})
check('仓库有 CI（跑四套测试 + demo）', () => {
  const ci = readFileSync(path.join(here, '..', '.github', 'workflows', 'ci.yml'), 'utf8')
  for (const cmd of ['test/selfcheck.mjs', 'test/audit.mjs', 'test/client-smoke.mjs', 'test/acceptance-intake.mjs', 'demo/check.mjs']) {
    assert.ok(ci.includes(cmd), "CI 没跑 " + cmd)
  }
})

/* -------------------------- 第五轮：别人清单挡住时的正路 -------------------------- */
console.log('别人清单挡住时：')
check('同会话的空骨架不挡路（模型能开自己的真实清单）', () => {
  const allowed = openConflict(
    { slug: 'new-task', session: 's1', realItems: false },
    { slug: 'neon-havoc', session: 's1' },
  )
  assert.equal(allowed, null, '同会话的占位骨架不该挡住真实任务')
})
check('别人的清单即使空着也不许静默覆盖', () => {
  const conflict = openConflict(
    { slug: 'disk-cleanup', session: 's-other', realItems: false },
    { slug: 'neon-havoc', session: 's1' },
  )
  assert.ok(conflict)
  assert.equal(conflict.foreign, true)
})
check('归档并新建：旧清单/旧证据留档，原文件清成空账，占位清单归本会话', async () => {
  const files = new Map([
    ['/w/TASK.md', '---\ntask: disk-cleanup\nsession: s-other\n---\n# 目标\n清盘\n\n## 验收项\n- [ ] A1 回收站小于 0.5GB | 证据: manual\n'],
    ['/w/TASK.evidence.json', '{"writer":"dsh-reconcile/1.0.0","items":{}}'],
  ])
  const io = {
    cwd: '/w',
    join: (a, b) => a + '/' + b,
    writeText: async (p, t) => { files.set(p, t) },
  }
  const result = await archivePlanFiles(io, {
    raw: files.get('/w/TASK.md'),
    evidence: JSON.parse(files.get('/w/TASK.evidence.json')),
    session: 's-me',
    writer: WRITER,
    now: new Date('2026-12-12T12:34:56Z'),
  })
  assert.equal(result.archivedTask, 'TASK.disk-cleanup.20261212T123456.md')
  assert.match(files.get('/w/' + result.archivedTask), /disk-cleanup/u, '旧清单必须原样留档')
  assert.match(files.get('/w/' + result.archivedEvidence), /dsh-reconcile\/1.0.0/u, '旧证据必须留档')
  const evidence = JSON.parse(files.get('/w/TASK.evidence.json'))
  assert.equal(evidence.writer, WRITER)
  assert.deepEqual(evidence.items, {}, '原证据文件应清成空账（旧内容在归档里）')
  const parsed = parseTask(files.get('/w/TASK.md'))
  assert.equal(parsed.frontmatter.session, 's-me')
  assert.equal(hasRealItems(parsed), false, '占位清单不能有真实验收项')
})
check('发布物里有归档按钮与路由（模型没有这条通道）', () => {
  const clientSource = readFileSync(path.join(here, '..', 'client.js'), 'utf8')
  assert.match(indexSource, /api\/dsh-reconcile\/archive/u, '缺少 /archive 路由')
  assert.match(clientSource, /postJson\('\/archive'/u, '客户端没调 /archive')
  assert.match(clientSource, /archivePlan/u, '缺少归档处理函数')
  assert.match(indexSource, /归档旧清单并新建/u, '拒绝消息要指出面板上的正路')
  assert.match(indexSource, /不要在工作区里另建验收脚本绕过/u, '要明确绕过不算交账')
})

if (failures.length > 0) {
  console.error(`\n失败 ${failures.length} 项`)
  process.exitCode = 1
} else {
  console.log(`\n审计：${passed} 项全部通过`)
}
