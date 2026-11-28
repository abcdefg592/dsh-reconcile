/**
 * Host 侧基础设施：路径、沙箱策略、文件读写、命令执行、探测用的 IO。
 * 从 index.js 里拆出来（原来 apply() 一个函数 900 行），边界就是「只依赖 ctx + config」。
 */
import path from 'node:path'
import { readFile, writeFile, stat, readdir } from 'node:fs/promises'

/**
 * @param {object} ctx cordis 上下文
 * @param {object} config 归一化后的插件配置
 * @param {{ getManual: (sessionId: string) => Record<string, unknown> }} deps
 */
export function createIo(ctx, config, deps) {
  const cwdOf = (agent) => {
    const session = agent?.session
    try {
      const dir = ctx.get('workingDirectory')?.get?.(session)
      if (typeof dir === 'string' && dir !== '') return dir
    } catch {
      // 忽略：回落到 session header
    }
    const fromHeader = session?.header?.cwd
    if (typeof fromHeader === 'string' && fromHeader !== '') return fromHeader
    return process.cwd()
  }

  const policyOf = (agent) => {
    try {
      return ctx.get('sandboxPolicy')?.resolve?.(agent?.session ? { session: agent.session } : {}) ?? { mode: 'workspace-write' }
    } catch {
      return { mode: 'workspace-write' }
    }
  }

  const rel = (cwd, abs) => {
    const r = path.relative(cwd, abs)
    return r === '' ? '.' : r.split(path.sep).join('/')
  }

  const readText = async (cwd, p) => {
    const abs = path.isAbsolute(p) ? p : path.join(cwd, p)
    try {
      return await readFile(abs, 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') {
        const missing = new Error(`ENOENT: ${p}`)
        missing.code = 'ENOENT'
        throw missing
      }
      throw error
    }
  }

  /** 写文件：先看沙箱策略，再走 ctx.fs（尊重 session 模式），最后才回落 node:fs。 */
  const writeText = async (agent, cwd, p, text) => {
    const abs = path.isAbsolute(p) ? p : path.join(cwd, p)
    const policy = policyOf(agent)
    if (policy?.mode === 'read-only') {
      const error = new Error(`cannot write "${rel(cwd, abs)}": file access denied under read-only mode`)
      error.code = 'FS_SANDBOX_DENIED'
      throw error
    }
    const fsSvc = ctx.get('fs')
    if (fsSvc?.resolve && fsSvc?.writeText) {
      try {
        const target = await fsSvc.resolve(abs, { cwd })
        await fsSvc.writeText(target, text, undefined, undefined, policy)
        return
      } catch (error) {
        if (error?.code === 'FS_SANDBOX_DENIED') throw error
        // 服务层不可用时回落（例如非 Desktop 组合），下面继续用 node:fs
      }
    }
    await writeFile(abs, text, 'utf8')
  }

  const listDir = async (dir) => {
    const entries = await readdir(dir, { withFileTypes: true })
    return entries.map((e) => ({ name: e.name, isDir: e.isDirectory() }))
  }

  const statOf = async (abs) => {
    const info = await stat(abs)
    return { isDir: info.isDirectory(), mtimeMs: info.mtimeMs, size: info.size }
  }

  /**
   * Windows PowerShell 5.1 的 `-Command` 会把任何非零退出码压成 1，
   * 直接用 `$LASTEXITCODE` 透传才能真正拿到 3 / 7 / 127 这些码。
   * （实测：`node -e "process.exit(3)"` 不包装时报 1，包装后报 3。）
   */
  const wrapWindows = (command) => `${String(command)}\n; if ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE } else { exit 0 }`

  /** 起命令：只读沙箱直接拒绝（判未验证），其余走 ctx.subprocess。 */
  const makeExec = (agent) => {
    const sub = ctx.get('subprocess')
    if (!sub?.spawn) {
      return async () => ({ blocked: true, detail: '当前环境没有 subprocess 服务' })
    }
    return async (command, opts = {}) => {
      const policy = policyOf(agent)
      if (policy?.mode === 'read-only') {
        return { blocked: true, detail: '当前会话是只读沙箱（read-only），命令未执行' }
      }
      const cwd = opts.cwd ?? cwdOf(agent)
      const isWin = process.platform === 'win32'
      let exe
      try {
        exe = await sub.resolveExecutable(isWin ? 'pwsh' : 'sh')
      } catch {
        try {
          exe = await sub.resolveExecutable(isWin ? 'powershell.exe' : 'bash')
        } catch (error) {
          return { blocked: true, detail: `找不到可用的 shell：${error?.message ?? error}` }
        }
      }
      const argv = isWin
        ? [exe, '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', wrapWindows(command)]
        : [exe, '-lc', command]
      const started = Date.now()
      let handle
      try {
        handle = sub.spawn({
          argv,
          cwd,
          stdio: {
            stdin: 'ignore',
            stdout: { maxBytes: 65536 },
            stderr: { maxBytes: 16384 },
          },
          graceMs: 3000,
          signal: opts.signal,
        })
      } catch (error) {
        return { blocked: true, detail: `命令无法启动：${error?.message ?? error}` }
      }
      const timeoutMs = Math.min(Number(opts.timeoutMs ?? config.commandTimeoutMs) || 120000, 2147483647)
      let timedOut = false
      const timer = setTimeout(() => {
        timedOut = true
        try { handle.terminate() } catch { /* 已退出 */ }
      }, timeoutMs)
      let outcome
      try {
        outcome = await handle.done
      } catch (error) {
        clearTimeout(timer)
        return { blocked: true, detail: `命令启动失败：${error?.message ?? error}` }
      }
      clearTimeout(timer)
      const stdout = handle.collected?.stdout?.readFrom?.(0)?.text ?? ''
      const stderr = handle.collected?.stderr?.readFrom?.(0)?.text ?? ''
      return {
        exitCode: timedOut ? null : outcome?.exitCode ?? null,
        timedOut,
        stdout,
        stderr,
        cwd,
        shell: path.basename(exe),
        durationMs: Date.now() - started,
      }
    }
  }

  const ioFor = (agent) => {
    const cwd = cwdOf(agent)
    return {
      cwd,
      join: (...parts) => path.join(...parts),
      relative: (abs) => rel(cwd, abs),
      readText: (p) => readText(cwd, p),
      writeText: (p, text) => writeText(agent, cwd, p, text),
      readFile: async (p) => {
        const abs = path.isAbsolute(p) ? p : path.join(cwd, p)
        try {
          const info = await stat(abs)
          if (info.isDirectory()) return { ok: false, error: '是目录不是文件' }
          return { ok: true, text: await readFile(abs, 'utf8'), mtimeMs: info.mtimeMs }
        } catch (error) {
          if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') {
            return { ok: false, code: 'ENOENT', missing: true, error: 'ENOENT' }
          }
          return { ok: false, error: String(error?.message ?? error) }
        }
      },
      exec: makeExec(agent),
      list: listDir,
      stat: statOf,
      now: () => Date.now(),
      // 人工判定只从内存来（UI 路由写入），不从 evidence.json 读：那个文件模型也能写。
      manualDecisions: deps.getManual(agent?.session?.id),
      actor: 'user',
    }
  }

  /** 会话里已出现过哪些路径（机制一的一条证据来源）。只统计用户原话。 */
  const sessionPathCounts = (agent) => {
    const counts = new Map()
    const session = agent?.session
    if (!session) return []
    let events = []
    try {
      events = session.ownEvents?.() ?? session.snapshotEvents?.(0) ?? []
    } catch {
      events = []
    }
    const bump = (text) => {
      for (const m of String(text ?? '').matchAll(/((?:[A-Za-z]:)?[\\/])?(?:[\w.\-@]+\/)*[\w.\-@]+\.[A-Za-z0-9]{1,8}\b/gu)) {
        const value = m[0].replace(/\\/gu, '/')
        if (value.length < 3 || value.length > 240) continue
        counts.set(value, (counts.get(value) ?? 0) + 1)
      }
    }
    for (const event of events) {
      const data = event?.data
      if (!data) continue
      // 只统计用户原话：助手自己的工具调用会抬高「我刚写过的文件」，那不是在探测用户意图。
      if (event.type === 'user/message') {
        for (const block of data.content ?? []) if (block?.type === 'text') bump(block.text)
      }
    }
    return [...counts.entries()].map(([p, count]) => ({ path: p, count }))
  }

  return { cwdOf, policyOf, rel, readText, writeText, listDir, statOf, makeExec, ioFor, sessionPathCounts, wrapWindows }
}
