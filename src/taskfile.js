/**
 * TASK.md 的解析与写回（纯 Markdown，能进 git，用户可直接用编辑器改）。
 *
 * 约定：TASK.md 里只存「意图」——目标、约束、验收项句子、证据类型。
 * 判定结果与证据只写 TASK.evidence.json（见 evidence.js / reconcile.js）。
 */
import { createHash } from 'node:crypto'

export const TASK_FILE = 'TASK.md'
export const EVIDENCE_FILE = 'TASK.evidence.json'

const RE_ITEM = /^\s*[-*]\s*\[([ xX])\]\s*(?:([A-Za-z]?\d+)[.、:：]?)?\s*(.+?)\s*$/
const RE_HEADING = /^\s{0,3}(#{1,3})\s+(.+?)\s*$/
const RE_FM = /^\s*---\s*$/

const SECTION_ALIASES = {
  goal: ['目标', 'goal', 'objective'],
  constraints: ['关键约束', '约束', 'constraints', 'constraint'],
  acceptance: ['验收项', '验收', 'acceptance', 'acceptance criteria', 'checks'],
}

const EVIDENCE_KEYS = ['| 证据:', '|证据:', '｜证据:', '| 证据：', '|证据：', '｜证据：']

/** 允许的判定三态。没有「基本完成」。 */
export const VERDICTS = Object.freeze({ PASS: 'pass', FAIL: 'fail', UNVERIFIED: 'unverified' })

export function normalizeNewlines(text) {
  return String(text ?? '').replace(/\r\n?/gu, '\n')
}

export function sha256(text) {
  return createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex')
}

function sectionKey(name) {
  const lower = String(name ?? '').trim().toLowerCase()
  for (const [key, aliases] of Object.entries(SECTION_ALIASES)) {
    if (aliases.some((a) => a.toLowerCase() === lower)) return key
  }
  return null
}

/** 解析 YAML 前置区的扁平 key: value（不引入 YAML 依赖）。 */
function parseFrontmatter(lines) {
  const data = {}
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#')) continue
    const m = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/u.exec(trimmed)
    if (!m) continue
    let value = m[2].trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    data[m[1]] = value
  }
  return data
}

/** 把一条「| 证据: ...」切出来。 */
function splitEvidence(body) {
  for (const key of EVIDENCE_KEYS) {
    const idx = body.indexOf(key)
    if (idx >= 0) {
      return { text: body.slice(0, idx).trim(), evidenceRaw: body.slice(idx + key.length).trim() }
    }
  }
  return { text: body.trim(), evidenceRaw: '' }
}

/** 解析证据规格。 */
export function parseEvidence(raw) {
  const s = String(raw ?? '').trim()
  if (s === '') return { kind: 'none', raw: s }

  const cmd = /^command\s*[:：]?\s*`([^`]+)`(.*)$/iu.exec(s)
  if (cmd) {
    const rest = cmd[2] ?? ''
    const cwd = /cwd\s*[:：]?\s*`([^`]+)`/iu.exec(rest)
    const timeout = /timeout\s*[:：]?\s*(\d+)/iu.exec(rest)
    return {
      kind: 'command',
      command: cmd[1].trim(),
      cwd: cwd ? cwd[1].trim() : undefined,
      timeoutMs: timeout ? Number(timeout[1]) * 1000 : undefined,
      raw: s,
    }
  }

  const file = /^file\s*[:：]?\s*`([^`]+)`(.*)$/iu.exec(s)
  if (file) {
    const rest = file[2] ?? ''
    const assertMatch = /(?:断言|assert)\s*[:：]\s*(.+)$/iu.exec(rest)
    const assertsRaw = assertMatch ? assertMatch[1].trim() : rest.trim()
    return {
      kind: 'file',
      path: file[1].trim(),
      assertions: parseAssertions(assertsRaw),
      assertionsRaw: assertsRaw,
      raw: s,
    }
  }

  if (/^manual\b/iu.test(s)) return { kind: 'manual', raw: s }
  return { kind: 'unknown', raw: s }
}

/** 「含 "X" 且不含 "Y"」→ 结构化断言列表。 */
export function parseAssertions(raw) {
  const source = String(raw ?? '').trim()
  if (source === '') return []
  const clauses = source.split(/(?:且|并且|而且|、|;|；|&&|\band\b)/iu).map((c) => c.trim()).filter(Boolean)
  const out = []
  for (const clause of clauses) {
    const unquote = (v) => v.replace(/^["'“”「『`]+|["'“”」』`]+$/gu, '')
    let m
    if ((m = /^(?:不含|不包含|不要含|不得含|不出现|不存在|没有)\s*[:：]?\s*(.+)$/u.exec(clause))) {
      out.push({ op: 'notContains', value: unquote(m[1].trim()) })
      continue
    }
    if ((m = /^(?:含|包含|含有|出现|存在|包括)\s*[:：]?\s*(.+)$/u.exec(clause))) {
      out.push({ op: 'contains', value: unquote(m[1].trim()) })
      continue
    }
    if ((m = /^(?:匹配|匹配正则|正则|regex|matches?)\s*[:：]?\s*\/?(.+?)\/?\s*$/iu.exec(clause))) {
      out.push({ op: 'regex', value: m[1] })
      continue
    }
    if ((m = /^行数\s*(==|=|<=|>=|<|>|≤|≥)?\s*(\d+)\s*$/u.exec(clause))) {
      const symbol = m[1] ?? '='
      const op = { '=': 'eq', '==': 'eq', '<': 'lt', '>': 'gt', '<=': 'lte', '>=': 'gte', '≤': 'lte', '≥': 'gte' }[symbol] ?? 'eq'
      out.push({ op: `lines_${op}`, value: Number(m[2]) })
      continue
    }
    if ((m = /^(?:非空|不为空|存在)\s*$/u.exec(clause))) {
      out.push({ op: 'nonEmpty' })
      continue
    }
    out.push({ op: 'unknown', value: clause })
  }
  return out
}

/**
 * @param {string} markdown
 * @returns {{
 *   frontmatter: Record<string,string>, goal: string, constraints: string[],
 *   items: Array<{id:string,text:string,evidence:object,doneInFile:boolean,line:number}>,
 *   warnings: string[], body: string
 * }}
 */
export function parseTask(markdown) {
  const body = normalizeNewlines(markdown)
  const lines = body.split('\n')
  const warnings = []
  let frontmatter = {}
  let cursor = 0

  if (lines.length > 0 && RE_FM.test(lines[0])) {
    let end = -1
    for (let i = 1; i < lines.length; i++) {
      if (RE_FM.test(lines[i])) { end = i; break }
    }
    if (end > 0) {
      frontmatter = parseFrontmatter(lines.slice(1, end))
      cursor = end + 1
    } else {
      warnings.push('前置区（---）没有闭合，已忽略')
    }
  }

  let goal = ''
  const constraints = []
  const items = []
  let section = null
  let goalLines = []

  for (let i = cursor; i < lines.length; i++) {
    const line = lines[i]
    const heading = RE_HEADING.exec(line)
    if (heading) {
      section = sectionKey(heading[2])
      continue
    }
    if (section === 'goal') {
      if (line.trim() !== '') goalLines.push(line.trim())
      continue
    }
    if (section === 'constraints') {
      const m = /^\s*[-*]\s+(.+?)\s*$/.exec(line)
      if (m) constraints.push(m[1])
      continue
    }
    if (section === 'acceptance') {
      const m = RE_ITEM.exec(line)
      if (!m) continue
      const [, mark, explicitId, rest] = m
      const split = splitEvidence(rest)
      if (split.text === '') {
        warnings.push(`第 ${i + 1} 行的验收项没有句子`)
        continue
      }
      items.push({
        id: (explicitId ?? '').trim() || `A${items.length + 1}`,
        text: split.text,
        evidence: parseEvidence(split.evidenceRaw),
        doneInFile: mark.toLowerCase() === 'x',
        line: i,
      })
    }
  }

  goal = goalLines.join(' ').trim()

  // 重复 id 直接报错型警告（后面按 id 对齐就不可靠了）
  const seen = new Set()
  for (const item of items) {
    if (seen.has(item.id)) warnings.push(`验收项 id 重复：${item.id}`)
    seen.add(item.id)
  }
  if (items.length === 0) warnings.push('验收项为空')
  if (items.length > 12) warnings.push(`验收项 ${items.length} 条，太细了，合并一下（建议 3~7 条）`)
  for (const item of items) {
    if (item.evidence.kind === 'none') warnings.push(`${item.id} 没有写证据类型，将按「未验证」处理`)
    if (item.evidence.kind === 'unknown') warnings.push(`${item.id} 的证据类型无法识别：${item.evidence.raw}`)
  }

  return { frontmatter, goal, constraints, items, warnings, body }
}

/** 单条验收项的指纹：句子或证据任一变化，旧判定立即作废。 */
export function itemDigest(item) {
  const evidence = item.evidence ?? {}
  const shape = evidence.kind === 'command'
    ? `command:${evidence.command}:${evidence.cwd ?? ''}`
    : evidence.kind === 'file'
      ? `file:${evidence.path}:${JSON.stringify(evidence.assertions ?? [])}`
      : evidence.kind
  return sha256(`${item.id}\u0000${item.text}\u0000${shape}`)
}

/** 整份清单指纹（不含前置区里的 status，因为那是插件会改写的）。 */
export function planDigest(parsed) {
  const itemPart = parsed.items.map((it) => `${it.id}|${it.text}|${JSON.stringify(it.evidence ?? {})}`).join('\n')
  return sha256(`${parsed.goal}\n${parsed.constraints.join('\n')}\n${itemPart}`)
}

/** 生成空清单骨架。 */
export function skeleton({ slug, created, ambiguity = 0, goal = '', constraints = [], items = [], status = 'open', session = null }) {
  const fm = [
    '---',
    `task: ${slug || 'task'}`,
    `created: ${created || new Date().toISOString()}`,
    `status: ${status}`,
    `ambiguity: ${Math.round(ambiguity)}`,
    ...(session ? [`session: ${session}`] : []),
    // 新清单默认「未确认」：出题权归用户，他点一次确认才生效（老清单没有这行，按已确认处理）
    ...(status === 'open' || status === 'doing' ? ['confirmed: false'] : []),
    '---',
    '',
    '# 目标',
    goal || '[待补充：一句话说清要什么]',
    '',
    '## 关键约束',
    ...(constraints.length > 0 ? constraints.map((c) => `- ${c}`) : ['- [待补充：会改变实现方式的约束，例如版本、范围、不能动的东西]']),
    '',
    '## 验收项',
    ...(items.length > 0 ? items.map((it) => `- [ ] ${it.id} ${it.text} | 证据: ${it.evidence}`) : [
      '- [ ] A1 [待补充：可判定真假的句子] | 证据: command `echo TODO`',
    ]),
    '',
  ]
  return fm.join('\n')
}

/**
 * open 前的覆盖保护：工作区里已经有一份**别的任务**或**别的会话**的清单时，
 * 默认不许静默覆盖（那会把另一个对话的证据毁掉）。
 * @param {{slug?: string|null, session?: string|null}|null} existing 现有清单的归属
 * @param {{slug?: string|null, session?: string|null, force?: boolean}} next 本次要写的清单
 * @returns {null | {reason: string, existingSlug: string|null, existingSession: string|null}}
 */
export function openConflict(existing, next) {
  if (!existing) return null
  const existingSlug = existing.slug ?? null
  const existingSession = existing.session ?? null
  const nextSession = next?.session ?? null
  // 空清单（只有占位项）不算「另一个任务」：同会话用它当过渡文件时，
  // 模型随后 open 自己的真实清单不该被自己的占位骨架挡住。
  const sameSession = existingSession !== null && nextSession !== null && String(existingSession) === String(nextSession)
  if (existing.realItems === false && sameSession) return null
  // 别的会话的清单：**连 force 都不行**。force 是覆盖，会把别人的清单连同证据一起冲掉；
  // 工具里没有「接管」这种东西——接管只能由用户在面板点「接管清单」。
  if (existingSession !== null && nextSession !== null && existingSession !== nextSession) {
    return {
      reason: `这份清单属于另一个会话（session: ${existingSession}），工具不能覆盖它。`,
      existingSlug,
      existingSession,
      foreign: true,
    }
  }
  if (next?.force) return null
  const otherTask = existingSlug !== null && existingSlug !== next?.slug
  if (!otherTask) return null
  return {
    reason: `工作区里已有一份不同的任务清单（${existingSlug ?? '未命名'}），不能静默覆盖。`,
    existingSlug,
    existingSession,
    foreign: false,
  }
}

/**
 * 给「没有属主」的老清单补一行 `session:` —— 谁先对它对账，就归谁显示。
 * 这样别的会话即使也 check 过同一份清单，也不会把这条收尾行显示到自己头上。
 */
export function claimPlan(markdown, sessionId) {
  const id = String(sessionId ?? '').trim()
  if (id === '') return { markdown, changed: false }
  const lines = normalizeNewlines(markdown).split('\n')
  if (lines.length === 0 || !RE_FM.test(lines[0])) return { markdown, changed: false }
  let end = -1
  for (let i = 1; i < lines.length; i++) if (RE_FM.test(lines[i])) { end = i; break }
  if (end < 0) return { markdown, changed: false }
  for (let i = 1; i < end; i++) {
    if (/^\s*session\s*:/iu.test(lines[i])) return { markdown, changed: false }
  }
  lines.splice(end, 0, `session: ${id}`)
  return { markdown: lines.join('\n'), changed: true }
}

/**
 * 清单确认状态。
 * - 前置区没有 `confirmed:` 行 = 老清单，按**已确认**处理（不追溯打扰）
 * - `confirmed: false` = 新建清单，等待用户点确认
 */
export function isPlanConfirmed(parsed) {
  const raw = parsed?.frontmatter?.confirmed
  if (raw === undefined || raw === null || raw === '') return true
  return String(raw).toLowerCase() === 'true'
}

/**
 * 把清单标记为「用户已确认」。只改/插入前置区那一行，其余字节原样保留。
 */
export function confirmPlan(markdown) {
  const lines = normalizeNewlines(markdown).split('\n')
  if (lines.length === 0 || !RE_FM.test(lines[0])) return { markdown, changed: false }
  let end = -1
  for (let i = 1; i < lines.length; i++) if (RE_FM.test(lines[i])) { end = i; break }
  if (end < 0) return { markdown, changed: false }
  for (let i = 1; i < end; i++) {
    if (/^\s*confirmed\s*:/iu.test(lines[i])) {
      const next = lines[i].replace(/(confirmed\s*:\s*).*$/iu, '$1true')
      if (next === lines[i]) return { markdown, changed: false }
      lines[i] = next
      return { markdown: lines.join('\n'), changed: true }
    }
  }
  lines.splice(end, 0, 'confirmed: true')
  return { markdown: lines.join('\n'), changed: true }
}

/**
 * 把判定结果回写进 TASK.md 的勾选标记与前置区 status，**其余字节原样保留**。
 * 用户手改的其它内容不会被吃掉。
 */
export function applyVerdicts(markdown, verdictById, opts = {}) {
  const body = normalizeNewlines(markdown)
  const lines = body.split('\n')
  let inAcceptance = false
  let changed = false
  let fmStatusLine = -1
  let fmEnd = -1

  if (lines.length > 0 && RE_FM.test(lines[0])) {
    for (let i = 1; i < lines.length; i++) if (RE_FM.test(lines[i])) { fmEnd = i; break }
  }

  for (let i = 0; i < lines.length; i++) {
    if (i > 0 && i < fmEnd && /^\s*status\s*:/iu.test(lines[i])) fmStatusLine = i
    const heading = RE_HEADING.exec(lines[i])
    if (heading) { inAcceptance = sectionKey(heading[2]) === 'acceptance'; continue }
    if (!inAcceptance) continue
    const m = RE_ITEM.exec(lines[i])
    if (!m) continue
    const [, mark, explicitId, rest] = m
    const split = splitEvidence(rest)
    const fallbackId = null
    const id = (explicitId ?? '').trim() || fallbackId
    if (!id) continue
    const verdict = verdictById[id]
    if (!verdict) continue
    const shouldCheck = verdict.verdict === VERDICTS.PASS
    const isChecked = mark.toLowerCase() === 'x'
    if (shouldCheck === isChecked) continue
    lines[i] = lines[i].replace(/\[[ xX]\]/u, shouldCheck ? '[x]' : '[ ]')
    changed = true
  }

  if (opts.status && fmStatusLine >= 0) {
    const next = lines[fmStatusLine].replace(/(status\s*:\s*).*$/iu, `$1${opts.status}`)
    if (next !== lines[fmStatusLine]) { lines[fmStatusLine] = next; changed = true }
  }

  return { markdown: lines.join('\n'), changed }
}

/** 空清单 + 写操作 + 高含糊度 → 至少要 1 条真实验收项才算开始。 */
export function needsSkeleton(parsed, { write, ambiguity, threshold = 70 }) {
  if (!write) return false
  if (ambiguity <= threshold) return false
  const hasReal = parsed.items.some((it) => !isPlaceholderItem(it))
  return !hasReal
}

/** 占位验收项：骨架生成出来的「待补充」，既不算数也不该被真的执行。 */
export function isPlaceholderItem(item) {
  const text = String(item?.text ?? '')
  const raw = String(item?.evidence?.raw ?? '')
  return /\[待补充/u.test(text) || /\bTODO\b/u.test(raw) || /\[待补充/u.test(raw)
}

/** 清单里有没有至少一条真人写出来的验收项。 */
export function hasRealItems(parsed) {
  return (parsed?.items ?? []).some((it) => !isPlaceholderItem(it))
}

/**
 * 归档文件名：TASK.<slug>.<UTC 时间戳>.md / TASK.evidence.<slug>.<时间戳>.json。
 * 放在工作区根目录（不是子目录）——插件只有读写能力，没有建目录/删文件的通道。
 */
export function archiveNames(slug, now = new Date()) {
  const stamp = now.toISOString().replace(/[-:]/gu, '').replace(/\..+$/u, '') // 20261212T124834
  const safe = String(slug || 'task').replace(/[^\w.-]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 40) || 'task'
  return {
    task: `TASK.${safe}.${stamp}.md`,
    evidence: `TASK.evidence.${safe}.${stamp}.json`,
  }
}
