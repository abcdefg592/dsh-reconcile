// shot-3：slogan + 仓库 + 求 star（Canvas2D 逐帧绘制）
import React, { useLayoutEffect, useRef } from 'react'
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from 'remotion'
import { ACC, CARD, DUST, INK, card, chapterHead, drawCaption, drawGrain, easeOut, paintStage, pill, txt } from './components/paint'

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
    const progress = 0.67 + Math.min(1, (frame + 1) / durationInFrames) * 0.33
    paintStage(ctx, W, H, progress)
    chapterHead(ctx, '03 去点个 star', 'GIVE IT A STAR', 180, 190)

    const l1 = easeOut((frame - 2) / 24)
    txt(ctx, '让「做完了」，', 180, 430 + 30 * (1 - l1), { size: 88, weight: 900, alpha: l1 })
    txt(ctx, '变成一份能查的账。', 180, 540 + 30 * (1 - l1), { size: 88, weight: 900, alpha: l1 })

    const l2 = easeOut((frame - 40) / 20)
    ctx.save()
    ctx.globalAlpha = l2
    txt(ctx, '如果它让你少一次「它说做完了，你心里没底」——', 180, 612, { size: 32, weight: 500, color: DUST })
    txt(ctx, '去 GitHub 点个 star，就是最实在的支持。', 180, 664, { size: 32, weight: 500, color: DUST })
    ctx.restore()

    // 仓库胶囊
    const l3 = easeOut((frame - 90) / 20)
    if (l3 > 0) {
      ctx.save()
      ctx.globalAlpha = l3
      pill(ctx, 'github.com/abcdefg592/dsh-reconcile', 180, 722, 80, { size: 32, fill: '#1D2731', color: '#F7F9FB', pad: 38 })
      ctx.restore()
    }

    // star 按钮：落一下再闪
    const l4 = easeOut((frame - 130) / 16)
    if (l4 > 0) {
      const pulse = 1 + 0.05 * Math.sin(Math.max(0, frame - 150) / 9)
      ctx.save()
      ctx.globalAlpha = l4
      ctx.translate(1420, 762)
      ctx.scale(l4 * pulse, l4 * pulse)
      ctx.rotate((-2 * Math.PI) / 180)
      card(ctx, -170, -62, 340, 124, { fill: ACC, r: 26 })
      txt(ctx, '★', -130, 22, { size: 52, weight: 700, color: CARD })
      txt(ctx, 'Star', -60, 8, { size: 44, weight: 800, color: CARD })
      txt(ctx, '一分钟', -60, 46, { size: 22, weight: 500, color: CARD, alpha: 0.9 })
      ctx.restore()
    }

    const line = t < 4.4 ? '如果它让你少一次「它说做完了，你心里没底」。'
      : '去 GitHub 点个 star，就是最实在的支持。'
    drawCaption(ctx, W, H, line)
    drawGrain(ctx, W, H, frame)
  }, [frame, width, height, durationInFrames])

  return (
    <AbsoluteFill style={{ background: '#1D2731' }}>
      <canvas ref={ref} style={{ width: '100%', height: '100%' }} />
    </AbsoluteFill>
  )
}
