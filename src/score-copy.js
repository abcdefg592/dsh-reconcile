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
