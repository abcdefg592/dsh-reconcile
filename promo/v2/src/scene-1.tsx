// shot-2：这轮更新（Canvas2D 逐帧绘制）
import React, { useLayoutEffect, useRef } from 'react'
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from 'remotion'
import { ACC, CARD, DUST, INK, card, chapterHead, drawCaption, drawGrain, easeOut, paintStage, txt } from './components/paint'

const DPR = 2

const UPDATES = [
  ['01 不烦你', '只有这一轮真的写了文件，才重跑对账'],
  ['02 不串台', '收尾行只在本会话的清单上出现，带任务名'],
  ['03 改不了', '改过/删过的验收条目强制「未验证」，要你确认'],
  ['04 松不过', '含糊度 + 可判定锚点筛清单，你点确认才计分'],
]

export default function Scene() {
  const frame = useCurrentFrame()
  const { width, height, durationInFrames } = useVideoConfig()
  const ref = useRef<HTMLCanvasElement>(null)

  useLayoutEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    canvas.width = width * DPR
    canvas.height = height * DPR
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0)
    const W = width
    const H = height
    const t = frame / 30
    const progress = 0.34 + Math.min(1, (frame + 1) / durationInFrames) * 0.33
    paintStage(ctx, W, H, progress)
    chapterHead(ctx, '02 这轮更新', "WHAT'S NEW", 180, 190)

    txt(ctx, '四件事，都是防被糊弄的', 180, 300, { size: 62, weight: 800, alpha: easeOut(frame / 18) })

    UPDATES.forEach(([title, body], i) => {
      const u = easeOut((frame - 36 - i * 22) / 18)
      if (u <= 0) return
      const col = i % 2
      const row = Math.floor(i / 2)
      const x = 180 + col * 800
      const y = 368 + row * 186
      ctx.save()
      ctx.globalAlpha = u
      ctx.translate(x + 10 * (1 - u), y)
      card(ctx, 0, 0, 760, 160)
      ctx.fillStyle = ACC
      ctx.fillRect(0, 30, 8, 120)
      txt(ctx, title, 40, 66, { size: 34, weight: 700 })
      txt(ctx, body, 40, 122, { size: 26, weight: 500, color: DUST })
      ctx.restore()
    })

    // 数字：三块计数器
    const nums = [['91', '离线自检项'], ['36', '审计回归项'], ['17', '冒烟场景']]
    nums.forEach(([n, label], i) => {
      const u = easeOut((frame - 200 - i * 20) / 30)
      if (u <= 0) return
      const value = Math.round(Number(n) * u)
      const x = 180 + i * 540
      ctx.save()
      ctx.globalAlpha = u
      txt(ctx, String(value), x, 806, { size: 84, weight: 900 })
      txt(ctx, label, x, 852, { size: 24, weight: 500, color: DUST })
      ctx.restore()
    })

    const line = t < 3.8 ? '这轮更新：不烦你、不串台、改不了清单、松的过不了。'
      : t < 8.2 ? '三道闸门叠起来：质量合格 → 你签过字 → 结果没被改动污染。'
        : '91 项自检 · 36 项审计 · 17 个冒烟场景，全部通过。'
    drawCaption(ctx, W, H, line)
    drawGrain(ctx, W, H, frame)
  }, [frame, width, height, durationInFrames])

  return (
    <AbsoluteFill style={{ background: '#1D2731' }}>
      <canvas ref={ref} style={{ width: '100%', height: '100%' }} />
    </AbsoluteFill>
  )
}
