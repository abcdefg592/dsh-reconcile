// shot-1：开场 + 三个机制（Canvas2D 逐帧绘制，老片做法）
import React, { useLayoutEffect, useRef } from 'react'
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from 'remotion'
import { ACC, DUST, INK, card, chapterHead, drawCaption, drawGrain, easeOut, paintStage, slap, txt } from './components/paint'

const DPR = 2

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
    const progress = 0.34 * Math.min(1, (frame + 1) / durationInFrames)

    paintStage(ctx, W, H, progress)
    chapterHead(ctx, '01 它是什么', 'WHAT IT IS', 180, 176)

    // 大标题
    const titleIn = easeOut(frame / 22)
    txt(ctx, '交账', 180, 400 + 24 * (1 - titleIn), { size: 140, weight: 900, alpha: titleIn })
    txt(ctx, '安装：dsh plugin add dsh-reconcile', 180, 452, { size: 27, weight: 500, color: DUST, alpha: easeOut((frame - 60) / 18) })

    // 痛点卡
    const c1 = slap(frame / 18)
    ctx.save()
    ctx.translate(1240, 330)
    ctx.scale(c1.scale, c1.scale)
    card(ctx, -400, -110, 800, 200)
    txt(ctx, 'AI 说「做完了」，', -360, -20, { size: 42, weight: 700 })
    txt(ctx, '你手里却没有证据。', -360, 44, { size: 42, weight: 700, color: ACC })
    ctx.restore()

    // 三个机制：三列卡
    const mechs = [
      ['① 指代词先查证据', '先查 git 改动、最近文件、本会话路径，', '带证据的候选再问，不猜。'],
      ['② 含糊度打分', '10 个信号、纯本地、零模型调用，', '够高才追问。'],
      ['③ 收工对账', '清单写进 TASK.md，插件真跑证据；', '模型不能自宣通过。'],
    ]
    mechs.forEach(([title, l1, l2], i) => {
      const u = easeOut((frame - 66 - i * 24) / 20)
      if (u <= 0) return
      const x = 180 + i * 540
      ctx.save()
      ctx.globalAlpha = u
      ctx.translate(0, 22 * (1 - u))
      card(ctx, x, 560, 500, 230)
      ctx.fillStyle = ACC
      ctx.fillRect(x, 590, 6, 84)
      txt(ctx, title, x + 30, 620, { size: 34, weight: 700 })
      txt(ctx, l1, x + 30, 686, { size: 23, weight: 500, color: DUST })
      txt(ctx, l2, x + 30, 724, { size: 23, weight: 500, color: DUST })
      ctx.restore()
    })

    const line = t < 4.2 ? 'AI 说「做完了」，可你手里没有证据。'
      : t < 8.6 ? '交账：给 DeepSeek Harness 的任务插件。'
        : '三个机制：先核事实、含糊度打分、收工对账。'
    drawCaption(ctx, W, H, line)
    drawGrain(ctx, W, H, frame)
  }, [frame, width, height, durationInFrames])

  return (
    <AbsoluteFill style={{ background: '#1D2731' }}>
      <canvas ref={ref} style={{ width: '100%', height: '100%' }} />
    </AbsoluteFill>
  )
}
