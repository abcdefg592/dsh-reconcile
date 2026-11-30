// 把 draw 插件导出的 8 张帧拼成可播放的 MP4：每镜 6s、慢推、0.6s 交叉淡化、转场音效。
const { spawnSync } = require('node:child_process')
const path = require('node:path')
const fs = require('node:fs')

const here = __dirname
const frames = Array.from({ length: 8 }, (_, i) => path.join(here, 'frames', `frame-0${i}.png`))
const assetRoot = path.join(here, '.drawai-motion', 'v2', 'e4e8eed3afa3b2b3846353316a8a2c62d9362b3429eb29d99a9baa53c8d4ded6', 'assets', 'builtin')
const whoosh = path.join(assetRoot, 'whoosh.wav')
const impact = path.join(assetRoot, 'impact.wav')
const out = path.join(here, 'jiaozhang-v2-draw-1080p.mp4')

for (const f of frames) if (!fs.existsSync(f)) throw new Error('缺少帧：' + f)

const FPS = 30
const SECONDS = 6
const D = FPS * SECONDS
const XF = 0.6
const args = []
const inputs = []
frames.forEach((f) => { inputs.push('-loop', '1', '-t', String(SECONDS), '-i', f) })
const audioInputs = [whoosh, impact]
let audioIndex = frames.length
if (fs.existsSync(whoosh)) { inputs.push('-i', whoosh); audioIndex = frames.length }
let impactIndex = -1
if (fs.existsSync(whoosh) && fs.existsSync(impact)) { inputs.push('-i', impact); impactIndex = frames.length + 1 }

const filters = []
frames.forEach((_, i) => {
  const zoomIn = i % 2 === 0
  const z = zoomIn
    ? `z='min(1+0.0009*on,1.09)'`
    : `z='max(1.09-0.0009*on,1)'`
  filters.push(
    `[${i}:v]scale=2400:-2,zoompan=${z}:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${D}:s=1920x1080:fps=${FPS},setsar=1,format=yuv420p[v${i}]`,
  )
})

// xfade 链
let last = 'v0'
let offset = SECONDS - XF
for (let i = 1; i < frames.length; i++) {
  const next = `x${i}`
  filters.push(`[${last}][v${i}]xfade=transition=fade:duration=${XF}:offset=${offset.toFixed(3)}[${next}]`)
  last = next
  offset += SECONDS - XF
}
const total = SECONDS * frames.length - XF * (frames.length - 1)

// 音频：转场处 whoosh，结尾开场 impact
const audioParts = []
if (audioIndex > 0) {
  const delays = []
  for (let i = 1; i < frames.length; i++) delays.push(Math.round((i * (SECONDS - XF)) * 1000))
  const chain = delays.map((ms) => `[${audioIndex}:a]adelay=${ms}|${ms},volume=0.35[w${ms}]`).join(';')
  filters.push(chain)
  filters.push(`${delays.map((ms) => `[w${ms}]`).join('')}amix=inputs=${delays.length}:normalize=0[wh]`)
  audioParts.push('[wh]')
}
if (impactIndex > 0) {
  const at = Math.round((6 * (SECONDS - XF)) * 1000)
  filters.push(`[${impactIndex}:a]adelay=${at}|${at},volume=0.5[im]`)
  audioParts.push('[im]')
}
if (audioParts.length > 0) {
  if (audioParts.length === 1) filters.push(`${audioParts[0]}anull[aout]`)
  else filters.push(`${audioParts.join('')}amix=inputs=${audioParts.length}:normalize=0[aout]`)
}

args.push('-y', ...inputs, '-filter_complex', filters.join(';'), '-map', `[${last}]`)
if (audioParts.length > 0) args.push('-map', '[aout]', '-c:a', 'aac', '-b:a', '192k')
args.push('-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p',
  '-r', String(FPS), '-t', String(total.toFixed(2)), '-movflags', '+faststart', out)

console.log('总时长', total.toFixed(1), 's · 帧', frames.length, '张 · 输出', out)
const result = spawnSync('ffmpeg', args, { stdio: 'inherit' })
if (result.status !== 0) {
  console.error('ffmpeg 失败:', result.status)
  process.exit(result.status ?? 1)
}
console.log('完成')
