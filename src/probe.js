/**
 * 机制一：先核事实，再问意图。
 *
 * 关键约束：**没有证据的候选不许出现**。候选 = 工作区里真实存在、且至少有一条具体证据
 * （git 近期改动 / 按 mtime 排进前列 / 本会话被引用过 / 命中页面目录与路由表）的路径。
 * 一条证据都没有就退化成开放问题。
 */

export const MAX_CANDIDATES = 3
export const FALLBACK_OPTION = '我不知道，你替我定'
export const MAX_OPTIONS = 4

const IGNORE_DIRS = new Set([
  '.git', 'node_modules', '.pnpm-store', '.next', '.nuxt', '.output', 'dist', 'build', 'out',
  '.venv', 'venv', '__pycache__', '.cache', '.turbo', 'coverage', 'target', '.idea', '.vscode',
  '.drawai-cache', '.drawai-motion',
])

const PAGE_DIR_HINTS = ['pages', 'app', 'views', 'routes', 'router', 'screens', 'src/pages', 'src/app', 'src/views']
const ROUTE_FILE_RE = /(^|\/)(next\.config|vite\.config|nuxt\.config|router\.(t|j)sx?|routes?\.(t|j)sx?|menu\.(t|j)sx?)$/iu
const PATH_LIKE_RE = /((?:[A-Za-z]:)?[\\/])?([\w.\-@]+\/)*[\w.\-@]+\.[A-Za-z0-9]{1,8}\b/gu

const STOPWORDS = new Set([
  '帮我', '一下', '那个', '这个', '上次', '这份', '那份', '还是', '然后', '现在', '可以', '怎么', '什么',
  '一个', '一些', '我们', '你们', '他们', '就是', '不要', '需要', '应该', '页面', '文件', '东西', '地方',
])

export function stamp(now) {
  return new Date(now).toISOString()
}

/** 相对时间，人话。 */
export function humanAgo(then, now = Date.now()) {
  const delta = Math.max(0, now - then)
  const min = Math.round(delta / 60000)
  if (min < 2) return '刚刚改过'
  if (min < 60) return `${min} 分钟前改过`
  const hours = Math.round(min / 60)
  if (hours < 24 && new Date(then).toDateString() === new Date(now).toDateString()) return `${hours} 小时前改过`
  const diffDays = Math.floor((new Date(now).setHours(0, 0, 0, 0) - new Date(then).setHours(0, 0, 0, 0)) / 86400000)
  if (diffDays === 1) return '昨天改过'
  if (diffDays > 1 && diffDays < 30) return `${diffDays} 天前改过`
  return `${new Date(then).toISOString().slice(0, 10)} 改过`
}

/** 从一段文本里抠出像路径的东西（用于「本会话被引用过 N 次」）。 */
export function extractPaths(text) {
  const out = new Set()
  const source = String(text ?? '')
  for (const m of source.matchAll(new RegExp(PATH_LIKE_RE, 'gu'))) {
    const value = m[0].replace(/^["'`(]+|["'`)]+$/gu, '')
    if (value.length < 3 || value.length > 260) continue
    if (/^https?:/iu.test(value)) continue
    out.add(value.replace(/\\/gu, '/'))
  }
  return [...out]
}

function pathTokens(p) {
  return String(p)
    .toLowerCase()
    .replace(/\\/gu, '/')
    .split(/[/.]/u)
    .filter((t) => t.length > 0 && !/^(src|lib|app|pages|index|main|test|tests|node_modules)$/u.test(t))
}

/** 请求里出现的「内容词」：ASCII 词 + 中文二元组。 */
export function requestTokens(text) {
  const s = String(text ?? '').toLowerCase()
  const tokens = new Set()
  for (const m of s.matchAll(/[a-z0-9][a-z0-9_.\-]{1,}/gu)) {
    if (!STOPWORDS.has(m[0])) tokens.add(m[0])
  }
  const zh = s.replace(/[^\u4e00-\u9fa5]/gu, '')
  for (const word of STOPWORDS) {
    if (zh.includes(word)) tokens.add(word === '页面' ? 'page' : word)
  }
  for (let i = 0; i < zh.length - 1; i++) {
    const bg = zh.slice(i, i + 2)
    if (!STOPWORDS.has(bg)) tokens.add(bg)
  }
  return tokens
}

/**
 * 给每个候选路径算分。只有贴到证据的路径才会得到分数。
 * @param {string} request
 * @param {object} facts collectFacts 的结果
 */
export function rankCandidates(request, facts) {
  const tokens = requestTokens(request)
  const scored = new Map()

  const ensure = (path) => {
    const key = String(path).replace(/\\/gu, '/')
    if (!scored.has(key)) scored.set(key, { path: key, score: 0, evidence: [], sources: new Set() })
    return scored.get(key)
  }

  const add = (path, points, line, source) => {
    if (!path) return
    const entry = ensure(path)
    entry.score += points
    entry.sources.add(source)
    if (line && !entry.evidence.includes(line)) entry.evidence.push(line)
  }

  // git 最近改动：按提交新旧分档（最新的 5 分，逐级递减），别让「很久以前改过一次」和「昨天刚改」等价。
  ;(facts.gitRecent ?? []).forEach((item, index) => {
    const points = Math.max(1, 5 - Math.floor(index / 3))
    add(item.path, points, `git 最近改动（${item.when ?? '未知时间'}${item.subject ? `，${item.subject}` : ''}）`, 'git')
  })
  for (const item of facts.gitStatus ?? []) {
    add(item.path, 4, `工作区未提交改动（${item.status}）`, 'git')
  }
  ;(facts.recentByMtime ?? []).forEach((item, index) => {
    const points = index === 0 ? 4 : index < 3 ? 3 : index < 10 ? 2 : 0
    if (points === 0) return
    add(item.path, points, `按修改时间排第 ${index + 1}（${humanAgo(item.mtimeMs, facts.now)}）`, 'mtime')
  })
  // 会话引用只统计用户原话（助手自己的工具调用不该抬高候选权重），所以权重压一档。
  // 另外必须真的存在：聊天里顺手打出的文件名/网址不算「用户指过这个文件」。
  for (const item of facts.sessionPaths ?? []) {
    if (item.exists === false) continue
    add(item.path, item.count >= 2 ? 4 : 2, `本会话被引用过 ${item.count} 次`, 'session')
  }
  // 命中页面目录/路由表只是弱证据：它说明「这是页面」，不说明「就是这一个」。
  for (const item of facts.routeHints ?? []) {
    add(item.path, 1, `命中${item.kind === 'page' ? '页面目录' : '路由表'}（${item.route ?? item.path}）`, 'route')
  }

  // 与请求的字面相关度：命中越多分越高；完全不相关的候选直接淘汰。
  const out = []
  for (const entry of scored.values()) {
    let affinity = 0
    const lower = entry.path.toLowerCase()
    for (const token of tokens) {
      if (token.length < 2) continue
      if (lower.includes(token)) affinity += 2
      else if (pathTokens(entry.path).some((t) => t.includes(token) || token.includes(t))) affinity += 1
    }
    // 请求里说「页面」→ 目录/扩展名相关的候选加分
    if (/页面|page|界面|首页/iu.test(request) && /(^|\/)(pages|app|views|screens)\//iu.test(entry.path)) affinity += 3
    if (/数据|表格|df|数据表/iu.test(request) && /\.(csv|tsv|json|xlsx?|parquet)$/iu.test(entry.path)) affinity += 3
    if (entry.evidence.length === 0) continue
    // 相关性门槛（两轮 review 之后收紧到这里）：
    // 「最近改过 / 最近提交 / 本会话提到过」都只能说明**它新或我说过它**，不能说明它就是用户指的那个东西；
    // 本会话提到过尤其不干净——助手自己读过的文件也会出现在会话里。
    // 所以唯一能单独成立的相关性证据是：请求字面命中（affinity > 0）。
    // session / git / mtime 只给命中了的候选加权，永远不能自己把候选抬进名单。
    if (affinity <= 0) continue
    const total = entry.score + affinity
    if (total <= 0) continue
    out.push({ ...entry, score: total, affinity, sources: [...entry.sources] })
  }

  out.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
  return out.slice(0, MAX_CANDIDATES)
}

/**
 * 把候选变成可点选的问题。
 * @param {string} request
 * @param {Array} candidates rankCandidates 的结果
 */
export function buildQuestion(request, candidates) {
  const usable = (candidates ?? []).filter((c) => c.evidence.length > 0).slice(0, MAX_CANDIDATES)
  if (usable.length === 0) {
    return {
      mode: 'open',
      header: '要改哪个？',
      question: `我在工作区里没找到能对得上的东西，所以不猜。你指的是哪个文件/页面？（可以直接贴路径）`,
      options: [
        { label: '我贴路径给你', description: '你提供具体路径，我再动手' },
        { label: FALLBACK_OPTION, description: '我按最合理的判断直接做，做完在答复末尾写清楚我按什么理解做的' },
      ],
    }
  }
  const options = usable.map((c, index) => ({
    label: `${String.fromCharCode(65 + index)}. ${c.path}`,
    description: c.evidence.join('；'),
  }))
  options.push({ label: FALLBACK_OPTION, description: '我按最合理的判断直接做，做完在答复末尾写清楚我按什么理解做的' })
  return {
    mode: 'candidates',
    header: '我猜是这几个',
    question: `你说的是哪个？（原话：「${String(request).trim().slice(0, 60)}」）`,
    options: options.slice(0, MAX_OPTIONS),
    candidates: usable,
  }
}

/** 候选的证据原文，用于 UI / 日志里贴出来。 */
export function formatCandidates(candidates) {
  if (!candidates || candidates.length === 0) return '（没有带证据的候选）'
  return candidates
    .map((c, i) => `${String.fromCharCode(65 + i)}. ${c.path} —— ${c.evidence.join('；')}`)
    .join('\n')
}

/* ------------------------------------------------------------------ */
/* 事实采集：全部通过 io 注入，方便离线单测                            */
/* ------------------------------------------------------------------ */

const MAX_WALK = 4000
const MAX_DEPTH = 6

/**
 * @param {object} io
 * @param {string} io.cwd
 * @param {(cmd:string, opts:object)=>Promise<{exitCode:number,stdout:string,stderr:string}>} io.exec
 * @param {(dir:string)=>Promise<Array<{name:string,isDir:boolean}>>} io.list
 * @param {(path:string)=>Promise<{mtimeMs:number,size:number,isDir:boolean}>} io.stat
 * @param {()=>Array<{path:string,count:number}>} [io.sessionPaths]
 * @param {number} [io.now]
 */
export async function collectFacts(io) {
  const now = io.now ?? Date.now()
  const facts = {
    cwd: io.cwd,
    now,
    gitRecent: [],
    gitStatus: [],
    recentByMtime: [],
    sessionPaths: [],
    routeHints: [],
    probes: {},
  }

  // 本会话提到过的路径：必须真的存在于工作区（URL/IP/拼错的文件名都不是证据），
  // 否则 probe 会退化成「把你聊天里出现过的词都当候选」。
  for (const item of io.sessionPaths?.() ?? []) {
    const p = String(item?.path ?? '').trim()
    if (!p || p.length < 3) continue
    if (/^[a-z][a-z0-9+.-]*:\/\//iu.test(p) || /^\d+\.\d+\.\d+\.\d+$/u.test(p)) continue
    let exists = false
    let isDir = false
    try {
      const abs = /^([A-Za-z]:)?[\\/]/u.test(p) ? p : io.join(io.cwd, p)
      const info = await io.stat?.(abs)
      // statOf 返回 { isDir, mtimeMs, size }：这里曾经调 info.isDirectory()（不存在），
      // 结果目录也被当成「存在的文件」。
      isDir = Boolean(info?.isDir === true || info?.isDirectory === true)
      exists = Boolean(info) && !isDir
    } catch { exists = false }
    facts.sessionPaths.push({ ...item, path: p.replace(/\\/gu, '/'), exists, isDir })
  }

  // 1) git：最近改动的文件
  if (typeof io.exec === 'function') {
    try {
      const log = await io.exec('git log -n 20 --name-only --pretty=format:%cI%x09%s', { cwd: io.cwd, timeoutMs: 20000 })
      if (log && log.exitCode === 0) {
        let when = null
        let subject = null
        for (const line of String(log.stdout ?? '').split('\n')) {
          const m = /^(\d{4}-\d{2}-\d{2}T[\d:.]+[+-]\d{2}:?\d{2})\t(.*)$/u.exec(line.trim())
          if (m) { when = m[1]; subject = m[2].slice(0, 60); continue }
          const path = line.trim()
          if (!path || !when) continue
          if (facts.gitRecent.some((g) => g.path === path)) continue
          facts.gitRecent.push({ path, when, subject })
          if (facts.gitRecent.length >= 40) break
        }
        facts.probes.git = { ok: true, count: facts.gitRecent.length }
      } else {
        facts.probes.git = { ok: false, error: (log?.stderr ?? 'git log 失败').slice(0, 200) }
      }
      const status = await io.exec('git status --porcelain', { cwd: io.cwd, timeoutMs: 20000 })
      if (status && status.exitCode === 0) {
        for (const line of String(status.stdout ?? '').split('\n')) {
          const m = /^\s*([A-Z?]{1,2})\s+(.+)$/u.exec(line)
          if (!m) continue
          facts.gitStatus.push({ status: m[1], path: m[2].trim() })
          if (facts.gitStatus.length >= 40) break
        }
      }
    } catch (error) {
      facts.probes.git = { ok: false, error: String(error?.message ?? error).slice(0, 200) }
    }
  } else {
    facts.probes.git = { ok: false, error: '没有命令执行能力' }
  }

  // 2) 按 mtime 排的前 10 个文件
  if (typeof io.list === 'function' && typeof io.stat === 'function') {
    try {
      const found = []
      const walk = async (dir, depth) => {
        if (depth > MAX_DEPTH || found.length > MAX_WALK) return
        let entries
        try {
          entries = await io.list(dir)
        } catch {
          return
        }
        for (const entry of entries) {
          if (found.length > MAX_WALK) return
          if (entry.isDir) {
            if (IGNORE_DIRS.has(entry.name) || entry.name.startsWith('.')) continue
            await walk(io.join(dir, entry.name), depth + 1)
            continue
          }
          const full = io.join(dir, entry.name)
          try {
            const st = await io.stat(full)
            if (st.isDir) continue
            found.push({ path: io.relative ? io.relative(full) : full, mtimeMs: st.mtimeMs, size: st.size })
          } catch {
            // 单个文件 stat 失败不影响全局
          }
        }
      }
      await walk(io.cwd, 0)
      found.sort((a, b) => b.mtimeMs - a.mtimeMs)
      facts.recentByMtime = found.slice(0, 10)
      facts.probes.mtime = { ok: true, scanned: found.length }
    } catch (error) {
      facts.probes.mtime = { ok: false, error: String(error?.message ?? error).slice(0, 200) }
    }
  } else {
    facts.probes.mtime = { ok: false, error: '没有目录遍历能力' }
  }

  // 3) 页面目录与路由表
  if (typeof io.list === 'function') {
    try {
      const candidates = new Set()
      for (const item of facts.recentByMtime) candidates.add(item.path)
      for (const item of facts.gitRecent) candidates.add(item.path)
      for (const p of candidates) {
        if (ROUTE_FILE_RE.test(p)) facts.routeHints.push({ kind: 'route', path: p, route: p })
      }
      for (const item of facts.recentByMtime) {
        const p = String(item.path).replace(/\\/gu, '/')
        if (PAGE_DIR_HINTS.some((hint) => p.toLowerCase().includes(hint))) {
          const name = p.split('/').pop().replace(/\.[^.]+$/u, '')
          if (!/^(index|_app|_document|layout|template)$/u.test(name)) {
            facts.routeHints.push({ kind: 'page', path: p, route: `/${name}` })
          }
        }
      }
      facts.probes.routes = { ok: true, count: facts.routeHints.length }
    } catch (error) {
      facts.probes.routes = { ok: false, error: String(error?.message ?? error).slice(0, 200) }
    }
  }

  return facts
}
/* ------------------------------------------------------------------ */
/* 任务维度提问（intake）：按任务类型问「效果」而不只问「哪个目标」      */
/* ------------------------------------------------------------------ */

/**
 * 任务类型与要问的维度。
 * 目的：用户说「做一段一分钟的动画」时，真正卡住执行的不是文件路径，是**风格/节奏/用途**；
 * 只问「你指哪个文件」等于没问。这里给每种类型固定 2 个高价值维度，最多问 3 个问题（含目标）。
 */
const TASK_KINDS = [
  {
    kind: 'animation',
    label: '动画/视频',
    test: /(动画|动画片|短片|宣传片|视频|mv|motion|animat|render|镜头|分镜)/iu,
    dimensions: [
      {
        id: 'style',
        label: '风格',
        question: '风格上想要哪一种？',
        options: [
          { label: '粗描边贴纸', description: '白底、粗黑边、撞色贴纸感，适合科普' },
          { label: '扁平矢量', description: '纯色块 + 几何形状，干净利落' },
          { label: '手绘线条', description: '线条逐笔生成，偏解释性' },
          { label: '写实质感', description: '接近实拍/CGI，成本最高' },
        ],
      },
      {
        id: 'pacing',
        label: '节奏与时长',
        question: '节奏想怎么走？（时长按你原话，这里只定节奏）',
        options: [
          { label: '轻快，多切点', description: '信息密度高，适合短视频' },
          { label: '张弛有度，几处长镜', description: '有呼吸，适合叙事' },
          { label: '一镜到底', description: '连续运镜，不切镜' },
        ],
      },
    ],
  },
  {
    kind: 'page',
    label: '页面/界面',
    test: /(页面|网页|首页|界面|ui|ux|布局|组件|表单|弹窗|看板|dashboard|landing)/iu,
    dimensions: [
      {
        id: 'look',
        label: '视觉方向',
        question: '视觉上想往哪边靠？',
        options: [
          { label: '留白极简', description: '大面积留白，弱边框' },
          { label: '信息密集', description: '表格/列表优先，工具感' },
          { label: '品牌感强', description: '有主色与图形语言' },
        ],
      },
      {
        id: 'device',
        label: '适配目标',
        question: '主要在什么尺寸上验收？',
        options: [
          { label: '375px 手机优先', description: '移动端先做，桌面跟随' },
          { label: '1440px 桌面优先', description: '桌面先做，移动端可用即可' },
          { label: '两者都要', description: '双端都要过验收' },
        ],
      },
    ],
  },
  {
    kind: 'doc',
    label: '文档/内容',
    test: /(文档|报告|周报|月报|简历|合同|手册|说明书|文案|文章|ppt|幻灯片|演示|doc|xlsx|表格)/iu,
    dimensions: [
      {
        id: 'audience',
        label: '受众',
        question: '这份东西给谁看？',
        options: [
          { label: '给同事/合作方', description: '简洁、结论先行' },
          { label: '给上级/客户', description: '正式、附依据' },
          { label: '给自己', description: '要点齐即可' },
        ],
      },
      {
        id: 'length',
        label: '篇幅',
        question: '篇幅大概多少？',
        options: [
          { label: '一页纸', description: '控制在一屏/单页' },
          { label: '3~5 页', description: '够展开论证' },
          { label: '不限，按内容来', description: '完整优先' },
        ],
      },
    ],
  },
  {
    kind: 'code',
    label: '代码改动',
    test: /(函数|方法|接口|api|重构|修|bug|报错|异常|测试|单测|依赖|性能|typescript|python|javascript|react)/iu,
    dimensions: [
      {
        id: 'scope',
        label: '改动范围',
        question: '允许改多大范围？',
        options: [
          { label: '只改这个文件', description: '尽量不扩散' },
          { label: '可以动相邻模块', description: '允许顺带整理调入点' },
          { label: '可以重构这一块', description: '结构性问题一次改干净' },
        ],
      },
      {
        id: 'verify',
        label: '验收方式',
        question: '怎么算改好了？',
        options: [
          { label: '现有测试跑通', description: '不新增测试' },
          { label: '补一条能复现的测试', description: '先红后绿' },
          { label: '我手动验证', description: '你给验证步骤即可' },
        ],
      },
    ],
  },
]

/** 通用兜底：认不出类型时问「交付物形态 + 验收标准」。 */
const GENERIC_DIMENSIONS = [
  {
    id: 'deliverable',
    label: '交付物',
    question: '最后要交给你什么？',
    options: [
      { label: '直接改代码', description: '在工作区里动文件' },
      { label: '给我一份文档', description: 'Markdown / 表格' },
      { label: '只要结论/方案', description: '不落盘' },
    ],
  },
  {
    id: 'accept',
    label: '验收标准',
    question: '做到什么程度算完成？',
    options: [
      { label: '能跑通即可', description: '功能可用' },
      { label: '要过现有测试', description: '命令退出码 0' },
      { label: '要能复现验证', description: '我按你说的步骤能验' },
    ],
  },
]

const DIMENSION_LABELS = new Map()
for (const kind of TASK_KINDS) for (const dim of kind.dimensions) DIMENSION_LABELS.set(dim.id, dim.label)
for (const dim of GENERIC_DIMENSIONS) DIMENSION_LABELS.set(dim.id, dim.label)

/** 识别任务类型；认不出返回 generic。 */
export function detectTaskKind(text) {
  const source = String(text ?? '')
  for (const kind of TASK_KINDS) {
    if (kind.test.test(source)) return { kind: kind.kind, label: kind.label, dimensions: kind.dimensions }
  }
  return { kind: 'generic', label: '通用', dimensions: GENERIC_DIMENSIONS }
}

/** 该任务要问的维度问题（最多 2 个，加上目标问题总共不超过 3 个）。 */
export function buildIntakeQuestions(text) {
  const detected = detectTaskKind(text)
  return detected.dimensions.slice(0, 2).map((dim) => ({
    id: dim.id,
    header: dim.label,
    question: dim.question,
    options: dim.options.map((option) => ({ label: option.label, description: option.description })),
  }))
}

/**
 * 把「原始请求 + 用户答案 + 选中的候选目标」拼成一段可直接执行的补全提示词。
 * @param {string} request 用户原话
 * @param {Array<{id: string, answer: string}>} answers 维度答案
 * @param {Array<{path: string}>} chosen 选中的目标（可为空）
 * @returns {string}
 */
export function composePrompt(request, answers = [], chosen = []) {
  const base = String(request ?? '').trim()
  const parts = []
  const target = chosen.map((c) => String(c?.path ?? '')).filter(Boolean)
  if (target.length > 0) parts.push(`目标：${target.slice(0, 3).join('、')}`)
  for (const item of answers) {
    const answer = String(item?.answer ?? '').trim()
    if (answer === '') continue
    const label = DIMENSION_LABELS.get(String(item?.id ?? '')) ?? String(item?.id ?? '补充')
    parts.push(`${label}：${answer}`)
  }
  if (parts.length === 0) return base
  const body = base === '' ? '' : `${base}。`
  return `${body}补充确认 —— ${parts.join('；')}。按以上要求执行；完成后逐条对照验收。`
}
