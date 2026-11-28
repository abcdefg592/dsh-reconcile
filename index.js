/**
 * 交账 / dsh-reconcile — Host 半边。
 *
 * 设计取舍（都写进 README 的「实现说明」）：
 * - **零 @deepseek-ai 依赖**：profile 的 node_modules 里没有 @deepseek-ai 包（已核实），
 *   所以本插件只用 node 内置模块 + 自己 src/ 里的纯函数，避免「装上了但 import 失败」。
 *   工具定义直接用裸 JSON Schema（ToolDefinition 允许），不需要 defineTool。
 * - 派生状态不另建数据库：工作区明文 TASK.md / TASK.evidence.json + 本进程内存镜像。
 * - 判定与证据只有 reconcile.js 能写；UI 读的是本进程内存（最新），文件只是镜像。
 */
import path from 'node:path'
import { readFile, writeFile, stat, readdir } from 'node:fs/promises'
import { randomUUID, createHash } from 'node:crypto'

import { scoreRequest, formatScore, textSimilarity } from './src/ambiguity.js'
import {
  TASK_FILE, EVIDENCE_FILE, VERDICTS, parseTask, skeleton, needsSkeleton, hasRealItems,
} from './src/taskfile.js'
import {
  reconcile, readTask, readEvidence, writeSkeleton, setManual, currentVerdict,
} from './src/reconcile.js'
import { collectFacts, rankCandidates, buildQuestion, formatCandidates } from './src/probe.js'
import { admitLocalRequest, jsonHeaders } from './src/http-guard.js'

export const name = 'dsh-reconcile'
export const inject = ['tools']

const DEFAULT_CONFIG = {
  hintThreshold: 40,
  panelThreshold: 70,
  zeroTargetEscalation: true,
  deicticEscalation: true,
  logScores: true,
  gateWrites: false,
  commandTimeoutMs: 120000,
  maxScanFiles: 4000,
  probeEnabled: true,
  autoCheck: true,
  routesEnabled: true,
}

const WRITE_TOOLS = new Set([
  'write', 'edit', 'apply_patch', 'str_replace_editor', 'notebook_edit', 'present',
])

export function apply(ctx, rawConfig = {}) {
  const config = { ...DEFAULT_CONFIG, ...(rawConfig && typeof rawConfig === 'object' ? rawConfig : {}) }
  /** sessionId -> { cwd, score, probe, verdict, headline, checkedAt, evidenceDigest, tampered } */
  const state = new Map()
  const stateOf = (sessionId) => {
    const key = String(sessionId ?? '')
    if (!state.has(key)) state.set(key, { sessionId: key })
    return state.get(key)
  }

  /* ------------------------------------------------------------------ */
  /* 基础设施                                                            */
  /* ------------------------------------------------------------------ */

  const cwdOf = (agent) => {
    const session = agent?.session
    try {
      const dir = ctx.get('workingDirectory')?.get?.(session)
      if (typeof dir === 'string' && dir !== '') return dir
    } catch {
      // 忽略：回落到 session header
    }
    const fromHeader = session?.header?.cwd
    if (typeof fromHeader === 'string' && fromHeader !== '') return fromHeader
    return process.cwd()
  }

  const policyOf = (agent) => {
    try {
      return ctx.get('sandboxPolicy')?.resolve?.(agent?.session ? { session: agent.session } : {}) ?? { mode: 'workspace-write' }
    } catch {
      return { mode: 'workspace-write' }
    }
  }

  const rel = (cwd, abs) => {
    const r = path.relative(cwd, abs)
    return r === '' ? '.' : r.split(path.sep).join('/')
  }

  const safeReadText = async (cwd, p) => {
    const abs = path.isAbsolute(p) ? p : path.join(cwd, p)
    try {
      return await readFile(abs, 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') {
        const missing = new Error(`ENOENT: ${p}`)
        missing.code = 'ENOENT'
        throw missing
      }
      throw error
    }
  }

  /** 写文件：先看沙箱策略，再走 ctx.fs（尊重 session 模式），最后才回落 node:fs。 */
  const safeWriteText = async (agent, cwd, p, text) => {
    const abs = path.isAbsolute(p) ? p : path.join(cwd, p)
    const policy = policyOf(agent)
    if (policy?.mode === 'read-only') {
      const error = new Error(`cannot write "${rel(cwd, abs)}": file access denied under read-only mode`)
      error.code = 'FS_SANDBOX_DENIED'
      throw error
    }
    const fsSvc = ctx.get('fs')
    if (fsSvc?.resolve && fsSvc?.writeText) {
      try {
        const target = await fsSvc.resolve(abs, { cwd })
        await fsSvc.writeText(target, text, undefined, undefined, policy)
        return
      } catch (error) {
        if (error?.code === 'FS_SANDBOX_DENIED') throw error
        // 服务层不可用时回落（例如非 Desktop 组合），下面继续用 node:fs
      }
    }
    await writeFile(abs, text, 'utf8')
  }

  const listDir = async (dir) => {
    const entries = await readdir(dir, { withFileTypes: true })
    return entries.map((e) => ({ name: e.name, isDir: e.isDirectory() }))
  }

  const statOf = async (abs) => {
    const info = await stat(abs)
    return { isDir: info.isDirectory(), mtimeMs: info.mtimeMs, size: info.size }
  }

  /** 起命令：只读沙箱直接拒绝（判未验证），其余走 ctx.subprocess。 */
  const makeExec = (agent) => {
    const sub = ctx.get('subprocess')
    if (!sub?.spawn) {
      return async () => ({ blocked: true, detail: '当前环境没有 subprocess 服务' })
    }
    return async (command, opts = {}) => {
      const policy = policyOf(agent)
      if (policy?.mode === 'read-only') {
        return { blocked: true, detail: '当前会话是只读沙箱（read-only），命令未执行' }
      }
      const cwd = opts.cwd ?? cwdOf(agent)
      const isWin = process.platform === 'win32'
      let exe
      try {
        exe = await sub.resolveExecutable(isWin ? 'pwsh' : 'sh')
      } catch {
        try {
          exe = await sub.resolveExecutable(isWin ? 'powershell.exe' : 'bash')
        } catch (error) {
          return { blocked: true, detail: `找不到可用的 shell：${error?.message ?? error}` }
        }
      }
      const argv = isWin
        ? [exe, '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', wrapWindows(command)]
        : [exe, '-lc', command]
      const started = Date.now()
      let handle
      try {
        handle = sub.spawn({
          argv,
          cwd,
          stdio: {
            stdin: 'ignore',
            stdout: { maxBytes: 65536 },
            stderr: { maxBytes: 16384 },
          },
          graceMs: 3000,
          signal: opts.signal,
        })
      } catch (error) {
        return { blocked: true, detail: `命令无法启动：${error?.message ?? error}` }
      }
      const timeoutMs = Math.min(Number(opts.timeoutMs ?? config.commandTimeoutMs) || 120000, 2147483647)
      let timedOut = false
      const timer = setTimeout(() => {
        timedOut = true
        try { handle.terminate() } catch { /* 已退出 */ }
      }, timeoutMs)
      let outcome
      try {
        outcome = await handle.done
      } catch (error) {
        clearTimeout(timer)
        return { blocked: true, detail: `命令启动失败：${error?.message ?? error}` }
      }
      clearTimeout(timer)
      const stdout = handle.collected?.stdout?.readFrom?.(0)?.text ?? ''
      const stderr = handle.collected?.stderr?.readFrom?.(0)?.text ?? ''
      return {
        exitCode: timedOut ? null : outcome?.exitCode ?? null,
        timedOut,
        stdout,
        stderr,
        cwd,
        shell: path.basename(exe),
        durationMs: Date.now() - started,
      }
    }
  }

  /**
   * Windows PowerShell 5.1 的 `-Command` 会把任何非零退出码压成 1，
   * 直接用 `$LASTEXITCODE` 透传才能真正拿到 3 / 7 / 127 这些码。
   * （实测：`node -e "process.exit(3)"` 不包装时报 1，包装后报 3。）
   */
  function wrapWindows(command) {
    const source = String(command)
    return `${source}\n; if ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE } else { exit 0 }`
  }

  const ioFor = (agent) => {
    const cwd = cwdOf(agent)
    const io = {
      cwd,
      join: (...parts) => path.join(...parts),
      relative: (abs) => rel(cwd, abs),
      readText: (p) => safeReadText(cwd, p),
      writeText: (p, text) => safeWriteText(agent, cwd, p, text),
      readFile: async (p) => {
        const abs = path.isAbsolute(p) ? p : path.join(cwd, p)
        try {
          const info = await stat(abs)
          if (info.isDirectory()) return { ok: false, error: '是目录不是文件' }
          return { ok: true, text: await readFile(abs, 'utf8'), mtimeMs: info.mtimeMs }
        } catch (error) {
          if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') {
            return { ok: false, code: 'ENOENT', missing: true, error: 'ENOENT' }
          }
          return { ok: false, error: String(error?.message ?? error) }
        }
      },
      exec: makeExec(agent),
      list: listDir,
      stat: statOf,
      now: () => Date.now(),
      // 人工判定只从内存来（UI 路由写入），不从 evidence.json 读：那个文件模型也能写。
      manualDecisions: stateOf(agent?.session?.id).manual ?? {},
      actor: 'user',
    }
    return io
  }

  /** 会话里已出现过哪些路径（机制一的一条证据来源）。 */
  const sessionPathCounts = (agent) => {
    const counts = new Map()
    const session = agent?.session
    if (!session) return []
    let events = []
    try {
      events = session.ownEvents?.() ?? session.snapshotEvents?.(0) ?? []
    } catch {
      events = []
    }
    const bump = (text) => {
      for (const m of String(text ?? '').matchAll(/((?:[A-Za-z]:)?[\\/])?(?:[\w.\-@]+\/)*[\w.\-@]+\.[A-Za-z0-9]{1,8}\b/gu)) {
        const value = m[0].replace(/\\/gu, '/')
        if (value.length < 3 || value.length > 240) continue
        counts.set(value, (counts.get(value) ?? 0) + 1)
      }
    }
    for (const event of events) {
      const data = event?.data
      if (!data) continue
      // 只统计用户原话：助手自己的工具调用会抬高「我刚写过的文件」，那不是在探测用户意图。
      if (event.type === 'user/message') {
        for (const block of data.content ?? []) if (block?.type === 'text') bump(block.text)
      }
    }
    return [...counts.entries()].map(([p, count]) => ({ path: p, count }))
  }

  /* ------------------------------------------------------------------ */
  /* 判定 / 对账                                                         */
  /* ------------------------------------------------------------------ */

  const runCheck = async (agent, { force = false } = {}) => {
    const io = ioFor(agent)
    const result = await reconcile(io)
    const entry = stateOf(agent?.session?.id)
    entry.cwd = io.cwd
    entry.checkedAt = result?.checkedAt ?? entry.checkedAt
    if (result?.ok) {
      entry.verdict = {
        ok: true,
        headline: result.headline,
        report: result.report,
        summary: result.summary,
        planDigest: result.evidence?.planDigest ?? null,
        // 时间戳必须进内存：不然点完「重新对账」，界面上的时间不变 = 看不出发生过什么
        checkedAt: result.checkedAt ?? null,
        results: result.results.map((r) => ({
          id: r.id, text: r.text, verdict: r.verdict, reason: r.reason, evidence: r.evidence,
        })),
        warnings: result.warnings,
      }
      entry.evidenceDigest = result.evidence?.planDigest ?? null
      entry.tampered = false
    } else {
      entry.verdict = {
        ok: false,
        code: result?.code,
        message: result?.message,
        headline: result?.headline ?? null,
        report: result?.report ?? null,
        summary: result?.summary ?? null,
        results: [],
        warnings: result?.warnings ?? [],
      }
    }
    // 返工记录与「上一轮有没有未达标」：给下一轮的 reworkHistory 信号用。
    entry.lastVerdictUnmet = result?.ok ? result.summary.unmet : 0
    entry.taskSlug = result?.parsed?.frontmatter?.task ?? entry.taskSlug ?? null
    if (result?.ok && result.summary.unmet === 0) entry.reworkCount = 0
    return result
  }

  const uiState = async (agent) => {
    const io = ioFor(agent)
    const entry = stateOf(agent?.session?.id)
    let task = null
    let evidence = null
    try {
      const read = await readTask(io)
      if (read) task = read.parsed
    } catch { /* 读不到就当没有清单 */ }
    try {
      evidence = (await readEvidence(io)).data
    } catch { /* 同上 */ }
    let verdicts = null
    let headline = null
    if (task) {
      // 内存里的判定只有在「清单自那次对账后没变过」时才配当当前结果；否则旧判定作废并要求重新对账。
      const picked = currentVerdict(task, evidence, entry.verdict)
      verdicts = { ...picked.verdicts, stale: picked.stale, checkedAt: picked.checkedAt ?? picked.verdicts.checkedAt ?? null }
      headline = picked.headline
    }
    // 只有占位项 / 没有验收项 → 不冒充「0 项未达标」，明确写「清单未建」。
    const needsSkeletonNow = Boolean(task && !hasRealItems(task))
    if (needsSkeletonNow) {
      headline = '未达标：清单未建'
      if (verdicts) {
        verdicts = {
          ...verdicts,
          headline,
          needsSkeleton: true,
          report: {
            lines: ['对账：0/0 通过，未达标 0 项', '⚠ 清单未建：只有占位项，先补 1 条真实验收项'],
            headline,
            summary: { total: 0, pass: 0, fail: 0, unverified: 0, unmet: 0, manual: 0, manualShare: 0 },
            quality: null,
          },
        }
      }
    }
    return {
      sessionId: agent?.session?.id ?? null,
      cwd: io.cwd,
      task: task ? {
        slug: task.frontmatter?.task ?? null,
        status: task.frontmatter?.status ?? 'open',
        ambiguity: Number(task.frontmatter?.ambiguity ?? 0),
        goal: task.goal,
        constraints: task.constraints,
        items: task.items.map((it) => ({ id: it.id, text: it.text, evidenceKind: it.evidence.kind })),
        warnings: task.warnings,
      } : null,
      verdict: verdicts,
      headline,
      needsSkeleton: needsSkeletonNow,
      autoSkeleton: entry.autoSkeleton ?? null,
      reworkCount: entry.reworkCount ?? 0,
      quality: verdicts?.report?.quality ?? null,
      score: entry.score ?? null,
      probe: entry.probe ?? null,
      tampered: Boolean(entry.tampered),
      band: task ? 'task' : (entry.score?.band ?? 'none'),
    }
  }

  /* ------------------------------------------------------------------ */
  /* 工具                                                                */
  /* ------------------------------------------------------------------ */

  const textResult = (values) => ({
    text: values.map((v) => (typeof v === 'string' ? v : JSON.stringify(v, null, 2))).join('\n'),
  })

  ctx.tools.register({
    name: 'reconcile',
    description:
      '交账：任务清单与收工对账。action=check 由插件自己在沙箱里执行 TASK.md 的验收项并写 TASK.evidence.json，'
      + '返回「对账：x/y 通过，未达标 N 项」；模型的自述不能替代它。action=open 生成/覆盖 TASK.md 清单骨架；'
      + 'action=status 读当前清单与上次判定。'
      + '「证据: manual」的项只能由**用户**在会话面板上点「我确认通过」，模型没有给它点通过的通道。'
      + '收工前必须调用 action=check，不得自行宣称通过。',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['check', 'status', 'open'],
          description: 'check=跑判定并落证据；status=只读当前状态；open=写 TASK.md',
        },
        task: { type: 'string', description: 'open 时：任务 slug（英文短横线）' },
        goal: { type: 'string', description: 'open 时：一句话目标' },
        constraints: { type: 'array', items: { type: 'string' }, description: 'open 时：关键约束列表' },
        items: {
          type: 'array',
          description: 'open 时：验收项。每条必须有可判定真假的句子 + 证据规格',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: '例如 A1' },
              text: { type: 'string', description: '可判定真假的句子' },
              evidence: {
                type: 'string',
                description: '证据规格：command `<命令>` / file `<路径>` 断言: 含 "X" 且不含 "Y" / manual',
              },
            },
            required: ['text', 'evidence'],
          },
        },
        ambiguity: { type: 'number', description: 'open 时：当前含糊度（0-100），会写进前置区' },
      },
      required: ['action'],
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: value?.text ?? JSON.stringify(value) }],
    },
    async execute(args, exec) {
      const agent = exec.agent
      if (!agent) throw new Error('reconcile 需要在一个会话里调用')
      const action = String(args?.action ?? 'status')
      if (action === 'status') {
        const current = await uiState(agent)
        return textResult([current])
      }
      if (action === 'open') {
        const io = ioFor(agent)
        const items = Array.isArray(args?.items) ? args.items : []
        const normalized = items
          .filter((it) => it && typeof it.text === 'string' && typeof it.evidence === 'string')
          .slice(0, 30)
          .map((it, index) => ({ id: String(it.id ?? `A${index + 1}`), text: it.text, evidence: it.evidence }))
        const written = await writeSkeleton(io, {
          slug: String(args?.task ?? 'task').replace(/[^\w.-]+/gu, '-').slice(0, 60) || 'task',
          created: new Date().toISOString(),
          ambiguity: Number(args?.ambiguity ?? 0),
          goal: typeof args?.goal === 'string' ? args.goal : '',
          constraints: Array.isArray(args?.constraints) ? args.constraints.map(String) : [],
          items: normalized,
        })
        const parsed = parseTask(written.markdown)
        return textResult([{
          ok: true,
          path: rel(io.cwd, written.path),
          items: parsed.items.length,
          warnings: parsed.warnings,
          message: `已写 ${TASK_FILE}：${parsed.items.length} 条验收项。运行 reconcile action=check 开始对账。`
            + ` 建议：${TASK_FILE} 进 git，${EVIDENCE_FILE} 加进 .gitignore（机器产物，每次对账都会变）。`,
        }])
      }
      if (action === 'manual') {
        // 防伪造：manual 项的通过只能来自用户点击（Host 路由 actor=user），模型没有这条路。
        return textResult([{
          ok: false,
          message: 'manual 项只能由用户在会话面板上点「我确认通过」；模型不能给自己点通过。请把这一项列为「未验证」交给用户。',
        }])
      }
      // check
      const result = await runCheck(agent)
      if (!result?.ok) {
        return textResult([{ ok: false, code: result?.code, message: result?.message, warnings: result?.warnings ?? [] }])
      }
      return {
        text: [result.report.lines.join('\n'), '', `headline: ${result.headline}`].join('\n'),
        headline: result.headline,
        summary: result.summary,
        report: result.report,
        checkedAt: result.checkedAt,
        evidencePath: rel(cwdOf(agent), result.evidencePath ?? ''),
      }
    },
  })

  ctx.tools.register({
    name: 'probe_intent',
    description:
      '交账：先核事实、再问意图。用户用指代词（那个页面/上次那份数据/老样子）时，先调 action=probe：'
      + '它会查 git 最近改动、按 mtime 排序的文件、本会话引用过的路径、页面目录与路由表，返回 2~3 个**带证据**的候选。'
      + '然后调 action=ask，把候选作为可点选项问用户（最后一项固定「我不知道，你替我定」）。'
      + '没有证据的候选不会出现；查不到会退化成开放问题。禁止自己编候选。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['probe', 'ask'], description: 'probe=只查；ask=查出后直接向用户提问' },
        request: { type: 'string', description: '用户的原话（默认取本轮最后一条用户消息）' },
        question: { type: 'string', description: 'ask 时可覆盖提问措辞' },
      },
      required: ['action'],
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: value?.text ?? JSON.stringify(value) }],
    },
    async execute(args, exec) {
      const agent = exec.agent
      if (!agent) throw new Error('probe_intent 需要在一个会话里调用')
      const entry = stateOf(agent.session.id)
      const request = typeof args?.request === 'string' && args.request.trim() !== ''
        ? args.request
        : (entry.lastUserText ?? '')
      const io = ioFor(agent)
      const facts = await collectFacts({ ...io, sessionPaths: () => sessionPathCounts(agent) })
      const candidates = rankCandidates(request, facts)
      entry.probe = { request, candidates, at: new Date().toISOString(), facts: summarizeFacts(facts) }
      const action = String(args?.action ?? 'probe')
      if (action === 'probe') {
        return textResult([{
          request,
          candidates: candidates.map((c) => ({ path: c.path, score: c.score, evidence: c.evidence })),
          facts: summarizeFacts(facts),
          message: candidates.length === 0
            ? '没有查到带证据的候选：不要猜，直接问开放问题（选项里给「我不知道，你替我定」）。'
            : `查到 ${candidates.length} 个带证据的候选；下一步调 probe_intent action=ask 带候选问用户。`,
          rendered: formatCandidates(candidates),
        }])
      }
      const questions = ctx.get('userQuestions')
      if (!questions?.ask) {
        return textResult([{
          ok: false,
          message: '当前环境没有 userQuestions 服务，无法提问；请把候选作为纯文本问题发给用户。',
          candidates: candidates.map((c) => ({ path: c.path, evidence: c.evidence })),
          rendered: formatCandidates(candidates),
        }])
      }
      const question = buildQuestion(request, candidates)
      if (typeof args?.question === 'string' && args.question.trim() !== '') question.question = args.question.trim()
      const answer = await questions.ask({
        questions: [{
          id: 'target',
          header: question.header,
          question: question.question,
          options: question.options,
          multiSelect: false,
        }],
        agent,
        signal: exec.signal,
      })
      const item = answer?.answers?.find((a) => a.id === 'target')
      const selected = item?.selected ?? []
      const custom = item?.custom
      const chosen = custom && custom.trim() !== '' ? custom.trim() : (selected[0] ?? '')
      const picked = candidates.find((c, index) => chosen.startsWith(`${String.fromCharCode(65 + index)}.`) || chosen.includes(c.path))
      return textResult([{
        ok: true,
        answered: chosen !== '',
        selected: chosen,
        path: picked?.path ?? null,
        evidence: picked?.evidence ?? [],
        candidates: candidates.map((c) => ({ path: c.path, evidence: c.evidence })),
        message: chosen === ''
          ? '用户跳过了这道题：不要当成同意。改为按最保守的假设做，并在答复末尾写「我按 X 理解做的」。'
          : picked
            ? `用户指向 ${picked.path}（证据：${picked.evidence.join('；')}）。接下来只对这个目标动手。`
            : `用户回答了「${chosen}」，与候选不完全一致，按用户原话执行。`,
      }])
    },
  })

  /* ------------------------------------------------------------------ */
  /* 提示词：把契约写进 system prompt（每步都在）                          */
  /* ------------------------------------------------------------------ */

  try {
    ctx.get('systemPrompt')?.section?.({
      name: 'RECONCILE',
      order: 60,
      text: [
        '## 交账（dsh-reconcile）',
        '1) 用户用了指代词（那个页面 / 上次那份数据 / 老样子 / 同上）时，**先调 probe_intent action=probe** 拿到带证据的候选，再 **action=ask** 带候选问；禁止凭印象猜目标，也不要先问「你指哪个」。',
        '2) 写操作（改/加/删/重构/迁移）且目标或验收标准说不清时，先用 reconcile action=open 把 TASK.md 建起来（目标 + 关键约束 + 3~7 条可判定真假的验收项，每条带证据规格 command/file/manual）。空清单不算开始。',
        '3) **收工前必须调 reconcile action=check**。判定只有「通过 / 未通过 / 未验证」三种，以插件跑出来的为准；你自己写的「已完成」不算数，也不要去改 TASK.evidence.json（会被覆盖）。',
        '4) 答复末尾必须独立写一行 `未达标：N 项`，N 取 action=check 的结果；N>0 时把未通过/未验证项逐条列出。',
        '5) 证据要可追溯：文件写 `路径:行号`，命令写命令本身 + 退出码。不要写「已验证」。',
      ].join('\n'),
      interpolate: false,
    })
  } catch (error) {
    ctx.logger?.warn?.(`dsh-reconcile: system prompt section 注册失败：${error?.message ?? error}`)
  }

  /* ------------------------------------------------------------------ */
  /* 机制二：拦在第一步之前打分，并把分值构成写进会话日志                   */
  /* ------------------------------------------------------------------ */

  const lastUserTextOf = (messages) => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i]
      if (message?.role !== 'user') continue
      const text = (message.content ?? [])
        .filter((block) => block?.type === 'text')
        .map((block) => block.text)
        .join('\n')
        .trim()
      if (text !== '') return text
    }
    return ''
  }

  /** 往会话日志里记一笔（agent.inject 会落成 agent/inbox/spliced）。失败不影响主流程。 */
  const injectNote = (agent, text) => {
    if (config.logScores === false) return
    if (typeof agent?.inject !== 'function') return
    try {
      agent.inject({
        id: randomUUID(),
        role: 'user',
        content: [{ type: 'text', text: `[交账] ${text}` }],
        source: { kind: 'user' },
      })
    } catch {
      // 注入失败不影响主流程；同样的话会出现在 reconcile action=status 里
    }
  }

  const slugOf = (text) => {
    const stamp = new Date().toISOString().slice(0, 10)
    const digest = createHash('sha1').update(String(text), 'utf8').digest('hex').slice(0, 6)
    return `auto-${stamp}-${digest}`
  }

  ctx.on('agent/pre-step', async (payload, next) => {
    const { agent, messages, turn, step } = payload ?? {}
    try {
      if (agent && step === 0) {
        const text = lastUserTextOf(messages ?? [])
        const entry = stateOf(agent.session?.id)
        if (text !== '') {
          // ① 返工记录：上一轮对账有未达标，这一轮又提同一件事 → reworkCount++
          if (entry.lastVerdictUnmet > 0 && entry.lastUserText && entry.lastUserText !== text
            && textSimilarity(text, entry.lastUserText) >= 0.34) {
            entry.reworkCount = (entry.reworkCount ?? 0) + 1
          }

          const recent = Array.isArray(entry.recentTexts) ? entry.recentTexts : []
          const score = scoreRequest(text, {
            recentTexts: recent,
            reworkCount: entry.reworkCount ?? 0,
            escalations: {
              zeroTargetWrite: config.zeroTargetEscalation !== false,
              deicticReference: config.deicticEscalation !== false,
            },
            hintThreshold: config.hintThreshold,
            panelThreshold: config.panelThreshold,
          })
          entry.lastUserText = text
          entry.score = { ...score, text, turn, at: new Date().toISOString(), line: formatScore(score) }
          entry.recentTexts = [...recent.slice(-3), text]
          injectNote(agent, entry.score.line)

          // ② 清单未建：写操作 + 含糊度高 + 没有真实验收项 → 插件自己落一份占位骨架。
          //    这样模型「先干完再补清单」这条路少了一半：骨架已经在磁盘上，收尾行会写「清单未建」。
          try {
            const io = ioFor(agent)
            const existing = await readTask(io)
            const shouldCreate = needsSkeleton(existing?.parsed ?? { items: [] }, {
              write: score.write,
              ambiguity: score.raw,
              threshold: config.panelThreshold,
            })
            if (shouldCreate) {
              const written = await writeSkeleton(io, {
                slug: slugOf(text),
                created: new Date().toISOString(),
                ambiguity: score.raw,
              })
              entry.autoSkeleton = {
                created: true,
                at: new Date().toISOString(),
                path: rel(io.cwd, written.path),
                slug: slugOf(text),
              }
              injectNote(agent, `清单未建：已自动生成 ${TASK_FILE} 占位骨架（含糊度 ${score.raw}）。至少补 1 条真实验收项才算开始。`)
            }
          } catch (error) {
            ctx.logger?.warn?.(`dsh-reconcile: 自动生成骨架失败：${error?.message ?? error}`)
          }
        }
      }
    } catch (error) {
      ctx.logger?.warn?.(`dsh-reconcile: 打分失败（不影响主流程）：${error?.message ?? error}`)
    }
    return next()
  })

  /* ------------------------------------------------------------------ */
  /* 机制二（可选，默认关）：高含糊度的写操作先问再动手                     */
  /* ------------------------------------------------------------------ */

  if (config.gateWrites) {
    try {
      ctx.get('tools')?.guard?.((exec) => {
        const agent = exec?.agent
        if (!agent) return undefined
        const entry = stateOf(agent.session?.id)
        const score = entry.score
        if (!score || score.band !== 'panel') return undefined
        if (entry.gateReleased) return undefined
        const toolName = String(exec.name ?? '')
        if (!WRITE_TOOLS.has(toolName)) return undefined
        return {
          reason: `交账：这条请求含糊度 ${score.raw}（${score.hits.map((h) => `${h.delta > 0 ? '+' : ''}${h.delta} ${h.label}`).join('、')}），先确认意图再动手。用 probe_intent 带候选问，或让用户直接给出目标。`,
        }
      })
    } catch (error) {
      ctx.logger?.warn?.(`dsh-reconcile: gate 注册失败：${error?.message ?? error}`)
    }
  }

  /* ------------------------------------------------------------------ */
  /* 收尾：turn 结束时自动跑一次对账，保证状态新鲜                         */
  /* ------------------------------------------------------------------ */

  if (config.autoCheck !== false) {
    ctx.on('agent/turn-stopping', async (payload) => {
      const agent = payload?.agent
      if (!agent) return
      try {
        const io = ioFor(agent)
        const read = await readTask(io)
        if (!read) return
        await runCheck(agent)
      } catch (error) {
        ctx.logger?.warn?.(`dsh-reconcile: 收尾对账失败：${error?.message ?? error}`)
      }
    })
  }

  /* ------------------------------------------------------------------ */
  /* Host 路由（loopback only）                                          */
  /* ------------------------------------------------------------------ */

  const deny = (reason) => new Response(
    JSON.stringify({ error: 'forbidden', reason }),
    { status: 403, headers: jsonHeaders() },
  )

  const admit = (request) => {
    const verdict = admitLocalRequest({
      headers: Object.fromEntries([...request.headers.entries()]),
    })
    return verdict.ok ? null : deny(verdict.reason ?? 'loopback-only')
  }

  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: jsonHeaders() })

  const agentFromRequest = (ctx2, sessionId) => {
    const agents = ctx.get('agents')
    const agent = agents?.get?.(sessionId)
    if (agent) return agent
    // 会话不在内存里时（页面刷新后尚未 attach）退化成「用最后已知 cwd 做只读状态」
    return null
  }

  const readJson = async (request) => {
    try {
      const text = await request.text()
      return text === '' ? {} : JSON.parse(text)
    } catch {
      return {}
    }
  }

  const routes = [
    ['/api/dsh-reconcile/state', ['GET'], async (request) => {
      const sessionId = new URL(request.url).searchParams.get('sessionId') ?? ''
      const agent = agentFromRequest(ctx, sessionId)
      if (!agent) return json({ ok: false, error: 'session-not-live' }, 404)
      return json({ ok: true, state: await uiState(agent) })
    }],
    ['/api/dsh-reconcile/score', ['POST'], async (request) => {
      const body = await readJson(request)
      const text = String(body.text ?? '')
      const agent = agentFromRequest(ctx, String(body.sessionId ?? ''))
      const entry = agent ? stateOf(agent.session.id) : null
      const score = scoreRequest(text, {
        recentTexts: entry?.recentTexts ?? [],
        escalations: {
          zeroTargetWrite: config.zeroTargetEscalation !== false,
          deicticReference: config.deicticEscalation !== false,
        },
        hintThreshold: config.hintThreshold,
        panelThreshold: config.panelThreshold,
      })
      return json({ ok: true, score: { ...score, line: formatScore(score) } })
    }],
    ['/api/dsh-reconcile/probe', ['POST'], async (request) => {
      const body = await readJson(request)
      const agent = agentFromRequest(ctx, String(body.sessionId ?? ''))
      if (!agent) return json({ ok: false, error: 'session-not-live' }, 404)
      const requestText = String(body.request ?? body.text ?? '')
      const io = ioFor(agent)
      const facts = await collectFacts({ ...io, sessionPaths: () => sessionPathCounts(agent) })
      const candidates = rankCandidates(requestText, facts)
      const entry = stateOf(agent.session.id)
      entry.probe = { request: requestText, candidates, at: new Date().toISOString(), facts: summarizeFacts(facts) }
      return json({
        ok: true,
        request: requestText,
        candidates: candidates.map((c) => ({ path: c.path, score: c.score, evidence: c.evidence })),
        question: buildQuestion(requestText, candidates),
        facts: summarizeFacts(facts),
      })
    }],
    ['/api/dsh-reconcile/check', ['POST'], async (request) => {
      const body = await readJson(request)
      const agent = agentFromRequest(ctx, String(body.sessionId ?? ''))
      if (!agent) return json({ ok: false, error: 'session-not-live', message: 'session-not-live' }, 404)
      const result = await runCheck(agent)
      return json({
        ok: Boolean(result?.ok),
        result: result?.ok
          ? { report: result.report, headline: result.headline, summary: result.summary, checkedAt: result.checkedAt }
          : { code: result?.code, message: result?.message, headline: result?.headline },
      })
    }],
    ['/api/dsh-reconcile/manual', ['POST'], async (request) => {
      const body = await readJson(request)
      const agent = agentFromRequest(ctx, String(body.sessionId ?? ''))
      if (!agent) return json({ ok: false, error: 'session-not-live' }, 404)
      const io = ioFor(agent)
      const result = await setManual(io, String(body.itemId ?? ''), String(body.verdict ?? ''), body.note)
      if (!result.ok) return json({ ok: false, message: result.message }, 400)
      // 记忆里留一份：下一次对账的 manual 判定只认这里，不认文件。
      const entry = stateOf(agent.session.id)
      entry.manual = { ...(entry.manual ?? {}), [result.itemId]: result.decision }
      await runCheck(agent)
      return json({ ok: true, itemId: result.itemId, verdict: result.verdict })
    }],
    ['/api/dsh-reconcile/open', ['POST'], async (request) => {
      const body = await readJson(request)
      const agent = agentFromRequest(ctx, String(body.sessionId ?? ''))
      if (!agent) return json({ ok: false, error: 'session-not-live' }, 404)
      const io = ioFor(agent)
      const written = await writeSkeleton(io, {
        slug: String(body.task ?? 'task'),
        created: new Date().toISOString(),
        ambiguity: Number(body.ambiguity ?? stateOf(agent.session.id).score?.raw ?? 0),
        goal: String(body.goal ?? ''),
        constraints: Array.isArray(body.constraints) ? body.constraints.map(String) : [],
        items: Array.isArray(body.items) ? body.items : [],
      })
      const parsed = parseTask(written.markdown)
      return json({ ok: true, path: rel(io.cwd, written.path), items: parsed.items.length, warnings: parsed.warnings })
    }],
    ['/api/dsh-reconcile/rewrite', ['POST'], async (request) => {
      const body = await readJson(request)
      const text = String(body.text ?? '').trim()
      if (text === '') return json({ ok: false, message: '草稿是空的' }, 400)
      const llm = ctx.get('llm')
      const selection = ctx.get('agentDefaultModel')?.currentSelection?.()
      if (!llm?.stream || !selection?.provider || !selection?.model) {
        return json({ ok: false, message: '当前会话没有可用的默认模型，改写不可用' }, 503)
      }
      // sessionId 不是可选的：官方 provider 用它做路由与请求扩展身份（见 dsh-experimental-auto-review）。
      const agent = agentFromRequest(ctx, String(body.sessionId ?? ''))
      const sessionId = agent?.session?.id
      let out = ''
      let finish = null
      try {
        const options = {
          provider: selection.provider,
          model: selection.model,
          system: '把用户的一句话补成一句可直接执行的中文请求：补上目标（哪个文件/页面/数据）、要改成什么、可判定标准。只输出改写后的那一句话，不要解释，不要加引号。',
          messages: [{ role: 'user', content: [{ type: 'text', text }] }],
          temperature: 0,
          // 不传 reasoningEffort、也不传 maxTokens：把档位交给模型默认值，
          // 避免「Max 档思考把预算吃光、正文没出来」——实测踩过一次。
          ...(sessionId ? { sessionId } : {}),
          purpose: 'dsh-reconcile-rewrite',
        }
        for await (const chunk of llm.stream(options)) {
          if (chunk?.type === 'text-delta') out += chunk.text
          else if (chunk?.type === 'finish') { finish = chunk.reason; break }
        }
      } catch (error) {
        return json({ ok: false, message: `改写失败：${error?.message ?? error}` }, 502)
      }
      out = out.trim().replace(/^[「『"']|[」』"']$/gu, '').trim().slice(0, 400)
      if (out === '') {
        const kind = finish?.kind
        const why = kind === 'error'
          ? `模型报错：${finish?.failure?.message ?? '未知'}`
          : kind === 'max-tokens'
            ? '被 token 上限截断，正文没出来'
            : kind === 'aborted'
              ? '请求被取消'
              : '模型只回了思考、没有正文'
        return json({ ok: false, message: `改写没有结果（${why}）` }, 502)
      }
      return json({ ok: true, text: out })
    }],
  ]

  const connection = ctx.get('connection')
  if (config.routesEnabled !== false && connection?.fetch?.register) {
    for (const [routePath, methods, handler] of routes) {
      connection.fetch.register({
        path: routePath,
        methods,
        requestBody: 'buffered',
        fetch: async (request) => {
          const blocked = admit(request)
          if (blocked) return blocked
          try {
            return await handler(request)
          } catch (error) {
            return json({ ok: false, error: String(error?.message ?? error) }, 500)
          }
        },
      })
    }
  } else {
    ctx.logger?.warn?.('dsh-reconcile: 没有 connection.fetch 服务，面板按钮会退化成只读（工具与收尾对账不受影响）')
  }

  return () => {
    state.clear()
  }
}

function summarizeFacts(facts) {
  const p = facts?.probes ?? {}
  return {
    git: p.git ?? null,
    mtime: p.mtime ?? null,
    routes: p.routes ?? null,
    sessionPaths: (facts?.sessionPaths ?? []).length,
    gitRecent: (facts?.gitRecent ?? []).length,
    recentByMtime: (facts?.recentByMtime ?? []).length,
  }
}
