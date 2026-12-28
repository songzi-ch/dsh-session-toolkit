/**
 * Host half of @local/dsh-session-toolkit.
 *
 * Provides one narrow Connection RPC channel (`/session-toolkit`) that permanently
 * removes a Session's stored log and cached state, or removes a Workspace's
 * registration together with every Session it accounts for.
 *
 * The installed Harness has no session-deletion API: the persistence seam is
 * append-only and the Workspace registry only detaches accounts. This plugin
 * therefore combines the existing lifecycle surfaces:
 *
 *   1. refuse while the composed `workspace/session-activity` providers report
 *      running work for the Session;
 *   2. dispose a live Agent through its owner effect (the same teardown that
 *      unloading its owning context performs), so the Session leaves the store
 *      and the write handle is closed;
 *   3. remove the Workspace account plus archive/pin references;
 *   4. remove the session-owned persistence directory and projection cache;
 *   5. emit the existing forwarded `api-session/removed` event.
 *
 * Only the browser Client of this bundle calls the channel. It is not exposed
 * to the agent as a tool: permanent deletion stays a deliberate user action.
 */
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { constants as zlibConstants, zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import z from '@deepseek-ai/schemastery'

export const name = 'session-toolkit'

export const inject = [
  'connection',
  'sessions',
  'agents',
  'sessionPersistence',
  'sessionQuery',
  'workspaceRegistry',
]

/**
 * Live user settings. Every field is volatile, so the Settings · 会话工具箱
 * panel (or this bundle's page) can save edits through the Host settings
 * service without reloading the plugin. The browser half reads the same form
 * and applies them to alerts, highlighting, pet shouts and delete menu items.
 */
export const Config = z.object({
  alertsEnabled: z.boolean().default(true).volatile(),
  soundEnabled: z.boolean().default(true).volatile(),
  soundVolume: z.number().min(0).max(1).default(0.5).volatile(),
  popupEnabled: z.boolean().default(true).volatile(),
  rowHighlight: z.boolean().default(true).volatile(),
  petEnabled: z.boolean().default(true).volatile(),
  deleteEnabled: z.boolean().default(true).volatile(),
})

const CHANNEL = '/session-toolkit'
const EFFECT_META = Symbol.for('cordis.effect')

class HardDeleteError extends Error {
  constructor(code, message, details = {}) {
    super(message)
    this.name = 'HardDeleteError'
    this.code = code
    this.details = details
  }
}

const messageOf = (error) => error instanceof Error ? error.message : String(error)
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Same single-segment encoder as dsh-session-persistence-jsonl's format.ts.
 * It is reimplemented (20 lines) so this bundle does not depend on a
 * package-private source export of the installed Harness.
 */
function encodeSessionPathSegment(raw) {
  if (raw.length === 0) throw new Error('cannot encode an empty path segment')
  if (raw === '.') return '~002E'
  if (raw === '..') return '~002E~002E'
  let out = ''
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i)
    const ch = String.fromCharCode(code)
    if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) out += ch
    else out += '~' + code.toString(16).toUpperCase().padStart(4, '0')
  }
  return out
}

/** Same readable, lossy project directory key as dsh-session-persistence-jsonl. */
function sessionProjectKey(cwd) {
  if (cwd.length === 0) throw new Error('cannot encode an empty project path')
  let readable = ''
  let separatorRun = false
  for (let i = 0; i < cwd.length; i++) {
    const code = cwd.charCodeAt(i)
    const ch = String.fromCharCode(code)
    if (ch === '/' || ch === '\\' || ch === ':') {
      if (!separatorRun) readable += '-'
      separatorRun = true
    } else if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) {
      readable += ch
      separatorRun = false
    } else {
      readable += '~' + code.toString(16).toUpperCase().padStart(4, '0')
      separatorRun = false
    }
  }
  const slug = readable.replace(/^-+/, '') || 'root'
  return `--${slug.slice(0, 251)}--`
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx Host plugin context.
 */
export function apply(ctx) {
  let queue = Promise.resolve()
  /** Serialize destructive operations so two clicks cannot interleave. */
  const enqueue = (operation) => {
    const run = queue.then(operation, operation)
    queue = run.then(() => undefined, () => undefined)
    return run
  }

  const failureOf = (error) => {
    if (error instanceof HardDeleteError) {
      return { ok: false, error: { code: error.code, message: error.message, details: error.details } }
    }
    ctx.logger.warn(`session-toolkit: ${messageOf(error)}`)
    return { ok: false, error: { code: 'session-toolkit/internal', message: messageOf(error), details: {} } }
  }

  const assertId = (value, label) => {
    if (typeof value !== 'string' || value.length === 0 || value.length > 512) {
      throw new HardDeleteError('session-toolkit/bad-request', `${label} must be a non-empty string.`, {})
    }
    return value
  }

  /** Ask the same activity providers that guard archiving. */
  async function assertInactive(sessionId) {
    const agent = ctx.agents.get(sessionId)
    if (agent !== undefined && agent.status === 'running') {
      throw new HardDeleteError(
        'session-toolkit/session-active',
        'The session still has running work. Stop it before deleting.',
        { sessionId, families: ['turn'] },
      )
    }
    const activity = await ctx.waterfall(
      'workspace/session-activity', { sessionId }, () => Promise.resolve([]),
    )
    if (Array.isArray(activity) && activity.length > 0) {
      const families = [...new Set(activity.map((entry) => entry?.kind ?? 'work'))]
      throw new HardDeleteError(
        'session-toolkit/session-active',
        `The session still has running work (${families.join(', ')}). Stop it before deleting.`,
        { sessionId, families },
      )
    }
  }

  /**
   * Dispose the live Agent that owns a Session. AgentLoop binds the whole
   * lifecycle to an effect on the AgentRegistry context, labelled
   * `agentLoop.lifecycle(<sessionId>)`; invoking that effect disposer is what
   * unloading the registry does. No public API exposes per-agent disposal in
   * this Harness version.
   */
  async function disposeLiveAgent(sessionId) {
    if (ctx.agents.get(sessionId) === undefined && ctx.sessions.get(sessionId) === undefined) return false
    const label = `agentLoop.lifecycle(${sessionId})`
    const disposers = []
    try {
      for (const runtime of ctx.registry.values()) {
        for (const fiber of runtime.fibers) {
          const disposables = fiber?._disposables
          if (disposables === undefined || typeof disposables[Symbol.iterator] !== 'function') continue
          for (const candidate of disposables) {
            if (typeof candidate === 'function' && candidate[EFFECT_META]?.label === label) disposers.push(candidate)
          }
        }
      }
    } catch (error) {
      throw new HardDeleteError(
        'session-toolkit/live-not-closable',
        `This Harness version does not expose the live agent lifecycle needed to close the session: ${messageOf(error)}`,
        { sessionId },
      )
    }
    if (disposers.length === 0) {
      throw new HardDeleteError(
        'session-toolkit/live-not-closable',
        'The live agent lifecycle effect was not found for this session.',
        { sessionId },
      )
    }
    for (const dispose of disposers) await dispose()
    if (ctx.agents.get(sessionId) !== undefined || ctx.sessions.get(sessionId) !== undefined) {
      throw new HardDeleteError(
        'session-toolkit/live-not-closable',
        'The live session could not be closed cleanly.',
        { sessionId },
      )
    }
    return true
  }

  /** Remove the session-owned persistence directory (all format generations). */
  async function removeSessionFiles(sessionId) {
    let snapshot
    try {
      snapshot = await ctx.sessionPersistence.stat(sessionId)
    } catch (error) {
      throw new HardDeleteError(
        'session-toolkit/storage',
        `Could not read the stored session: ${messageOf(error)}`,
        { sessionId },
      )
    }
    if (snapshot === undefined) return false
    const location = snapshot.location
    const file = location && typeof location.path === 'string' ? location.path : undefined
    if (file === undefined || location.kind !== 'jsonl' || !path.isAbsolute(file)) {
      throw new HardDeleteError(
        'session-toolkit/unsupported-backend',
        'The mounted session storage has no per-session file this plugin can safely remove.',
        { sessionId },
      )
    }
    const dir = path.dirname(file)
    if (!path.basename(dir).includes(sessionId)) {
      throw new HardDeleteError(
        'session-toolkit/unsafe-path',
        `Refusing to remove ${dir}: it is not a session-owned directory.`,
        { sessionId },
      )
    }
    const parent = path.dirname(dir)
    if (parent === dir || path.dirname(parent) === parent) {
      throw new HardDeleteError('session-toolkit/unsafe-path', `Refusing to remove ${dir}: path is too broad.`, { sessionId })
    }
    await fs.rm(dir, { recursive: true, force: true })
    const remaining = await ctx.sessionPersistence.stat(sessionId)
    if (remaining !== undefined) {
      throw new HardDeleteError(
        'session-toolkit/storage',
        'The session file is still present after removal.',
        { sessionId },
      )
    }
    return true
  }

  /** Drop the session's projection checkpoint row, including a late disposal write. */
  async function removeProjectionCache(sessionId) {
    let domain
    try {
      domain = ctx.get('storageDomain')?.get('session_projcache')
    } catch (error) {
      ctx.logger.warn(`session-toolkit: projection cache unavailable: ${messageOf(error)}`)
      return
    }
    if (domain === undefined) return
    try {
      const table = domain.table('sessions')
      // The cache writes its final checkpoint from a fire-and-forget
      // `session/disposed` listener; give that write a moment, then clear it.
      for (let attempt = 0; attempt < 4; attempt += 1) {
        await table.delete(sessionId)
        if (table.get(sessionId) === undefined) break
        await delay(75)
      }
    } catch (error) {
      ctx.logger.warn(`session-toolkit: could not clear the projection cache for ${sessionId}: ${messageOf(error)}`)
    }
  }

  async function deleteOneSession(sessionId, { record, allowMissing = false }) {
    const live = ctx.sessions.get(sessionId) !== undefined
    if (record === undefined && !live && !allowMissing) {
      throw new HardDeleteError('session-toolkit/not-found', `Session "${sessionId}" was not found.`, { sessionId })
    }
    if (record !== undefined && (record.header.origin === 'subagent' || record.header.origin === 'side')) {
      throw new HardDeleteError(
        'session-toolkit/unsupported-session',
        'Only ordinary conversations can be deleted from the sidebar.',
        { sessionId },
      )
    }
    // Work can start after the batch preflight while earlier sessions are removed.
    await assertInactive(sessionId)

    const workspaceIds = ctx.workspaceRegistry.list()
      .filter((workspace) => workspace.sessionIds.includes(sessionId))
      .map((workspace) => workspace.id)

    const disposed = await disposeLiveAgent(sessionId)

    // Delete the stored log and its cache first. If this fails, the Workspace
    // account still names the Session, so retrying a partial workspace delete
    // picks the same Session up again instead of orphaning its files.
    await removeSessionFiles(sessionId)
    await removeProjectionCache(sessionId)

    // Remove accounting and registry-global references only after the data is
    // gone. The detach mutation also prunes stale accounts.
    for (const workspace of ctx.workspaceRegistry.list()) {
      if (workspace.sessionIds.includes(sessionId)) await workspace.detachSession(sessionId)
    }
    if (ctx.workspaceRegistry.archivedSessionIds.includes(sessionId)) {
      await ctx.workspaceRegistry.unarchiveSession(sessionId)
    }
    if (ctx.workspaceRegistry.pinnedSessionIds.includes(sessionId)) {
      await ctx.workspaceRegistry.unpinSession(sessionId)
    }

    // A disposed live Session already emits api-session/removed; a cold one
    // emits nothing, so announce the removal for every deletion.
    try {
      ctx.emit('api-session/removed', sessionId)
    } catch (error) {
      ctx.logger.warn(`session-toolkit: removal announcement failed: ${messageOf(error)}`)
    }
    return { sessionId, disposed, workspaceIds }
  }

  async function deleteSession(payload) {
    const sessionId = assertId(payload?.sessionId, 'sessionId')
    const records = await ctx.sessionQuery.listSessions()
    return deleteOneSession(sessionId, { record: records.find((entry) => entry.header.id === sessionId) })
  }

  async function deleteWorkspace(payload) {
    const workspaceId = assertId(payload?.workspaceId, 'workspaceId')
    const workspace = ctx.workspaceRegistry.list().find((entry) => entry.id === workspaceId)
    if (workspace === undefined) {
      throw new HardDeleteError('session-toolkit/workspace-not-found', `Workspace "${workspaceId}" was not found.`, { workspaceId })
    }
    const sessionIds = [...workspace.sessionIds]

    const active = []
    for (const sessionId of sessionIds) {
      try {
        await assertInactive(sessionId)
      } catch (error) {
        if (error instanceof HardDeleteError && error.code === 'session-toolkit/session-active') active.push(sessionId)
        else throw error
      }
    }
    if (active.length > 0) {
      throw new HardDeleteError(
        'session-toolkit/workspace-active',
        `The workspace has ${active.length} active session(s). Stop them before deleting.`,
        { workspaceId, sessionIds: active, count: active.length },
      )
    }

    // Read the catalog once per batch. Activity and storage are still checked per item.
    const records = new Map()
    if (sessionIds.length) {
      for (const entry of await ctx.sessionQuery.listSessions()) records.set(entry.header.id, entry)
    }
    const deleted = []
    const failed = []
    for (const sessionId of sessionIds) {
      try {
        // allowMissing: a previous partial attempt may already have removed the
        // stored log while leaving the Workspace account for this retry to clear.
        await deleteOneSession(sessionId, { record: records.get(sessionId), allowMissing: true })
        deleted.push(sessionId)
      } catch (error) {
        failed.push({ sessionId, message: messageOf(error) })
      }
    }
    if (failed.length > 0) {
      throw new HardDeleteError(
        'session-toolkit/partial',
        `${deleted.length} session(s) were deleted, but ${failed.length} failed. The workspace registration was kept.`,
        { workspaceId, deleted, failed, remaining: failed.map((entry) => entry.sessionId) },
      )
    }

    const removed = await ctx.workspaceRegistry.delete(workspaceId)
    if (!removed) {
      throw new HardDeleteError(
        'session-toolkit/workspace-not-found',
        `Workspace "${workspaceId}" disappeared before its registration could be removed.`,
        { workspaceId, deleted },
      )
    }
    return { workspaceId, deletedSessions: deleted.length, sessionIds: deleted }
  }

  /**
   * List the Workspaces a Session could join. DSH assigns a Session to a
   * Workspace by its stored cwd, so `matches` is true only when the real path
   * of that cwd equals the Workspace's canonical path.
   */
  async function moveOptions(payload) {
    const sessionId = assertId(payload?.sessionId, 'sessionId')
    const records = await ctx.sessionQuery.listSessions()
    const record = records.find((entry) => entry.header.id === sessionId)
    const live = ctx.sessions.get(sessionId)
    if (record === undefined && live === undefined) {
      throw new HardDeleteError('session-toolkit/not-found', `Session "${sessionId}" was not found.`, { sessionId })
    }
    if (record !== undefined && (record.header.origin === 'subagent' || record.header.origin === 'side')) {
      throw new HardDeleteError(
        'session-toolkit/unsupported-session',
        'Only ordinary conversations can be moved from the sidebar.',
        { sessionId },
      )
    }
    const header = record !== undefined ? record.header : live.header
    const cwd = typeof header.cwd === 'string' && header.cwd !== '' ? header.cwd : null
    let resolved = null
    if (cwd !== null) {
      try { resolved = await fs.realpath(cwd) } catch { resolved = null }
    }
    return {
      sessionId,
      cwd,
      resolvedCwd: resolved,
      workspaces: ctx.workspaceRegistry.list().map((workspace) => ({
        workspaceId: workspace.id,
        title: workspace.title,
        path: workspace.path,
        current: workspace.sessionIds.includes(sessionId),
        matches: resolved !== null && workspace.path === resolved,
      })),
    }
  }

  /** Attach an ungrouped Session to the Workspace whose canonical directory is its cwd. */
  async function moveSession(payload) {
    const sessionId = assertId(payload?.sessionId, 'sessionId')
    const workspaceId = assertId(payload?.workspaceId, 'workspaceId')
    const records = await ctx.sessionQuery.listSessions()
    const record = records.find((entry) => entry.header.id === sessionId)
    const live = ctx.sessions.get(sessionId)
    if (record === undefined && live === undefined) {
      throw new HardDeleteError('session-toolkit/not-found', `Session "${sessionId}" was not found.`, { sessionId })
    }
    if (record !== undefined && (record.header.origin === 'subagent' || record.header.origin === 'side')) {
      throw new HardDeleteError(
        'session-toolkit/unsupported-session',
        'Only ordinary conversations can be moved from the sidebar.',
        { sessionId },
      )
    }
    const workspace = ctx.workspaceRegistry.list().find((entry) => entry.id === workspaceId)
    if (workspace === undefined) {
      throw new HardDeleteError('session-toolkit/workspace-not-found', `Workspace "${workspaceId}" was not found.`, { workspaceId })
    }
    if (workspace.sessionIds.includes(sessionId)) {
      return { sessionId, workspaceId, title: workspace.title, already: true }
    }
    try {
      await workspace.attachSession(sessionId)
    } catch (error) {
      const message = messageOf(error)
      if (message.includes('no cwd to validate against')) {
        throw new HardDeleteError(
          'session-toolkit/cwd-missing',
          `Session "${sessionId}" has no working directory recorded, so it cannot be attached to a workspace.`,
          { sessionId, workspaceId },
        )
      }
      if (message.includes('does not resolve') || message.includes('is not a directory')) {
        throw new HardDeleteError(
          'session-toolkit/cwd-missing',
          `The working directory of Session "${sessionId}" no longer exists.`,
          { sessionId, workspaceId },
        )
      }
      if (message.includes('its cwd resolves to')) {
        throw new HardDeleteError(
          'session-toolkit/cwd-mismatch',
          `The working directory of Session "${sessionId}" does not match workspace "${workspace.path}".`,
          { sessionId, workspaceId },
        )
      }
      throw new HardDeleteError('session-toolkit/move-failed', message, { sessionId, workspaceId })
    }
    if (!workspace.sessionIds.includes(sessionId)) {
      throw new HardDeleteError('session-toolkit/move-failed', 'The session was not attached after the move.', { sessionId, workspaceId })
    }
    return { sessionId, workspaceId, title: workspace.title, already: false }
  }

  // -------------------------------------------------------------------------
  // Move a whole Workspace: its directory, its recorded path, and the cwd of
  // every Session stored under that directory. DSH persists absolute paths in
  // both the Workspace record and each Session header, so a directory rename
  // outside this plugin would silently orphan all of its Sessions.
  // -------------------------------------------------------------------------
  const sameFsPath = (left, right) => {
    const a = path.resolve(left)
    const b = path.resolve(right)
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
  }
  const isInsidePath = (child, parent) => {
    const base = path.resolve(parent)
    const prefix = (base.endsWith(path.sep) ? base : base + path.sep)
    const value = path.resolve(child)
    return process.platform === 'win32' ? value.toLowerCase().startsWith(prefix.toLowerCase()) : value.startsWith(prefix)
  }
  const existsPath = async (value) => {
    try { await fs.lstat(value); return true } catch (error) { if (error.code === 'ENOENT') return false; throw error }
  }
  // On EXDEV keep the original tree intact until the registry commit. Rollback
  // then needs only a same-volume rename, even after a partial copy.
  async function stageDirectory(from, to, move) {
    try {
      await fs.rename(from, to)
      move.renamed = true
      return
    } catch (error) {
      if (error.code !== 'EXDEV') throw error
    }
    move.holding = await fs.mkdtemp(path.join(path.dirname(from), '.session-toolkit-'))
    const original = path.join(move.holding, 'original')
    await fs.rename(from, original)
    move.original = original
    move.staging = await fs.mkdtemp(path.join(path.dirname(to), '.session-copy-'))
    const copy = path.join(move.staging, 'copy')
    await fs.cp(original, copy, {
      recursive: true, errorOnExist: true, force: false,
      preserveTimestamps: true, verbatimSymlinks: true,
    })
    if (await existsPath(to)) throw new Error(`Destination appeared during copy: ${to}`)
    await fs.rename(copy, to)
    move.created = true
    await fs.rmdir(move.staging)
    move.staging = undefined
  }

  async function undoDirectory(from, to, move) {
    if (move.renamed || move.original) {
      if (await existsPath(from)) throw new Error(`Cannot restore over a new directory at ${from}; recover from ${move.original || to}`)
      await fs.rename(move.original || to, from)
    }
    if (move.holding) await fs.rmdir(move.holding)
    if (move.staging) await fs.rm(move.staging, { recursive: true, force: true })
    if (move.created) await fs.rm(to, { recursive: true, force: true })
    if (move.wasEmpty) await fs.mkdir(to)
  }

  /**
   * Rewrite only the first JSONL line (the immutable Session header) inside a
   * zstd session log. Returns the previous cwd so a rollback can restore it.
   */
  async function rewriteSessionLogCwd(filePath, newCwd, sessionId) {
    const compressed = await fs.readFile(filePath)
    let decoded
    try { decoded = zstdDecompressSync(compressed) } catch (error) {
      throw new Error(`cannot decode session log ${filePath}: ${messageOf(error)}`)
    }
    const newline = decoded.indexOf(10)
    const firstLine = decoded.toString('utf8', 0, newline === -1 ? decoded.length : newline)
    let header
    try { header = JSON.parse(firstLine) } catch (error) {
      throw new Error(`cannot parse session header in ${filePath}: ${messageOf(error)}`)
    }
    if (header === null || typeof header !== 'object' || header.type !== 'session' || header.id !== sessionId || typeof header.cwd !== 'string') {
      throw new Error(`unexpected session header in ${filePath}`)
    }
    const previousCwd = header.cwd
    header.cwd = newCwd
    // The persistence format requires the first zstd frame to be exactly one
    // header line. Keep that frame separate and put the remaining JSONL in a
    // second valid frame instead of recompressing the whole log as one frame.
    const compressionOptions = { params: { [zlibConstants.ZSTD_c_checksumFlag]: 1 } }
    const frames = [zstdCompressSync(Buffer.from(JSON.stringify(header) + '\n', 'utf8'), compressionOptions)]
    const remainder = decoded.subarray(newline === -1 ? decoded.length : newline + 1)
    if (remainder.length > 0) frames.push(zstdCompressSync(remainder, compressionOptions))
    const nextCompressed = Buffer.concat(frames)
    const tempPath = `${filePath}.session-toolkit-${process.pid}.tmp`
    await fs.writeFile(tempPath, nextCompressed)
    try {
      await fs.rename(tempPath, filePath)
    } catch (error) {
      try { await fs.rm(tempPath, { force: true }) } catch { /* best effort */ }
      throw error
    }
    return previousCwd
  }

  async function relocateWorkspace(payload) {
    const workspaceId = assertId(payload?.workspaceId, 'workspaceId')
    const rawPath = typeof payload?.path === 'string' ? payload.path.trim() : ''
    if (rawPath === '' || rawPath.includes('\0') || !path.isAbsolute(rawPath)) {
      throw new HardDeleteError('session-toolkit/bad-destination', 'The new workspace path must be an absolute path.', { reason: 'invalid' })
    }
    const workspace = ctx.workspaceRegistry.list().find((entry) => entry.id === workspaceId)
    if (workspace === undefined) {
      throw new HardDeleteError('session-toolkit/workspace-not-found', `Workspace "${workspaceId}" was not found.`, { workspaceId })
    }
    const sourcePath = workspace.path
    const targetPath = path.resolve(rawPath)
    if (sameFsPath(sourcePath, targetPath)) {
      throw new HardDeleteError('session-toolkit/bad-destination', 'The new path is the same as the current workspace path.', { reason: 'same' })
    }
    if (isInsidePath(targetPath, sourcePath)) {
      throw new HardDeleteError('session-toolkit/bad-destination', 'The new path cannot be inside the current workspace directory.', { reason: 'inside-source' })
    }

    let targetStat
    try { targetStat = await fs.lstat(targetPath) } catch (error) { if (error.code !== 'ENOENT') throw error }
    if (targetStat !== undefined) {
      if (!targetStat.isDirectory() || (await fs.readdir(targetPath)).length > 0) {
        throw new HardDeleteError(
          'session-toolkit/destination-exists',
          `Destination "${targetPath}" already exists and is not an empty directory.`,
          { path: targetPath },
        )
      }
    }
    if (ctx.workspaceRegistry.list().some((entry) => entry.id !== workspaceId && sameFsPath(entry.path, targetPath))) {
      throw new HardDeleteError(
        'session-toolkit/destination-exists',
        `Destination "${targetPath}" is already the path of another workspace.`,
        { path: targetPath },
      )
    }

    const nestedWorkspaces = ctx.workspaceRegistry.list()
      .filter((entry) => entry.id !== workspaceId && isInsidePath(entry.path, sourcePath))
    if (nestedWorkspaces.length > 0) {
      throw new HardDeleteError(
        'session-toolkit/nested-workspace',
        'The workspace directory contains nested workspaces. Move them out first.',
        { workspaceIds: nestedWorkspaces.map((entry) => entry.id), names: nestedWorkspaces.map((entry) => entry.title) },
      )
    }

    if (typeof ctx.workspaceRegistry.replaceHeaderIndex !== 'function' || typeof workspace.mutate !== 'function') {
      throw new HardDeleteError('session-toolkit/relocate-unsupported', 'Workspace registry operations are unavailable.')
    }
    const snapshots = await ctx.sessionPersistence.list()
    const resolvedPaths = new Map()
    const moved = []
    const nestedSessionIds = []
    for (const snapshot of snapshots) {
      const cwd = snapshot.header ? snapshot.header.cwd : undefined
      if (typeof cwd !== 'string' || cwd === '') continue
      if (!resolvedPaths.has(cwd)) {
        try { resolvedPaths.set(cwd, await fs.realpath(cwd)) } catch (error) {
          if (error.code !== 'ENOENT') throw error
          resolvedPaths.set(cwd, path.resolve(cwd))
        }
      }
      const resolved = resolvedPaths.get(cwd)
      if (sameFsPath(resolved, sourcePath)) moved.push(snapshot)
      else if (isInsidePath(resolved, sourcePath)) nestedSessionIds.push(snapshot.header.id)
    }
    if (nestedSessionIds.length > 0) {
      throw new HardDeleteError(
        'session-toolkit/nested-sessions',
        'The workspace directory contains sessions from another directory. Move them out first.',
        { sessionIds: nestedSessionIds },
      )
    }

    const idsToCheck = [...new Set([...workspace.sessionIds, ...moved.map((snapshot) => snapshot.header.id)])]
    const liveSessionIds = idsToCheck.filter((id) => ctx.sessions.get(id) !== undefined || ctx.agents.get(id) !== undefined)
    for (const id of idsToCheck) {
      try {
        await assertInactive(id)
      } catch (error) {
        if (error instanceof HardDeleteError && error.code === 'session-toolkit/session-active') {
          throw new HardDeleteError(
            'session-toolkit/session-active',
            'A session in this workspace still has running work. Stop it before moving the workspace.',
            { sessionId: id, families: error.details?.families ?? [] },
          )
        }
        throw error
      }
    }

    let root
    let oldProjectDir
    for (const snapshot of moved) {
      const location = snapshot.location
      if (!location || location.kind !== 'jsonl' || typeof location.path !== 'string') {
        throw new HardDeleteError(
          'session-toolkit/relocate-unsupported',
          'A session in this workspace has no ordinary JSONL log, so its directory cannot be moved safely.',
          { sessionId: snapshot.header.id },
        )
      }
      const sessionDirectory = path.dirname(location.path)
      const projectDirectory = path.dirname(sessionDirectory)
      const candidateRoot = path.dirname(projectDirectory)
      if (root === undefined) {
        root = candidateRoot
        oldProjectDir = projectDirectory
      } else if (!sameFsPath(root, candidateRoot) || !sameFsPath(oldProjectDir, projectDirectory)) {
        throw new HardDeleteError(
          'session-toolkit/relocate-unsupported',
          'The sessions of this workspace are not stored under one project directory.',
          { sessionId: snapshot.header.id },
        )
      }
    }

    // A live Session keeps its write handle and its header in memory, so it
    // must be unloaded before the log file can be rewritten. Disposal uses the
    // same lifecycle close as hard delete; every session was checked inactive
    // above, so no running turn is interrupted.
    for (const id of liveSessionIds) await disposeLiveAgent(id)

    const move = {}
    let projectMoved = false
    let indexReplaced = false
    let canonicalPath = targetPath
    let newProjectDir = oldProjectDir
    const rewritten = []
    try {
      if (targetStat !== undefined) {
        await fs.rmdir(targetPath)
        move.wasEmpty = true
      }
      await fs.mkdir(path.dirname(targetPath), { recursive: true })
      const parent = await fs.realpath(path.dirname(targetPath))
      const source = await fs.realpath(sourcePath)
      if (sameFsPath(parent, source) || isInsidePath(parent, source)) {
        throw new HardDeleteError('session-toolkit/bad-destination', 'Destination resolves inside the workspace.', { reason: 'inside-source' })
      }
      await stageDirectory(sourcePath, targetPath, move)
      canonicalPath = await fs.realpath(targetPath)

      if (moved.length > 0) {
        newProjectDir = path.join(root, sessionProjectKey(canonicalPath))
        if (sameFsPath(newProjectDir, oldProjectDir)) {
          throw new HardDeleteError(
            'session-toolkit/destination-exists',
            'The destination maps to the same session storage directory. Choose a different path.',
            { path: newProjectDir },
          )
        }
        if (await existsPath(newProjectDir)) {
          throw new HardDeleteError(
            'session-toolkit/destination-exists',
            `The session storage for "${canonicalPath}" already exists. Choose a different path.`,
            { path: newProjectDir },
          )
        }
        for (const snapshot of moved) {
          const previousCwd = await rewriteSessionLogCwd(snapshot.location.path, canonicalPath, snapshot.header.id)
          rewritten.push({ id: snapshot.header.id, path: snapshot.location.path, previousCwd })
        }
        await fs.rename(oldProjectDir, newProjectDir)
        projectMoved = true
      }

      const freshBeforeIndex = await ctx.sessionPersistence.list()
      indexReplaced = true
      await ctx.workspaceRegistry.replaceHeaderIndex([
        ...freshBeforeIndex.map((snapshot) => snapshot.header),
        ...ctx.sessions.list().map((session) => session.header),
      ])
      // `mutate` is WorkspaceEntity's package-private durable record write. It
      // also filters accounts against the freshly indexed session paths, which
      // now match `canonicalPath`, so the membership survives unchanged.
      const oldBase = path.basename(sourcePath)
      const newBase = path.basename(canonicalPath)
      const renameTitle = workspace.title === oldBase && newBase !== '' && newBase !== oldBase
      await workspace.mutate((record) => ({
        ...record,
        path: canonicalPath,
        ...(renameTitle ? { title: newBase } : {}),
      }))

      try {
        const projectionTable = ctx.get('storageDomain')?.get('session_projcache')?.table('sessions')
        if (projectionTable !== undefined && typeof projectionTable.delete === 'function') {
          for (const snapshot of moved) await projectionTable.delete(snapshot.header.id)
        }
      } catch (error) {
        ctx.logger.warn(`session-toolkit: projection cache cleanup after moving workspace failed: ${messageOf(error)}`)
      }

      // Metadata is durable. A cleanup error must never trigger a rollback
      // that discards the only complete copy of the user's files.
      let cleanupPath
      if (move.holding) {
        try { await fs.rm(move.holding, { recursive: true, force: true }) } catch (error) {
          cleanupPath = move.holding
          ctx.logger.warn(`session-toolkit: check leftover files at ${cleanupPath}: ${messageOf(error)}`)
        }
      }
      return {
        workspaceId,
        ...(cleanupPath ? { cleanupPath } : {}),
        title: workspace.title,
        path: canonicalPath,
        previousPath: sourcePath,
        sessionCount: moved.length,
      }
    } catch (error) {
      const failures = []
      const restore = async (operation) => {
        try { await operation() } catch (failure) { failures.push(messageOf(failure)) }
      }
      if (projectMoved) await restore(() => fs.rename(newProjectDir, oldProjectDir))
      if (!failures.length) {
        for (const entry of rewritten.reverse()) {
          await restore(() => rewriteSessionLogCwd(entry.path, entry.previousCwd, entry.id))
        }
      }
      await restore(() => undoDirectory(sourcePath, targetPath, move))
      if (indexReplaced) await restore(async () => {
        const persisted = await ctx.sessionPersistence.list()
        await ctx.workspaceRegistry.replaceHeaderIndex([
          ...persisted.map((snapshot) => snapshot.header),
          ...ctx.sessions.list().map((session) => session.header),
        ])
      })
      const rollbackError = failures.length ? failures.join('; ') : undefined
      if (error instanceof HardDeleteError) {
        const details = rollbackError === undefined ? error.details : { ...error.details, rollbackError: messageOf(rollbackError) }
        throw new HardDeleteError(error.code, error.message, details)
      }
      throw new HardDeleteError(
        'session-toolkit/relocate-failed',
        rollbackError === undefined ? messageOf(error) : `${messageOf(error)} (rollback failed: ${messageOf(rollbackError)})`,
        { workspaceId, sourcePath, targetPath, rollbackFailed: rollbackError !== undefined },
      )
    }
  }

  ctx.effect(() => ctx.connection.rpc.handle(CHANNEL, async (endpoint, payload) => {
    try {
      if (endpoint === 'delete-session') return { ok: true, value: await enqueue(() => deleteSession(payload)) }
      if (endpoint === 'delete-workspace') return { ok: true, value: await enqueue(() => deleteWorkspace(payload)) }
      if (endpoint === 'move-options') return { ok: true, value: await moveOptions(payload) }
      if (endpoint === 'move-session') return { ok: true, value: await enqueue(() => moveSession(payload)) }
      if (endpoint === 'relocate-workspace') return { ok: true, value: await enqueue(() => relocateWorkspace(payload)) }
      return failureOf(new HardDeleteError('session-toolkit/unknown-endpoint', `Unknown session-toolkit endpoint "${endpoint}".`, {}))
    } catch (error) {
      return failureOf(error)
    }
  }), 'session-toolkit: Connection RPC channel')
}
