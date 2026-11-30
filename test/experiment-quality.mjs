// 快速验证清单质量：含糊度 + 可判定锚点
import { skeleton, parseTask, isPlanConfirmed, confirmPlan } from '../src/taskfile.js'
import { checkPlanQuality, applyQualityGates } from '../src/quality.js'

const cases = [
  ['页面流畅就行', 'manual'],
  ['体验优化一下', 'manual'],
  ['那个页面改一下', 'manual'],
  ['首页在 375px 下没有横向滚动', 'command `node test.mjs`'],
  ['构建命令退出码为 0', 'command `pnpm build`'],
  ['README 含「## 安装」一节', 'file `README.md` 断言: 含 "## 安装"'],
  ['测试全部通过', 'command `pnpm test`'],
]

for (const [text, evidence] of cases) {
  const md = skeleton({ slug: 't', created: 'x', items: [{ id: 'A1', text, id2: 1, evidence }] })
  const quality = checkPlanQuality(parseTask(md))
  const label = quality.ok ? '合格' : '不合格'
  const detail = quality.ok
    ? (quality.warnings.map((w) => w.message).join('；') || '')
    : quality.blocking.map((b) => b.message).join('；')
  console.log(`${label.padEnd(3)} | ${text.padEnd(26)} | ${detail}`)
}

console.log('')
const weak = parseTask(skeleton({
  slug: 'w',
  created: 'x',
  items: [
    { id: 'A1', text: '页面流畅就行', evidence: 'manual' },
    { id: 'A2', text: '首页在 375px 下没有横向滚动', evidence: 'command `node test.mjs`' },
  ],
}))
const gated = applyQualityGates([{ id: 'A1', verdict: 'pass' }, { id: 'A2', verdict: 'pass' }], checkPlanQuality(weak))
console.log('降级结果:', gated.results.map((r) => `${r.id}=${r.verdict}`).join(', '))

// 确认状态
const md = skeleton({
  slug: 't',
  created: 'x',
  session: 's1',
  items: [{ id: 'A1', text: '首页在 375px 下没有横向滚动', evidence: 'command `node test.mjs`' }],
})
const parsed = parseTask(md)
console.log('新建清单 confirmed =', parsed.frontmatter.confirmed, '| isPlanConfirmed =', isPlanConfirmed(parsed))
const confirmed = confirmPlan(md)
console.log('确认后 isPlanConfirmed =', isPlanConfirmed(parseTask(confirmed.markdown)))
console.log('老清单无 confirmed 行 isPlanConfirmed =', isPlanConfirmed(parseTask('# 目标\n\n## 验收项\n- [x] A1 老清单条目 | 证据: command `echo 1`')))
