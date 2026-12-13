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
import { readFile, writeFile, stat, readdir, appendFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { readFileSync } from 'node:fs'
import { randomUUID, createHash } from 'node:crypto'

import { scoreRequest, formatScore, textSimilarity } from './src/ambiguity.js'
import {
  TASK_FILE, EVIDENCE_FILE, VERDICTS, parseTask, skeleton, needsSkeleton, hasRealItems, openConflict, itemDigest, claimPlan,
  isPlanConfirmed, confirmPlan,
} from './src/taskfile.js'
import {
  reconcile, readTask, readEvidence, writeSkeleton, setManual, currentVerdict, diffPlan, applyPlanDrift, evidenceLooksForeign,
  classifyTaskOwner, rewriteCheckboxes, evidenceWriterKind, WRITER,
} from './src/reconcile.js'
import { headlineForCounts } from './src/evidence.js'
import { describeAge } from './src/freshness.js'
import {
  collectFacts, rankCandidates, buildQuestion, formatCandidates,
  detectTaskKind, buildIntakeQuestions, composePrompt,
} from './src/probe.js'
import { admitLocalRequest, jsonHeaders } from './src/http-guard.js'
import { checkPlanQuality, applyQualityGates } from './src/quality.js'
import { createIo } from './host/io.js'

export const name = 'dsh-reconcile'
export const inject = ['tools']

const DEFAULT_CONFIG = {
  hintThreshold: 40,
  panelThreshold: 70,
  zeroTargetEscalation: true,
  deicticEscalation: true,
  logScores: true,
  // 降噪：threshold = 只有过提示线才把分值写进会话日志；always = 每轮都写
  scoreLogMode: 'threshold',
  gateWrites: false,
  commandTimeoutMs: 120000,
  maxScanFiles: 4000,
  probeEnabled: true,
  autoCheck: true,
  // 自动对账要不要执行清单里的 command 证据。
  // 默认 false：自动对账是「收尾顺手核一下」，不该在无人值守时执行模型写进清单的命令；
  // 真要跑，由模型显式调 reconcile check（那是它主动要求的），或显式配成 true。
  autoCheckCommands: false,
  routesEnabled: true,
}

// 只拦真正会写文件/工作区的工具；present 只是把已有文件挂到答复里，不该被 gate 挡住。
const WRITE_TOOLS = new Set([
  'write', 'edit', 'apply_patch', 'str_replace_editor', 'notebook_edit',
])

export function apply(ctx, rawConfig = {}) {
  const config = { ...DEFAULT_CONFIG, ...(rawConfig && typeof rawConfig === 'object' ? rawConfig : {}) }

  /** 插件版本（读 package.json，避免和发布版本漂移）；读不到就 unknown。 */
  const PLUGIN_VERSION = (() => {
    try {
      return JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version ?? 'unknown'
    } catch {
      return 'unknown'
    }
  })()

  /** 统一日志：字段序列化失败、logger 抛错都不影响主流程。 */
  const log = (level, message, fields) => {
    let line = message
    if (fields !== undefined) {
      try { line = `${message} ${JSON.stringify(fields)}` } catch { line = `${message} [fields 无法序列化]` }
    }
    const logger = ctx.logger
    const sink = logger?.[level] ?? logger?.info ?? logger?.warn
    if (typeof sink !== 'function') return
    try { sink.call(logger, `dsh-reconcile: ${line}`) } catch { /* 日志失败绝不影响主流程 */ }
  }
  /** sessionId -> { cwd, score, probe, verdict, headline, checkedAt, evidenceDigest, tampered } */
  const state = new Map()
  /** 内存镜像上限：宿主长跑时 session 会一直增，超出就丢最老的（重算即可，不丢真数据）。 */
  const MAX_TRACKED_SESSIONS = 200
  const stateOf = (sessionId) => {
    const key = String(sessionId ?? '')
    let entry = state.get(key)
    if (!entry) {
      if (state.size >= MAX_TRACKED_SESSIONS) {
        const oldest = state.keys().next().value
        if (oldest !== undefined) state.delete(oldest)
      }
      entry = { sessionId: key }
      state.set(key, entry)
    } else {
      // LRU：访问即刷新顺序，避免长跑里把正在用的会话挤出去（原来是无序 FIFO）
      state.delete(key)
      state.set(key, entry)
    }
    return entry
  }
  /**
   * DSH 0.3 把 Agent 的公开契约收窄成 `{ id }`（0.2.x 里 `agent.session.id` 是公开入口）。
   * 运行时仍保留 `agent.session`，但只按公开契约写更稳：优先 session.id，回退 agent.id。
   */
  const sessionIdOf = (agent) => agent?.session?.id ?? agent?.id ?? null

  /* ------------------------------------------------------------------ */
  /* 基础设施                                                            */
  /* ------------------------------------------------------------------ */

  const {
    cwdOf, policyOf, rel, readText, writeText, listDir, statOf, makeExec, ioFor, sessionPathCounts,
  } = createIo(ctx, config, { getManual: (id) => stateOf(id).manual ?? {} })
  /* ------------------------------------------------------------------ */
  /* 判定 / 对账                                                         */
  /* ------------------------------------------------------------------ */

  const runCheck = async (agent, { skipCommands = false, adopt = false } = {}) => {
    const io = ioFor(agent)
    const checkedEntry = stateOf(sessionIdOf(agent))
    checkedEntry.touched = true
    // 刚对过账 → 本轮的「写过东西」标记可以清了
    checkedEntry.dirty = false
    // 会话可以换工作区：清单级状态（漂移基准/旧判定/人工确认）不能跟着会话走，否则会串到别的目录的清单上
    if (checkedEntry.cwd && checkedEntry.cwd !== io.cwd) {
      checkedEntry.originalPlan = null
      checkedEntry.verdict = null
      checkedEntry.manual = {}
      checkedEntry.tampered = false
      log('info', 'workspace changed, plan state reset', { from: checkedEntry.cwd, to: io.cwd })
    }
    checkedEntry.cwd = io.cwd
    let ownerSession = null
    let ownerRaw = null
    try {
      const read = await readTask(io)
      ownerSession = read?.parsed?.frontmatter?.session ?? null
      ownerRaw = read?.raw ?? null
    } catch { /* 读不到就按无属主处理 */ }
    const callerSession = sessionIdOf(agent) ? String(sessionIdOf(agent)) : null
    const ownership = classifyTaskOwner(ownerSession, callerSession)
    // 工作区级的 TASK.md 可能属于**另一个会话的任务**。对别人的清单执行证据、重写勾选/证据文件
    // 都是破坏性的，所以这里必须先校验属主：不是自己的清单就拒绝，只允许只读 status。
    if (ownership === 'foreign') {
      log('warn', 'check refused: foreign task', { owner: String(ownerSession) })
      return {
        ok: false,
        code: 'FOREIGN_TASK',
        headline: null,
        summary: null,
        warnings: [],
        message: `这份清单属于另一个会话（session: ${ownerSession}），不能在这里对它执行证据或改写。`
          + ' 只读查看用 action=status；接管只能由用户在会话面板点「接管清单」——工具里没有这个通道。',
      }
    }
    if (ownership === 'unclaimed') {
      // 没有 session 行 = 来路不明的清单（更早的任务 / 另一个会话留下的）。
      // 默认**不认领、不执行**：自动对账尤其不能替用户把别人的清单收编。
      if (!adopt) {
        log('info', 'check refused: unclaimed task')
        return {
          ok: false,
          code: 'UNCLAIMED_TASK',
          headline: null,
          summary: null,
          warnings: [],
          message: '这份 TASK.md 没有属主（可能是别的会话/更早任务留下的），本会话不自动认领、也不会替它跑证据。'
            + ' 只读用 action=status；接管只能由用户在面板点「接管清单」——工具里没有接管通道。',
        }
      }
      // 用户显式接管：只补一行 session，不改内容
      if (callerSession && ownerRaw) {
        const claimed = claimPlan(ownerRaw, callerSession)
        if (claimed.changed) {
          await io.writeText(io.join(io.cwd, TASK_FILE), claimed.markdown)
          log('info', 'plan ownership adopted', { sessionId: callerSession })
        }
      } else if (callerSession && !ownerRaw) {
        // 没有清单可接管（readTask 失败）：按未认领处理，直接返回
        return { ok: false, code: 'UNCLAIMED_TASK', headline: null, summary: null, warnings: [], message: '读不到 TASK.md，无法接管。' }
      }
      checkedEntry.mine = true
    } else {
      checkedEntry.mine = true
    }
    if (skipCommands) io.skipCommands = true
    const result = await reconcile(io)
    const entry = stateOf(sessionIdOf(agent))
    entry.cwd = io.cwd
    entry.lastCheckAt = Date.now()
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
      // 记住「本会话第一次对账时」的条目指纹（句子 + 证据规格）。
      // 用 itemDigest 而不是只看句子：否则把验收命令改成永远成功这种作弊会被漏掉。
      const checkedPlan = await readTask(io).catch(() => null)
      const fingerprints = (checkedPlan?.parsed?.items ?? []).map((item) => ({
        id: item.id, text: item.text, digest: itemDigest(item),
      }))
      if (!entry.originalPlan) {
        entry.originalPlan = fingerprints.length > 0
          ? fingerprints
          : result.results.map((r) => ({ id: r.id, text: r.text }))
      }
      // 三道闸门（漂移 / 质量 / 待确认）也要套到工具输出上，
      // 否则工具说 4/4、面板说 1 项，模型会照着错的报。
      const gated = applyGates(entry, entry.verdict.results, checkedPlan?.parsed ?? null, entry.manual ?? {})
      entry.verdict = {
        ...entry.verdict,
        results: gated.results,
        headline: gated.headline,
        summary: gated.summary,
      }
      if (gated.changed) {
        log('warn', 'check result downgraded by gates', {
          drift: gated.drift.edited.length + '+' + gated.drift.removed.length,
          quality: gated.quality.blocking.length,
          confirmed: gated.confirmed,
        })
        // 勾选是 reconcile() 在闸门之前按原始判定写的；闸门把条目降级后必须回写，
        // 否则 TASK.md 里还是 [x]，和收尾行/面板对不上。
        try {
          await rewriteCheckboxes(io, gated.results)
        } catch { /* 回写失败不影响对账结果 */ }
      }
      result.headline = gated.headline
      result.summary = gated.summary
      result.results = gated.results
      const gateLines = []
      if (gated.drift.count > 0) {
        gateLines.push('⚠ 清单被改过：' + [...gated.drift.edited, ...gated.drift.removed].join('、') + ' —— 改过/删过的条目不自动算通过，需要用户在面板上确认')
      }
      if (!gated.quality.ok) {
        gateLines.push('⚠ 清单质量不合格：' + gated.quality.blocking.map((issue) => issue.message).slice(0, 4).join('；'))
      }
      if (!gated.confirmed) {
        gateLines.push('⚠ 清单待用户确认：新清单要用户在面板点「确认清单」之后才开始计分')
      }
      if (gateLines.length > 0) {
        result.report = {
          ...(result.report ?? {}),
          headline: gated.headline,
          lines: [
            '对账：' + gated.summary.pass + '/' + gated.summary.total + ' 通过，未通过 ' + gated.summary.fail + ' 项，未验证 ' + gated.summary.unverified + ' 项',
            ...(result.report?.lines ?? []).slice(1),
            ...gateLines,
          ],
        }
      }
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
    const entry = stateOf(sessionIdOf(agent))
    let task = null
    let evidence = null
    try {
      const read = await readTask(io)
      if (read) task = read.parsed
    } catch { /* 读不到就当没有清单 */ }
    try {
      evidence = (await readEvidence(io)).data
    } catch { /* 同上 */ }
    // evidence.json 只该由插件写。注意区分三种「对不上」：
    //   legacy = 旧版本写的（升级，不是篡改）→ 提示重新对账，不报警
    //   foreign = 不是本插件写的 / writer 缺失 → 判定不可信，状态里一律按未验证展示
    const writerKind = evidenceWriterKind(evidence)
    entry.tampered = writerKind === 'foreign'
    entry.evidenceLegacy = writerKind === 'legacy'
    let verdicts = null
    let headline = null
    if (task) {
      // 内存里的判定只有在「清单自那次对账后没变过」时才配当当前结果；否则旧判定作废并要求重新对账。
      const picked = currentVerdict(task, evidence, entry.verdict)
      verdicts = { ...picked.verdicts, stale: picked.stale, checkedAt: picked.checkedAt ?? picked.verdicts.checkedAt ?? null }
      headline = picked.headline
    }
    // 三道闸门（漂移 / 质量 / 待确认）统一套在判定上，面板与工具输出看到的是同一份结果。
    let planDrift = null
    let planQuality = null
    let planConfirmed = true
    if (task && verdicts) {
      const gated = applyGates(entry, verdicts.results ?? [], task, entry.manual ?? {})
      planDrift = gated.drift
      planQuality = gated.quality
      planConfirmed = gated.confirmed
      headline = gated.headline
      verdicts = {
        ...verdicts,
        results: gated.results,
        headline,
        summary: { ...(verdicts.summary ?? {}), ...gated.summary },
      }
      if (gated.changed) {
        log('warn', 'gates downgraded', {
          drift: gated.drift.edited.length + '+' + gated.drift.removed.length,
          quality: gated.quality.blocking.length,
          confirmed: gated.confirmed,
        })
      }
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
      sessionId: sessionIdOf(agent),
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
      score: entry.score ?? null,
      probe: entry.probe ?? null,
      // 本会话是否真的用过交账（工具调用/对账）。用于 UI 决定要不要渲染收尾行，
      // 避免「同一个工作区里另一个任务留下的 TASK.md」被塞到无关会话。
      touched: Boolean(entry.touched),
      // 更严格的一条：这份清单是不是**本会话**产出/对账过的。
      // TASK.md 是工作区级的，两个会话共用同一份，只看 touched 会串台。
      mine: Boolean(entry.mine),
      taskSession: task?.frontmatter?.session ? String(task.frontmatter.session) : null,
      tampered: Boolean(entry.tampered),
      // 旧版本写出的 evidence：可信但建议重跑，不当成篡改报警
      evidenceLegacy: Boolean(entry.evidenceLegacy),
      checkedAt: verdicts?.checkedAt ?? null,
      // 绿账最怕「绿但过期」：面板必须给出相对时间 + 过期标记（不重跑命令）
      freshness: describeAge(verdicts?.checkedAt ?? null),
      // 清单漂移：首次对账时 vs 现在。非零表示验收条目被改过/删过（改过的条目已被强制降级）
      planDrift,
      quality: planQuality,
      planConfirmed,
      // 清单没有 session 属主 = 来路不明（更早的任务/别的会话留下的），面板给「接管清单」按钮
      unclaimed: Boolean(task && !(task.frontmatter?.session)),
      // 清单属于**另一个会话**：面板给「归档旧清单并新建」，避免第二个会话无路可走只能绕过
      foreignTask: Boolean(
        task && task.frontmatter?.session && sessionIdOf(agent)
        && String(task.frontmatter.session) !== String(sessionIdOf(agent)),
      ),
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
      + '返回「对账：x/y 通过，未通过 F 项，未验证 U 项」；模型的自述不能替代它。action=open 生成/覆盖 TASK.md 清单骨架；'
      + 'action=status 读当前清单与上次判定（只读，可用于任何清单）。'
      + '「证据: manual」的项只能由**用户**在会话面板上点「我确认通过」，模型没有给它点通过的通道。'
      + 'check 只对**本会话自己的清单**生效：属于别的会话会返回 FOREIGN_TASK，没有 session 属主会返回 UNCLAIMED_TASK'
      + '（这两种情况都只读 status；接管只能由用户在会话面板点「接管清单」，工具没有覆盖/接管别人清单的通道）。'
      + '只有当工作区存在 TASK.md 且这份清单属于本会话时，收工前才必须调用 action=check（纯问答/咨询不需要）。',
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
        force: { type: 'boolean', description: 'open 时：工作区已有**同一会话**的另一个任务清单时，传 true 才允许覆盖内容（别人会话的清单永远不能覆盖）' },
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
      stateOf(sessionIdOf(agent)).touched = true
      const startedAt = Date.now()
      log('info', 'reconcile start', { action })
      try {
      if (action === 'status') {
        const current = await uiState(agent)
        return textResult([current])
      }
      if (action === 'open') {
        const io = ioFor(agent)
        const wantedSlug = String(args?.task ?? 'task').replace(/[^\w.-]+/gu, '-').slice(0, 60) || 'task'
        const wantedSession = sessionIdOf(agent) ? String(sessionIdOf(agent)) : null
        // 覆盖保护：别把另一个对话/另一个任务的清单静默毁掉
        const existingRead = await readTask(io).catch(() => null)
        const conflict = openConflict(
          existingRead
            ? {
              slug: existingRead.parsed?.frontmatter?.task ?? null,
              session: existingRead.parsed?.frontmatter?.session ?? null,
              realItems: hasRealItems(existingRead.parsed),
            }
            : null,
          { slug: wantedSlug, session: wantedSession, force: args?.force === true },
        )
        if (conflict) {
          log('warn', 'open refused', { ...conflict })
          return textResult([{
            ok: false,
            code: 'TASK_EXISTS',
            foreign: Boolean(conflict.foreign),
            existingSlug: conflict.existingSlug,
            existingSession: conflict.existingSession,
            message: conflict.foreign
              ? `${conflict.reason} 让用户在会话面板点「归档旧清单并新建」（旧清单会保留成 TASK.<slug>.<时间>.md），或换一个工作区。`
                + ' 不要在工作区里另建验收脚本绕过——那等于自证不交账。'
              : `${conflict.reason} 确认要覆盖就再调一次 action=open 并带 force:true。`,
          }])
        }
        stateOf(sessionIdOf(agent)).mine = true
        // 新清单 = 新账本：上一份清单的人工确认、漂移基准、旧判定都不该跟过来
        // （以前不清：同会话开第二份清单时，A1/A2 编号会复用上一份的「我确认通过」）
        const entryForOpen = stateOf(sessionIdOf(agent))
        entryForOpen.manual = {}
        entryForOpen.originalPlan = null
        entryForOpen.verdict = null
        entryForOpen.tampered = false
        entryForOpen.dirty = false
        const items = Array.isArray(args?.items) ? args.items : []
        const normalized = items
          .filter((it) => it && typeof it.text === 'string' && typeof it.evidence === 'string')
          .slice(0, 30)
          .map((it, index) => ({ id: String(it.id ?? `A${index + 1}`), text: it.text, evidence: it.evidence }))
        const written = await writeSkeleton(io, {
          slug: String(args?.task ?? 'task').replace(/[^\w.-]+/gu, '-').slice(0, 60) || 'task',
          created: new Date().toISOString(),
          ambiguity: Number(args?.ambiguity ?? 0),
          session: sessionIdOf(agent) ? String(sessionIdOf(agent)) : null,
          goal: typeof args?.goal === 'string' ? args.goal : '',
          constraints: Array.isArray(args?.constraints) ? args.constraints.map(String) : [],
          items: normalized,
        })
        const parsed = parseTask(written.markdown)
        const quality = checkPlanQuality(parsed)
        return textResult([{
          ok: true,
          path: rel(io.cwd, written.path),
          items: parsed.items.length,
          warnings: parsed.warnings,
          quality,
          // 新清单默认未确认：出题权归用户，他点一次「确认清单」才开始计分
          planConfirmed: isPlanConfirmed(parsed),
          message: `已写 ${TASK_FILE}：${parsed.items.length} 条验收项。`
            + (quality.ok ? '' : ` 质量检查未通过（${quality.blocking.length} 条：${quality.blocking.map((i) => i.message).slice(0, 3).join('；')}），先改好再对账。`)
            + ` 这份清单待用户在面板上点「确认清单」后才开始计分（模型不能自己确认）。`
            + ` 建议：${TASK_FILE} 进 git，${EVIDENCE_FILE} 加进 .gitignore（机器产物，每次对账都会变）。`,
        }])
      }
      if (action === 'manual') {
        // 历史遗留分支（参数枚举里已没有 manual）：保留一句明确拒绝，避免模型误用旧写法。
        return textResult([{
          ok: false,
          message: '没有 manual 动作；人工通过只能由用户在会话面板上点「我确认通过」。',
        }])
      }
      // check
      const result = await runCheck(agent)
      log('info', 'reconcile done', {
        action, ms: Date.now() - startedAt,
        ok: Boolean(result?.ok),
        unmet: result?.summary?.unmet ?? null,
        total: result?.summary?.total ?? null,
      })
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
      } catch (error) {
        log('error', 'reconcile failed', { action, ms: Date.now() - startedAt, error: String(error?.message ?? error) })
        throw error
      }
    },
  })

  ctx.tools.register({
    name: 'probe_intent',
    description:
      '交账：先核事实、再问意图。用户用指代词（那个页面/上次那份数据/老样子）时，先调 action=probe：'
      + '它会查 git 最近改动、按 mtime 排序的文件、本会话引用过的路径、页面目录与路由表，返回 2~3 个**带证据**的候选。'
      + '然后调 action=ask，把候选作为可点选项问用户（最后一项固定「我不知道，你替我定」）。'
      + '没有证据的候选不会出现；查不到会退化成开放问题。禁止自己编候选。'
      + 'action=ask 还会按任务类型补问「效果」维度（动画问风格/节奏、页面问视觉方向/适配目标、文档问受众/篇幅、代码问改动范围/验收方式），'
      + '总共最多 3 个问题；问完返回 completedPrompt —— 那是把原话和答案拼好的**可直接执行**的提示词，后续按它执行。',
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
      const entry = stateOf(sessionIdOf(agent))
      entry.touched = true
      const request = typeof args?.request === 'string' && args.request.trim() !== ''
        ? args.request
        : (entry.lastUserText ?? '')
      const io = ioFor(agent)
      let facts
      try {
        facts = await collectFacts({ ...io, sessionPaths: () => sessionPathCounts(agent) })
      } catch (error) {
        log('warn', 'probe facts failed', { error: String(error?.message ?? error) })
        throw error
      }
      const candidates = rankCandidates(request, facts)
      log('info', 'probe', { request: request.slice(0, 60), candidates: candidates.length })
      entry.probe = { request, candidates, at: new Date().toISOString(), facts: summarizeFacts(facts) }
      const action = String(args?.action ?? 'probe')
      const intake = detectTaskKind(request)
      if (action === 'probe') {
        return textResult([{
          request,
          intake: { kind: intake.kind, label: intake.label, questions: buildIntakeQuestions(request) },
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
      // 目标 + 任务维度（效果/风格/时长…）一起问，最多 3 个问题；没有候选时只问维度。
      const intakeQuestions = buildIntakeQuestions(request)
      const asked = [
        ...(candidates.length > 0
          ? [{ id: 'target', header: question.header, question: question.question, options: question.options, multiSelect: false }]
          : []),
        ...intakeQuestions.map((q) => ({ id: q.id, header: q.header, question: q.question, options: q.options, multiSelect: false })),
      ].slice(0, 3)
      log('info', 'probe ask', { kind: intake.kind, questionCount: asked.length })
      // 反骚扰：同一组问题（同一任务类型 + 同一句话）15 分钟内不重复弹窗。
      // 插件最常见的死法就是「每轮都问一遍」——问过就直接复用上次答案。
      const askKey = `${intake.kind}|${asked.map((q) => q.id).join(',')}|${request.trim()}`
      const ASK_COOLDOWN_MS = 15 * 60 * 1000
      if (entry.lastAsk?.key === askKey && Number.isFinite(entry.lastAsk.at)
        && Date.now() - entry.lastAsk.at < ASK_COOLDOWN_MS && entry.lastAsk.result) {
        log('info', 'probe ask deduped', { kind: intake.kind, minutesAgo: Math.round((Date.now() - entry.lastAsk.at) / 60000) })
        return textResult([{ ...entry.lastAsk.result, deduped: true,
          message: '这组问题刚问过（答案见 answers / completedPrompt），直接按上次答案执行，不要重复问用户。' }])
      }
      let answer
      try {
        answer = await questions.ask({ questions: asked, agent, signal: exec.signal })
      } catch (error) {
        log('warn', 'probe ask cancelled', { error: String(error?.message ?? error) })
        return textResult([{
          ok: false,
          code: 'ASK_CANCELLED',
          message: '提问被取消或失败：不要当成用户同意。按最保守的假设做，并在答复里写「我按 X 理解做的」。',
          candidates: candidates.map((c) => ({ path: c.path, evidence: c.evidence })),
        }])
      }
      // 模型按要求先问了 → 释放写操作 gate（下一轮用户输入会重新评估）
      entry.gateReleased = true
      log('info', 'probe asked, gate released', { candidates: candidates.length })
      const item = answer?.answers?.find((a) => a.id === 'target')
      const selected = item?.selected ?? []
      const custom = item?.custom
      const chosen = custom && custom.trim() !== '' ? custom.trim() : (selected[0] ?? '')
      const picked = candidates.find((c, index) => chosen.startsWith(`${String.fromCharCode(65 + index)}.`) || chosen.includes(c.path))
      // 维度答案 → 拼成一段可执行的补全提示词（这就是「问完把提示词补一下」）
      const dimensionAnswers = (answer?.answers ?? [])
        .filter((a) => a?.id && a.id !== 'target')
        .map((a) => ({ id: a.id, answer: String(a.custom ?? (a.selected ?? [])[0] ?? '').trim() }))
        .filter((a) => a.answer !== '')
      const completedPrompt = composePrompt(request, dimensionAnswers, picked ? [picked] : [])
      log('info', 'probe ask done', { kind: intake.kind, dims: dimensionAnswers.length, picked: picked?.path ?? null })
      const askResult = {
        ok: true,
        answered: chosen !== '' || dimensionAnswers.length > 0,
        selected: chosen,
        path: picked?.path ?? null,
        evidence: picked?.evidence ?? [],
        answers: dimensionAnswers,
        completedPrompt,
        candidates: candidates.map((c) => ({ path: c.path, evidence: c.evidence })),
        message: (chosen === '' && dimensionAnswers.length === 0)
          ? '用户跳过了这些问题：不要当成同意。改为按最保守的假设做，并在答复末尾写「我按 X 理解做的」。'
          : picked
            ? `用户指向 ${picked.path}（证据：${picked.evidence.join('；')}）。接下来只对这个目标动手。`
            : `用户回答了「${chosen}」，与候选不完全一致，按用户原话执行。`,
      }
      // 记住这组问答：同一句话 + 同一组问题在冷却期内不再重复弹窗
      entry.lastAsk = { key: askKey, at: Date.now(), result: askResult }
      return textResult([askResult])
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
        '2) 写操作（改/加/删/重构/迁移）且目标或验收标准说不清时，先用 reconcile action=open 把 TASK.md 建起来（目标 + 关键约束 + 3~7 条可判定真假的验收项，每条带证据规格 command/file/manual）。空清单不算开始。**建完清单要告诉用户在面板上点「确认清单」**：新清单默认待确认，你确认不了（工具里没有这个动作），未确认时整份清单都记未验证。',
        '3) **只有当工作区存在 TASK.md、且这份清单属于本会话（前置区 `session:` 是本会话）时，收工前才调 reconcile action=check**。别人的清单（FOREIGN_TASK）只读 status、不要动手；没有属主的清单（UNCLAIMED_TASK）也不要自动接管——在答复里让用户去面板点「接管清单」。判定只有「通过 / 未通过 / 未验证」三种，以插件跑出来的为准；你自己写的「已完成」不算数，也不要去改 TASK.evidence.json（会被覆盖）。',
        '4) **不要自己写「未达标：N 项」这一行**。它由插件在答复之外的收尾行渲染（有清单的会话里你能看到），模型再写一遍只是重复。有未通过/未验证项时，直接在正文里说清是哪几项、为什么没过即可；也不要试图用别的话术冒充这个结论。',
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
        const entry = stateOf(sessionIdOf(agent))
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
          // 新的一轮用户输入意味着重新评估：上一轮的 gate 释放作废
          entry.gateReleased = false
          entry.score = { ...score, text, turn, at: new Date().toISOString(), line: formatScore(score) }
          log('info', 'scored', { raw: score.raw, band: score.band, chars: score.chars, write: score.write })
          entry.recentTexts = [...recent.slice(-3), text]
          // 降噪：只有过提示线时才把分值写进会话日志；同一分数不重复灌。
          // 另外：档位没变、分值也只差几分时不重复灌（否则连说三句「改一下」就三条日志）。
          const logMode = config.scoreLogMode ?? 'threshold'
          const worthLogging = logMode === 'always' || score.band !== 'none'
          const sameBand = entry.lastLoggedBand === score.band
          const nearSameRaw = Number.isFinite(entry.lastLoggedRaw) && Math.abs(entry.lastLoggedRaw - score.raw) <= 5
          if (worthLogging && entry.lastLoggedLine !== entry.score.line && !(sameBand && nearSameRaw)) {
            entry.lastLoggedLine = entry.score.line
            entry.lastLoggedBand = score.band
            entry.lastLoggedRaw = score.raw
            injectNote(agent, entry.score.line)
          }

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
              entry.mine = true
              // 新骨架 = 新账本：上一份清单的人工确认/漂移基准/旧判定都不带过来
              entry.manual = {}
              entry.originalPlan = null
              entry.verdict = null
              entry.tampered = false
              entry.dirty = false
              const written = await writeSkeleton(io, {
                slug: slugOf(text),
                created: new Date().toISOString(),
                ambiguity: score.raw,
                session: sessionIdOf(agent) ? String(sessionIdOf(agent)) : null,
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
        const entry = stateOf(sessionIdOf(agent))
        const score = entry.score
        if (!score || score.band !== 'panel') return undefined
        if (entry.gateReleased) return undefined
        const toolName = String(exec.name ?? '')
        if (!WRITE_TOOLS.has(toolName)) return undefined
        log('info', 'write gated', { tool: toolName, raw: score.raw })
        return {
          reason: `交账：这条请求含糊度 ${score.raw}（${score.hits.map((h) => `${h.delta > 0 ? '+' : ''}${h.delta} ${h.label}`).join('、')}），先确认意图再动手。用 probe_intent 带候选问，或让用户直接给出目标。`,
        }
      })
    } catch (error) {
      ctx.logger?.warn?.(`dsh-reconcile: gate 注册失败：${error?.message ?? error}`)
    }
  }

  /* ------------------------------------------------------------------ */
  /* 反骚扰：只在「这一轮真的写了东西」时才重跑对账                        */
  /* ------------------------------------------------------------------ */

  // 每轮都跑一遍就是插件最常见的死法：命令证据（pnpm test 之类）会被无限重复执行。
  // 用 tools/result 记住本会话这一轮有没有写工具落地；没写就不必重新对账。
  try {
    ctx.on('tools/result', (exec) => {
      try {
        const toolName = String(exec?.name ?? '')
        if (!WRITE_TOOLS.has(toolName)) return
        const sessionId = sessionIdOf(exec?.agent)
        if (!sessionId) return
        stateOf(sessionId).dirty = true
      } catch { /* 记脏失败不影响主流程 */ }
    })
  } catch (error) {
    ctx.logger?.warn?.(`dsh-reconcile: tools/result 订阅失败：${error?.message ?? error}`)
  }

  /* ------------------------------------------------------------------ */
  /* 判定闸门：清单漂移 + 清单质量 + 待用户确认                            */
  /* ------------------------------------------------------------------ */

  /**
   * 把三道闸门套到一份判定上（面板和工具输出共用，保证两边看到的一致）：
   *  1. 漂移：首次对账后被改过/删过的条目 → 未验证（要人确认）
   *  2. 质量：太短 / 缺证据 / 占位 → 未验证（改好再对账）
   *  3. 确认：新清单要用户点一次「确认清单」才计分
   */
  const applyGates = (entry, results, parsed, manual = entry?.manual ?? {}) => {
    // 读不到 TASK.md（瞬时 IO 失败）时不能当「清单为空」处理：
    // 否则质量检查会判 0 条 + 漂移会判「全部被删」，把好好的结果全降级成未验证。
    if (!parsed) {
      const list = Array.isArray(results) ? results : []
      const fail = list.filter((item) => item.verdict === 'fail').length
      const unverified = list.filter((item) => item.verdict === 'unverified').length
      return {
        results: list,
        drift: { edited: [], removed: [], added: [], count: 0 },
        quality: null,
        confirmed: true,
        downgraded: [],
        changed: false,
        headline: headlineForCounts(fail, unverified),
        summary: { total: list.length, pass: list.length - fail - unverified, fail, unverified, unmet: fail },
      }
    }
    const fingerprints = (parsed?.items ?? []).map((item) => ({
      id: item.id, text: item.text, digest: itemDigest(item),
    }))
    const drift = entry?.originalPlan
      ? diffPlan(entry.originalPlan, fingerprints)
      : { edited: [], removed: [], added: [], count: 0 }
    const drifted = applyPlanDrift(results, drift, manual, entry?.originalPlan ?? [])
    const quality = checkPlanQuality(parsed)
    const gated = applyQualityGates(drifted.results, quality)
    const confirmed = isPlanConfirmed(parsed)
    let list = gated.results
    if (!confirmed) {
      list = list.map((item) => ({
        ...item,
        verdict: 'unverified',
        pendingConfirm: true,
        reason: '清单还没经你确认：确认之后才开始计分',
      }))
    }
    const fail = list.filter((item) => item.verdict === 'fail').length
    const unverified = list.filter((item) => item.verdict === 'unverified').length
    return {
      results: list,
      drift,
      quality,
      confirmed,
      downgraded: [...drifted.downgraded, ...gated.downgraded],
      changed: drifted.changed || gated.changed || !confirmed,
      headline: headlineForCounts(fail, unverified),
      summary: { total: list.length, pass: list.length - fail - unverified, fail, unverified, unmet: fail },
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
        const entry = stateOf(sessionIdOf(agent))
        // 模型这一轮自己刚对过账（3s 内），别再跑一遍命令
        if (entry.lastCheckAt && Date.now() - entry.lastCheckAt < 3000) {
          log('info', 'auto-check skipped', { reason: 'model already checked this turn' })
          return
        }
        // 这一轮没有任何写工具落地、而且本会话已经对过账 → 结论不可能变，别再跑命令。
        if (!entry.dirty && entry.verdict) {
          log('info', 'auto-check skipped', { reason: 'no workspace writes this turn' })
          return
        }
        const io = ioFor(agent)
        const read = await readTask(io)
        if (!read) return
        // 收尾自动对账**永不认领**来路不明的清单，也不碰别人会话的清单：
        // 上一版本这里会把无属主的老清单写成自己的，然后在无人值守时重跑它的命令。
        const owner = read.parsed?.frontmatter?.session ?? null
        const self = sessionIdOf(agent) ? String(sessionIdOf(agent)) : null
        const ownership = classifyTaskOwner(owner, self)
        if (ownership === 'foreign') {
          log('info', 'auto-check skipped', { reason: 'foreign task' })
          return
        }
        if (ownership === 'unclaimed') {
          log('info', 'auto-check skipped', { reason: 'unclaimed task（等用户接管）' })
          return
        }
        // 默认只核 file/manual，不自动执行清单里的 command 证据（那等于无人值守地跑模型写下的命令）。
        // 要开就显式配 autoCheckCommands: true。
        const skipCommands = config.autoCheckCommands !== true
        // 关键：清单里有 command 证据、这一轮又不许跑命令时，自动对账**整轮跳过**。
        // 否则它会把上一次全量对账的「通过」覆盖成「未验证」，连勾选和 status 一起抹掉——
        // 任务做完之后再写一次文件，插件就亲手把绿色证明擦掉（review 里的 ①）。
        const hasCommandItems = (read.parsed?.items ?? []).some((item) => item.evidence?.kind === 'command')
        if (skipCommands && hasCommandItems) {
          log('info', 'auto-check skipped', { reason: 'command items would be downgraded（保留上一次对账结果）' })
          return
        }
        log('info', 'auto-check start', { skipCommands })
        await runCheck(agent, { skipCommands })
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
      const entry = agent ? stateOf(sessionIdOf(agent)) : null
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
      const entry = stateOf(sessionIdOf(agent))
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
    ['/api/dsh-reconcile/archive', ['POST'], async (request) => {
      const body = await readJson(request)
      const agent = agentFromRequest(ctx, String(body.sessionId ?? ''))
      if (!agent) return json({ ok: false, error: 'session-not-live' }, 404)
      const io = ioFor(agent)
      const read = await readTask(io).catch(() => null)
      if (!read) return json({ ok: false, error: 'no-task' }, 404)
      const self = sessionIdOf(agent) ? String(sessionIdOf(agent)) : null
      const owner = read.parsed?.frontmatter?.session ?? null
      if (owner && self && String(owner) === self) {
        // 自己的清单：open 就行（同会话换任务本来就允许），归档只用于「别人的清单挡住我」
        return json({ ok: false, error: 'own-task' }, 409)
      }
      const previousEvidence = await readEvidence(io).catch(() => ({ data: null }))
      const archived = await archivePlanFiles(io, {
        raw: read.raw ?? '',
        evidence: previousEvidence?.data ?? null,
        session: self,
        writer: WRITER,
      })
      const entry = stateOf(self)
      entry.manual = {}
      entry.originalPlan = null
      entry.verdict = null
      entry.tampered = false
      entry.evidenceLegacy = false
      entry.dirty = false
      entry.mine = true
      log('info', 'plan archived by user', archived)
      return json({ ok: true, archived })
    }],
    ['/api/dsh-reconcile/adopt', ['POST'], async (request) => {
      const body = await readJson(request)
      const agent = agentFromRequest(ctx, String(body.sessionId ?? ''))
      if (!agent) return json({ ok: false, error: 'session-not-live' }, 404)
      const io = ioFor(agent)
      const read = await readTask(io)
      if (!read) return json({ ok: false, error: 'no-task' }, 404)
      // 接管权只给面板上的人：把没有属主的清单改判给本会话（只补一行 session，不改内容）
      const owner = read.parsed?.frontmatter?.session ?? null
      if (owner && String(owner) !== String(sessionIdOf(agent) ?? '')) {
        return json({ ok: false, error: 'owned-by-another-session', owner }, 409)
      }
      const claimed = claimPlan(read.raw ?? '', String(sessionIdOf(agent) ?? ''))
      if (claimed.changed) await io.writeText(read.path, claimed.markdown)
      log('info', 'plan adopted by user', { sessionId: sessionIdOf(agent), changed: claimed.changed })
      const result = await runCheck(agent, { adopt: true })
      return json({ ok: Boolean(result?.ok), code: result?.code ?? null, headline: result?.headline ?? null })
    }],
    ['/api/dsh-reconcile/confirm', ['POST'], async (request) => {
      const body = await readJson(request)
      const agent = agentFromRequest(ctx, String(body.sessionId ?? ''))
      if (!agent) return json({ ok: false, error: 'session-not-live' }, 404)
      const io = ioFor(agent)
      const read = await readTask(io)
      if (!read) return json({ ok: false, error: 'no-task' }, 404)
      // 出题权归用户：这一步只能由面板上的人点击触发，模型没有对应工具
      const confirmed = confirmPlan(read.raw ?? '')
      if (!confirmed.changed && isPlanConfirmed(read.parsed)) {
        return json({ ok: true, already: true })
      }
      await io.writeText(read.path, confirmed.markdown)
      log('info', 'plan confirmed by user', { sessionId: sessionIdOf(agent) })
      await runCheck(agent)
      return json({ ok: true, confirmed: true })
    }],
    ['/api/dsh-reconcile/manual', ['POST'], async (request) => {
      const body = await readJson(request)
      const agent = agentFromRequest(ctx, String(body.sessionId ?? ''))
      if (!agent) return json({ ok: false, error: 'session-not-live' }, 404)
      const io = ioFor(agent)
      const result = await setManual(io, String(body.itemId ?? ''), String(body.verdict ?? ''), body.note, {
        // 用户在面板上点「我确认改过 / 我确认删除」时带上 confirmChange
        confirmPlanChange: body.confirmChange === true,
      })
      if (!result.ok) return json({ ok: false, message: result.message }, 400)
      // 记忆里留一份：下一次对账的 manual 判定只认这里，不认文件。
      const entry = stateOf(sessionIdOf(agent))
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
        ambiguity: Number(body.ambiguity ?? stateOf(sessionIdOf(agent)).score?.raw ?? 0),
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
      const sessionId = sessionIdOf(agent)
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

  /**
   * 路由挂载。必须用 ctx.inject(['connection']) 等它就绪：
   * 插件之间是并行激活的，apply() 执行时 connection 可能还没起来；
   * 直接 ctx.get('connection') 拿不到就静默跳过，表现为面板按钮全部 404。
   */
  const mountRoutes = (hostCtx) => {
    const connection = hostCtx?.connection ?? hostCtx?.get?.('connection')
    if (!connection?.fetch?.register) {
      hostCtx?.logger?.warn?.('dsh-reconcile: connection.fetch 不可用，面板按钮会退化成只读（工具与收尾对账不受影响）')
      return false
    }
    for (const [routePath, methods, handler] of routes) {
      hostCtx.effect?.(() => {
        const dispose = connection.fetch.register({
          path: routePath,
          methods,
          requestBody: 'buffered',
          fetch: async (request) => {
            const blocked = admit(request)
            if (blocked) return blocked
            try {
              return await handler(request)
            } catch (error) {
              const message = String(error?.message ?? error)
              // 500 之前只回 error 字段，客户端只认 message/reason，于是界面上只剩「HTTP 500」。
              // 这里同时给 message，并把堆栈写进宿主日志，方便定位。
              try { ctx.logger?.warn?.(`dsh-reconcile: ${routePath} 处理失败：${error?.stack ?? message}`) } catch { /* 日志失败不影响响应 */ }
              // 宿主日志不一定看得到，同时落一份临时文件，便于事后定位（不含用户数据，只有堆栈）
              try {
                const logPath = path.join(tmpdir(), 'dsh-reconcile-route-errors.log')
                await appendFile(logPath, `[${new Date().toISOString()}] ${routePath}\n${message}\n${error?.stack ?? ''}\n\n`, 'utf8')
              } catch { /* 日志失败不影响响应 */ }
              // 只读沙箱/权限拒绝是可预期状态，不该伪装成 500：给 409 + 可读原因
              const denied = error?.code === 'FS_SANDBOX_DENIED' || error?.code === 'EACCES' || error?.code === 'EPERM'
              if (denied) {
                return json({
                  ok: false,
                  code: error?.code,
                  error: message,
                  message: '当前会话的文件权限不允许插件写 TASK.md / evidence（只读沙箱或被拒）：请换可写会话，或在面板上让用户处理。',
                }, 409)
              }
              return json({ ok: false, error: message, message }, 500)
            }
          },
        })
        return () => { void dispose?.() }
      }, 'dsh-reconcile: route ' + routePath)
    }
    log('info', `routes mounted (${routes.length})`, { paths: routes.map(([p]) => p) })
    return true
  }

  if (config.routesEnabled !== false) {
    if (typeof ctx.inject === 'function') {
      ctx.inject(['connection'], (child) => { mountRoutes(child) })
    } else {
      mountRoutes(ctx)
    }
  }

  log('info', 'ready', {
    version: PLUGIN_VERSION,
    hintThreshold: config.hintThreshold,
    panelThreshold: config.panelThreshold,
    gateWrites: Boolean(config.gateWrites),
    autoCheck: config.autoCheck !== false,
    routes: config.routesEnabled !== false,
  })

  return () => {
    log('info', 'disposed', { sessions: state.size })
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
