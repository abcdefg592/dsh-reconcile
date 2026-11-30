/**
 * 清单质量检查：只做「能机判的硬伤」，不管「这条够不够聪明」。
 *
 * 目的：模型写清单时可以写一条又短又空、没有验法的句子，让它轻松通过。
 * 这里把这些硬伤抓出来——被判不合格的条目**不能算通过**，会显示成「验收条目不达标」。
 *
 * 硬伤（会强制降级）：
 *  - text 太短：中文 < 6 字 / 其他 < 12 字符，基本无法判定
 *  - 没有验法：evidence 为空、或 command/file 的目标为空
 *  - 占位句：[待补充] 之类
 *  - 条目数离谱：0 条或 > 12 条
 *
 * 只提示不降级（warn）：
 *  - 条目数不在 3~7（少了容易漏，多了往往在凑数）
 *  - manual 证据占比 > 一半（等于全靠人点头）
 *  - id 重复
 */
import { hasRealItems, isPlaceholderItem } from './taskfile.js'

export const QUALITY_CODES = {
  NO_ITEMS: 'no-items',
  PLACEHOLDER: 'placeholder',
  TOO_SHORT: 'too-short',
  NO_EVIDENCE: 'no-evidence',
  DUPLICATE_ID: 'dup-id',
  COUNT: 'count',
  TOO_MANY_MANUAL: 'too-many-manual',
}

/** 需要强制降级的码（其余只是提醒） */
const BLOCKING = new Set([
  QUALITY_CODES.PLACEHOLDER,
  QUALITY_CODES.TOO_SHORT,
  QUALITY_CODES.NO_EVIDENCE,
])

const RE_CJK = /[\u4e00-\u9fff]/u

function textLengthIssue(text) {
  const trimmed = String(text ?? '').trim()
  if (trimmed.length < 6) return `句子太短（${trimmed.length} 字符），无法判定`
  const cjk = (trimmed.match(/[\u4e00-\u9fff]/gu) ?? []).length
  if (cjk > 0 && cjk < 4) return `句子太短（中文 ${cjk} 字），无法判定`
  return null
}

function evidenceIssue(evidence) {
  const kind = evidence?.kind
  if (!kind) return '缺少证据规格'
  if (kind === 'unknown') return '证据规格无法识别（只支持 command / file / manual）'
  if (kind === 'command' && String(evidence.command ?? '').trim() === '') return 'command 证据没有给命令'
  if (kind === 'file') {
    const file = String(evidence.path ?? evidence.file ?? '').trim()
    if (file === '') return 'file 证据没有给路径'
  }
  return null
}

/**
 * @param {{items: Array}} parsed parseTask 的结果
 * @returns {{ok: boolean, blocking: Array<{id: string|null, code: string, message: string}>, warnings: Array<{id: string|null, code: string, message: string}>, summary: string}}
 */
export function checkPlanQuality(parsed) {
  const items = Array.isArray(parsed?.items) ? parsed.items : []
  const blocking = []
  const warnings = []

  if (items.length === 0) {
    blocking.push({ id: null, code: QUALITY_CODES.NO_ITEMS, message: '清单没有验收项' })
  }
  if (!hasRealItems(parsed)) {
    blocking.push({ id: null, code: QUALITY_CODES.PLACEHOLDER, message: '清单只有占位项，需补真实可判定的验收项' })
  }

  const seen = new Set()
  let manualCount = 0
  for (const item of items) {
    const id = String(item.id ?? '')
    if (isPlaceholderItem(item)) {
      blocking.push({ id, code: QUALITY_CODES.PLACEHOLDER, message: `${id || '?'} 还是占位句` })
      continue
    }
    if (seen.has(id)) {
      warnings.push({ id, code: QUALITY_CODES.DUPLICATE_ID, message: `${id} 编号重复` })
    }
    seen.add(id)

    const short = textLengthIssue(item.text)
    if (short) blocking.push({ id, code: QUALITY_CODES.TOO_SHORT, message: `${id || '?'} ${short}` })

    const noEvidence = evidenceIssue(item.evidence)
    if (noEvidence) blocking.push({ id, code: QUALITY_CODES.NO_EVIDENCE, message: `${id || '?'} ${noEvidence}` })
    if (item.evidence?.kind === 'manual') manualCount++
  }

  if (items.length > 0 && (items.length < 3 || items.length > 12)) {
    warnings.push({
      id: null,
      code: QUALITY_CODES.COUNT,
      message: `验收项 ${items.length} 条：3~7 条最合适（少于 3 容易漏，多于 12 多半在凑数）`,
    })
  }
  if (items.length > 0 && manualCount * 2 > items.length) {
    warnings.push({
      id: null,
      code: QUALITY_CODES.TOO_MANY_MANUAL,
      message: `超过一半条目是人工确认（${manualCount}/${items.length}），等于全靠人点头`,
    })
  }

  const ok = blocking.length === 0
  return {
    ok,
    blocking,
    warnings,
    // 给 UI/报告用的一行摘要
    summary: ok
      ? (warnings.length > 0 ? `清单质量：${warnings.length} 条提醒` : '清单质量：合格')
      : `清单质量：${blocking.length} 条不合格`,
    // 被强制降级的条目 id（去重）
    blockedIds: [...new Set(blocking.filter((issue) => issue.id).map((issue) => issue.id))],
  }
}

/**
 * 把质量硬伤套到判定上：哪些条目被判不合格 → 强制未验证。
 * 与 applyPlanDrift 分开写，方便单测；两者互不依赖。
 */
export function applyQualityGates(results, quality) {
  const list = Array.isArray(results) ? results.map((item) => ({ ...item })) : []
  const blocked = new Set(quality?.blockedIds ?? [])
  if (blocked.size === 0) return { results: list, downgraded: [], changed: false }
  const messages = new Map()
  for (const issue of quality.blocking ?? []) {
    if (issue.id && !messages.has(issue.id)) messages.set(issue.id, issue.message)
  }
  const downgraded = []
  for (const item of list) {
    if (!blocked.has(String(item.id))) continue
    item.verdict = 'unverified'
    item.qualityIssue = true
    item.reason = `验收条目不达标：${messages.get(String(item.id)) ?? '清单质量问题'}（改好这条再对账）`
    downgraded.push({ id: String(item.id), code: QUALITY_CODES.TOO_SHORT })
  }
  return { results: list, downgraded, changed: downgraded.length > 0 }
}

export { RE_CJK }
