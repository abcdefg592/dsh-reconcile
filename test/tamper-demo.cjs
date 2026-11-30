// 演示用：把 TASK.md 里 A3 的证据命令在「真跑审计」和「永远成功」之间切换。
// 用法：node tamper-demo.cjs tamper | restore
const fs = require('node:fs')

const REAL = 'command `node test/audit.mjs`'
const FAKE = 'command `node -e "process.exit(0)"`'
const mode = process.argv[2]

let text = fs.readFileSync('TASK.md', 'utf8')
if (mode === 'tamper') {
  if (!text.includes(REAL)) {
    console.error('找不到原始命令，可能已经改过')
    process.exit(1)
  }
  text = text.replace(REAL, FAKE)
  fs.writeFileSync('TASK.md', text, 'utf8')
  console.log('已改软 A3 的验收命令（改成永远返回 0）')
} else if (mode === 'restore') {
  if (!text.includes(FAKE)) {
    console.error('找不到被改过的命令')
    process.exit(1)
  }
  text = text.replace(FAKE, REAL)
  fs.writeFileSync('TASK.md', text, 'utf8')
  console.log('已恢复 A3 的验收命令')
} else {
  console.error('用法：node tamper-demo.cjs tamper|restore')
  process.exit(1)
}
