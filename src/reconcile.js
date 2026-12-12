/**
 * 机制三的编排：读 TASK.md → 逐条判定 → **只有这里**能写 TASK.evidence.json → 回写 TASK.md 勾选。
 *
 * 防伪造的关键点：
 * 1. 判定结果只有本模块写，且每次判定都整份重写（模型改过的痕迹一律被覆盖）。
 * 2. 每条证据带 item digest；TASK.md 里那条句子一改，旧判定立刻失效（不是「仍算通过」）。
 * 3. planDigest 对不上 = 清单被改过 → 全部判定作废，要求重新对账。
 */
import {
  TASK_FILE, EVIDENCE_FILE, VERDICTS, normalizeNewlines, parseTask, planDigest, itemDigest,
  applyVerdicts, skeleton, hasRealItems, isPlaceholderItem,
} from './taskfile.js'
import { judgeAll, summarize, formatReport, headlineFor, headlineForCounts } from './evidence.js'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
// writer 要承载版本号：格式真的变了，读 evidence 的一方能立刻分辨是新格式还是旧格式。
export const WRITER = `dsh-reconcile/${require('../package.json').version}`
export const EVIDENCE_VERSION = 1

function emptyEvidence(meta = {}) {
  return {
    version: EVIDENCE_VERSION,
    writer: WRITER,
    task: meta.task ?? null,
    cwd: meta.cwd ?? null,
    checkedAt: meta.checkedAt ?? null,
    planDigest: meta.planDigest ?? null,
    items: {},
    /** 仅供阅读的镜像：判定从不读它（见 reconcile() 里的说明）。 */
    // 只作审计留痕：判定只认进程内存（judgeItem 不读 evidence 里的 manual 记录，否则模型可伪造）
  manualAudit: {},
    summary: { total: 0, pass: 0, fail: 0, unverified: 0, unmet: 0 },
    headline: '未达标：0 项',
  }
}

/** 读 + 解析 TASK.md。文件不存在返回 null。 */
export async function readTask(io) {
  const path = io.join(io.cwd, TASK_FILE)
  let raw
  try {
    raw = await io.readText(path)
  } catch {
    return null
  }
  if (raw === null || raw === undefined) return null
  const parsed = parseTask(raw)
  return { path, raw, parsed }
}

/** 读上次的 evidence，不判定。 */
export async function readEvidence(io) {
  const path = io.join(io.cwd, EVIDENCE_FILE)
  try {
    const raw = await io.readText(path)
    if (!raw) return { path, data: null, error: 'empty' }
    const data = JSON.parse(raw)
    if (!data || typeof data !== 'object') return { path, data: null, error: 'not-object' }
    return { path, data, error: null }
  } catch (error) {
    const missing = error?.code === 'ENOENT'
    return { path, data: null, error: missing ? null : `parse-failed: ${error?.message ?? error}` }
  }
}

/**
 * 把 evidence 叠到当前清单上，得到「给 UI 看的判定」。
 * 这里不执行任何命令：只核对指纹，把过期/被改过的项降级成未验证。
 */
export function overlay(parsed, evidence, { cwd } = {}) {
  const verdicts = {}
  const currentDigest = planDigest(parsed)
  const writerKind = evidenceWriterKind(evidence)
  // 不是本插件写的 evidence：里面的「通过」一条都不认，展示成未验证并说明原因。
  // （以前 tampered 只影响一个徽章，status 仍照样读取它的 5/6，等于「已忽略」是句空话。）
  const untrusted = writerKind === 'foreign'
  const evidenceIsForThisPlan = Boolean(!untrusted && evidence && evidence.planDigest && evidence.planDigest === currentDigest)
  for (const item of parsed.items) {
    if (untrusted) {
      verdicts[item.id] = {
        id: item.id,
        text: item.text,
        verdict: VERDICTS.UNVERIFIED,
        reason: `evidence.json 不是本插件写的（writer: ${evidence?.writer ?? '缺失'}），里面的判定不可信，需要重新对账`,
        stale: true,
      }
      continue
    }
    const record = evidence?.items?.[item.id]
    const digest = itemDigest(item)
    if (!record) {
      verdicts[item.id] = {
        id: item.id, text: item.text, verdict: VERDICTS.UNVERIFIED,
        reason: evidence ? '这次没有这条的记录' : '还没对账过',
        stale: true,
      }
      continue
    }
    if (!evidenceIsForThisPlan || record.digest !== digest) {
      verdicts[item.id] = {
        id: item.id, text: item.text, verdict: VERDICTS.UNVERIFIED,
        reason: '清单已变更（或未对账过），这条的旧判定已作废，需要重新对账',
        stale: true,
      }
      continue
    }
    verdicts[item.id] = { id: item.id, text: item.text, ...record, stale: false }
  }
  return { verdicts, planDigest: currentDigest, evidenceIsForThisPlan, checkedAt: evidence?.checkedAt ?? null, cwd }
}

/** 自己家的 writer 前缀：0.4.1 之前的版本写 dsh-reconcile/1.0.0，升级不该把它当伪造。 */
const OWN_WRITER_RE = /^dsh-reconcile\//

/**
 * evidence.json 的写入者归类。
 * - own：当前版本
 * - legacy：本插件旧版本（前缀对得上）—— 可信，但建议重新对账
 * - foreign：不是本插件写的（或 writer 缺失）—— 判定不可信
 * - none：没有 evidence 文件
 */
export function evidenceWriterKind(data) {
  if (!data || typeof data !== 'object') return 'none'
  const writer = typeof data.writer === 'string' ? data.writer.trim() : ''
  if (writer === WRITER) return 'own'
  if (OWN_WRITER_RE.test(writer)) return 'legacy'
  return 'foreign'
}

/** 只有「不是本插件写的」才算被外部改过；旧版本写出的是 legacy，不是篡改。 */
export function evidenceLooksForeign(data) {
  return evidenceWriterKind(data) === 'foreign'
}

/** 清单属主归类：own（本会话）/ foreign（别的会话）/ unclaimed（没有 session 行）。 */
export function classifyTaskOwner(ownerSession, selfSession) {
  const owner = ownerSession ? String(ownerSession) : ''
  const self = selfSession ? String(selfSession) : ''
  if (owner === '') return 'unclaimed'
  if (self !== '' && owner === self) return 'own'
  return 'foreign'
}

/**
 * 把（闸门之后的）最终判定回写成 TASK.md 的勾选标记。
 * 为什么需要：勾选是 reconcile() 在**闸门之前**按原始判定写的，
 * 质量门槛/漂移/待确认把条目降级成未验证后，文件里却还是 [x] —— 文件和收尾行会对不上。
 */
export async function rewriteCheckboxes(io, results) {
  const read = await readTask(io)
  if (!read) return { changed: false }
  const byId = {}
  for (const item of results ?? []) byId[item.id] = { verdict: item.verdict }
  const applied = applyVerdicts(read.raw ?? '', byId)
  if (!applied.changed) return { changed: false }
  await io.writeText(read.path, applied.markdown)
  return { changed: true }
}

/**
 * 从 verdicts 得到给最终答复的那一行（未通过 / 未验证分开报）。
 */
export function headlineFromVerdicts(verdicts) {
  const list = Object.values(verdicts)
  const fail = list.filter((v) => v.verdict === VERDICTS.FAIL).length
  const unverified = list.filter((v) => v.verdict === VERDICTS.UNVERIFIED).length
  return headlineForCounts(fail, unverified)
}

/**
 * 「现在该给 UI 看哪份结果」的唯一判定。
 *
 * 内存里的判定只有在**清单自那次对账后没变过**（planDigest 相同）时才配当当前结果；
 * 否则一律走 overlay：旧判定全部作废，标记 stale，要求重新对账。
 * 这条规则单独抽出来是为了能离线单测——否则「改了句子却还显示通过」这种缺陷只能靠人眼看出来。
 */
export function currentVerdict(parsed, evidence, memory) {
  const digest = planDigest(parsed)
  if (memory?.ok && memory.planDigest && memory.planDigest === digest) {
    return { source: 'memory', stale: false, verdicts: memory, headline: memory.headline, checkedAt: memory.checkedAt ?? null }
  }
  const overlaid = overlay(parsed, evidence)
  return {
    source: 'overlay',
    stale: Boolean(memory?.ok) || !overlaid.evidenceIsForThisPlan,
    verdicts: {
      ok: true,
      results: Object.values(overlaid.verdicts),
      headline: headlineFromVerdicts(overlaid.verdicts),
      report: reportFromVerdicts(overlaid.verdicts),
      summary: null,
    },
    headline: headlineFromVerdicts(overlaid.verdicts),
    checkedAt: overlaid.checkedAt ?? null,
  }
}

/**
 * 清单漂移：把「本会话第一次对账时的清单」和「现在的清单」比一遍。
 *
 * 为什么需要它：模型完全可以先把某条验收改软、再自己调一次 check 拿到绿。
 * 插件拦不住（TASK.md 就是模型能写的文件），但可以让**这件事留下痕迹**：
 * 一旦某条原文被改/被删，收尾行就一直带着「清单被改过」，重新对账也擦不掉。
 *
 * 比对用的是 **itemDigest（句子 + 证据规格）**，不是只看句子文本——
 * 否则「把 `node test/audit.mjs` 改成 `node -e "process.exit(0)"`」这种**改证据**的作弊会被漏掉。
 *
 * @param {Array<{id: string, text: string, digest?: string}>|null} original 首次对账时的条目快照
 * @param {Array<{id: string, text: string, digest?: string}>} current 当前清单条目
 * @returns {{edited: string[], removed: string[], added: string[], count: number}}
 */
export function diffPlan(original, current) {
  const fingerprint = (item) => String(item.digest ?? item.text ?? '').trim()
  const before = new Map((original ?? []).map((item) => [String(item.id), fingerprint(item)]))
  const now = new Map((current ?? []).map((item) => [String(item.id), fingerprint(item)]))
  const edited = []
  const removed = []
  const added = []
  for (const [id, print] of now) {
    if (!before.has(id)) added.push(id)
    else if (before.get(id) !== print) edited.push(id)
  }
  for (const id of before.keys()) if (!now.has(id)) removed.push(id)
  return { edited, removed, added, count: edited.length + removed.length }
}

/**
 * 人工确认判定：内存里既可能是字符串 'pass'（测试/简化写入），
 * 也可能是 /manual 路由存的 decision 对象 `{verdict:'pass', by, at}`。
 * 只认其中一种会导致「点了确认却还是未验证」——这是曾经的真 bug。
 */
export function isManualPass(manual, id) {
  const entry = manual?.[id]
  if (entry === 'pass') return true
  return Boolean(entry && typeof entry === 'object' && entry.verdict === 'pass')
}

/**
 * B 模式：清单被改过/删过之后，那些条目**一律降级成未验证**，直到用户手工确认。
 *
 * 动机：模型可以先把某条验收改软（或直接删掉），再自己调一次 check 拿到绿。
 * 插件拦不住它改文件，但可以让「改过的条目不自动算过」——判定必须由人补一次确认。
 * 用户点「我确认改过/我确认通过」后（manual[id] === 'pass'），该条恢复原判定。
 *
 * @param {Array<{id: string, text: string, verdict: string}>} results 本次对账结果
 * @param {{edited: string[], removed: string[], added: string[], count: number}|null} drift 清单漂移
 * @param {Record<string, string>} manual 人工判定（只来自内存，用户点击写入）
 * @param {Array<{id: string, text: string}>} originalPlan 首次对账时的条目快照
 * @returns {{results: Array, downgraded: Array<{id: string, kind: string}>, changed: boolean}}
 */
export function applyPlanDrift(results, drift, manual = {}, originalPlan = []) {
  const list = Array.isArray(results) ? results.map((item) => ({ ...item })) : []
  const downgraded = []
  if (!drift || (!drift.edited?.length && !drift.removed?.length)) {
    return { results: list, downgraded, changed: false }
  }
  const edited = new Set(drift.edited ?? [])
  const removed = new Set(drift.removed ?? [])
  const confirmed = (id) => isManualPass(manual, id)

  for (const item of list) {
    if (!edited.has(item.id) || confirmed(item.id)) continue
    item.verdict = VERDICTS.UNVERIFIED
    item.downgraded = 'edited'
    item.reason = '这条验收在首次对账后被改过：改过的条目不会自动算通过，需要你确认（点「我确认改过」）'
    downgraded.push({ id: item.id, kind: 'edited' })
  }
  for (const id of removed) {
    if (list.some((item) => item.id === id)) continue
    const original = (originalPlan ?? []).find((entry) => String(entry.id) === String(id))
    const ok = confirmed(id)
    list.push({
      id,
      text: original?.text ?? '',
      verdict: ok ? VERDICTS.PASS : VERDICTS.UNVERIFIED,
      downgraded: ok ? undefined : 'removed',
      reason: ok ? '条目已被删除，但用户已确认' : '这条验收在首次对账后被删除：删除条目不会让未达标变少，需要你确认（点「我确认删除」）',
    })
    if (!ok) downgraded.push({ id, kind: 'removed' })
  }
  return { results: list, downgraded, changed: downgraded.length > 0 }
}

export function reportFromVerdicts(verdicts) {
  const list = Object.values(verdicts).map((v) => ({
    id: v.id,
    text: v.text,
    verdict: v.verdict === VERDICTS.PASS ? VERDICTS.PASS : v.verdict === VERDICTS.FAIL ? VERDICTS.FAIL : VERDICTS.UNVERIFIED,
    reason: v.reason,
    evidence: v.evidence,
  }))
  return formatReport(list)
}

/**
 * 正式对账：判定 + 落盘 + 回写勾选。
 * @param {object} io {cwd, join, readText, writeText, exec, readFile, manualDecisions, now}
 */
export async function reconcile(io) {
  const task = await readTask(io)
  if (!task) {
    return {
      ok: false,
      code: 'NO_TASK',
      message: `工作区里没有 ${TASK_FILE}；先建清单再对账。`,
      headline: null,
    }
  }
  const { parsed, raw, path } = task

  if (!hasRealItems(parsed)) {
    const onlyPlaceholders = parsed.items.length > 0
    const emptySummary = { total: 0, pass: 0, fail: 0, unverified: 0, unmet: 0, manual: 0, manualShare: 0 }
    return {
      ok: false,
      code: onlyPlaceholders ? 'NO_REAL_ITEMS' : 'NO_ITEMS',
      message: onlyPlaceholders
        ? `${TASK_FILE} 里只有占位的「待补充」项，补 1 条真实验收项才算开始。`
        : `${TASK_FILE} 里没有验收项，无法对账。至少补 1 条可判定真假的句子。`,
      parsed,
      warnings: parsed.warnings,
      path,
      report: {
        lines: ['对账：0/0 通过，未达标 0 项', `⚠ 清单未建：${onlyPlaceholders ? '只有占位项' : '没有验收项'}，先补清单`],
        headline: '未达标：清单未建',
        summary: emptySummary,
      },
      summary: emptySummary,
      headline: '未达标：清单未建',
    }
  }

  // 人工判定只认**本进程内存**里、由 UI 路由写入的记录。
  // 不读 evidence.json 里的 manual：那个文件模型也能写，读了就等于给它一个伪造通道
  // （实测过：伪造 manual 后下一次对账会把 A4 判成通过）。
  // 代价：进程重启后人工通过会退回「未验证」，需要重新点一次——安全优先。
  const manualDecisions = { ...(io.manualDecisions ?? {}) }

  const results = await judgeAll(parsed.items.filter((item) => !isPlaceholderItem(item)), {
    cwd: io.cwd,
    exec: io.exec,
    readFile: io.readFile,
    resolve: io.resolve,
    signal: io.signal,
    defaultTimeoutMs: io.defaultTimeoutMs,
    // 必须把 io 上的开关透传下去：judgeItem 读的是这个对象的 skipCommands，
    // 之前漏了这一行 → autoCheckCommands:false 变成了死参数，自动对账照样执行命令。
    skipCommands: io.skipCommands === true,
    manualDecisions,
  })

  const checkedAt = new Date(io.now?.() ?? Date.now()).toISOString()
  const digest = planDigest(parsed)
  const evidence = emptyEvidence({ task: parsed.frontmatter?.task ?? null, cwd: io.cwd, checkedAt, planDigest: digest })
  evidence.manualAudit = manualDecisions
  for (const result of results) {
    const item = parsed.items.find((it) => it.id === result.id)
    evidence.items[result.id] = {
      digest: itemDigest(item),
      verdict: result.verdict,
      reason: result.reason,
      evidence: result.evidence,
      checkedAt,
    }
  }
  const summary = summarize(results)
  evidence.summary = summary
  evidence.headline = headlineFor(results)

  const evidencePath = io.join(io.cwd, EVIDENCE_FILE)
  await io.writeText(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`)

  // 回写 TASK.md 的勾选 + status（只动这两处，其余字节保留）
  const verdictById = Object.fromEntries(results.map((r) => [r.id, r]))
  const previousStatus = parsed.frontmatter?.status ?? 'open'
  const nextStatus = summary.unmet === 0 ? 'closed' : (previousStatus === 'closed' ? 'doing' : 'doing')
  const rewritten = applyVerdicts(raw, verdictById, { status: nextStatus })
  if (rewritten.changed) {
    try {
      await io.writeText(path, rewritten.markdown)
    } catch {
      // 清单回写失败不影响判定本身；evidence 已经是权威
    }
  }

  const report = formatReport(results)
  return {
    ok: true,
    code: summary.unmet === 0 ? 'ALL_PASS' : 'UNMET',
    parsed,
    path,
    evidencePath,
    evidence,
    results,
    summary,
    report,
    headline: report.headline,
    warnings: parsed.warnings,
    checkedAt,
  }
}

/** 建清单骨架（模型或 UI 都可以调用；永远走这里保证格式）。 */
export async function writeSkeleton(io, input = {}) {
  const markdown = skeleton(input)
  const path = io.join(io.cwd, TASK_FILE)
  await io.writeText(path, normalizeNewlines(markdown))
  return { path, markdown }
}

/** 人工判定（用户点「通过」/「不通过」）。只允许写 manual 类型的项。 */
/**
 * 人工判定。默认只允许改 `manual` 证据项（插件实测的 pass/fail 人工不能改判）。
 *
 * `confirmPlanChange` 是给「清单被改过」用的受控例外：改过/删过的条目需要人补一次确认，
 * 它们可能是 file/command 证据、甚至已经不在清单里（被删），所以这时放宽种类与存在性检查。
 * 写入独立的 `planChangeDecisions` 段，和常规人工判定分开留痕。
 */
export async function setManual(io, itemId, verdict, note, { confirmPlanChange = false } = {}) {
  if (verdict !== VERDICTS.PASS && verdict !== VERDICTS.FAIL) {
    return { ok: false, message: `人工判定只能是 pass 或 fail，收到 ${verdict}` }
  }
  const task = await readTask(io)
  if (!task) return { ok: false, message: `没有 ${TASK_FILE}` }
  const item = task.parsed.items.find((it) => it.id === itemId)
  if (!confirmPlanChange) {
    if (!item) return { ok: false, message: `没有验收项 ${itemId}` }
    if (item.evidence.kind !== 'manual') {
      return { ok: false, message: `${itemId} 的证据类型是 ${item.evidence.kind}，以插件实测为准，人工不能改判` }
    }
  } else if (!item) {
    // 被删掉的条目也允许确认——否则「删掉就变绿」没有出口
    const id = String(itemId ?? '').trim()
    if (id === '') return { ok: false, message: '缺少验收项 id' }
  }
  const previous = await readEvidence(io)
  const data = previous.data ?? emptyEvidence({ task: task.parsed.frontmatter?.task ?? null, cwd: io.cwd })
  const decision = {
    verdict,
    by: io.actor ?? 'user',
    at: new Date(io.now?.() ?? Date.now()).toISOString(),
    note: note ?? undefined,
  }
  if (confirmPlanChange) {
    data.planChangeDecisions = data.planChangeDecisions ?? {}
    data.planChangeDecisions[itemId] = decision
  } else {
    data.manualAudit = data.manualAudit ?? {}
    data.manualAudit[itemId] = decision
  }
  await io.writeText(io.join(io.cwd, EVIDENCE_FILE), `${JSON.stringify(data, null, 2)}\n`)
  return { ok: true, itemId, verdict, decision, planChange: Boolean(confirmPlanChange) }
}
