// 用磁盘清理那条真实清单验证：GB 单位要算锚点；老清单要能补 session 属主
import { skeleton, parseTask, claimPlan } from '../src/taskfile.js'
import { checkPlanQuality } from '../src/quality.js'

const md = skeleton({
  slug: 'disk-cleanup-c-d',
  created: '2026-11-29T07:37:34.307Z',
  items: [
    { id: 'A1', text: '用户临时目录清理后占用小于 2 GB', evidence: 'command `echo 1`' },
    { id: 'A2', text: 'C 盘回收站占用小于 0.5 GB', evidence: 'command `echo 1`' },
    { id: 'A4', text: '清理后 C 盘可用空间不低于 85 GB', evidence: 'command `echo 1`' },
  ],
})
const quality = checkPlanQuality(parseTask(md))
console.log('质量检查 ok =', quality.ok)
console.log('blocking =', quality.blocking.map((b) => b.message).join('；') || '无')

const claimed = claimPlan(md, 'session-test-123')
const parsed = parseTask(claimed.markdown)
console.log('claim changed =', claimed.changed, '| session =', parsed.frontmatter.session)
const again = claimPlan(claimed.markdown, 'session-other')
console.log('重复认领 changed =', again.changed, '（应为 false，属主不会被抢）')
