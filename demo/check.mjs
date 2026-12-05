/**
 * 离线演示：不启动宿主、不装依赖，直接用插件**同一套判定代码**跑一遍 TASK.md。
 *
 * 它走的是 src/evidence.js 的 judgeAll —— 和真实 reconcile check 完全同一条路径，
 * 只是把宿主里那个 io 换成了这个脚本里的 exec/readFile。
 *
 * 用法（在仓库根目录）：node demo/check.mjs
 */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { parseTask } from '../src/taskfile.js'
import { judgeAll, formatReport } from '../src/evidence.js'

const cwd = process.cwd()
const taskPath = path.join(cwd, 'demo', 'TASK.md')
const task = parseTask(readFileSync(taskPath, 'utf8'))

/** 和 host/io.js 的 makeExec 同形状：返回 { exitCode, stdout, stderr }。 */
const exec = async (command, options = {}) => {
  const result = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command], {
    cwd: options.cwd ?? cwd,
    encoding: 'utf8',
    timeout: options.timeoutMs ?? 60_000,
  })
  return {
    exitCode: result.status ?? 1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  }
}

const readFile = async (p) => {
  const abs = path.isAbsolute(p) ? p : path.join(cwd, p)
  try {
    return { ok: true, text: readFileSync(abs, 'utf8') }
  } catch (error) {
    if (error?.code === 'ENOENT') return { ok: false, code: 'ENOENT', missing: true, error: 'ENOENT' }
    return { ok: false, error: String(error?.message ?? error) }
  }
}

const results = await judgeAll(task.items, {
  cwd,
  exec,
  readFile,
  resolve: (p) => (path.isAbsolute(p) ? p : path.join(cwd, p)),
  defaultTimeoutMs: 60_000,
  manualDecisions: {},
})

const report = formatReport(results)
const pad = (s, n) => s + ' '.repeat(Math.max(0, n - [...s].length))

console.log('')
console.log(`交账 · ${task.frontmatter?.task ?? 'demo'}   ${report.headline}`)
for (const item of results) {
  const mark = item.verdict === 'pass' ? '✓' : item.verdict === 'fail' ? '✗' : '?'
  console.log(`  ${mark} ${pad(item.id, 4)} ${item.text}`)
  if (item.verdict !== 'pass' && item.reason) console.log(`      ${item.reason}`)
}
console.log('')
console.log(report.lines.join('\n'))
console.log('')
console.log(`（同一条判定路径：src/evidence.js judgeAll；真实会话里这行由插件渲染在答复之外）`)
