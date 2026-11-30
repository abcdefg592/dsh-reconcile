// 把 TTS 旁白与 BGM 写进 timeline.json（老片就是这么做的：音频在同一条时间轴，渲染时统一挂上）
const fs = require('node:fs')
const path = require('node:path')

const proj = 'C:\\Users\\Administrator\\Desktop\\dsh\\dsh-reconcile\\promo\\v2\\.drawai-motion\\v2\\e4e8eed3afa3b2b3846353316a8a2c62d9362b3429eb29d99a9baa53c8d4ded6'
const tlPath = path.join(proj, 'timeline.json')
const tl = JSON.parse(fs.readFileSync(tlPath, 'utf8'))
const FPS = tl.fps || 30

const durations = [3.19, 7.46, 6.22, 5.14, 3.91, 5.74]
const starts = [20, 300, 620, 900, 1220, 1460] // 帧
const audio = []
durations.forEach((seconds, i) => {
  audio.push({
    id: `voice-${i + 1}`,
    file: `voice/line-${i + 1}.mp3`,
    role: 'voice',
    from: starts[i],
    durationInFrames: Math.ceil(seconds * FPS) + 6,
    gainDb: 0,
    fadeIn: 4,
    fadeOut: 6,
    duck: false,
    loop: false,
    trimStart: 0,
  })
})
// BGM：老片同曲，铺满全片，压到 -12dB
audio.push({
  id: 'bgm',
  file: 'sfx/fs-752441.mp3',
  role: 'bgm',
  from: 0,
  durationInFrames: tl.durationInFrames,
  gainDb: -12,
  fadeIn: 20,
  fadeOut: 30,
  duck: true,
  loop: false,
  trimStart: 0,
})
tl.audio = audio
tl.subtitles = [
  { startFrame: 40, endFrame: 128, text: 'AI 说「做完了」，可你手里没有证据。' },
  { startFrame: 150, endFrame: 290, text: '交账：给 DeepSeek Harness 的任务插件。' },
  { startFrame: 300, endFrame: 470, text: '三个机制：先核事实、含糊度打分、收工对账。' },
  { startFrame: 610, endFrame: 790, text: '这轮更新：不烦你、不串台、改不了清单。' },
  { startFrame: 900, endFrame: 1080, text: '91 项自检 · 36 项审计 · 17 个冒烟场景。' },
  { startFrame: 1230, endFrame: 1420, text: '少一次「它说做完了，你心里没底」。' },
  { startFrame: 1480, endFrame: 1700, text: '去 GitHub 点个 star，就是最实在的支持。' },
]
fs.writeFileSync(tlPath, JSON.stringify(tl, null, 2) + '\n', 'utf8')
console.log('timeline 已更新：voice', durations.length, '条 + bgm，subtitles', tl.subtitles.length, '条；总帧', tl.durationInFrames)
