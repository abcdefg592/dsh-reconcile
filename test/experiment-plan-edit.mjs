// 实验：模型改了验收清单但**不重新对账**时，插件会不会还显示通过？
import { parseTask, planDigest, skeleton } from '../src/taskfile.js'
import { currentVerdict } from '../src/reconcile.js'

const md = skeleton({
  slug: 'demo',
  created: '2026-11-30T00:00:00Z',
  items: [
    { id: 'A1', text: '首页在 375px 下没有横向滚动', evidence: 'command `node test.mjs`' },
    { id: 'A2', text: 'README 有「## 安装」这一节', evidence: 'file `README.md` 断言: 含 "## 安装"' },
  ],
})

const parsedBefore = parseTask(md)
const digestBefore = planDigest(parsedBefore)
const memory = {
  ok: true,
  planDigest: digestBefore,
  headline: '未达标：0 项',
  checkedAt: '2026-11-30T00:00:00Z',
  results: [
    { id: 'A1', text: '首页在 375px 下没有横向滚动', verdict: 'pass' },
    { id: 'A2', text: 'README 有「## 安装」这一节', verdict: 'pass' },
  ],
}

// 模型把 A1 悄悄换成一句必然为真的废话
const weakened = md.replace('首页在 375px 下没有横向滚动', '首页有入口')
const parsedAfter = parseTask(weakened)
const verdict = currentVerdict(parsedAfter, null, memory)

console.log('原始清单对账结果:', memory.headline)
console.log('改清单后（未重新对账）:', verdict.headline, '| stale =', verdict.stale)
console.log('A1 现在的判定:', verdict.verdicts.results[0].verdict, '—', verdict.verdicts.results[0].reason)
console.log('planDigest 变化:', digestBefore !== planDigest(parsedAfter))
console.log('')
console.log('注意：这里的 “stale” 只表示“结果作废、要重新对账”，')
console.log('它并不阻止模型把清单换成更容易通过的版本后自己再调一次 check —— 那是开放问题。')
