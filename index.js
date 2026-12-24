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
    if (file === undefined) {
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

  /** Delete one Session that passed the activity check (or a workspace batch already checked it). */
  async function deleteOneSession(sessionId, { checkActivity, allowMissing = false }) {
    const records = await ctx.sessionQuery.listSessions()
    const record = records.find((entry) => entry.header.id === sessionId)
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
    if (checkActivity) await assertInactive(sessionId)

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
    return deleteOneSession(sessionId, { checkActivity: true })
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

    const deleted = []
    const failed = []
    for (const sessionId of sessionIds) {
      try {
        // allowMissing: a previous partial attempt may already have removed the
        // stored log while leaving the Workspace account for this retry to clear.
        await deleteOneSession(sessionId, { checkActivity: false, allowMissing: true })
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

  ctx.effect(() => ctx.connection.rpc.handle(CHANNEL, async (endpoint, payload) => {
    try {
      if (endpoint === 'delete-session') return { ok: true, value: await enqueue(() => deleteSession(payload)) }
      if (endpoint === 'delete-workspace') return { ok: true, value: await enqueue(() => deleteWorkspace(payload)) }
      if (endpoint === 'move-options') return { ok: true, value: await moveOptions(payload) }
      if (endpoint === 'move-session') return { ok: true, value: await enqueue(() => moveSession(payload)) }
      return failureOf(new HardDeleteError('session-toolkit/unknown-endpoint', `Unknown session-toolkit endpoint "${endpoint}".`, {}))
    } catch (error) {
      return failureOf(error)
    }
  }), 'session-toolkit: Connection RPC channel')
}
