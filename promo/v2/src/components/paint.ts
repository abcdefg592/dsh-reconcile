// Canvas 绘制原语：老片的做法 —— 所有文字/卡片/网点都在 2D 画布上逐帧画，不靠 DOM 子元素。
export const PAPER = '#E9EEF2'
export const STAGE = '#1D2731'
export const CARD = '#F7F9FB'
export const INK = '#25313D'
export const DUST = '#8C9AA8'
export const ACC = '#FF5A36'
export const LINE = '#CDD6DE'
export const FONT = '"Microsoft YaHei UI","Microsoft YaHei","Noto Sans SC",sans-serif'
export const MONO = '"Consolas","JetBrains Mono",monospace'

export const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v))
export const easeOut = (u: number) => 1 - Math.pow(1 - clamp(u), 3)
export const easeInOut = (u: number) => {
  const x = clamp(u)
  return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2
}
/** 贴纸落地：1.16 → 1，带 3° 回正 */
export const slap = (u: number) => ({ scale: 1.16 - 0.16 * easeOut(u), rot: (3 * (1 - easeOut(u)) * Math.PI) / 180 })

export function rr(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const radius = Math.min(r, w / 2, h / 2)
  ctx.beginPath()
  ctx.moveTo(x + radius, y)
  ctx.arcTo(x + w, y, x + w, y + h, radius)
  ctx.arcTo(x + w, y + h, x, y + h, radius)
  ctx.arcTo(x, y + h, x, y, radius)
  ctx.arcTo(x, y, x + w, y, radius)
  ctx.closePath()
}

type TxtOpts = {
  size?: number
  weight?: number
  color?: string
  align?: CanvasTextAlign
  baseline?: CanvasTextBaseline
  font?: string
  alpha?: number
  letter?: number
}

export function txt(ctx: CanvasRenderingContext2D, s: string, x: number, y: number, o: TxtOpts = {}) {
  const size = o.size ?? 34
  ctx.save()
  ctx.globalAlpha = o.alpha ?? 1
  ctx.font = `${o.weight ?? 600} ${size}px ${o.font ?? FONT}`
  ctx.fillStyle = o.color ?? INK
  ctx.textAlign = o.align ?? 'left'
  ctx.textBaseline = o.baseline ?? 'alphabetic'
  ctx.fillText(s, x, y)
  ctx.restore()
}

/** 白底圆角卡 + 极轻投影 */
export function card(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, o: { fill?: string; stroke?: string; r?: number; shadow?: boolean } = {}) {
  ctx.save()
  if (o.shadow !== false) {
    ctx.shadowColor = 'rgba(22,34,46,0.12)'
    ctx.shadowBlur = 26
    ctx.shadowOffsetY = 10
  }
  rr(ctx, x, y, w, h, o.r ?? 28)
  ctx.fillStyle = o.fill ?? CARD
  ctx.fill()
  ctx.restore()
  if (o.stroke) {
    rr(ctx, x, y, w, h, o.r ?? 28)
    ctx.strokeStyle = o.stroke
    ctx.lineWidth = 3
    ctx.stroke()
  }
}

/** 胶囊按钮 */
export function pill(ctx: CanvasRenderingContext2D, s: string, x: number, y: number, h: number, o: { fill?: string; color?: string; size?: number; pad?: number; align?: 'left' | 'center' } = {}) {
  const size = o.size ?? 30
  ctx.save()
  ctx.font = `700 ${size}px ${FONT}`
  const w = ctx.measureText(s).width + (o.pad ?? 56) * 2
  const left = o.align === 'center' ? x - w / 2 : x
  card(ctx, left, y, w, h, { fill: o.fill ?? CARD, r: h / 2 })
  txt(ctx, s, left + w / 2, y + h / 2 + size * 0.36, { size, weight: 700, color: o.color ?? INK, align: 'center' })
  ctx.restore()
  return w
}

/** 米白纸底 + 48px 网点 + 顶部橙色进度条 */
export function paintStage(ctx: CanvasRenderingContext2D, W: number, H: number, progress: number) {
  const stage = ctx.createRadialGradient(W * 0.35, H * 0.46, 80, W * 0.5, H * 0.5, W * 0.78)
  stage.addColorStop(0, '#27333F')
  stage.addColorStop(0.55, STAGE)
  stage.addColorStop(1, '#161E26')
  ctx.fillStyle = stage
  ctx.fillRect(0, 0, W, H)

  card(ctx, 96, 60, W - 192, H - 120, { fill: PAPER, r: 40, shadow: true })

  ctx.save()
  rr(ctx, 96, 60, W - 192, H - 120, 40)
  ctx.clip()
  ctx.fillStyle = 'rgba(37,49,61,0.10)'
  for (let x = 100; x < W - 96; x += 48) for (let y = 64; y < H - 60; y += 48) ctx.fillRect(x, y, 2.6, 2.6)
  ctx.restore()

  ctx.fillStyle = 'rgba(37,49,61,0.14)'
  ctx.fillRect(0, 0, W, 7)
  ctx.fillStyle = ACC
  ctx.fillRect(0, 0, W * clamp(progress), 7)
}

/** 章节头：橙方块 + 中文 + 英文小标 */
export function chapterHead(ctx: CanvasRenderingContext2D, zh: string, en: string, x: number, y: number) {
  ctx.fillStyle = ACC
  ctx.fillRect(x, y - 24, 20, 20)
  txt(ctx, zh, x + 38, y, { size: 30, weight: 700 })
  // 先设字体再量中文宽度，否则量出来的是上一段文字的宽度（会压字）
  ctx.save()
  ctx.font = `700 30px ${FONT}`
  const zhWidth = ctx.measureText(zh).width
  ctx.restore()
  txt(ctx, en, x + 38 + zhWidth + 26, y - 2, { size: 19, weight: 500, color: DUST })
}

/** 烧进画面的字幕条 */
export function drawCaption(ctx: CanvasRenderingContext2D, W: number, H: number, text: string) {
  if (!text) return
  const size = 46
  ctx.save()
  ctx.font = `600 ${size}px ${FONT}`
  const w = ctx.measureText(text).width + 84
  const h = 86
  const x = (W - w) / 2
  const y = H * 0.845 - h / 2
  ctx.shadowColor = 'rgba(22,34,46,0.20)'
  ctx.shadowBlur = 18
  ctx.shadowOffsetY = 8
  rr(ctx, x, y, w, h, h / 2)
  ctx.fillStyle = CARD
  ctx.fill()
  ctx.restore()
  txt(ctx, text, W / 2, y + h / 2 + 2, { size, weight: 600, align: 'center', baseline: 'middle' })
}

/** 颗粒 + 暗角（老片同款，让画面不是干净单帧） */
export function drawGrain(ctx: CanvasRenderingContext2D, W: number, H: number, frame: number) {
  ctx.save()
  const ox = (frame * 37) % 180
  const oy = (frame * 53) % 180
  ctx.globalAlpha = 0.05
  ctx.globalCompositeOperation = 'multiply'
  ctx.fillStyle = '#C8CDD2'
  for (let x = -ox; x < W; x += 180) for (let y = -oy; y < H; y += 180) ctx.fillRect(x, y, 180, 180)
  ctx.restore()

  const vig = ctx.createRadialGradient(W / 2, H * 0.48, H * 0.34, W / 2, H * 0.5, H * 0.88)
  vig.addColorStop(0, 'rgba(0,0,0,0)')
  vig.addColorStop(1, 'rgba(14,20,26,0.28)')
  ctx.fillStyle = vig
  ctx.fillRect(0, 0, W, H)
}
