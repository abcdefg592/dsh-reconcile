// 快速验证清单确认 / 质量检查的纯函数行为
import { skeleton, parseTask, isPlanConfirmed, confirmPlan } from '../src/taskfile.js'
import { checkPlanQuality, applyQualityGates } from '../src/quality.js'

const good = skeleton({
  slug: 't',
  created: '2026-11-30T00:00:00Z',
  session: 's1',
  items: [
    { id: 'A1', text: '首页在 375px 下没有横向滚动', evidence: 'command `node test.mjs`' },
    { id: 'A2', text: 'README 含「## 安装」一节', evidence: 'file `README.md` 断言: 含 "## 安装"' },
    { id: 'A3', text: '构建命令退出码为 0', evidence: 'command `pnpm build`' },
  ],
})

const parsed = parseTask(good)
console.log('新建清单 confirmed =', parsed.frontmatter.confirmed, '| isPlanConfirmed =', isPlanConfirmed(parsed))
const confirmed = confirmPlan(good)
const parsedConfirmed = parseTask(confirmed.markdown)
console.log('确认后 confirmed =', parsedConfirmed.frontmatter.confirmed, '| isPlanConfirmed =', isPlanConfirmed(parsedConfirmed), '| changed =', confirmed.changed)

const legacy = parseTask('# 目标\n\n## 验收项\n- [x] A1 老清单条目没有 confirmed 行 | 证据: command `echo 1`')
console.log('老清单（无 confirmed 行）isPlanConfirmed =', isPlanConfirmed(legacy))

console.log('')
console.log('质量检查（合格清单）:', JSON.stringify({ ok: checkPlanQuality(parsed).ok, summary: checkPlanQuality(parsed).summary }))

const weak = parseTask(skeleton({
  slug: 'w',
  created: 'x',
  items: [
    { id: 'A1', text: '有入口', evidence: 'command ``' },
    { id: 'A2', text: '[待补充：可判定真假的句子]', evidence: 'command `echo TODO`' },
  ],
}))
const quality = checkPlanQuality(weak)
console.log('质量检查（松清单）: ok =', quality.ok, '| blocking =', quality.blocking.map((i) => `${i.id}:${i.code}`).join(', '))
console.log('  blockedIds =', quality.blockedIds)
const gated = applyQualityGates([{ id: 'A1', verdict: 'pass' }, { id: 'A2', verdict: 'pass' }], quality)
console.log('  套到判定上:', gated.results.map((r) => `${r.id}=${r.verdict}${r.qualityIssue ? '(质量)' : ''}`).join(', '))
