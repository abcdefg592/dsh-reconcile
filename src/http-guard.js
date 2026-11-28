/**
 * Host 路由的准入判定：只接受 loopback。
 *
 * 纯函数，不引任何 HTTP 框架，方便离线单测。任何一项不满足都 403。
 * - 请求头 Host 必须是 loopback 主机名（127.0.0.1 / ::1 / ::ffff:127.0.0.1）
 * - 套接字对端必须是 loopback（防 Host 头伪造 + 反代）
 * - sec-fetch-site: cross-site 一律拒
 * - 带了 Origin 就必须是 loopback 源
 */

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1', 'localhost'])

export const LOOPBACK_ONLY = Object.freeze({
  status: 403,
  body: { error: 'forbidden', reason: 'loopback-only' },
})

/** 把 "127.0.0.1:57471" / "[::1]:57471" / "::1" 拆成 host。 */
export function hostnameOf(hostHeader) {
  const raw = String(hostHeader ?? '').trim().toLowerCase()
  if (raw === '') return null
  if (raw.startsWith('[')) {
    const end = raw.indexOf(']')
    if (end < 0) return null
    return raw.slice(1, end)
  }
  const lastColon = raw.lastIndexOf(':')
  if (lastColon > 0 && raw.indexOf(':') === lastColon) return raw.slice(0, lastColon)
  return raw
}

export function isLoopbackAddress(address) {
  const value = String(address ?? '').trim().toLowerCase()
  if (value === '') return false
  if (value.startsWith('::ffff:')) return isLoopbackAddress(value.slice(7))
  return LOOPBACK_HOSTS.has(value)
}

function originHostname(origin) {
  try {
    const url = new URL(origin)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return url.hostname.toLowerCase()
  } catch {
    return null
  }
}

/**
 * @param {{headers: Record<string,string|string[]|undefined>, remoteAddress?: string}} request
 * @returns {{ok: boolean, status?: number, reason?: string}}
 */
export function admitLocalRequest(request) {
  const headers = request?.headers ?? {}
  const get = (name) => {
    const value = headers[name] ?? headers[name.toLowerCase()] ?? headers[name.toUpperCase()]
    return Array.isArray(value) ? value.join(',') : value
  }

  const fetchSite = String(get('sec-fetch-site') ?? '').trim().toLowerCase()
  if (fetchSite === 'cross-site') return { ok: false, status: 403, reason: 'sec-fetch-site: cross-site' }

  const origin = get('origin')
  if (origin !== undefined && origin !== null && String(origin).trim() !== '') {
    const host = originHostname(origin)
    if (!host || !isLoopbackAddress(host)) return { ok: false, status: 403, reason: `origin 不是 loopback：${origin}` }
  }

  const hostHeader = get('host')
  if (hostHeader === undefined || hostHeader === null || String(hostHeader).trim() === '') {
    return { ok: false, status: 403, reason: '缺少 Host 头' }
  }
  const host = hostnameOf(hostHeader)
  if (!host || !isLoopbackAddress(host)) return { ok: false, status: 403, reason: `Host 不是 loopback：${hostHeader}` }

  if (request?.remoteAddress !== undefined) {
    if (!isLoopbackAddress(request.remoteAddress)) {
      return { ok: false, status: 403, reason: `对端不是 loopback：${request.remoteAddress}` }
    }
  }

  return { ok: true }
}

/** 统一构造 JSON 响应头（无缓存、不开 CORS）。 */
export function jsonHeaders() {
  return {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  }
}
