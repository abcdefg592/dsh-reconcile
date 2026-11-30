/**
 * 客户端冒烟测试：在桩环境里执行 client.js 的 apply()，再把三个组件各渲染几遍。
 *
 * 存在的理由：`node --check` 只查语法，抓不到「组件体里引用了不存在的标识符」这种
 * 运行时崩溃（上一轮 HeroHint 的 `hasText is not defined` 就是这样把面板打崩的）。
 * 这里用最小 React 桩真正执行组件函数体，任何 ReferenceError / TypeError 都会让测试红。
 *
 * 不联网、不启宿主、不依赖 react 真包。
 */
import assert from 'node:assert/strict'
import path from 'node:path'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const source = readFileSync(path.join(here, '..', 'client.js'), 'utf8')

/* ---------------------------- 最小 React 桩 ---------------------------- */
let styleCalls = 0
function createElement(type, props, ...children) {
  return { type, props: props ?? {}, children }
}

class FakeComponent {
  constructor(props) { this.props = props }
  setState() {}
}

let seeds = []
let seedIndex = 0
const React = {
  Component: FakeComponent,
  Fragment: 'Fragment',
  createElement,
  useState(initial) {
    const seed = seeds[seedIndex++]
    return [seed === undefined ? initial : seed, () => {}]
  },
  // 副作用一律不执行：录像请求、fetch、计时器都不该在冒烟里启动
  useEffect() {},
  useMemo(fn) { return fn() },
  useRef(initial) { return { current: initial } },
  useCallback(fn) { return fn },
  useReducer(_reducer, initial) { return [initial, () => {}] },
}
const requireStub = (name) => {
  if (name === 'react') return React
  throw new Error(`冒烟测试不接受额外模块：${name}`)
}

/* --------------------- 载入 client.js（捕获 load 定义） --------------------- */
let definition
const fakeWindow = { __ModuleLoader__: { load: (def) => { definition = def } } }
// eslint-disable-next-line no-new-func -- 这里就是要执行客户端模块本身
new Function('window', source)(fakeWindow)
assert.ok(definition, 'client.js 没有调用 window.__ModuleLoader__.load')
assert.equal(definition.id, 'dsh-reconcile', '模块 id 变了')
assert.equal(typeof definition.factory, 'function', 'load 里没有 factory')

/* --------------------------- 桩 ctx：捕获挂点 --------------------------- */
const registered = new Map()
const warnings = []
const fakeCtx = {
  effect(fn) { fn(); return () => {} },
  locale: { register: () => () => {} },
  slots: {
    inject(_name, callback) { callback() },
    register(config, Component) { registered.set(config.name, Component); return () => {} },
  },
  logger: { info() {}, warn: (m) => warnings.push(String(m)), error() {} },
  get() { return undefined },
}

const exported = definition.factory(requireStub)
assert.equal(typeof exported?.apply, 'function', 'factory 没有返回 apply()')
exported.apply(fakeCtx)

/* ------------------------------ 断言：挂点 ------------------------------ */
const EXPECTED_SLOTS = ['conversation.chat.turnTail', 'conversation.composer.dock', 'conversation.hero.options']
for (const slot of EXPECTED_SLOTS) {
  assert.ok(registered.has(slot), `没有注册 ${slot}`)
}
assert.equal(registered.size, EXPECTED_SLOTS.length, `挂了预期外的槽位：${[...registered.keys()].join(', ')}`)

/* ------------- 把 guarded 包一层拆开，拿到真正的组件函数 ------------- */
const innerOf = (component) => {
  const el = component({})
  // guarded(Comp) 返回 h(SlotBoundary, null, h(Comp, props))；这里顺藤摸到内层元素
  const child = (el?.children ?? [])[0] ?? el?.props?.children
  return child?.type ?? null
}

/* ------------------------------ 渲染若干场景 ------------------------------ */
const scoreObject = {
  raw: 55, band: 'panel',
  hits: [
    { id: 'deictic', label: '含指代词', delta: 18 },
    { id: 'noCriterion', label: '缺可判定标准', delta: 15 },
    { id: 'wideWrite', label: '写操作且目标文件数>3或不确定', delta: 12 },
  ],
  escalations: [{ id: 'deicticReference', label: '指代 + 已达提示线' }],
  line: '含糊度 55（+18 含指代词 · +15 缺可判定标准） → 弹面板',
}

const taskState = {
  ok: true,
  sessionId: 'session-smoke',
  cwd: 'C:\\tmp',
  task: {
    slug: 'smoke', status: 'doing', ambiguity: 55,
    goal: '让首页不再横向滚动', constraints: ['不动 Header 结构'],
    items: [
      { id: 'A1', text: 'README 有安装节', evidenceKind: 'file' },
      { id: 'A2', text: '首页无横向滚动', evidenceKind: 'file' },
    ],
    warnings: [],
  },
  verdict: {
    ok: true, headline: '未达标：1 项', checkedAt: new Date().toISOString(),
    summary: { total: 2, pass: 1, fail: 1, unverified: 0, unmet: 1, manual: 0, manualShare: 0 },
    results: [
      { id: 'A1', text: 'README 有安装节', verdict: 'pass', evidence: { kind: 'file', path: 'README.md', line: 3 } },
      { id: 'A2', text: '首页无横向滚动', verdict: 'fail', reason: '文件里不含「minWidth: 0」', evidence: { kind: 'file', path: 'src/index.tsx' } },
    ],
    warnings: [],
  },
  headline: '未达标：1 项',
  needsSkeleton: false,
  band: 'task',
  touched: true,
  mine: true,
  score: scoreObject,
}

const propsFor = (draft) => ({
  sessionId: 'session-smoke',
  useInput: () => ({ draft, phase: 'plain' }),
  inputActions: { setDraft() {} },
  t: undefined,
})

const CASES = [
  { name: 'ScoreHint/空草稿', slot: 'conversation.composer.dock', draft: '', seed: [undefined] },
  { name: 'ScoreHint/含糊草稿（分数未到）', slot: 'conversation.composer.dock', draft: '改一下那个页面', seed: [undefined] },
  { name: 'ScoreHint/含糊草稿（面板档）', slot: 'conversation.composer.dock', draft: '改一下那个页面', seed: [scoreObject] },
  { name: 'ScoreHint/评分失败态', slot: 'conversation.composer.dock', draft: '改一下那个页面', seed: [undefined, undefined, undefined, undefined, 'unauthorized'] },
  { name: 'HeroHint/空草稿', slot: 'conversation.hero.options', draft: '', seed: [undefined] },
  { name: 'HeroHint/有草稿', slot: 'conversation.hero.options', draft: '帮我打开页面', seed: [undefined] },
  { name: 'HeroHint/有分数', slot: 'conversation.hero.options', draft: '改一下那个页面', seed: [scoreObject] },
  { name: 'ReconcileTail/无状态', slot: 'conversation.chat.turnTail', draft: '', seed: [undefined] },
  { name: 'ReconcileTail/完整状态', slot: 'conversation.chat.turnTail', draft: '', seed: [taskState] },
  { name: 'ReconcileTail/有清单但本会话没用过（应不渲染）', slot: 'conversation.chat.turnTail', draft: '', seed: [{ ...taskState, mine: false, touched: false }], expectNull: true },
  { name: 'ReconcileTail/同工作区另一个会话的清单（应不渲染）', slot: 'conversation.chat.turnTail', draft: '', seed: [{ ...taskState, mine: false, touched: true, taskSession: 'session-other' }], expectNull: true },
  { name: 'ReconcileTail/清单前置区 session 就是本会话（应渲染）', slot: 'conversation.chat.turnTail', draft: '', seed: [{ ...taskState, mine: false, touched: false, taskSession: 'session-smoke' }] },
  {
    name: 'ReconcileTail/条目被降级（应给出确认按钮）',
    slot: 'conversation.chat.turnTail',
    draft: '',
    seed: [{ ...taskState, planDrift: { edited: ['A2'], removed: [], added: [], count: 1 }, verdict: { ...taskState.verdict, results: [{ id: 'A2', text: 'x', verdict: 'unverified', downgraded: 'edited', reason: 'y' }] } }],
  },
  {
    name: 'ReconcileTail/清单待确认（应出确认按钮）',
    slot: 'conversation.chat.turnTail',
    draft: '',
    seed: [{ ...taskState, planConfirmed: false }],
  },
  {
    name: 'ReconcileTail/质量不合格（应出告警）',
    slot: 'conversation.chat.turnTail',
    draft: '',
    seed: [{ ...taskState, quality: { ok: false, blockedIds: ['A1'], blocking: [{ id: 'A1', code: 'too-short', message: 'A1 句子太短' }], warnings: [] } }],
  },
  {
    name: 'ReconcileTail/清单被改过（异常提示不崩）',
    slot: 'conversation.chat.turnTail',
    draft: '',
    seed: [{ ...taskState, planDrift: { edited: ['A2'], removed: ['A3'], added: [], count: 2 } }],
  },
  { name: 'ReconcileTail/读取失败', slot: 'conversation.chat.turnTail', draft: '', seed: [undefined, false, false, 'not found'] },
]

let passed = 0
const failures = []
for (const testCase of CASES) {
  seeds = testCase.seed
  seedIndex = 0
  try {
    const guardedComponent = registered.get(testCase.slot)
    const Component = innerOf(guardedComponent) ?? guardedComponent
    assert.equal(typeof Component, 'function', `${testCase.name}: 拿不到组件函数`)
    const out = Component(propsFor(testCase.draft))
    assert.ok(out === null || typeof out === 'object', `${testCase.name}: 返回值既不是元素也不是 null（${typeof out}）`)
    if (testCase.expectNull) assert.equal(out, null, `${testCase.name}: 本应不渲染，却返回了元素`)
    passed++
  } catch (error) {
    failures.push(`${testCase.name}: ${error?.name ?? 'Error'}: ${error?.message ?? error}`)
  }
}

if (failures.length > 0) {
  console.error('客户端冒烟失败：')
  for (const failure of failures) console.error('  ✗ ' + failure)
  process.exitCode = 1
} else {
  console.log(`客户端冒烟：${passed}/${CASES.length} 场景渲染通过（槽位 ${registered.size} 个，无异常）`)
}
