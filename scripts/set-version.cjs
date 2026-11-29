// 把市场索引与 README 的安装版本同步到指定版本：node set-version.cjs 0.1.10
const fs = require('node:fs')

const target = process.argv[2]
if (!target) {
  console.error('用法：node set-version.cjs <version>')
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

const readmePath = 'README.md'
let readme = fs.readFileSync(readmePath, 'utf8')
const versions = ['0.1.9', '0.1.10', '0.1.11']
for (const version of versions) readme = readme.split(version).join(target)
fs.writeFileSync(readmePath, readme, 'utf8')

console.log('index + README ->', target)
