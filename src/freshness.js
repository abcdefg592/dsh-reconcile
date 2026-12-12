/**
 * 判定新鲜度：绿账最危险的状态不是红，是「绿但过期」。
 *
 * 这里只做纯计算（可离线测）：给一个 checkedAt（ISO 字符串或毫秒）和 now，
 * 返回相对时间文案 + 是否过期。不重跑任何命令。
 */

/** 超过这个岁数就算过期：跨夜的对账不该继续被当成「刚刚核过」。 */
export const STALE_AFTER_MS = 24 * 60 * 60 * 1000

/** 毫秒 → 人类可读的相对时间（中文）。 */
export function relativeTime(ms) {
  const abs = Math.abs(Number(ms) || 0)
  const minute = 60 * 1000
  if (abs < minute) return '刚刚'
  if (abs < 60 * minute) return `${Math.floor(abs / minute)} 分钟${ms < 0 ? '后' : '前'}`
  if (abs < 24 * 60 * minute) return `${Math.floor(abs / (60 * minute))} 小时${ms < 0 ? '后' : '前'}`
  const days = Math.floor(abs / (24 * 60 * minute))
  return `${days} 天${ms < 0 ? '后' : '前'}`
}

/**
 * @param {string|number|null} checkedAt
 * @param {number} [now]
 * @returns {{ at: number|null, ageMs: number|null, days: number|null, stale: boolean, text: string }}
 */
export function describeAge(checkedAt, now = Date.now()) {
  if (checkedAt === null || checkedAt === undefined || checkedAt === '') {
    return { at: null, ageMs: null, days: null, stale: true, text: '还没对账过' }
  }
  const at = typeof checkedAt === 'number' ? checkedAt : Date.parse(String(checkedAt))
  if (!Number.isFinite(at)) return { at: null, ageMs: null, days: null, stale: true, text: '对账时间不可读' }
  const ageMs = now - at
  const days = Math.floor(ageMs / (24 * 60 * 60 * 1000))
  return {
    at,
    ageMs,
    days,
    stale: ageMs > STALE_AFTER_MS,
    text: relativeTime(ageMs),
  }
}
