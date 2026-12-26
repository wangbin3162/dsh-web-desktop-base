import { randomUUID } from 'node:crypto'
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { lstat, open, readdir, realpath, unlink } from 'node:fs/promises'
import os from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

export const inject = ['workspaceRegistry', 'sessionPersistence', 'sessions']

const SESSION_ID_RE = /^[a-zA-Z0-9_-]+$/
const LOG_FILE_RE = /^session(?:\.v\d+)?\.jsonl(?:\.zstd)?$/
const PREVIEW_CHAR_LIMIT = 80_000
const META_SLICE_BYTES = 64 * 1024
const TITLE_CHAR_LIMIT = 60
const RECYCLE_LOCK_NAME = '.eco-recycle.lock'

function validate(condition, message) {
  if (!condition) throw new Error(message)
}

function writeJsonAtomic(filePath, data) {
  mkdirSync(dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.${randomUUID()}.tmp`
  let fd
  try {
    fd = openSync(tmpPath, 'wx', 0o600)
    writeFileSync(fd, JSON.stringify(data, null, 2) + '\n', 'utf8')
    try { fsyncSync(fd) } catch {}
    closeSync(fd)
    fd = undefined
    renameSync(tmpPath, filePath)
  } catch (error) {
    if (fd !== undefined) {
      try { closeSync(fd) } catch {}
    }
    try { unlinkSync(tmpPath) } catch {}
    throw error
  }
}

async function removeFileIgnoreMissing(filePath) {
  try {
    await unlink(filePath)
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
}

async function acquireLock(dir) {
  const lockPath = join(dir, RECYCLE_LOCK_NAME)
  const handle = await open(lockPath, 'wx', 0o600)
  try {
    await handle.writeFile(String(process.pid), 'utf8')
  } finally {
    await handle.close()
  }
  return async () => {
    await removeFileIgnoreMissing(lockPath)
  }
}

/**
 * Resolve and validate a session's JSONL directory from `sessionPersistence.stat()`.
 * Rejects malformed IDs, non-JSONL backends, symlinked session directories, and unexpected filenames.
 */
export async function resolveSessionLogDir(sessionPersistence, id) {
  validate(typeof id === 'string' && SESSION_ID_RE.test(id), '无效的会话编号')
  const row = await sessionPersistence.stat(id)
  if (!row) return null
  const logPath = row.location?.path
  validate(row.location?.kind === 'jsonl' && logPath && row.header?.id === id, '此会话当前不支持清理，请稍后重试')

  const dir = dirname(resolve(logPath))
  validate(basename(dir) === id && LOG_FILE_RE.test(basename(logPath)), '会话存储路径异常，已停止清理')
  const dirStat = await lstat(dir)
  validate(dirStat.isDirectory() && !dirStat.isSymbolicLink(), '会话存储目录存在符号链接，已停止清理')
  const realDir = await realpath(dir)
  validate(basename(realDir) === id, '会话存储路径异常，已停止清理')
  return realDir
}

/**
 * Read a bounded preview (up to 80 KB of user/assistant text) from a stored session.
 */
export async function previewSession(sessionPersistence, id, maxChars = PREVIEW_CHAR_LIMIT) {
  validate(typeof id === 'string' && SESSION_ID_RE.test(id), '无效的会话编号')
  const handle = await sessionPersistence.open(id, 'read')
  try {
    const { events } = await handle.read()
    const lines = []
    let left = maxChars
    let truncated = false
    for (const evt of events || []) {
      const type = evt?.type
      if (type !== 'user/message' && type !== 'assistant/message') continue
      const msg = evt?.data?.message ?? evt?.data
      if (type === 'user/message' && msg?.source?.kind && msg.source.kind !== 'user') continue
      const text = (msg?.content || [])
        .map((part) => (part?.type === 'text' ? part.text : part?.type === 'image' ? '[图片]' : ''))
        .join('')
        .trim()
      if (!text) continue
      if (text.length > left) {
        lines.push({ user: type === 'user/message', text: text.slice(0, left) })
        truncated = true
        left = 0
        break
      }
      lines.push({ user: type === 'user/message', text })
      left -= text.length
    }
    return { lines, truncated }
  } finally {
    await handle.close()
  }
}

function loadRecords(filePath) {
  if (!existsSync(filePath)) return new Map()
  try {
    const raw = JSON.parse(readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''))
    return new Map(Array.isArray(raw) ? raw : [])
  } catch {
    return new Map()
  }
}

function extractEventText(evt) {
  const type = evt?.type
  if (type !== 'user/message' && type !== 'assistant/message') return null
  const msg = evt?.data?.message ?? evt?.data
  if (type === 'user/message' && msg?.source?.kind && msg.source.kind !== 'user') return null
  const text = (msg?.content || [])
    .map((part) => (part?.type === 'text' ? part.text : part?.type === 'image' ? '[图片]' : ''))
    .join('')
    .trim()
  return text ? { user: type === 'user/message', text } : null
}

function parseJsonlChunk(text) {
  const events = []
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line[0] !== '{') continue
    try {
      const parsed = JSON.parse(line)
      if (parsed && typeof parsed === 'object') events.push(parsed)
    } catch {
      // Ignore partial/corrupt lines from bounded head/tail reads.
    }
  }
  return events
}

function normalizeTimestamp(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.round(value)
  if (typeof value === 'string' && value.trim()) {
    const ms = Date.parse(value)
    if (Number.isFinite(ms) && ms > 0) return ms
  }
  return null
}

function truncateTitle(text) {
  const singleLine = String(text || '').replace(/\s+/g, ' ').trim()
  if (!singleLine) return ''
  return singleLine.length > TITLE_CHAR_LIMIT ? `${singleLine.slice(0, TITLE_CHAR_LIMIT)}…` : singleLine
}

async function readSessionSummary(sessionPersistence, sessions, id) {
  const summary = {
    id,
    title: '',
    updatedAt: null,
    messageCount: null,
  }

  try {
    const live = sessions?.get?.(id)
    const liveTitle = live?.header?.title || live?.title
    if (typeof liveTitle === 'string' && liveTitle.trim()) {
      summary.title = truncateTitle(liveTitle)
    }
    const liveTs = normalizeTimestamp(live?.header?.updatedAt ?? live?.updatedAt ?? live?.header?.modifiedAt)
    if (liveTs !== null) summary.updatedAt = liveTs
  } catch {
    // Ignore live session metadata errors.
  }

  let row = null
  try {
    row = await sessionPersistence?.stat?.(id)
  } catch {
    return summary
  }
  if (!row) return summary

  if (!summary.title && typeof row.header?.title === 'string' && row.header.title.trim()) {
    summary.title = truncateTitle(row.header.title)
  }
  const headerTs = normalizeTimestamp(
    row.header?.updatedAt ?? row.header?.modifiedAt ?? row.header?.createdAt,
  )
  if (summary.updatedAt === null && headerTs !== null) {
    summary.updatedAt = headerTs
  }

  const logPath = row.location?.path
  if (row.location?.kind !== 'jsonl' || !logPath || logPath.endsWith('.zstd')) {
    return summary
  }

  try {
    const dir = await resolveSessionLogDir(sessionPersistence, id)
    if (!dir) return summary
    const resolvedLog = resolve(logPath)
    const logStat = await lstat(resolvedLog)
    if (!logStat.isFile() || logStat.isSymbolicLink()) return summary
    const realLog = await realpath(resolvedLog)
    if (dirname(realLog) !== dir) return summary
    const fileStat = logStat

    if (summary.updatedAt === null && Number.isFinite(fileStat.mtimeMs)) {
      summary.updatedAt = Math.round(fileStat.mtimeMs)
    }

    const handle = await open(realLog, 'r')
    try {
      const size = fileStat.size
      if (size <= 0) {
        summary.messageCount = 0
        return summary
      }
      const headLen = Math.min(size, META_SLICE_BYTES)
      const headBuf = Buffer.alloc(headLen)
      const headRead = await handle.read(headBuf, 0, headLen, 0)
      const headEvents = parseJsonlChunk(headBuf.subarray(0, headRead.bytesRead).toString('utf8'))

      let tailEvents = []
      if (size > META_SLICE_BYTES) {
        const tailLen = Math.min(size - headLen, META_SLICE_BYTES)
        const tailOffset = size - tailLen
        const tailBuf = Buffer.alloc(tailLen)
        const tailRead = await handle.read(tailBuf, 0, tailLen, tailOffset)
        const rawTail = tailBuf.subarray(0, tailRead.bytesRead).toString('utf8')
        // Drop the first line when starting mid-file so it cannot be misparsed.
        const firstNl = rawTail.indexOf('\n')
        tailEvents = firstNl >= 0 ? parseJsonlChunk(rawTail.slice(firstNl + 1)) : []
      }

      let count = 0
      for (const evt of headEvents) {
        const candidateTitle = evt?.data?.title ?? evt?.title
        if ((evt?.type === 'session/title' || evt?.type === 'session/rename' || evt?.type === 'meta') && typeof candidateTitle === 'string' && candidateTitle.trim()) {
          summary.title = truncateTitle(candidateTitle)
        }
        const msg = extractEventText(evt)
        if (msg) {
          count += 1
          if (!summary.title && msg.user) summary.title = truncateTitle(msg.text)
        }
      }

      let latestTs = null
      for (const evt of tailEvents) {
        const candidateTitle = evt?.data?.title ?? evt?.title
        if ((evt?.type === 'session/title' || evt?.type === 'session/rename') && typeof candidateTitle === 'string' && candidateTitle.trim()) {
          summary.title = truncateTitle(candidateTitle)
        }
        const msg = extractEventText(evt)
        if (msg) count += 1
        const ts = normalizeTimestamp(evt?.timestamp ?? evt?.ts ?? evt?.time ?? evt?.data?.timestamp)
        if (ts !== null && (latestTs === null || ts > latestTs)) latestTs = ts
      }

      if (latestTs !== null) {
        summary.updatedAt = latestTs
      } else if (tailEvents.length === 0) {
        for (const evt of headEvents) {
          const ts = normalizeTimestamp(evt?.timestamp ?? evt?.ts ?? evt?.time ?? evt?.data?.timestamp)
          if (ts !== null && (latestTs === null || ts > latestTs)) latestTs = ts
        }
        if (latestTs !== null) summary.updatedAt = latestTs
      }

      summary.messageCount = count
    } finally {
      await handle.close()
    }
  } catch {
    // Best-effort metadata enrichment must never fail listing.
  }

  return summary
}

/**
 * Create the eco-desktop session recycle service (`ecoRecycle`).
 * Note: Official DSH 0.3.0-rc.5 does not export `SessionWriteLease` or `commitArchivedRemoval`,
 * so purge operations serialize via an in-plugin queue + per-directory atomic lock file.
 */
export function createRecycleService({
  file,
  workspaceRegistry,
  sessionPersistence,
  sessions,
  logger = console,
  recordJournal,
}) {
  const records = loadRecords(file)
  const running = new Set()
  let purgeQueue = Promise.resolve()

  const persist = (next) => {
    writeJsonAtomic(file, [...next])
    records.clear()
    for (const [id, pending] of next) {
      records.set(id, pending)
    }
  }

  const archivedSet = () => new Set(workspaceRegistry.archivedSessionIds || [])
  const listIds = () => [...archivedSet()].filter((id) => !records.has(id))
  const listVisible = async () => {
    const ids = listIds()
    return Promise.all(ids.map((id) => readSessionSummary(sessionPersistence, sessions, id)))
  }

  const clean = async (id) => {
    if (!records.get(id) || running.has(id)) return false
    if (sessions.get(id) || !archivedSet().has(id)) return false
    running.add(id)
    try {
      const dir = await resolveSessionLogDir(sessionPersistence, id)
      if (dir) {
        const release = await acquireLock(dir)
        try {
          if (sessions.get(id) || !archivedSet().has(id)) return false
          const entries = await readdir(dir, { withFileTypes: true })
          const logs = entries
            .filter((entry) => entry.isFile() && LOG_FILE_RE.test(entry.name))
            .map((entry) => entry.name)
            // Remove older generations first so an interrupted cleanup cannot revive them.
            .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))

          const sessionsDir = dirname(dir)
          if (basename(sessionsDir) === 'sessions') {
            const home = dirname(sessionsDir)
            const cacheDir = join(home, 'storages', 'session_projcache', 'sessions')
            if (existsSync(cacheDir)) {
              const cacheStat = await lstat(cacheDir).catch(() => null)
              if (cacheStat?.isDirectory() && !cacheStat.isSymbolicLink()) {
                await removeFileIgnoreMissing(join(cacheDir, `${id}.json`))
              }
            }
          }

          for (const logName of logs) {
            await removeFileIgnoreMissing(join(dir, logName))
          }
        } finally {
          await release()
        }
      }
      const next = new Map(records)
      next.set(id, false)
      persist(next)
      return true
    } catch (error) {
      logger?.warn?.(`[recycle] 会话 ${id} 暂时被占用或无法清理，将在下次启动时重试：${error?.message || error}`)
      return false
    } finally {
      running.delete(id)
    }
  }

  const runSerialized = (fn) => {
    const task = purgeQueue.then(fn, fn)
    purgeQueue = task.catch(() => {})
    return task
  }

  const purge = async (ids) => {
    validate(Array.isArray(ids) && ids.length > 0, '请选择要彻底删除的会话')
    validate(new Set(ids).size === ids.length, '存在重复的会话编号')

    const commit = async () => {
      const archived = archivedSet()
      for (const id of ids) {
        validate(typeof id === 'string' && archived.has(id) && !records.has(id), '会话状态已变化，请刷新回收站')
        validate(!sessions.get(id), '会话仍在运行中，请关闭后再彻底删除')
        await resolveSessionLogDir(sessionPersistence, id)
      }
      const next = new Map(records)
      for (const id of ids) {
        next.set(id, true)
      }
      persist(next)
    }

    await runSerialized(async () => {
      if (typeof workspaceRegistry.commitArchivedRemoval === 'function') {
        await workspaceRegistry.commitArchivedRemoval(ids, commit)
      } else {
        await commit()
      }
    })

    for (const id of ids) {
      await clean(id)
    }
    const result = { pending: ids.some((id) => records.get(id)) }
    try {
      recordJournal?.({
        kind: 'session',
        action: 'recycle.purge',
        summary: `彻底删除 ${ids.length} 个会话`,
        details: { count: ids.length, ids: [...ids] },
      })
    } catch {
      // Non-blocking audit logging must never break recycle operations.
    }
    return result
  }

  const preview = async (id) => {
    const archived = archivedSet()
    validate(typeof id === 'string' && archived.has(id) && !records.has(id), '会话状态已变化，请刷新回收站')
    return previewSession(sessionPersistence, id)
  }

  const drainPending = async () => {
    for (const [id, pending] of [...records]) {
      if (pending) await clean(id)
    }
  }

  const trash = async (raw) => {
    const payload = typeof raw === 'string' ? JSON.parse(raw) : raw
    const op = payload?.op
    if (op === 'list') return JSON.stringify(await listVisible())
    if (op === 'preview') {
      validate(Array.isArray(payload.ids) && payload.ids.length === 1, '预览请求参数无效')
      return JSON.stringify(await preview(payload.ids[0]))
    }
    validate(op === 'purge', '无效的删除请求')
    return JSON.stringify(await purge(payload.ids))
  }

  return {
    list: listVisible,
    listIds,
    preview,
    purge,
    trash,
    clean,
    drainPending,
    isRemoved: (id) => records.has(id),
    pendingCount: () => [...records.values()].filter(Boolean).length,
  }
}

export async function apply(ctx) {
  const dshHome = process.env.DSH_HOME || join(os.homedir(), '.dsh')
  const file = join(dshHome, 'removed-sessions.json')
  const service = createRecycleService({
    file,
    workspaceRegistry: ctx.workspaceRegistry,
    sessionPersistence: ctx.sessionPersistence,
    sessions: ctx.sessions,
    logger: ctx.logger || console,
    recordJournal: (entry) => {
      try {
        ctx.get?.('ecoJournal')?.record?.(entry)
      } catch {
        // Non-blocking audit logging must never break recycle operations.
      }
    },
  })

  ctx.provide('ecoRecycle', service)

  ctx.inject?.(['connection'], (inner) => {
    inner.connection.fetch.register({
      path: '/api/eco.recycle',
      methods: ['GET', 'POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        try {
          if (request.method === 'GET') {
            return Response.json(
              { ok: true, data: { items: await service.list(), pendingCount: service.pendingCount() } },
              { headers: { 'Cache-Control': 'private, no-store' } },
            )
          }
          const body = await request.json()
          if (body?.op === 'preview') {
            const data = await service.preview(body.id)
            return Response.json({ ok: true, data }, { headers: { 'Cache-Control': 'private, no-store' } })
          }
          if (body?.op === 'purge') {
            const data = await service.purge(body.ids)
            return Response.json(
              { ok: true, data: { ...data, items: await service.list(), pendingCount: service.pendingCount() } },
              { headers: { 'Cache-Control': 'private, no-store' } },
            )
          }
          return Response.json({ ok: false, error: '不支持的操作类型' }, { status: 400 })
        } catch (error) {
          return Response.json({ ok: false, error: error?.message || '操作失败' }, { status: 400 })
        }
      },
    })
  })

  const policy = ctx.get?.('ecoCapabilities')
  if (policy && typeof policy === 'object') {
    policy.trash = service.trash
    ctx.effect?.(() => () => {
      if (policy.trash === service.trash) delete policy.trash
    }, 'recycle: detach capability trash handler')
  }

  ctx.on?.('workspace/session-unarchiving', ({ sessionId } = {}) => {
    validate(!service.isRemoved(sessionId), '会话已永久删除，无法还原')
  })

  ctx.on?.('session/disposed', (session) => {
    if (session?.id && service.isRemoved(session.id)) {
      void service.clean(session.id)
    }
  }, { global: true })

  await service.drainPending()
}
