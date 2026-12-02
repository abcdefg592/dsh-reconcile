/**
 * 机制三的判定引擎：三种证据类型（command / file / manual）+ 三态（通过 / 未通过 / 未验证）。
 *
 * 硬规则：
 * - 没有「基本完成」。判定只从三种状态里取。
 * - 只读沙箱或命令跑不了 → 一律「未验证」并写明原因，绝不默认通过。
 * - 证据必须可追溯：命令 + exit code + 输出尾部；文件 路径:行号；manual 无证据，只能人工点通过。
 */
import { VERDICTS } from './taskfile.js'

const DEFAULT_TAIL_LINES = 12
const DEFAULT_TAIL_CHARS = 1200

export const REASON = Object.freeze({
  NO_EVIDENCE: '没有可执行的证据（证据类型缺失或无法识别）',
  BLOCKED: '当前环境禁止执行命令',
  EXEC_ERROR: '命令无法启动',
  TIMEOUT: '命令超时',
  MANUAL: '需要人工确认（默认未验证）',
  FILE_MISSING: '找不到该文件',
  READ_FAILED: '文件读取失败',
})

function tail(text, maxLines = DEFAULT_TAIL_LINES, maxChars = DEFAULT_TAIL_CHARS) {
  const lines = String(text ?? '').replace(/\r\n?/gu, '\n').trimEnd().split('\n')
  const kept = lines.slice(-maxLines).join('\n')
  return kept.length <= maxChars ? kept : kept.slice(-maxChars)
}

/** 从测试输出里挑「3 failed」这种可读摘要。 */
export function failureHint(output) {
  const s = String(output ?? '')
  const patterns = [
    /(\d+)\s+failed\b/iu,
    /(\d+)\s+failures?\b/iu,
    /(\d+)\s+errors?\b/iu,
    /FAIL(?:ED)?\s+(\S+)/u,
    /(?:Error|error):\s*(.{0,120})/u,
  ]
  const found = []
  for (const p of patterns) {
    const m = p.exec(s)
    if (m) found.push(m[0].replace(/\s+/gu, ' ').trim())
    if (found.length >= 2) break
  }
  return found.join('；')
}

function lineOf(text, needle) {
  const lines = String(text ?? '').split('\n')
  const idx = lines.findIndex((l) => l.includes(needle))
  return idx >= 0 ? idx + 1 : undefined
}

function evalAssertion(assertion, text) {
  const lines = String(text ?? '').split('\n')
  const { op } = assertion
  switch (op) {
    case 'contains': {
      const ok = text.includes(assertion.value)
      return { ok, detail: ok ? `含「${assertion.value}」` : `不含「${assertion.value}」`, line: ok ? lineOf(text, assertion.value) : undefined }
    }
    case 'notContains': {
      const ok = !text.includes(assertion.value)
      return { ok, detail: ok ? `不含「${assertion.value}」` : `出现了不该有的「${assertion.value}」`, line: ok ? undefined : lineOf(text, assertion.value) }
    }
    case 'regex': {
      let re
      try {
        re = new RegExp(assertion.value, 'u')
      } catch (error) {
        return { ok: false, detail: `正则写错了（${error.message}）` }
      }
      const m = re.exec(text)
      return { ok: Boolean(m), detail: m ? `匹配 /${assertion.value}/` : `不匹配 /${assertion.value}/`, line: m ? lineOf(text, m[0]) : undefined }
    }
    case 'lines_eq':
    case 'lines_lt':
    case 'lines_gt':
    case 'lines_lte':
    case 'lines_gte': {
      const actual = text === '' ? 0 : lines.length
      const expected = Number(assertion.value)
      const compare = { lines_eq: (a, b) => a === b, lines_lt: (a, b) => a < b, lines_gt: (a, b) => a > b, lines_lte: (a, b) => a <= b, lines_gte: (a, b) => a >= b }[op]
      const symbol = { lines_eq: '==', lines_lt: '<', lines_gt: '>', lines_lte: '<=', lines_gte: '>=' }[op]
      return { ok: compare(actual, expected), detail: `行数 ${actual}（要求 ${symbol} ${expected}）` }
    }
    case 'nonEmpty':
      return { ok: text.length > 0, detail: text.length > 0 ? '非空' : '文件为空' }
    default:
      return { ok: false, detail: `无法识别的断言：${assertion.value ?? op}` }
  }
}

/**
 * 判一条验收项。
 * @param {{id:string,text:string,evidence:object}} item
 * @param {{cwd:string, exec:Function, readFile:Function, manualDecisions?:object, signal?:AbortSignal}} io
 */
export async function judgeItem(item, io) {
  const base = { id: item.id, text: item.text, checkedAt: new Date().toISOString() }
  const evidence = item.evidence ?? { kind: 'none' }

  if (evidence.kind === 'command') {
    if (io.skipCommands) {
      // 自动对账可以选择不跑命令（清单里有 pnpm test 时每轮重跑很贵）。
      // 这不是「通过」，是三态里的「未验证」，并写明为什么。
      return {
        ...base,
        verdict: VERDICTS.UNVERIFIED,
        reason: '自动对账不跑命令（autoCheckCommands=false）；手动对账会执行',
        evidence: { kind: 'command', command: evidence.command },
      }
    }
    if (typeof io.exec !== 'function') {
      return { ...base, verdict: VERDICTS.UNVERIFIED, reason: REASON.BLOCKED, evidence: { kind: 'command', command: evidence.command } }
    }
    let result
    try {
      result = await io.exec(evidence.command, {
        cwd: evidence.cwd ? io.resolve?.(evidence.cwd) ?? evidence.cwd : io.cwd,
        timeoutMs: evidence.timeoutMs ?? io.defaultTimeoutMs ?? 120000,
        signal: io.signal,
      })
    } catch (error) {
      return {
        ...base,
        verdict: VERDICTS.UNVERIFIED,
        reason: `${REASON.EXEC_ERROR}：${error?.message ?? String(error)}`,
        evidence: { kind: 'command', command: evidence.command },
      }
    }
    if (!result || result.blocked) {
      return {
        ...base,
        verdict: VERDICTS.UNVERIFIED,
        reason: `${REASON.BLOCKED}${result?.detail ? `：${result.detail}` : ''}`,
        evidence: { kind: 'command', command: evidence.command, cwd: result?.cwd },
      }
    }
    if (result.timedOut) {
      return {
        ...base,
        verdict: VERDICTS.UNVERIFIED,
        reason: `${REASON.TIMEOUT}（${Math.round((result.durationMs ?? 0) / 1000)}s）`,
        evidence: { kind: 'command', command: evidence.command, exitCode: result.exitCode ?? null },
      }
    }
    const exitCode = typeof result.exitCode === 'number' ? result.exitCode : null
    const output = `${result.stdout ?? ''}${result.stderr ? `\n${result.stderr}` : ''}`
    const hint = exitCode === 0 ? '' : failureHint(output)
    return {
      ...base,
      verdict: exitCode === 0 ? VERDICTS.PASS : VERDICTS.FAIL,
      evidence: {
        kind: 'command',
        command: evidence.command,
        cwd: result.cwd ?? io.cwd,
        exitCode,
        durationMs: result.durationMs,
        tail: tail(output),
        hint: hint || undefined,
      },
    }
  }

  if (evidence.kind === 'file') {
    if (typeof io.readFile !== 'function') {
      return { ...base, verdict: VERDICTS.UNVERIFIED, reason: REASON.READ_FAILED, evidence: { kind: 'file', path: evidence.path } }
    }
    let read
    try {
      read = await io.readFile(evidence.path)
    } catch (error) {
      return {
        ...base,
        verdict: VERDICTS.UNVERIFIED,
        reason: `${REASON.READ_FAILED}：${error?.message ?? String(error)}`,
        evidence: { kind: 'file', path: evidence.path },
      }
    }
    if (!read || read.ok === false) {
      const missing = read?.code === 'ENOENT' || read?.missing === true
      return {
        ...base,
        verdict: missing ? VERDICTS.FAIL : VERDICTS.UNVERIFIED,
        reason: missing ? `${REASON.FILE_MISSING}：${evidence.path}` : `${REASON.READ_FAILED}：${read?.error ?? '未知原因'}`,
        evidence: { kind: 'file', path: evidence.path, missing },
      }
    }
    const text = String(read.text ?? '')
    const assertions = evidence.assertions ?? []
    if (assertions.length === 0) {
      // 只核「文件存在且非空」，也算一个可判定句子
      const ok = text.length > 0
      return {
        ...base,
        verdict: ok ? VERDICTS.PASS : VERDICTS.FAIL,
        evidence: { kind: 'file', path: evidence.path, bytes: text.length, detail: ok ? '文件存在且非空' : '文件为空', exists: true },
      }
    }
    const results = assertions.map((a) => ({ assertion: a, ...evalAssertion(a, text) }))
    const ok = results.every((r) => r.ok)
    const firstBad = results.find((r) => !r.ok)
    const matchedLine = results.find((r) => r.ok && r.line)?.line
    return {
      ...base,
      verdict: ok ? VERDICTS.PASS : VERDICTS.FAIL,
      evidence: {
        kind: 'file',
        path: evidence.path,
        exists: true,
        bytes: text.length,
        line: matchedLine,
        detail: ok ? results.map((r) => r.detail).join(' 且 ') : firstBad?.detail,
        failedAssertion: ok ? undefined : firstBad?.assertion,
        failedLine: ok ? undefined : firstBad?.line,
        assertions: results.map((r) => ({ op: r.assertion.op, value: r.assertion.value, ok: r.ok, line: r.line })),
      },
    }
  }

  if (evidence.kind === 'manual') {
    const decision = io.manualDecisions?.[item.id]
    if (decision && decision.verdict === VERDICTS.PASS) {
      return {
        ...base,
        verdict: VERDICTS.PASS,
        evidence: { kind: 'manual', by: decision.by ?? 'user', at: decision.at ?? base.checkedAt, note: decision.note },
      }
    }
    if (decision && decision.verdict === VERDICTS.FAIL) {
      return {
        ...base,
        verdict: VERDICTS.FAIL,
        evidence: { kind: 'manual', by: decision.by ?? 'user', at: decision.at ?? base.checkedAt, note: decision.note },
      }
    }
    return { ...base, verdict: VERDICTS.UNVERIFIED, reason: REASON.MANUAL, evidence: { kind: 'manual' } }
  }

  return { ...base, verdict: VERDICTS.UNVERIFIED, reason: REASON.NO_EVIDENCE, evidence: { kind: evidence.kind ?? 'none', raw: evidence.raw } }
}

/** 逐条判，串行（命令可能很重，避免同时起一堆）。 */
export async function judgeAll(items, io) {
  const results = []
  for (const item of items) {
    results.push(await judgeItem(item, io))
  }
  return results
}

export function summarize(results) {
  const total = results.length
  const pass = results.filter((r) => r.verdict === VERDICTS.PASS).length
  const fail = results.filter((r) => r.verdict === VERDICTS.FAIL).length
  const unverified = results.filter((r) => r.verdict === VERDICTS.UNVERIFIED).length
  const manual = results.filter((r) => r.evidence?.kind === 'manual').length
  return {
    total,
    pass,
    fail,
    unverified,
    unmet: fail + unverified,
    manual,
    manualShare: total === 0 ? 0 : manual / total,
  }
}

/** 人工确认占比过高时的质量告警（超过一半才提示）。 */
export function qualityWarning(summary) {
  if (!summary || summary.total < 2) return null
  if (summary.manualShare <= 0.5) return null
  return `${summary.total} 条里 ${summary.manual} 条靠人工确认，对账质量偏低`
}

/** 单条未达标的一行说明。 */
export function formatUnmet(result) {
  const ev = result.evidence ?? {}
  let why
  if (result.verdict === VERDICTS.UNVERIFIED) {
    why = `未验证：${result.reason ?? REASON.MANUAL}`
    if (ev.kind === 'file' && ev.path) why += `（${ev.path}）`
    if (ev.kind === 'command' && ev.command) why += `（\`${ev.command}\`）`
  } else if (ev.kind === 'command') {
    const code = ev.exitCode === null || ev.exitCode === undefined ? '未知' : ev.exitCode
    why = `command \`${ev.command}\` 退出码 ${code}${ev.hint ? `（${ev.hint}）` : ''}`
  } else if (ev.kind === 'file') {
    const where = ev.path ? `${ev.path}${ev.failedLine ? `:${ev.failedLine}` : ''}` : '文件'
    why = `file \`${where}\` ${ev.detail ?? '断言不成立'}`
  } else {
    why = result.reason ?? '未通过'
  }
  return `✗ ${result.id} ${result.text} —— ${why}`
}

/**
 * 收尾那段。严格按规格的排版。
 * @returns {{lines:string[], headline:string, summary:object}}
 */
export function formatReport(results) {
  const summary = summarize(results)
  const unmet = results.filter((r) => r.verdict !== VERDICTS.PASS)
  const headline = headlineForCounts(summary.fail, summary.unverified)
  const lines = [
    `对账：${summary.pass}/${summary.total} 通过，未通过 ${summary.fail} 项，未验证 ${summary.unverified} 项`,
  ]
  for (const r of unmet) lines.push(formatUnmet(r))
  const quality = qualityWarning(summary)
  if (quality) lines.push(`⚠ ${quality}`)
  return { lines, headline, summary, quality }
}

/** 最终答复里那一行。N>0 时附上可展开的全部项。 */
/**
 * 收尾那一行：**未通过**和**未验证**必须分开报。
 * 以前把两者都算进「未达标：N 项」，导致「命令没跑成 / 待你确认 / 只读沙箱」看起来像「做错了」，
 * 用户两三次之后就会永久无视这一行——那是这个插件最怕的失效模式。
 */
export function headlineForCounts(fail, unverified) {
  if (fail > 0 && unverified > 0) return `未达标：${fail} 项 · 未验证 ${unverified} 项`
  if (fail > 0) return `未达标：${fail} 项`
  if (unverified > 0) return `未达标：0 项 · 未验证 ${unverified} 项`
  return '未达标：0 项'
}

export function headlineFor(results) {
  const summary = summarize(results)
  return headlineForCounts(summary.fail, summary.unverified)
}
