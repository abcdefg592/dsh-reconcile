/**
 * 用户点「归档旧清单并新建」时做的事：**只写不删**。
 *
 * 插件没有删文件/建目录的通道，所以：
 *   1. 旧 TASK.md 原样存成 TASK.<slug>.<UTC 时间>.md
 *   2. 旧 evidence 存成 TASK.evidence.<slug>.<时间>.json
 *   3. 原 TASK.evidence.json 覆盖成一份空证据（旧内容已经在归档里）
 *   4. 原 TASK.md 覆盖成只带 session 的空骨架（模型随后 open 不会被自己的占位项挡住）
 */
import { parseTask, skeleton, EVIDENCE_FILE, TASK_FILE, archiveNames } from './taskfile.js'

export function emptyEvidence(writer) {
  return {
    version: 1,
    writer,
    planDigest: null,
    items: {},
    manualAudit: {},
    summary: { total: 0, pass: 0, fail: 0, unverified: 0, unmet: 0 },
    headline: '未达标：0 项',
  }
}

/**
 * @param {{cwd: string, join: Function, writeText: Function}} io
 * @param {{raw: string, evidence?: object|null, session?: string|null, writer: string, now?: Date}} input
 */
export async function archivePlanFiles(io, { raw, evidence = null, session = null, writer, now = new Date() }) {
  const parsed = parseTask(raw)
  const slug = parsed.frontmatter?.task ?? 'task'
  const names = archiveNames(slug, now)
  await io.writeText(io.join(io.cwd, names.task), raw)
  let archivedEvidence = null
  if (evidence) {
    await io.writeText(io.join(io.cwd, names.evidence), JSON.stringify(evidence, null, 2))
    archivedEvidence = names.evidence
  }
  await io.writeText(io.join(io.cwd, EVIDENCE_FILE), JSON.stringify(emptyEvidence(writer), null, 2))
  await io.writeText(io.join(io.cwd, TASK_FILE), skeleton({ slug: 'new-task', session }))
  return { slug, archivedTask: names.task, archivedEvidence }
}
