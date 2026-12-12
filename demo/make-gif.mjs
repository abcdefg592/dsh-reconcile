/**
 * 把 demo 的真实对账输出做成一张静态图 + 一段 GIF（逐行出现），用于 README 首屏。
 *
 * 为什么这么做：README 需要的不是设计稿，而是「插件真跑出来的那一行长什么样」。
 * 这里直接复用 demo/check.mjs 的判定（同一套 src/evidence.js），不做任何美化或改写。
 *
 * 依赖本机 ffmpeg（PATH 里有即可）。用法：node demo/make-gif.mjs
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import path from 'node:path'

import { parseTask } from '../src/taskfile.js'
import { judgeAll, formatReport } from '../src/evidence.js'
import { shimExecResult, shellInvocation } from './exec-shim.mjs'
import { spawn } from 'node:child_process'

const repo = path.resolve(import.meta.dirname, '..')
const outDir = path.join(repo, 'docs', 'screenshots')
const tmp = path.join(repo, 'demo', '.gif')
mkdirSync(outDir, { recursive: true })
mkdirSync(tmp, { recursive: true })

const FONT = 'C\\:/Windows/Fonts/msyh.ttc'
const W = 1280
const H = 720

/** 和 demo/check.mjs 相同的判定路径。 */
const task = parseTask(readFileSync(path.join(repo, 'demo', 'TASK.md'), 'utf8'))
const exec = async (command, options = {}) =>
  new Promise((resolve) => {
    const shell = shellInvocation(command)
    const child = spawn(shell.file, shell.args, {
      cwd: options.cwd ?? repo,
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', (error) => resolve(shimExecResult({ error })))
    child.on('close', (code) => resolve(shimExecResult({ status: code ?? 1, stdout, stderr })))
  })
const readFile = async (p) => {
  const abs = path.isAbsolute(p) ? p : path.join(repo, p)
  try {
    return { ok: true, text: readFileSync(abs, 'utf8') }
  } catch (error) {
    if (error?.code === 'ENOENT') return { ok: false, code: 'ENOENT', missing: true, error: 'ENOENT' }
    return { ok: false, error: String(error?.message ?? error) }
  }
}

const results = await judgeAll(task.items, {
  cwd: repo,
  exec,
  readFile,
  resolve: (p) => (path.isAbsolute(p) ? p : path.join(repo, p)),
  defaultTimeoutMs: 60_000,
  manualDecisions: {},
})
const report = formatReport(results)

const pad = (s, n) => s + ' '.repeat(Math.max(0, n - [...s].length))
const lines = ['', `交账 · ${task.frontmatter?.task ?? 'demo'}   ${report.headline}`]
for (const item of results) {
  const mark = item.verdict === 'pass' ? '✓' : item.verdict === 'fail' ? '✗' : '?'
  lines.push(`  ${mark} ${pad(item.id, 4)} ${item.text}`)
  if (item.verdict !== 'pass' && item.reason) lines.push(`      ${item.reason}`)
}
lines.push('', ...report.lines, '', '（同一判定路径：src/evidence.js judgeAll；真实会话里这行由插件渲染在答复之外）')

// 图里用 ASCII 标记：msyh 没有 ✓/✗ 字形，直接画会变成豆腐块
const ascii = (s) => s.replace(/✓/gu, 'OK  ').replace(/✗/gu, '· ').replace(/（/gu, '(').replace(/）/gu, ')')
const imageLines = lines.map(ascii)

/** 原始输出也存一份，README 里贴的是同一份。 */
writeFileSync(path.join(outDir, 'demo-output.txt'), lines.join('\n') + '\n', 'utf8')

function renderFrame(text, file) {
  const txtFile = path.join(tmp, 'frame.txt')
  // ffmpeg drawtext 的 textfile 如果以换行开头会整帧不渲染（实测），这里去掉开头空行
  writeFileSync(txtFile, text.replace(/^\n+/u, ''), 'utf8')
  // ffmpeg 的 filtergraph 里路径要转义盘符冒号（C:/x → C\:/x），否则 drawtext 解析失败
  const filterPath = txtFile.replace(/\\/gu, '/').replace(/^([A-Za-z]):/u, '$1\\:')
  const args = [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', `color=c=0x0E141A:s=${W}x${H}`,
    '-vf',
    `drawtext=fontfile='${FONT}':textfile='${filterPath}':fontcolor=0xE6EDF3:fontsize=21:line_spacing=9:x=44:y=44`,
    '-frames:v', '1', file,
  ]
  const r = spawnSync('ffmpeg', args, { encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`ffmpeg 渲染失败: ${r.stderr}`)
}

const frames = []
let n = 0
for (let i = 1; i <= lines.length; i += 1) {
  const file = path.join(tmp, `f-${String(n).padStart(3, '0')}.png`)
  renderFrame(imageLines.slice(0, i).join('\n'), file)
  frames.push(file)
  n += 1
}
// 最后一帧多停几拍
for (let i = 0; i < 6; i += 1) {
  const file = path.join(tmp, `f-${String(n).padStart(3, '0')}.png`)
  writeFileSync(file, readFileSync(frames[frames.length - 1]))
  frames.push(file)
  n += 1
}

const gif = path.join(outDir, 'demo-terminal.gif')
const r = spawnSync('ffmpeg', [
  '-y', '-v', 'error',
  '-framerate', '2.2', '-i', path.join(tmp, 'f-%03d.png'),
  '-vf', 'scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=bayer',
  '-loop', '0', gif,
], { encoding: 'utf8' })
if (r.status !== 0) throw new Error(`GIF 合成失败: ${r.stderr}`)

// 静态海报：最终帧
const poster = path.join(outDir, '03-tail-row.png')
writeFileSync(poster, readFileSync(frames[frames.length - 1]))

rmSync(tmp, { recursive: true, force: true })
console.log('已生成:')
for (const file of [poster, gif, path.join(outDir, 'demo-output.txt')]) {
  console.log(`  ${path.relative(repo, file)}  ${existsSync(file) ? (readFileSync(file).length / 1024).toFixed(1) + 'KB' : '缺失'}`)
}
