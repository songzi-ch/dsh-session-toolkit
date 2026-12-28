import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import { apply } from '../index.js'

const body = '{"text":"历史消息 🌲"}\r\n{"type":"event"}\n'
const read = async file => zstdDecompressSync(await fs.readFile(file)).toString('utf8')

async function fixture(t, count = 1) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'toolkit-test-')))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const from = path.join(root, 'old')
  const to = path.join(root, 'new')
  const logs = path.join(root, 'sessions')
  await fs.mkdir(from)
  await fs.writeFile(path.join(from, 'work.txt'), 'keep')
  const ids = Array.from({ length: count }, (_, i) => 'id-' + i)
  const file = (id, project = 'original') => path.join(logs, project, id, 'log.zst')
  for (const id of ids) {
    await fs.mkdir(path.dirname(file(id)), { recursive: true })
    const header = { type: 'session', id, cwd: from }
    await fs.writeFile(file(id), Buffer.concat([
      zstdCompressSync(JSON.stringify(header) + '\n'), zstdCompressSync(body),
    ]))
  }
  const list = async () => {
    const entries = []
    for (const project of await fs.readdir(logs)) {
      for (const id of await fs.readdir(path.join(logs, project))) {
        const location = { kind: 'jsonl', path: file(id, project) }
        const header = JSON.parse((await read(location.path)).split('\n')[0])
        entries.push({ header, location })
      }
    }
    return entries
  }
  let rpc
  const workspace = {
    id: 'ws', path: from, title: 'old', sessionIds: [...ids],
    mutate(fn) { Object.assign(this, fn(this)) },
    detachSession(id) { this.sessionIds = this.sessionIds.filter(x => x !== id) },
  }
  const routes = []
  const ctx = {
    effect: fn => fn(), connection: { rpc: { handle: (_, handler) => { rpc = handler } } },
    webServer: { register: (route) => { routes.push(route); return () => {} } },
    get() {}, emit() {}, logger: { warn() {} }, waterfall: async () => [],
    sessions: { get() {}, list: () => [] }, agents: new Map(),
    sessionPersistence: { list, stat: async id => (await list()).find(x => x.header.id === id) },
    sessionQuery: { listSessions: list },
    workspaceRegistry: {
      list: () => [workspace], replaceHeaderIndex() {}, delete: () => true,
      pinnedSessionIds: [], archivedSessionIds: [],
    },
  }
  apply(ctx)
  const move = (dest = to) => rpc('relocate-workspace', { workspaceId: 'ws', path: dest })
  const remove = () => rpc('delete-workspace', { workspaceId: 'ws' })
  const crossDevice = () => {
    const rename = fs.rename
    t.mock.method(fs, 'rename', async (src, dest) => {
      if (src === from && dest === to) throw Object.assign(new Error('cross-device'), { code: 'EXDEV' })
      return rename(src, dest)
    })
  }
  return { from, to, ctx, workspace, list, file, move, remove, crossDevice, routes, rpc }
}

for (const cross of [false, true]) {
  test('move preserves multi-frame log contents and membership, EXDEV=' + cross, async t => {
    const f = await fixture(t, 2)
    if (cross) f.crossDevice()
    const result = await f.move()
    assert.equal(result.ok, true, result.error?.message)
    assert.equal(result.value.sessionCount, 2)
    assert.equal(f.workspace.path, f.to)
    assert.equal(f.workspace.title, 'new')
    assert.deepEqual(f.workspace.sessionIds, ['id-0', 'id-1'])
    await assert.rejects(fs.stat(f.from), { code: 'ENOENT' })
    assert.equal(await fs.readFile(path.join(f.to, 'work.txt'), 'utf8'), 'keep')
    const moved = await f.list()
    assert.equal(moved.length, 2)
    for (const entry of moved) {
      assert.equal(entry.header.cwd, f.to)
      assert.equal(await read(entry.location.path), JSON.stringify(entry.header) + '\n' + body)
    }
  })

  test('failed registry write restores directory, headers and index, EXDEV=' + cross, async t => {
    const f = await fixture(t, 2)
    if (cross) f.crossDevice()
    await fs.mkdir(f.to)
    let index
    f.ctx.workspaceRegistry.replaceHeaderIndex = entries => { index = entries }
    f.workspace.mutate = () => { throw new Error('write failed') }
    const result = await f.move()
    assert.equal(result.error.details.rollbackFailed, false)
    assert.equal(await fs.readFile(path.join(f.from, 'work.txt'), 'utf8'), 'keep')
    assert.deepEqual(await fs.readdir(f.to), [])
    assert.deepEqual(index.map(x => x.cwd), [f.from, f.from])
    assert.equal((await f.list())[0].header.cwd, f.from)
  })
}

test('interrupted copy restores original and removes partial target', async t => {
  const f = await fixture(t)
  f.crossDevice()
  t.mock.method(fs, 'cp', async (_, dest) => {
    await fs.mkdir(dest)
    await fs.writeFile(path.join(dest, 'partial'), 'partial')
    throw new Error('disk full')
  })
  const result = await f.move()
  assert.match(result.error.message, /disk full/)
  assert.equal(await fs.readFile(path.join(f.from, 'work.txt'), 'utf8'), 'keep')
  await assert.rejects(fs.stat(f.to), { code: 'ENOENT' })
})

test('partial source cleanup never discards committed target', async t => {
  const f = await fixture(t)
  f.crossDevice()
  const rm = fs.rm
  t.mock.method(fs, 'rm', async (dir, options) => {
    if (!path.basename(dir).startsWith('.session-toolkit-')) return rm(dir, options)
    await fs.unlink(path.join(dir, 'original', 'work.txt'))
    throw new Error('file locked')
  })
  const result = await f.move()
  assert.equal(result.ok, true)
  assert.ok((await fs.stat(result.value.cleanupPath)).isDirectory())
  assert.equal(await fs.readFile(path.join(f.to, 'work.txt'), 'utf8'), 'keep')
  assert.equal(f.workspace.path, f.to)
})

test('active sessions prevent both relocation and deletion', async t => {
  const f = await fixture(t)
  f.ctx.agents.set('id-0', { status: 'running' })
  assert.equal((await f.move()).error.code, 'session-toolkit/session-active')
  assert.equal((await f.remove()).error.code, 'session-toolkit/workspace-active')
  assert.equal((await f.list()).length, 1)
})

test('batch checks activity again without repeated catalog scans', async t => {
  const f = await fixture(t, 3)
  const query = t.mock.method(f.ctx.sessionQuery, 'listSessions')
  f.ctx.emit = (_, id) => {
    if (id === 'id-0') f.ctx.agents.set('id-1', { status: 'running' })
  }
  const result = await f.remove()
  assert.equal(query.mock.callCount(), 1)
  assert.equal(result.error.code, 'session-toolkit/partial')
  assert.deepEqual(result.error.details.remaining, ['id-1'])
  assert.deepEqual(f.workspace.sessionIds, ['id-1'])
  assert.equal((await f.list())[0].header.id, 'id-1')
  assert.equal(await fs.readFile(path.join(f.from, 'work.txt'), 'utf8'), 'keep')
})

test('refuses non-JSONL storage even if it exposes a file path', async t => {
  const f = await fixture(t)
  const [snapshot] = await f.list()
  snapshot.location.kind = 'custom'
  f.ctx.sessionPersistence.stat = () => snapshot
  assert.equal((await f.remove()).error.code, 'session-toolkit/partial')
  assert.equal((await f.list()).length, 1)
})

test('refuses nonempty or nested destination', async t => {
  const f = await fixture(t)
  await fs.mkdir(f.to)
  await fs.writeFile(path.join(f.to, 'other'), 'untouched')
  assert.equal((await f.move()).error.code, 'session-toolkit/destination-exists')
  assert.equal((await f.move(path.join(f.from, 'inside'))).error.code, 'session-toolkit/bad-destination')
  assert.equal(await fs.readFile(path.join(f.to, 'other'), 'utf8'), 'untouched')
})

test('real cross-device transfer when a second volume is available', async t => {
  const second = process.env.TOOLKIT_TEST_SECOND_VOLUME
  if (!second) return t.skip('set TOOLKIT_TEST_SECOND_VOLUME to a writable second volume')
  const f = await fixture(t)
  const dest = await fs.mkdtemp(path.join(second, 'toolkit-test-'))
  t.after(() => fs.rm(dest, { recursive: true, force: true }))
  assert.notEqual((await fs.stat(f.from)).dev, (await fs.stat(dest)).dev)
  const result = await f.move(path.join(dest, 'moved'))
  assert.equal(result.ok, true, result.error?.message)
  assert.equal(await fs.readFile(path.join(dest, 'moved', 'work.txt'), 'utf8'), 'keep')
  assert.equal((await f.list())[0].header.cwd, result.value.path)
})

test('never removes a competing destination created while copying', async t => {
  const f = await fixture(t)
  f.crossDevice()
  const cp = fs.cp
  t.mock.method(fs, 'cp', async (...args) => {
    await cp(...args)
    await fs.mkdir(f.to)
    await fs.writeFile(path.join(f.to, 'other'), 'untouched')
  })
  assert.equal((await f.move()).ok, false)
  assert.equal(await fs.readFile(path.join(f.to, 'other'), 'utf8'), 'untouched')
  assert.equal(await fs.readFile(path.join(f.from, 'work.txt'), 'utf8'), 'keep')
})

test('wrong session id aborts rewriting and restores earlier headers', async t => {
  const f = await fixture(t, 2)
  const snapshot = (await f.list()).sort((a, b) => a.header.id.localeCompare(b.header.id))
  f.ctx.sessionPersistence.list = () => snapshot
  const other = zstdCompressSync(JSON.stringify({ type: 'session', id: 'wrong', cwd: f.from }) + '\n')
  await fs.writeFile(f.file('id-1'), other)
  const result = await f.move()
  assert.match(result.error.message, /unexpected session header/)
  assert.equal(JSON.parse((await read(f.file('id-0'))).split('\n')[0]).cwd, f.from)
  assert.deepEqual(await fs.readFile(f.file('id-1')), other)
  assert.equal(await fs.readFile(path.join(f.from, 'work.txt'), 'utf8'), 'keep')
})

test('merged session-cleaner routes are mounted and the old move RPC endpoints are gone', async t => {
  const f = await fixture(t)
  assert.equal(f.routes.length, 1)
  assert.equal(f.routes[0].path, '/session-cleaner/api')
  assert.equal(typeof f.routes[0].handler, 'function')
  const legacy = await f.rpc('move-options', { sessionId: 'id-0' })
  assert.equal(legacy.ok, false)
  assert.equal(legacy.error.code, 'session-toolkit/unknown-endpoint')
})
