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
    const API = '/api/dsh-reconcile'

    const zh = {
      title: '交账',
      unmetLine: '未达标',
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
      if (!response.ok) throw new Error(data?.message ?? data?.reason ?? `HTTP ${response.status}`)
      return data
    }

    async function getJson(path) {
      const response = await fetch(`${API}${path}`, { credentials: 'same-origin', headers: { accept: 'application/json' } })
      const text = await response.text()
      const data = text === '' ? {} : JSON.parse(text)
      if (!response.ok) throw new Error(data?.message ?? data?.reason ?? `HTTP ${response.status}`)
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

      const confirmManual = useCallback(async (itemId) => {
        if (!sessionId) return
        setBusy(true)
        setError(null)
        setStatus(null)
        try {
          await postJson('/manual', { sessionId, itemId, verdict: 'pass' })
          if (alive.current) setStatus({ kind: 'ok', text: `${itemId} · ${t('manualPass')}` })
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

      if (!state) return null
      const verdict = state.verdict
      const task = state.task
      if (!task && !(state.score && state.score.band === 'panel')) return null

      const results = Array.isArray(verdict?.results) ? verdict.results : []
      const needsSkeleton = Boolean(state.needsSkeleton)
      const unmet = results.filter((r) => r.verdict !== 'pass')
      const total = results.length
      const passed = total - unmet.length
      const zeroMet = total > 0 && unmet.length === 0 && !needsSkeleton

      const headline = task
        ? (needsSkeleton ? '未达标：清单未建' : `${t('unmetLine')}：${unmet.length} ${t('unitItem')}`)
        : `${t('scoreLabel')} ${state.score?.raw ?? 0}`

      return h('div', { style: S.wrap, 'data-dsh-plugin': 'dsh-reconcile' },
        h('div', { style: S.row },
          h('span', { style: { ...S.badge } }, t('title')),
          task
            ? h('span', { style: zeroMet ? S.headlineOk : S.headline, 'data-reconcile-headline': '1' }, headline)
            : h('span', { style: S.headline }, headline),
          task && total > 0
            ? h('span', { style: S.badge }, `${t('ledgerPrefix')}：${passed}/${total} ${t('pass')}`)
            : null,
          verdict?.stale ? h('span', { style: S.dangerBadge }, t('stale')) : null,
          state.tampered ? h('span', { style: S.dangerBadge }, 'evidence.json 被外部改过，已忽略') : null,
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
                item.evidence?.kind === 'manual' && item.verdict !== 'pass'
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
        state.quality ? h('div', { style: { color: T.muted, fontSize: 11.5 } }, `⚠ ${state.quality}`) : null,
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
            verdict?.checkedAt ? h('span', { style: { color: T.muted, fontSize: 11 } },
              new Date(verdict.checkedAt).toLocaleTimeString()) : null,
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
        let cancelled = false
        const timer = setTimeout(() => {
          void postJson('/score', { text, sessionId })
            .then((data) => { if (!cancelled && alive.current) { setScore(data?.score ?? null); setError(null) } })
            .catch(() => { /* 打分失败就静默：绝不打断输入 */ })
        }, 320)
        return () => { cancelled = true; clearTimeout(timer) }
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
        if (!score && !notice) return null
        // 分数低（或补成之后变明确）：不出按钮、不挡路，但**留一行只读读数**，
        // 让「这排为什么不在」永远有答案——否则看起来就是整块功能消失。
        return h('div', { style: S.hintRow, 'data-dsh-plugin': 'dsh-reconcile' },
          score
            ? h('span', { style: { color: T.muted, fontSize: 11 } },
              `${t('scoreLabel')} ${score.raw} · ${t('bandNone')}`)
            : null,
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
        let cancelled = false
        const timer = setTimeout(() => {
          void postJson('/score', { text, sessionId })
            .then((data) => { if (!cancelled && alive.current) setScore(data?.score ?? null) })
            .catch(() => { /* 打分失败静默 */ })
        }, 320)
        return () => { cancelled = true; clearTimeout(timer) }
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

      if (!score) return null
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
