/**
 * 交账 / dsh-reconcile — Web Client 半边。
 *
 * 两个挂点（都在会话作用域内）：
 * - `conversation.chat.turnTail`：每个 turn 收尾那一行「未达标：N 项」。**由插件渲染**，
 *   模型改不了也删不掉；N>0 时点开能看到全部未通过/未验证项。
 * - `conversation.composer.dock`：输入框下方。打字时用**零模型调用**的启发式打分（走 Host 的
 *   /score 路由，只做纯函数计算）给出轻提示；含糊度高时展开候选面板，候选全部带证据；
 *   点一下就把精确目标写回草稿（`inputActions.setDraft`），从不替用户发送。
 */
window.__ModuleLoader__.load({
  id: 'dsh-reconcile',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useRef, useState } = React

    const NS = 'reconcile'

// ==== score-copy:begin ====
// 客户端内联版含糊度打分：与 src/ambiguity.js 逻辑逐行等价（test/selfcheck.mjs 有对照测试守住）。
// 为什么要内联：这版宿主给插件 HTTP 路由套了会话鉴权，裸 fetch 会被 401，
// 而「输入框下面那一行」是零模型、零网络的纯计算，不该受鉴权影响。
const SIGNALS = Object.freeze([
  { id: 'deictic', delta: 18, label: '含指代词' },
  { id: 'noCriterion', delta: 15, label: '缺可判定标准' },
  { id: 'wideWrite', delta: 12, label: '写操作且目标文件数>3或不确定' },
  { id: 'topicShift', delta: 8, label: '与近期请求主题重合但目标不同' },
  { id: 'reworkHistory', delta: 15, label: '同类请求曾返工' },
  { id: 'tooShort', delta: 10, label: '请求极短(<12字)' },
  { id: 'gibberish', delta: 15, label: '疑似乱码/无实际意图' },
  { id: 'namedDeliverable', delta: -10, label: '点名了交付物' },
  { id: 'acceptanceWords', delta: -20, label: '自带验收词' },
  { id: 'readOnly', delta: -15, label: '纯只读查询' },
])
const SIGNAL_BY_ID = new Map(SIGNALS.map((s) => [s.id, s]))
const RE_DEICTIC = /(那个|这个|那次|这次|上次|上回|老样子|同上|还是那个|还是上次|还是原来|那份|那条|那篇|那张|之前那|刚才那|原来那个|就那个文件)/u
const RE_WRITE = /(改成|改为|换成|替换|删掉|删除|去掉|加上|增加|新增|新建|创建|生成|实现|重构|迁移|拆分|合并|优化|调整|更新|修改|补充|接入|搭建|做个|做一个|做一下|写个|写一个|画个|整理|清理|修好|修复|跑一遍|跑一下|建个|弄个|搞个|改一?下|写一?下|加一?下)/u
const RE_WRITE_BARE = /(改|写|加|删|修|做|弄|搞|画|建|换|拆|补|跑)/u
const RE_READONLY = /(是什么|为什么|怎么|如何|在哪|哪里|有没有|是不是|能不能|解释|说明一下|看看|看一下|查一下|找一下|是多少|哪些|区别|对比一下|分析一下|总结一下|评估一下|评审|review|原理|工作方式|怎么用)/iu
const RE_IMPERATIVE = /(改成|改为|换成|替换成|删掉|删除|去掉|新增|生成|重构|创建|新建|搭建|合并|整理|清理|修复|补充|更新|调整|接入|做个|做一个|写个|写一个|画个|帮我把|请把|麻烦把|^把|^将)/u
const RE_DELIVERABLE = /(\.(md|markdown|txt|tsx?|jsx?|mjs|cjs|css|scss|less|json|ya?ml|toml|py|go|rs|java|kt|vue|svelte|html?|sql|sh|ps1|bat|png|jpe?g|webp|svg|pdf|docx?|xlsx?|pptx?)\b)/iu
const RE_DELIVERABLE_ZH = /(表格|幻灯片|演示文稿|截图|流程图|示意图|架构图|思维导图|简历|合同|周报|月报|报告|手册|说明书)/u
const RE_ACCEPTANCE = /(能跑通|跑得通|跑通|通过测试|测试通过|全部通过|不报错|不超过\s*\d+|不少于\s*\d+|至少\s*\d+|最多\s*\d+|必须包含|必须含|不得出现|不能出现|不要出现|验收|断言|覆盖率|无警告|零警告|可复现|可回滚)/u
const RE_TARGET_NUMBER = /\d/u
const RE_TARGET_PATH = /([A-Za-z0-9_.\-]+[\\/])?[A-Za-z0-9_.\-]+\.(md|markdown|txt|tsx?|jsx?|mjs|cjs|css|scss|less|json|ya?ml|toml|py|go|rs|java|kt|vue|svelte|html?|sql|sh|ps1|bat|png|jpe?g|webp|svg|pdf|docx?|xlsx?|pptx?)\b/iu
const RE_TARGET_QUOTED = /「[^」]{1,60}」|"[^"\n]{1,60}"|`[^`\n]{1,60}`/u
const RE_TARGET_CHANGE = /(改成|改为|换成|替换成|变成|写成|输出为|的格式|第\s*[一二三四五六七八九十百\d]+\s*(行|条|段|章|节|个))/u
const RE_BATCH = /(那批|这批|一批|所有|全部|每个|各个|这些文件|那些文件|都改|全改|批量|遍历|整个目录)/u
const RE_COMMON_WORD = /(?:^|[^a-z])(the|a|an|is|are|was|be|to|of|and|or|for|in|on|at|by|with|from|into|please|help|fix|add|remove|delete|update|change|make|create|build|test|run|check|find|show|open|close|explain|why|how|what|where|which|who|this|that|these|those|page|file|code|bug|error|feature|window|report|data|list|new|old|not|no|yes|do|does|can|should|need|want|use|using|let|get|set|put|it|its|my|your|our|we|you|i|me|he|she|they|them|when|then|than|also|just|only|more|less|all|any|some|one|two|three|first|last|next|now|after|before|about|over|under|between|through|during|because|but|if|else|so|as|up|down|out|off)(?![a-z])/iu
const RE_HAS_CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/u

function scoreLooksGibberish(text) {
  if (RE_HAS_CJK.test(String(text ?? '').trim())) return false
  const source = String(text ?? '').trim()
  if (source === '') return false
  if (RE_COMMON_WORD.test(source)) return false
  const letters = source.replace(/[^A-Za-z]/gu, '')
  if (letters.length < 8) return false
  const lower = letters.toLowerCase()
  const unique = new Set(lower).size
  const vowels = (lower.match(/[aeiou]/gu) ?? []).length
  const diversity = unique / lower.length
  const vowelRatio = vowels / lower.length
  return diversity < 0.5 || vowelRatio < 0.25
}

function scoreContentLength(text) {
  return Array.from(String(text ?? '').replace(/[\s\u3000]/gu, '').replace(/[，。！？、；：""''（）《》【】,.;:!?'"()<>\[\]]/gu, '')).length
}

function scoreExtractTargets(text) {
  const s = String(text ?? '')
  const targets = []
  for (const m of s.matchAll(new RegExp(RE_TARGET_PATH, 'giu'))) targets.push({ kind: 'path', value: m[0] })
  for (const m of s.matchAll(new RegExp(RE_TARGET_QUOTED, 'gu'))) targets.push({ kind: 'quoted', value: m[0] })
  if (RE_TARGET_NUMBER.test(s)) targets.push({ kind: 'number', value: (s.match(/\d+(?:\.\d+)?/u) ?? [''])[0] })
  if (RE_TARGET_CHANGE.test(s)) targets.push({ kind: 'change', value: (s.match(RE_TARGET_CHANGE) ?? [''])[0] })
  return targets
}

function scoreTargetFileCount(text) {
  const paths = new Set()
  for (const m of String(text ?? '').matchAll(new RegExp(RE_TARGET_PATH, 'giu'))) paths.add(m[0].toLowerCase())
  return paths.size
}

function scoreBigrams(text) {
  const s = String(text ?? '').replace(/[\s\u3000，。！？、；：""''（）《》【】,.;:!?'"()<>]/gu, '')
  const chars = Array.from(s)
  const out = new Set()
  for (let i = 0; i < chars.length - 1; i++) out.add(chars[i] + chars[i + 1])
  return out
}

function scoreJaccard(a, b) {
  if (a.size === 0 || b.size === 0) return 0
  let inter = 0
  for (const v of a) if (b.has(v)) inter++
  return inter / (a.size + b.size - inter)
}

function scoreNumberOr(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function scoreClamp(n, lo, hi) {
  return Math.max(lo, Math.min(hi, n))
}

function scoreTopicShift(text, recentTexts) {
  if (!Array.isArray(recentTexts) || recentTexts.length === 0) return false
  const mine = scoreBigrams(text)
  if (mine.size < 2) return false
  for (const prev of recentTexts.slice(-4)) {
    if (typeof prev !== 'string' || prev.length === 0) continue
    if (scoreJaccard(mine, scoreBigrams(prev)) < 0.34) continue
    const prevTargets = new Set(scoreExtractTargets(prev).map((t) => `${t.kind}:${t.value}`))
    const mineTargets = new Set(scoreExtractTargets(text).map((t) => `${t.kind}:${t.value}`))
    if (prevTargets.size === 0 && mineTargets.size === 0) continue
    let same = 0
    for (const t of mineTargets) if (prevTargets.has(t)) same++
    if (same === 0) return true
  }
  return false
}

function scoreRequest(text, context = {}) {
  const source = String(text ?? '')
  const hits = []
  const escalations = []
  const hintThreshold = scoreNumberOr(context.hintThreshold, 40)
  const panelThreshold = scoreNumberOr(context.panelThreshold, 70)

  if (source.trim() === '') {
    return {
      raw: 0, value: 0, band: 'none', hits: [], escalations: [], chars: 0,
      write: false, readOnly: false, zeroTargetWrite: false, deicticReference: false,
      targets: [], hintThreshold, panelThreshold,
    }
  }

  const readonlyQuery = RE_READONLY.test(source) && !RE_IMPERATIVE.test(source)
  const write = !readonlyQuery && (RE_WRITE.test(source) || RE_WRITE_BARE.test(source))
  const readOnly = !write && RE_READONLY.test(source)
  const targets = scoreExtractTargets(source)
  const fileCount = scoreTargetFileCount(source)
  const hasCriterion = targets.some((t) => t.kind === 'path' || t.kind === 'number' || t.kind === 'change')
  const chars = scoreContentLength(source)
  const deicticReference = RE_DEICTIC.test(source)

  const push = (id, when) => {
    if (!when) return
    const s = SIGNAL_BY_ID.get(id)
    hits.push({ id, label: s.label, delta: s.delta })
  }

  push('deictic', deicticReference)
  push('noCriterion', !hasCriterion)
  const batch = RE_BATCH.test(source)
  push('wideWrite', write && (batch || fileCount > 3 || (fileCount === 0 && !hasCriterion)))
  push('topicShift', scoreTopicShift(source, context.recentTexts ?? []))
  push('reworkHistory', (context.reworkCount ?? 0) > 0)
  push('tooShort', chars > 0 && chars < 12)
  push('gibberish', scoreLooksGibberish(source))
  push('namedDeliverable', RE_DELIVERABLE.test(source) || RE_DELIVERABLE_ZH.test(source))
  push('acceptanceWords', RE_ACCEPTANCE.test(source))
  push('readOnly', readOnly)

  const raw = scoreClamp(hits.reduce((sum, h) => sum + h.delta, 0), 0, 100)
  const zeroTargetWrite = write && !hasCriterion && fileCount === 0
  const esEnabled = context.escalations ?? { zeroTargetWrite: true, deicticReference: true }
  if (esEnabled.zeroTargetWrite !== false && zeroTargetWrite && !deicticReference) {
    escalations.push({ id: 'zeroTargetWrite', label: '零目标写操作', reason: '是写操作，但没点名任何文件/数字/「改成X」形式的具体目标' })
  }
  if (esEnabled.deicticReference !== false && deicticReference && raw >= hintThreshold) {
    escalations.push({ id: 'deicticReference', label: '指代 + 已达提示线', reason: '用指代词指向某个东西，且含糊度已过提示线：必须先核事实再问，不能直接动手' })
  }

  let band = 'none'
  if (raw > panelThreshold) band = 'panel'
  else if (raw >= hintThreshold) band = 'hint'
  if (escalations.length > 0) band = 'panel'

  return {
    raw, value: raw, band, hits, escalations, chars, write, readOnly,
    zeroTargetWrite, deicticReference, targets, hintThreshold, panelThreshold,
  }
}

function formatScore(result) {
  if (!result) return '含糊度：无'
  const parts = result.hits.map((h) => `${h.delta > 0 ? '+' : ''}${h.delta} ${h.label}`)
  const body = parts.length > 0 ? parts.join(' · ') : '无信号'
  const esc = result.escalations.length > 0 ? ` 〔升级：${result.escalations.map((e) => e.label).join('、')}〕` : ''
  const band = { none: '不打断', hint: '轻提示', panel: '弹面板' }[result.band] ?? result.band
  return `含糊度 ${result.raw}（${body}）${esc} → ${band}`
}
// ==== score-copy:end ====
    const API = '/api/dsh-reconcile'

    const zh = {
      title: '交账',
      unmetLine: '未达标',
      unverifiedLabel: '未验证',
      unitItem: '项',
      ledgerPrefix: '对账',
      pass: '通过',
      fail: '未通过',
      unverified: '未验证',
      recheck: '重新对账',
      checking: '对账中…',
      checkedOk: '已重新对账',
      checkFailed: '对账失败',
      sessionNotLive: '这个会话当前不在运行中，无法重新对账；在会话里再点一次即可',
      manualPass: '我确认通过',
      expand: '展开全部',
      collapse: '收起',
      noTask: '这一步没有清单：没有证据就无法宣布通过。',
      createTask: '生成清单',
      skeletonPending: '清单只有占位项，补 1 条真实验收项才算开始。',
      stale: '清单已变更，需重新对账',
      scoreLabel: '含糊度',
      scoreFailed: '评分请求失败',
      planEdited: '⚠ 清单被改过',
      adoptPlan: '接管清单',
      archivePlan: '归档旧清单并新建',
      driftConfirm: '我确认改过',
      driftConfirmRemoved: '我确认删除',
      confirmPlan: '确认清单',
      planUnconfirmed: '⚠ 清单待你确认',
      qualityBad: '⚠ 清单质量不合格',
      stateFailed: '读取对账状态失败',
      bandNone: '不打断',
      hintAsk: '帮我问清楚',
      probeAndAsk: '先查再问',
      probeTitle: '我猜是这几个（都带证据）',
      letsDecide: '我不知道，你替我定',
      rewriteDraft: '补成一句能执行的话',
      rewriting: '正在补…',
      rewritten: '已补成一句可执行的话',
      clearer: '不再含糊',
      useThis: '用这个',
      loading: '查询中…',
      noCandidate: '工作区里没查到能对得上的东西，所以不猜。',
      targetHint: '目标',
      hintTail: '我按这条理解做的',
    }
    const en = {
      title: 'Reconcile',
      unmetLine: 'Unmet',
      unverifiedLabel: 'unverified',
      unitItem: 'item(s)',
      ledgerPrefix: 'Ledger',
      pass: 'pass',
      fail: 'fail',
      unverified: 'unverified',
      recheck: 'Re-check',
      checking: 'Checking…',
      checkedOk: 'Re-checked',
      checkFailed: 'Re-check failed',
      sessionNotLive: 'This session is not live right now, so it cannot re-check; try again inside the session',
      manualPass: 'I confirm this one',
      expand: 'Show all',
      collapse: 'Collapse',
      noTask: 'No ledger for this turn: without evidence nothing can be declared done.',
      createTask: 'Create TASK.md',
      skeletonPending: 'The ledger only has placeholders; add at least one real acceptance item to begin.',
      stale: 'The ledger changed; re-check required',
      scoreLabel: 'Ambiguity',
      scoreFailed: 'scoring request failed',
      planEdited: '⚠ plan edited',
      adoptPlan: 'Adopt plan',
      archivePlan: 'Archive old plan and start new',
      driftConfirm: 'I confirm the edit',
      driftConfirmRemoved: 'I confirm the deletion',
      confirmPlan: 'Confirm plan',
      planUnconfirmed: '⚠ plan awaiting your confirmation',
      qualityBad: '⚠ plan quality problems',
      stateFailed: 'could not read reconciliation state',
      bandNone: 'no interruption',
      hintAsk: 'Help me clarify',
      probeAndAsk: 'Look first, then ask',
      probeTitle: 'My guesses, each with evidence',
      letsDecide: 'I do not know — you decide',
      rewriteDraft: 'Turn it into one actionable sentence',
      rewriting: 'Rewriting…',
      rewritten: 'Rewritten into one actionable sentence',
      clearer: 'no longer ambiguous',
      useThis: 'Use this',
      loading: 'Looking…',
      noCandidate: 'Nothing in the workspace matches, so I will not guess.',
      targetHint: 'Target',
      hintTail: 'I went with this reading',
    }
    const dictionaries = { zh, en }

    /**
     * 槽位里的组件一旦渲染抛错，宿主只会把这一格静默丢掉——表现就是「整排不见了」，
     * 和「按设计收起」完全分不清。包一层边界，让崩溃变成一行红字。
     */
    class SlotBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { error: null }
      }

      static getDerivedStateFromError(error) {
        return { error }
      }

      render() {
        if (this.state.error) {
          return h('div', { style: { color: T.danger, fontSize: 11.5 }, 'data-dsh-plugin': 'dsh-reconcile' },
            `交账面板出错：${String(this.state.error?.message ?? this.state.error)}`)
        }
        return this.props.children
      }
    }

    const guarded = (Component) => function GuardedSlot(props) {
      return h(SlotBoundary, null, h(Component, props))
    }

    /* ------------------------------ 样式 ------------------------------ */
    const T = {
      text: 'var(--dsw-alias-text-primary, #1f2430)',
      muted: 'var(--dsw-alias-text-secondary, #667085)',
      border: 'var(--dsw-alias-border-primary, rgba(15,23,42,.14))',
      surface: 'var(--dsw-alias-surface-primary, #ffffff)',
      surfaceAlt: 'var(--dsw-alias-surface-secondary, rgba(15,23,42,.04))',
      accent: 'var(--dsw-alias-accent-primary, #2563eb)',
      danger: 'var(--dsw-alias-text-danger, #dc2626)',
      ok: 'var(--dsw-alias-text-success, #16a34a)',
    }
    const S = {
      wrap: { margin: '6px 0 2px', fontSize: 12.5, color: T.text, lineHeight: 1.6 },
      row: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
      headline: { fontWeight: 650, fontSize: 13, letterSpacing: '.01em' },
      headlineOk: { fontWeight: 650, fontSize: 13, color: T.ok },
      badge: {
        display: 'inline-flex', alignItems: 'center', gap: 4, padding: '1px 7px',
        borderRadius: 999, border: `1px solid ${T.border}`, background: T.surfaceAlt,
        fontSize: 11.5, color: T.muted,
      },
      dangerBadge: {
        display: 'inline-flex', alignItems: 'center', gap: 4, padding: '1px 7px',
        borderRadius: 999, border: `1px solid ${T.border}`, color: T.danger, fontSize: 11.5,
      },
      okBadge: {
        display: 'inline-flex', alignItems: 'center', gap: 4, padding: '1px 7px',
        borderRadius: 999, border: `1px solid ${T.border}`, color: T.ok, fontSize: 11.5,
      },
      button: {
        appearance: 'none', border: `1px solid ${T.border}`, background: T.surface,
        color: T.text, borderRadius: 8, padding: '2px 8px', fontSize: 11.5, cursor: 'pointer',
      },
      buttonPrimary: {
        appearance: 'none', border: `1px solid ${T.accent}`, background: T.accent,
        color: '#fff', borderRadius: 8, padding: '2px 9px', fontSize: 11.5, cursor: 'pointer',
      },
      list: { margin: '4px 0 0', padding: 0, listStyle: 'none', display: 'grid', gap: 3 },
      item: { display: 'flex', gap: 6, alignItems: 'baseline' },
      itemBlock: { display: 'grid', gap: 1, minWidth: 0 },
      itemRow: { display: 'flex', gap: 6, alignItems: 'baseline', minWidth: 0, flexWrap: 'nowrap' },
      itemReason: { color: T.muted, fontSize: 11.5, paddingLeft: 18, wordBreak: 'break-word' },
      mono: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: 11.5 },
      panel: {
        marginTop: 6, padding: '8px 10px', border: `1px solid ${T.border}`,
        borderRadius: 10, background: T.surface, display: 'grid', gap: 6,
      },
      candidate: {
        display: 'block', width: '100%', textAlign: 'left', cursor: 'pointer',
        border: `1px solid ${T.border}`, borderRadius: 8, background: T.surfaceAlt,
        padding: '5px 8px', color: T.text, fontSize: 12,
      },
      candPath: { fontWeight: 600 },
      candEvidence: { color: T.muted, fontSize: 11.5, marginTop: 1 },
      error: { color: T.danger, fontSize: 11.5 },
      hintRow: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', padding: '2px 0' },
      dot: { width: 6, height: 6, borderRadius: 999, background: T.muted, flex: '0 0 auto' },
    }

    /* ------------------------------ 工具 ------------------------------ */
    async function postJson(path, body) {
      const response = await fetch(`${API}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(body ?? {}),
      })
      const text = await response.text()
      const data = text === '' ? {} : JSON.parse(text)
      if (!response.ok) throw new Error(data?.message ?? data?.reason ?? data?.error ?? `HTTP ${response.status}`)
      return data
    }

    async function getJson(path) {
      const response = await fetch(`${API}${path}`, { credentials: 'same-origin', headers: { accept: 'application/json' } })
      const text = await response.text()
      const data = text === '' ? {} : JSON.parse(text)
      if (!response.ok) throw new Error(data?.message ?? data?.reason ?? data?.error ?? `HTTP ${response.status}`)
      return data
    }

    const verdictLabel = (t, verdict) => (verdict === 'pass' ? t('pass') : verdict === 'fail' ? t('fail') : t('unverified'))
    const verdictStyle = (verdict) => (verdict === 'pass' ? S.okBadge : verdict === 'fail' ? S.dangerBadge : S.badge)
    const marker = (verdict) => (verdict === 'pass' ? '✓' : verdict === 'fail' ? '✗' : '○')

    /**
     * /state 的模块级缓存。长会话里每个已完成的 turn 都挂一个收尾组件、各自拉一次同一份清单，
     * 所以这里做 2s TTL + in-flight 合并；点「重新对账」走 fresh 绕过缓存。
     */
    const stateCache = new Map()
    async function fetchState(sessionId, options = {}) {
      const key = String(sessionId)
      const now = Date.now()
      const hit = stateCache.get(key)
      if (!options.fresh && hit) {
        if (hit.promise) return hit.promise
        if (now - hit.at < 2000) return hit.data
      }
      const promise = getJson(`/state?sessionId=${encodeURIComponent(key)}`)
        .then((data) => {
          stateCache.set(key, { at: Date.now(), data })
          return data
        })
        .catch((error) => {
          stateCache.delete(key)
          throw error
        })
      stateCache.set(key, { at: now, promise })
      return promise
    }

    function useLocale(props) {
      return useCallback((key) => {
        if (typeof props?.t === 'function') {
          const value = props.t(key)
          if (typeof value === 'string' && value !== key) return value
        }
        return zh[key] ?? en[key] ?? key
      }, [props?.t])
    }

    /* ------------------------- 收尾那一行（主角） ------------------------- */
    function ReconcileTail(props) {
      const t = useLocale(props)
      const sessionId = props?.sessionId
      const [state, setState] = useState(null)
      const [busy, setBusy] = useState(false)
      const [expanded, setExpanded] = useState(false)
      const [error, setError] = useState(null)
      // 按钮点完必须有可见回执：成功/失败都写在这里，否则「对账跑完了但界面没变」会被当成没反应
      const [status, setStatus] = useState(null)
      const alive = useRef(true)

      const load = useCallback(async (fresh = false) => {
        if (!sessionId) return
        try {
          const data = await fetchState(sessionId, { fresh })
          if (alive.current) { setState(data?.state ?? null); setError(null) }
        } catch (reason) {
          if (alive.current) setError(reason instanceof Error ? reason.message : String(reason))
        }
      }, [sessionId])

      useEffect(() => {
        alive.current = true
        void load()
        return () => { alive.current = false }
      }, [load])

      const recheck = useCallback(async () => {
        if (!sessionId) return
        setBusy(true)
        setError(null)
        setStatus(null)
        try {
          const data = await postJson('/check', { sessionId })
          if (!alive.current) return
          if (data?.ok) {
            const headline = String(data?.result?.headline ?? '')
            const at = data?.result?.checkedAt
              ? new Date(data.result.checkedAt).toLocaleTimeString()
              : ''
            setStatus({ kind: 'ok', text: [t('checkedOk'), headline, at].filter(Boolean).join(' · ') })
          } else {
            setStatus({
              kind: 'err',
              text: String(data?.result?.message ?? data?.result?.code ?? t('checkFailed')),
            })
          }
          await load(true)
        } catch (reason) {
          const message = reason instanceof Error ? reason.message : String(reason)
          if (alive.current) {
            setStatus({
              kind: 'err',
              text: /session-not-live|404/u.test(message)
                ? t('sessionNotLive')
                : `${t('checkFailed')}：${message}`,
            })
          }
        } finally {
          if (alive.current) setBusy(false)
        }
      }, [sessionId, load, t])

      // 确认清单：新清单要人在面板点一次才开始计分（模型没这个通道）
      const confirmPlanClick = useCallback(async () => {
        if (!sessionId) return
        setBusy(true)
        setError(null)
        setStatus(null)
        try {
          await postJson('/confirm', { sessionId })
          if (alive.current) setStatus({ kind: 'ok', text: t('confirmPlan') })
          await load(true)
        } catch (reason) {
          const message = reason instanceof Error ? reason.message : String(reason)
          if (alive.current) setStatus({ kind: 'err', text: `${t('checkFailed')}：${message}` })
        } finally {
          if (alive.current) setBusy(false)
        }
      }, [sessionId, load, t])

      // 接管清单：没有 session 属主的老清单，模型不会自动认领，只有面板上的人能点
      const adoptPlan = useCallback(async () => {
        if (!sessionId) return
        setBusy(true)
        setError(null)
        setStatus(null)
        try {
          await postJson('/adopt', { sessionId })
          if (alive.current) setStatus({ kind: 'ok', text: t('adoptPlan') })
          await load(true)
        } catch (reason) {
          const message = reason instanceof Error ? reason.message : String(reason)
          if (alive.current) setStatus({ kind: 'err', text: `${t('checkFailed')}：${message}` })
        } finally {
          if (alive.current) setBusy(false)
        }
      }, [sessionId, load, t])

      // 归档别人的清单并新建：只给面板上的人用。旧清单会保留成 TASK.<slug>.<时间>.md，
      // 然后模型才能在这个工作区里开自己的清单（否则第二个会话只能绕过插件自建脚本）。
      const archivePlan = useCallback(async () => {
        if (!sessionId) return
        setBusy(true)
        setError(null)
        setStatus(null)
        try {
          const data = await postJson('/archive', { sessionId })
          if (alive.current) {
            const archived = data?.archived?.task ? `（已归档：${data.archived.task}）` : ''
            setStatus({ kind: 'ok', text: `${t('archivePlan')}${archived}` })
          }
          await load(true)
        } catch (reason) {
          const message = reason instanceof Error ? reason.message : String(reason)
          if (alive.current) setStatus({ kind: 'err', text: `${t('checkFailed')}：${message}` })
        } finally {
          if (alive.current) setBusy(false)
        }
      }, [sessionId, load, t])

      const confirmManual = useCallback(async (itemId, confirmChange = false) => {
        if (!sessionId) return
        setBusy(true)
        setError(null)
        setStatus(null)
        try {
          await postJson('/manual', { sessionId, itemId, verdict: 'pass', ...(confirmChange ? { confirmChange: true } : {}) })
          if (alive.current) {
            setStatus({
              kind: 'ok',
              text: `${itemId} · ${confirmChange ? t('driftConfirm') : t('manualPass')}`,
            })
          }
          await load(true)
        } catch (reason) {
          const message = reason instanceof Error ? reason.message : String(reason)
          if (alive.current) setStatus({ kind: 'err', text: `${t('checkFailed')}：${message}` })
        } finally {
          if (alive.current) setBusy(false)
        }
      }, [sessionId, load, t])

      const createTask = useCallback(async () => {
        if (!sessionId) return
        setBusy(true)
        try {
          const score = state?.score?.raw ?? state?.task?.ambiguity ?? 0
          await postJson('/open', {
            sessionId,
            task: 'task',
            ambiguity: score,
            goal: '[待补充：一句话目标]',
            items: [],
          })
          await load()
        } catch (reason) {
          setError(reason instanceof Error ? reason.message : String(reason))
        } finally {
          if (alive.current) setBusy(false)
        }
      }, [sessionId, load, state])

      if (!state) {
        // 读取失败时不能再静默：否则「交账那一行不见了」和「没有清单」长得一样
        return error
          ? h('div', { style: S.error, 'data-dsh-plugin': 'dsh-reconcile' }, `${t('stateFailed')}：${error}`)
          : null
      }
      const verdict = state.verdict
      const task = state.task
      // 归属：TASK.md 是**工作区**级的，两个会话共用同一份 —— 只看「用过工具」会串台。
      // 只有这份清单是本会话产出/对账过的（state.mine），或清单前置区的 session 就是本会话，才渲染。
      const ownerMatchesSession = Boolean(state.taskSession) && String(state.taskSession) === String(sessionId)
      const mine = Boolean(state.mine) || ownerMatchesSession
      // 无属主的老清单：本会话碰过（status/check 被拒/touched）就要显示出来，
      // 否则用户看不到「接管清单」按钮——模型也不会自动认领。
      const unclaimedVisible = Boolean(state.unclaimed) && Boolean(state.touched)
      const foreignVisible = Boolean(state.foreignTask) && Boolean(state.touched)
      if (task && !mine && !unclaimedVisible && !foreignVisible) return null
      if (!task && !(state.score && state.score.band === 'panel')) return null

      const results = Array.isArray(verdict?.results) ? verdict.results : []
      const needsSkeleton = Boolean(state.needsSkeleton)
      const unmet = results.filter((r) => r.verdict !== 'pass')
      const total = results.length
      const passed = total - unmet.length
      const zeroMet = total > 0 && unmet.length === 0 && !needsSkeleton

      const failCount = results.filter((r) => r.verdict === 'fail').length
      const unverifiedCount = results.filter((r) => r.verdict === 'unverified').length
      // 未通过 / 未验证分开报：服务端已经算好 split 文案，优先用它；
      // 本地只做兜底（老服务端没有 headline 时）。
      const headline = task
        ? (needsSkeleton
          ? '未达标：清单未建'
          : (state.headline || `${t('unmetLine')}：${failCount} ${t('unitItem')}`
            + (unverifiedCount > 0 ? ` · ${t('unverifiedLabel')} ${unverifiedCount} ${t('unitItem')}` : '')))
        : `${t('scoreLabel')} ${state.score?.raw ?? 0}`

      return h('div', { style: S.wrap, 'data-dsh-plugin': 'dsh-reconcile' },
        h('div', { style: S.row },
          h('span', { style: { ...S.badge } }, task?.slug ? `${t('title')} · ${task.slug}` : t('title')),
          task
            ? h('span', { style: zeroMet ? S.headlineOk : S.headline, 'data-reconcile-headline': '1' }, headline)
            : h('span', { style: S.headline }, headline),
          task && total > 0
            ? h('span', { style: S.badge }, `${t('ledgerPrefix')}：${passed}/${total} ${t('pass')}`)
            : null,
          verdict?.stale ? h('span', { style: S.dangerBadge }, t('stale')) : null,
          // 清单漂移：首次对账后被改过/删过。重新对账擦不掉这条痕迹。
          state.planDrift && state.planDrift.count > 0
            ? h('span', {
              style: S.dangerBadge,
              title: `改过：${(state.planDrift.edited ?? []).join('、') || '无'}；删除：${(state.planDrift.removed ?? []).join('、') || '无'}`,
            }, `${t('planEdited')} ${[...(state.planDrift.edited ?? []), ...(state.planDrift.removed ?? [])].join(',')}`)
            : null,
          state.tampered ? h('span', { style: S.dangerBadge, title: 'writer 不是 dsh-reconcile/*，里面的判定已按未验证展示' }, 'evidence.json 不是本插件写的，判定已忽略') : null,
          state.evidenceLegacy
            ? h('span', { style: { ...S.badge, color: '#E8B23A', borderColor: '#E8B23A' }, title: '升级不会让旧证据变成「伪造」，但建议重新对账一次' }, 'evidence.json 由旧版本写出，建议重新对账')
            : null,
          state.unclaimed
            ? h('button', {
              type: 'button',
              style: { ...S.button, color: T.danger, borderColor: T.danger },
              disabled: busy,
              title: '这份 TASK.md 没有属主（可能是别的会话/更早任务留下的）；插件不会自动认领，也不会替它跑证据',
              onClick: () => { void adoptPlan() },
            }, t('adoptPlan'))
            : null,
          state.foreignTask
            ? h('button', {
              type: 'button',
              style: { ...S.button, color: T.danger, borderColor: T.danger },
              disabled: busy,
              title: '这份清单属于另一个会话，工具不能覆盖；点这里把旧清单归档后新建（旧文件会保留）',
              onClick: () => { void archivePlan() },
            }, t('archivePlan'))
            : null,
          state.planConfirmed === false
            ? h('button', {
              type: 'button',
              style: { ...S.button, color: T.danger, borderColor: T.danger },
              disabled: busy,
              title: '新清单要你点一次确认才开始计分（模型不能自己确认）',
              onClick: () => { void confirmPlanClick() },
            }, t('confirmPlan'))
            : null,
          state.quality && state.quality.ok === false
            ? h('span', {
              style: S.dangerBadge,
              title: (state.quality.blocking ?? []).map((issue) => issue.message).join('；'),
            }, `${t('qualityBad')} ${(state.quality.blocking ?? []).length}`)
            : null,
        ),
        !task
          ? h('div', { style: S.row },
            h('span', { style: { color: T.muted } }, t('noTask')),
            h('button', { type: 'button', style: S.button, disabled: busy, onClick: createTask }, t('createTask')),
          )
          : null,
        needsSkeleton
          ? h('div', { style: { color: T.muted, fontSize: 11.5 } }, t('skeletonPending'))
          : null,
        task && unmet.length > 0 && !needsSkeleton
          ? h('ul', { style: S.list },
            (expanded ? unmet : unmet.slice(0, 3)).map((item) => h('li', { key: item.id, style: S.itemBlock },
              // 主行：✗ / 编号 / 句子 / 状态章，谁也不许被挤成竖排
              h('div', { style: S.itemRow },
                h('span', { style: { color: T.danger, ...S.mono, flex: '0 0 auto' } }, marker(item.verdict)),
                h('span', { style: { ...S.mono, flex: '0 0 auto' } }, item.id),
                h('span', { style: { flex: '1 1 auto', minWidth: 0, wordBreak: 'break-word' } }, item.text),
                h('span', { style: { ...verdictStyle(item.verdict), flex: '0 0 auto', whiteSpace: 'nowrap' } },
                  verdictLabel(t, item.verdict)),
                item.downgraded && item.verdict !== 'pass'
                  ? h('button', {
                    type: 'button', style: { ...S.button, flex: '0 0 auto' }, disabled: busy,
                    onClick: () => { void confirmManual(item.id, true) },
                  }, item.downgraded === 'removed' ? t('driftConfirmRemoved') : t('driftConfirm'))
                  : item.evidence?.kind === 'manual' && item.verdict !== 'pass'
                    ? h('button', {
                      type: 'button', style: { ...S.button, flex: '0 0 auto' }, disabled: busy,
                      onClick: () => { void confirmManual(item.id) },
                    }, t('manualPass'))
                    : null,
              ),
              // 原因单独一行：它永远比句子长，混在 flex 行里会把整行压扁
              item.reason || item.evidence?.detail
                ? h('div', { style: S.itemReason }, item.reason ?? item.evidence?.detail ?? '')
                : null,
            )),
          )
          : null,
        // 清单质量摘要已经在上面那枚 chip 里了；这里不要直接插值 quality 对象（会渲染成 [object Object]）
        task && state.quality && state.quality.ok === false && state.quality.blocking?.length > 3
          ? h('div', { style: { color: T.muted, fontSize: 11.5 } },
            `⚠ 清单质量不合格：另有 ${state.quality.blocking.length - 3} 条问题（见上方）`)
          : null,
        task
          ? h('div', { style: { ...S.row, marginTop: 2 } },
            unmet.length > 3
              ? h('button', { type: 'button', style: S.button, onClick: () => setExpanded((v) => !v) },
                expanded ? t('collapse') : `${t('expand')}（${unmet.length}）`)
              : null,
            h('button', {
              type: 'button', style: S.button, disabled: busy, 'aria-busy': busy ? 'true' : undefined,
              onClick: () => { void recheck() },
            }, busy ? `⟳ ${t('checking')}` : t('recheck')),
            verdict?.checkedAt ? h('span', { style: { color: state.freshness?.stale ? '#E8B23A' : T.muted, fontSize: 11 } },
              `${new Date(verdict.checkedAt).toLocaleDateString()} ${new Date(verdict.checkedAt).toLocaleTimeString()} · ${state.freshness?.text ?? ''}`
                .replace(/\s+/g, ' ').trim()) : null,
            state.freshness?.stale && verdict?.checkedAt
              ? h('span', { style: { ...S.badge, color: '#E8B23A', borderColor: '#E8B23A' }, title: '这份账不是今天核的；过期不等于做错，但别把它当刚刚的结论' },
                `已 ${state.freshness.days > 0 ? `${state.freshness.days} 天` : state.freshness.text} 未对账`)
              : null,
          )
          : null,
        status
          ? h('div', { style: { color: status.kind === 'ok' ? T.ok : T.danger, fontSize: 11.5 } },
            `${status.kind === 'ok' ? '✓' : '✗'} ${status.text}`)
          : null,
        error ? h('div', { style: S.error }, error) : null,
      )
    }

    /* ---------------------- 输入框旁：打分与候选面板 ---------------------- */
    function ScoreHint(props) {
      const t = useLocale(props)
      const sessionId = props?.sessionId
      const inputActions = props?.inputActions
      const input = typeof props?.useInput === 'function' ? props.useInput((snapshot) => snapshot) : null
      const draft = typeof input?.draft === 'string' ? input.draft : ''
      const phase = input?.phase ?? 'plain'
      const [score, setScore] = useState(null)
      const [probe, setProbe] = useState(null)
      const [busy, setBusy] = useState(false)
      const [rewriting, setRewriting] = useState(false)
      const [error, setError] = useState(null)
      const [dismissed, setDismissed] = useState(null)
      // 补成之后草稿变明确、分数掉到提示线以下、整排按设计收起——但必须留一句回执，
      // 否则用户看到的就是「点一下，按钮和分数都没了」。
      const [notice, setNotice] = useState(null)
      const noticeTimer = useRef(null)
      const alive = useRef(true)

      useEffect(() => {
        alive.current = true
        return () => {
          alive.current = false
          if (noticeTimer.current) clearTimeout(noticeTimer.current)
        }
      }, [])

      useEffect(() => {
        const text = draft.trim()
        if (text === '') { setScore(null); setProbe(null); setError(null); return }
        // 纯本地计算：不依赖 HTTP（宿主对插件路由套了会话鉴权，裸 fetch 会 401）
        if (alive.current) { setScore(scoreRequest(text)); setError(null) }
      }, [draft, sessionId])

      const runProbe = useCallback(async () => {
        const text = draft.trim()
        if (text === '') return
        setBusy(true)
        setError(null)
        try {
          const data = await postJson('/probe', { sessionId, request: text })
          if (alive.current) setProbe(data ?? null)
        } catch (reason) {
          if (alive.current) setError(reason instanceof Error ? reason.message : String(reason))
        } finally {
          if (alive.current) setBusy(false)
        }
      }, [draft, sessionId])

      const useCandidate = useCallback((candidate) => {
        if (!inputActions?.setDraft) return
        const text = draft.trim()
        inputActions.setDraft(`${text}（${t('targetHint')}：${candidate.path}）`)
        setProbe(null)
        setDismissed(text)
      }, [draft, inputActions, t])

      const letPluginDecide = useCallback(() => {
        if (!inputActions?.setDraft) return
        const text = draft.trim()
        inputActions.setDraft(`${text} —— 目标你定，做完在答复末尾写「${t('hintTail')}：…」`)
        setProbe(null)
        setDismissed(text)
      }, [draft, inputActions, t])

      const rewrite = useCallback(async () => {
        const text = draft.trim()
        if (text === '' || !inputActions?.setDraft) return
        setRewriting(true)
        setError(null)
        const before = score?.raw
        try {
          const data = await postJson('/rewrite', { text, sessionId })
          if (!alive.current) return
          if (data?.ok) {
            inputActions.setDraft(String(data.text))
            setNotice(before ? `${t('rewritten')}（${t('scoreLabel')} ${before} → ${t('clearer')}）` : t('rewritten'))
            if (noticeTimer.current) clearTimeout(noticeTimer.current)
            noticeTimer.current = setTimeout(() => { if (alive.current) setNotice(null) }, 8000)
          } else {
            setError(String(data?.message ?? '改写没有结果'))
          }
        } catch (reason) {
          if (alive.current) setError(reason instanceof Error ? reason.message : String(reason))
        } finally {
          if (alive.current) setRewriting(false)
        }
      }, [draft, inputActions, sessionId, score, t])

      if (phase !== 'plain') return null
      if (dismissed !== null && dismissed === draft.trim()) return null
      const hasText = draft.trim() !== ''
      if (!hasText) return null
      const showScore = Boolean(score && score.band !== 'none' && score.raw > 0)
      if (!showScore) {
        const label = error
          ? `${t('scoreFailed')}：${error}`
          : score
            ? `${t('scoreLabel')} ${score.raw} · ${t('bandNone')}`
            : `${t('scoreLabel')} …`
        return h('div', { style: S.hintRow, 'data-dsh-plugin': 'dsh-reconcile' },
          h('span', { style: { color: error ? T.danger : T.muted, fontSize: 11 } }, label),
          notice ? h('span', { style: { color: T.ok, fontSize: 11.5 } }, `✓ ${notice}`) : null,
        )
      }

      const hits = (score.hits ?? []).filter((hit) => hit.delta > 0)
      const escalations = score.escalations ?? []
      const bandLabel = score.band === 'panel' ? t('probeAndAsk') : t('hintAsk')

      const candidates = probe?.candidates ?? []

      return h('div', { style: { ...S.hintRow, flexWrap: 'wrap' }, 'data-dsh-plugin': 'dsh-reconcile' },
        h('span', { style: S.badge, title: score.line ?? '' }, `${t('scoreLabel')} ${score.raw}`),
        h('span', { style: { color: T.muted, fontSize: 11.5 } },
          [...hits.map((hit) => `${hit.delta > 0 ? '+' : ''}${hit.delta} ${hit.label}`),
            ...escalations.map((e) => `〔${e.label}〕`)].join(' · ')),
        h('button', {
          type: 'button',
          style: score.band === 'panel' ? S.buttonPrimary : S.button,
          disabled: busy,
          onClick: () => { void runProbe() },
        }, busy ? t('loading') : bandLabel),
        h('button', { type: 'button', style: S.button, disabled: rewriting || !inputActions?.setDraft, onClick: () => { void rewrite() } },
          rewriting ? t('rewriting') : t('rewriteDraft')),
        notice
          ? h('span', { style: { color: T.ok, fontSize: 11.5, flex: '1 0 100%' } }, `✓ ${notice}`)
          : null,
        probe
          ? h('div', { style: S.panel },
            h('div', { style: { color: T.muted, fontSize: 11.5 } }, candidates.length > 0 ? t('probeTitle') : t('noCandidate')),
            ...candidates.map((candidate) => h('button', {
              key: candidate.path,
              type: 'button',
              style: S.candidate,
              onClick: () => useCandidate(candidate),
            },
            h('div', { style: S.candPath }, `${candidate.path}`),
            h('div', { style: S.candEvidence }, (candidate.evidence ?? []).join('；')),
            )),
            h('button', { type: 'button', style: { ...S.button, justifySelf: 'start' }, onClick: letPluginDecide }, t('letsDecide')),
          )
          : null,
        error ? h('span', { style: { ...S.error, flex: '1 0 100%' } }, error) : null,
      )
    }

    /**
     * 新会话（还没发第一条）用的紧凑版。
     *
     * 为什么要单独一个：composer.dock 在 hero 状态下整排不渲染（InputBar.tsx:596 的
     * `variant === 'composer' && input && sessionId`），所以第一次输入时轻提示会缺席——
     * 而那正是最需要它的时刻。`conversation.hero.options` 只在有 Session 的欢迎页渲染，
     * 就是这个缺口的位置。这里只给分值 + 「补成一句能执行的话」：
     * 探测候选需要会话与工作区上下文，进会话后再用完整面板。
     */
    function HeroHint(props) {
      const t = useLocale(props)
      const sessionId = props?.sessionId
      const inputActions = props?.inputActions
      const input = typeof props?.useInput === 'function' ? props.useInput((snapshot) => snapshot) : null
      const draft = typeof input?.draft === 'string' ? input.draft : ''
      const [score, setScore] = useState(null)
      const [rewriting, setRewriting] = useState(false)
      const [error, setError] = useState(null)
      const alive = useRef(true)

      useEffect(() => {
        alive.current = true
        return () => { alive.current = false }
      }, [])

      useEffect(() => {
        const text = draft.trim()
        if (text === '') { setScore(null); return }
        if (alive.current) setScore(scoreRequest(text))
      }, [draft, sessionId])

      const rewrite = useCallback(async () => {
        const text = draft.trim()
        if (text === '' || !inputActions?.setDraft) return
        setRewriting(true)
        setError(null)
        try {
          const data = await postJson('/rewrite', { text, sessionId })
          if (!alive.current) return
          if (data?.ok) inputActions.setDraft(String(data.text))
          else setError(String(data?.message ?? '改写没有结果'))
        } catch (reason) {
          if (alive.current) setError(reason instanceof Error ? reason.message : String(reason))
        } finally {
          if (alive.current) setRewriting(false)
        }
      }, [draft, inputActions, sessionId])

      if (!score) {
        // 紧凑版没有「有文字」这个中间变量（那是输入框下方那个组件的），这里直接从 draft 现算
        return String(draft ?? '').trim() !== ''
          ? h('span', { style: { color: T.muted, fontSize: 11 }, 'data-dsh-plugin': 'dsh-reconcile' }, `${t('scoreLabel')} …`)
          : null
      }
      // 与输入框下方那排保持同一规则：有文字就一定有一行读数，只是分数低时不带按钮。
      if (score.band === 'none' || score.raw <= 0) {
        return h('span', { style: { color: T.muted, fontSize: 11 }, 'data-dsh-plugin': 'dsh-reconcile' },
          `${t('scoreLabel')} ${score.raw} · ${t('bandNone')}`)
      }
      return h('div', { style: { display: 'inline-flex', alignItems: 'center', gap: 6 }, 'data-dsh-plugin': 'dsh-reconcile' },
        h('span', { style: S.badge, title: score.line ?? '' }, `${t('scoreLabel')} ${score.raw}`),
        h('button', {
          type: 'button', style: S.button, disabled: rewriting || !inputActions?.setDraft,
          onClick: () => { void rewrite() },
        }, rewriting ? t('rewriting') : t('rewriteDraft')),
        error ? h('span', { style: { color: T.danger, fontSize: 11 } }, error) : null,
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, dictionaries), 'dsh-reconcile: locale')
        ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
          name: 'conversation.chat.turnTail',
          id: 'dsh-reconcile',
          order: 30,
          locale: NS,
        }, guarded(ReconcileTail)))
        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'dsh-reconcile',
          order: 40,
          locale: NS,
        }, guarded(ScoreHint)))
        // 新会话（hero）状态下 composer.dock 不渲染，用这一格补上
        ctx.slots.inject('conversation.hero.options', () => ctx.slots.register({
          name: 'conversation.hero.options',
          id: 'dsh-reconcile',
          order: 10,
          locale: NS,
        }, guarded(HeroHint)))
      },
    }
  },
})
