/**
 * 从会话事件里提取「用户原话提到过的路径」。
 *
 * 为什么单独成文件：这条证据曾经把**助手自己的工具痕迹**也算进来
 * （用户三句话里没有任何路径，却冒出 8 条 sessionPaths，最后候选是我读过的 TASK.md）。
 * 这里把「什么算用户原话」收紧成可测试的规则：
 *   - 只认 `user/message`；
 *   - 消息里只要混进 tool_use / tool_result / function_call 之类的块，整条跳过（工具结果常以 user 角色回写）；
 *   - 只取 text 块；插件注入的 `[交账] …` 笔记不算用户说的；
 *   - 显式 synthetic / hidden / injected 的消息跳过；
 *   - 只保留像文件路径的（带扩展名），过滤 URL、IP、纯数字。
 */

const RE_PATH = /((?:[A-Za-z]:)?[\\/])?(?:[\w.\-@]+\/)*[\w.\-@]+\.[A-Za-z0-9]{1,8}\b/gu
const RE_TOOL_BLOCK = /^(tool_use|tool_result|tool_call|tool-call|function_call|function_result|computer_call|web_search_call)$/iu
const RE_INJECTED = /^\s*\[?交账\]?/u
const RE_URL = /^[a-z][a-z0-9+.-]*:\/\//iu
const RE_IP = /^\d+\.\d+\.\d+\.\d+$/u

/** 一段文字里像文件路径的片段（已过滤 URL / IP / 过短 / 过长）。 */
export function pathsInText(text) {
  // 先摘掉完整 URL：否则 `http://127.0.0.1:8080` 会被拆出 `/127.0.0.1` 这种假路径。
  const cleaned = String(text ?? '').replace(/[a-z][a-z0-9+.-]*:\/\/\S+/giu, ' ')
  const out = []
  for (const m of cleaned.matchAll(RE_PATH)) {
    const value = m[0].replace(/\\/gu, '/')
    if (value.length < 3 || value.length > 240) continue
    if (RE_URL.test(value) || RE_IP.test(value)) continue
    if (RE_IP.test(value.replace(/^\/+/u, ''))) continue
    out.push(value)
  }
  return out
}

/**
 * 一条事件是否算「用户自己打的字」；是则返回它包含的文本块。
 * @returns {string[]} 空数组 = 不是用户原话
 */
export function userAuthoredTexts(event) {
  if (!event || event.type !== 'user/message') return []
  const data = event.data ?? {}
  if (data.synthetic === true || data.hidden === true || data.injected === true) return []
  const blocks = Array.isArray(data.content) ? data.content : []
  if (blocks.length === 0) return []
  // 工具结果/调用常以 user 角色回写：只要混进这类块，整条消息都不算用户原话
  if (blocks.some((block) => RE_TOOL_BLOCK.test(String(block?.type ?? '')))) return []
  const texts = blocks
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .filter((text) => !RE_INJECTED.test(text.trim()))
  return texts
}

/**
 * 事件列表 → 路径计数（按出现次数，不按消息数）。
 * @param {Array} events
 * @returns {Array<{path: string, count: number}>}
 */
export function collectSessionPaths(events) {
  const counts = new Map()
  for (const event of events ?? []) {
    for (const text of userAuthoredTexts(event)) {
      for (const path of pathsInText(text)) {
        counts.set(path, (counts.get(path) ?? 0) + 1)
      }
    }
  }
  return [...counts.entries()].map(([path, count]) => ({ path, count }))
}
