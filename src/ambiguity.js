/**
 * 机制二：含糊度打分（零模型调用，纯启发式）。
 *
 * 设计原则：
 * - 分值表与产品规格一一对应，每项命中/未命中都留痕，便于回看「为什么这次打断/没打断」。
 * - 只有 raw 分来自分值表；分档（不打断 / 轻提示 / 弹面板）额外允许两条**显式、可关**的升级规则。
 *   升级不改 raw 分，只在日志里单列，保证分值表本身不被偷偷加权。
 */

/** 分值表。delta 就是规格里写的数，改动这里必须同步改 README。 */
export const SIGNALS = Object.freeze([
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

/** 明确的祈使写动作：出现它，句子就不是「只读问句」。 */
const RE_IMPERATIVE = /(改成|改为|换成|替换成|删掉|删除|去掉|新增|生成|重构|创建|新建|搭建|合并|整理|清理|修复|补充|更新|调整|接入|做个|做一个|写个|写一个|画个|帮我把|请把|麻烦把|^把|^将)/u

const RE_DELIVERABLE = /(\.(md|markdown|txt|tsx?|jsx?|mjs|cjs|css|scss|less|json|ya?ml|toml|py|go|rs|java|kt|vue|svelte|html?|sql|sh|ps1|bat|png|jpe?g|webp|svg|pdf|docx?|xlsx?|pptx?)\b)/iu
const RE_DELIVERABLE_ZH = /(表格|幻灯片|演示文稿|截图|流程图|示意图|架构图|思维导图|简历|合同|周报|月报|报告|手册|说明书)/u

const RE_ACCEPTANCE = /(能跑通|跑得通|跑通|通过测试|测试通过|全部通过|不报错|不超过\s*\d+|不少于\s*\d+|至少\s*\d+|最多\s*\d+|必须包含|必须含|不得出现|不能出现|不要出现|验收|断言|覆盖率|无警告|零警告|可复现|可回滚)/u

const RE_TARGET_NUMBER = /\d/u
const RE_TARGET_PATH = /([A-Za-z0-9_.\-]+[\\/])?[A-Za-z0-9_.\-]+\.(md|markdown|txt|tsx?|jsx?|mjs|cjs|css|scss|less|json|ya?ml|toml|py|go|rs|java|kt|vue|svelte|html?|sql|sh|ps1|bat|png|jpe?g|webp|svg|pdf|docx?|xlsx?|pptx?)\b/iu
const RE_TARGET_QUOTED = /「[^」]{1,60}」|"[^"\n]{1,60}"|`[^`\n]{1,60}`/u
const RE_TARGET_CHANGE = /(改成|改为|换成|替换成|变成|写成|输出为|的格式|第\s*[一二三四五六七八九十百\d]+\s*(行|条|段|章|节|个))/u

/** 常见英文词：命中任意一个就不判乱码，避免误伤 "fix the login bug" 这类正常英文请求。 */
const RE_COMMON_WORD = /(?:^|[^a-z])(the|a|an|is|are|was|be|to|of|and|or|for|in|on|at|by|with|from|into|please|help|fix|add|remove|delete|update|change|make|create|build|test|run|check|find|show|open|close|explain|why|how|what|where|which|who|this|that|these|those|page|file|code|bug|error|feature|window|report|data|list|new|old|not|no|yes|do|does|can|should|need|want|use|using|let|get|set|put|it|its|my|your|our|we|you|i|me|he|she|they|them|when|then|than|also|just|only|more|less|all|any|some|one|two|three|first|last|next|now|after|before|about|over|under|between|through|during|because|but|if|else|so|as|up|down|out|off)(?![a-z])/iu

const RE_HAS_CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/u

/**
 * 疑似乱码 / 无实际意图。
 * 判据（全部满足才算）：没有中文、没有常见英文词、字母数 ≥ 8，
 * 且字符多样性 < 0.5 或元音比例 < 0.25。
 * 目的只是让读数诚实（+15，不足以打断），不是替用户判断。
 */
export function looksGibberish(text) {
  const source = String(text ?? '').trim()
  if (source === '') return false
  if (RE_HAS_CJK.test(source)) return false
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

/** 记多少「字数」：去掉空白与纯标点。中文一个字算 1。 */
export function contentLength(text) {
  return Array.from(String(text ?? '').replace(/[\s\u3000]/gu, '').replace(/[，。！？、；：""''（）《》【】,.;:!?'"()<>\[\]]/gu, '')).length
}

/** 提取「可定位目标」：数字、文件名/路径、引号内的具体值、「改成 X」形式、行号。 */
export function extractTargets(text) {
  const s = String(text ?? '')
  const targets = []
  for (const m of s.matchAll(new RegExp(RE_TARGET_PATH, 'giu'))) targets.push({ kind: 'path', value: m[0] })
  for (const m of s.matchAll(new RegExp(RE_TARGET_QUOTED, 'gu'))) targets.push({ kind: 'quoted', value: m[0] })
  if (RE_TARGET_NUMBER.test(s)) targets.push({ kind: 'number', value: (s.match(/\d+(?:\.\d+)?/u) ?? [''])[0] })
  if (RE_TARGET_CHANGE.test(s)) targets.push({ kind: 'change', value: (s.match(RE_TARGET_CHANGE) ?? [''])[0] })
  return targets
}

/** 粗略判断「目标文件数」：点名路径/文件名去重计数；没点名算不确定。 */
/** 批量写：出现这些词就是「目标文件数 > 3 或不确定」的强信号。 */
const RE_BATCH = /(那批|这批|一批|所有|全部|每个|各个|这些文件|那些文件|都改|全改|批量|遍历|整个目录)/u

export function targetFileCount(text) {
  const paths = new Set()
  for (const m of String(text ?? '').matchAll(new RegExp(RE_TARGET_PATH, 'giu'))) paths.add(m[0].toLowerCase())
  return paths.size
}

export function isBatchRequest(text) {
  return RE_BATCH.test(String(text ?? ''))
}

/** 中文友好 bigram 集合，用于「主题重合但目标不同」。 */
function bigrams(text) {
  const s = String(text ?? '').replace(/[\s\u3000，。！？、；：""''（）《》【】,.;:!?'"()<>]/gu, '')
  const chars = Array.from(s)
  const out = new Set()
  for (let i = 0; i < chars.length - 1; i++) out.add(chars[i] + chars[i + 1])
  return out
}

function jaccard(a, b) {
  if (a.size === 0 || b.size === 0) return 0
  let inter = 0
  for (const v of a) if (b.has(v)) inter++
  return inter / (a.size + b.size - inter)
}

/** 两段文本的主题相似度（中文 bigram Jaccard）。用于「同一件事又提了一次」的返工判定。 */
export function textSimilarity(a, b) {
  const left = bigrams(a)
  const right = bigrams(b)
  if (left.size === 0 || right.size === 0) return 0
  return jaccard(left, right)
}

/**
 * 主入口。
 * @param {string} text 用户这次请求的原文
 * @param {object} [context]
 * @param {string[]} [context.recentTexts] 最近几轮用户请求（最近的在前或后都行）
 * @param {number} [context.reworkCount] 该用户同类请求的返工记录次数
 * @returns {{
 *   raw: number, value: number, band: 'none'|'hint'|'panel',
 *   hits: Array<{id:string,label:string,delta:number}>,
 *   escalations: Array<{id:string,label:string,reason:string}>,
 *   chars: number, write: boolean, readOnly: boolean,
 *   zeroTargetWrite: boolean, deicticReference: boolean,
 *   targets: Array<{kind:string,value:string}>
 * }}
 */
export function scoreRequest(text, context = {}) {
  const source = String(text ?? '')
  const hits = []
  const escalations = []

  if (source.trim() === '') {
    return {
      raw: 0, value: 0, band: 'none', hits: [], escalations: [], chars: 0,
      write: false, readOnly: false, zeroTargetWrite: false, deicticReference: false,
      targets: [], hintThreshold: numberOr(context.hintThreshold, 40), panelThreshold: numberOr(context.panelThreshold, 70),
    }
  }

  // 「怎么实现」这类问句是只读；「实现一个登录页」是写。问句里出现明确的祈使写动作时不算只读。
  const readonlyQuery = RE_READONLY.test(source) && !RE_IMPERATIVE.test(source)
  const write = !readonlyQuery && (RE_WRITE.test(source) || RE_WRITE_BARE.test(source))
  const readOnly = !write && RE_READONLY.test(source)
  const targets = extractTargets(source)
  const fileCount = targetFileCount(source)
  const hasCriterion = targets.some((t) => t.kind === 'path' || t.kind === 'number' || t.kind === 'change')
  const chars = contentLength(source)
  const deicticReference = RE_DEICTIC.test(source)

  const push = (id, when) => {
    if (!when) return
    const s = SIGNAL_BY_ID.get(id)
    hits.push({ id, label: s.label, delta: s.delta })
  }

  push('deictic', deicticReference)
  push('noCriterion', !hasCriterion)
  const batch = isBatchRequest(source)
  push('wideWrite', write && (batch || fileCount > 3 || (fileCount === 0 && !hasCriterion)))
  push('topicShift', detectTopicShift(source, context.recentTexts ?? []))
  push('reworkHistory', (context.reworkCount ?? 0) > 0)
  push('tooShort', chars > 0 && chars < 12)
  push('gibberish', looksGibberish(source))
  push('namedDeliverable', RE_DELIVERABLE.test(source) || RE_DELIVERABLE_ZH.test(source))
  push('acceptanceWords', RE_ACCEPTANCE.test(source))
  push('readOnly', readOnly)

  const raw = clamp(hits.reduce((sum, h) => sum + h.delta, 0), 0, 100)

  // —— 两条显式升级规则（不改 raw；默认开，可配置关）——
  const zeroTargetWrite = write && !hasCriterion && fileCount === 0
  const esEnabled = context.escalations ?? { zeroTargetWrite: true, deicticReference: true }
  if (esEnabled.zeroTargetWrite !== false && zeroTargetWrite && !deicticReference) {
    escalations.push({
      id: 'zeroTargetWrite',
      label: '零目标写操作',
      reason: '是写操作，但没点名任何文件/数字/「改成X」形式的具体目标',
    })
  }
  if (esEnabled.deicticReference !== false && deicticReference && raw >= (context.hintThreshold ?? 40)) {
    escalations.push({
      id: 'deicticReference',
      label: '指代 + 已达提示线',
      reason: '用指代词指向某个东西，且含糊度已过提示线：必须先核事实再问，不能直接动手',
    })
  }

  const hintThreshold = numberOr(context.hintThreshold, 40)
  const panelThreshold = numberOr(context.panelThreshold, 70)
  let band = 'none'
  if (raw > panelThreshold) band = 'panel'
  else if (raw >= hintThreshold) band = 'hint'
  if (escalations.length > 0) band = 'panel'

  return {
    raw,
    value: raw,
    band,
    hits,
    escalations,
    chars,
    write,
    readOnly,
    zeroTargetWrite,
    deicticReference,
    targets,
    hintThreshold,
    panelThreshold,
  }
}

function detectTopicShift(text, recentTexts) {
  if (!Array.isArray(recentTexts) || recentTexts.length === 0) return false
  const mine = bigrams(text)
  if (mine.size < 2) return false
  for (const prev of recentTexts.slice(-4)) {
    if (typeof prev !== 'string' || prev.length === 0) continue
    if (jaccard(mine, bigrams(prev)) < 0.34) continue
    // 主题重合，但这次的可定位目标与上一轮不同 → 算「主题重合但目标不同」
    const prevTargets = new Set(extractTargets(prev).map((t) => `${t.kind}:${t.value}`))
    const mineTargets = new Set(extractTargets(text).map((t) => `${t.kind}:${t.value}`))
    if (prevTargets.size === 0 && mineTargets.size === 0) continue
    let same = 0
    for (const t of mineTargets) if (prevTargets.has(t)) same++
    if (same === 0) return true
  }
  return false
}

function numberOr(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function clamp(n, lo, hi) {
  return Math.max(lo, Math.min(hi, n))
}

/** 一行可读的构成，用于注入会话日志 / 回看。 */
export function formatScore(result) {
  if (!result) return '含糊度：无'
  const parts = result.hits.map((h) => `${h.delta > 0 ? '+' : ''}${h.delta} ${h.label}`)
  const body = parts.length > 0 ? parts.join(' · ') : '无信号'
  const esc = result.escalations.length > 0 ? ` 〔升级：${result.escalations.map((e) => e.label).join('、')}〕` : ''
  const band = { none: '不打断', hint: '轻提示', panel: '弹面板' }[result.band] ?? result.band
  return `含糊度 ${result.raw}（${body}）${esc} → ${band}`
}

export function bandOf(value, hintThreshold = 40, panelThreshold = 70) {
  if (value > panelThreshold) return 'panel'
  if (value >= hintThreshold) return 'hint'
  return 'none'
}
