// 演示用：故意失败一条 —— 让 A2 的 command 证据退出码 1。
const cases = [
  { name: '结账按钮可点击', ok: true },
  { name: '金额四舍五入到分', ok: false },
  { name: '库存不足时禁售', ok: true },
]
let failed = 0
for (const item of cases) {
  if (!item.ok) failed += 1
  console.log(`${item.ok ? 'PASS' : 'FAIL'} ${item.name}`)
}
console.log(`\n${failed} failed, ${cases.length - failed} passed`)
process.exit(failed === 0 ? 0 : 1)
