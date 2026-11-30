// 用旧片同一首 BGM（AudioCoffee · Technology Corporate loop ver.2，CC BY-NC 4.0）
// + 插件内置 whoosh/impact，把 8 张 draw 帧拼成有声成片。
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const here = __dirname
const proj = path.join(here, '.drawai-motion', 'v2', 'e4e8eed3afa3b2b3846353316a8a2c62d9362b3429eb29d99a9baa53c8d4ded6')
const builtin = path.join(proj, 'assets', 'builtin')
const bgm = path.join(proj, 'assets', 'sfx', 'fs-752441.mp3')
const whoosh = path.join(builtin, 'whoosh.wav')
const impact = path.join(builtin, 'impact.wav')
for (const f of [bgm, whoosh, impact]) if (!fs.existsSync(f)) throw new Error('缺少音频：' + f)

const FRAMES = 8
const SEC = 5
const FPS = 30
const total = FRAMES * SEC

const list = []
for (let i = 0; i < FRAMES; i++) {
  list.push(`file 'frames/frame-0${i}.png'`, `duration ${SEC}`)
}
list.push(`file 'frames/frame-0${FRAMES - 1}.png'`)
fs.writeFileSync(path.join(here, 'concat.txt'), list.join('\n'), 'utf8')

const cross = []
for (let i = 1; i < FRAMES; i++) cross.push(Math.round((i * SEC - 0.1) * 1000))
const parts = [
  `[0:v]fps=${FPS},format=yuv420p[v]`,
  `[1:a]atrim=0:${total},volume=-7dB,afade=t=in:st=0:d=1.2,afade=t=out:st=${total - 3}:d=3[bgm]`,
  ...cross.map((ms) => `[2:a]adelay=${ms}|${ms},volume=0.5[w${ms}]`),
  `[3:a]adelay=${Math.round((FRAMES - 1) * SEC * 1000)}|${Math.round((FRAMES - 1) * SEC * 1000)},volume=0.6[imp]`,
  `[bgm]${cross.map((ms) => `[w${ms}]`).join('')}[imp]amix=inputs=${cross.length + 2}:normalize=0,alimiter=limit=0.95[a]`,
]

const out = path.join(here, 'jiaozhang-v2-draw-1080p.mp4')
const args = ['-y', '-v', 'error',
  '-f', 'concat', '-safe', '0', '-i', 'concat.txt',
  '-i', bgm, '-i', whoosh, '-i', impact,
  '-filter_complex', parts.join(';'),
  '-map', '[v]', '-map', '[a]',
  '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '19', '-pix_fmt', 'yuv420p',
  '-c:a', 'aac', '-b:a', '192k', '-t', String(total), '-movflags', '+faststart', out,
]
console.log('合成中：8 帧 × ' + SEC + 's = ' + total + 's，BGM 旧片同曲目')
const r = spawnSync('ffmpeg', args, { cwd: here, stdio: 'inherit' })
if (r.status !== 0) process.exit(r.status ?? 1)
console.log('完成：' + out)
