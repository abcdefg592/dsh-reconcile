/**
 * demo 里的 exec shim —— 必须和宿主同一条「错误路径」：
 * 宿主里 spawn 失败/命令被拦会返回 { blocked: true }，判「未验证」；
 * 这里以前写 `exitCode: result.status ?? 1`，于是「根本没跑起来」被显示成「退出码 1 = 失败」，
 * 恰好伪造了这个插件最反对的东西：把没验证的东西说成失败。
 */

/** spawnSync / spawn 的结果 → judgeItem 认识的 exec 结果。 */
export function shimExecResult(result) {
  if (!result) return { blocked: true, detail: '没有拿到命令结果' }
  if (result.error) {
    const error = result.error
    const code = error.code ?? error.name ?? 'spawn-error'
    return { blocked: true, detail: `${code}：${error.message ?? String(error)}` }
  }
  return {
    exitCode: typeof result.status === 'number' ? result.status : (typeof result.exitCode === 'number' ? result.exitCode : 1),
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  }
}

/** 跨平台执行一条 shell 命令：Windows 用 PowerShell，其余用 /bin/sh。 */
export function shellInvocation(command) {
  if (process.platform === 'win32') {
    return { file: 'powershell', args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command] }
  }
  return { file: '/bin/sh', args: ['-c', command] }
}
