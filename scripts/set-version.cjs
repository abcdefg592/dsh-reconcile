// 把市场索引与 README 的安装版本同步到指定版本：node set-version.cjs 0.2.1
const fs = require('node:fs')

const target = process.argv[2]
if (!/^\d+\.\d+\.\d+$/u.test(target ?? '')) {
  console.error('用法：node set-version.cjs <x.y.z>')
  process.exit(1)
}

const indexPath = 'market/index.json'
const doc = JSON.parse(fs.readFileSync(indexPath, 'utf8'))
doc.plugins[0].versions = [{
  version: target,
  publishTimestamp: Math.floor(Date.now() / 1000),
  source: { type: 'npm' },
  engines: { dsh: '>=0.2.2-rc.5' },
}]
fs.writeFileSync(indexPath, JSON.stringify(doc, null, 2) + '\n', 'utf8')

// README 里所有 `已发布 x.y.z` 和钉版本示例都跟着走（不写死版本清单）
const readmePath = 'README.md'
let readme = fs.readFileSync(readmePath, 'utf8')
readme = readme.replace(/已发布 \d+\.\d+\.\d+/gu, `已发布 ${target}`)
readme = readme.replace(/dsh-reconcile@\d+\.\d+\.\d+/gu, `dsh-reconcile@${target}`)
fs.writeFileSync(readmePath, readme, 'utf8')

console.log('index + README ->', target)
