// What the same guest can read and change as the host grants and withdraws access.
import { execFileSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '#shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import { parseLiveInvite } from '#shared/remote-runtime/pairing/live-invite'
import { getDiskBaselineSignature } from '#shared/file-write/disk-baseline-signature'
import type { LiveInvites } from '#shared/live/live-session-contract'
import type { RpcParams } from '#shared/rpc-contract/rpc-params-catalog.generated'
import type { RuntimeTerminalPathResolution } from '#shared/terminal/runtime-terminal-file-path'
import { RemoteRuntimeSharedControlConnection } from '#shared/remote-runtime/control/remote-runtime-shared-control-connection'
import { pairedRuntimeConnectionFromOffer } from '#shared/remote-runtime/pairing/paired-runtime-connection'
import { parsePairingCode } from '#shared/remote-runtime/pairing/pairing'
import type { PairingOffer } from '#shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import { addLocalRepoFromPath } from '../ipc/repos/local-repo-registration'
import { Store } from '../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../persistence/persistence-test-harness'
import { LocalPtyProvider } from '../providers/local-pty/local-pty-provider'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../runtime/rpc/server/runtime-rpc'
import { loadWorktreeRemovalRecordsForStore } from '../workspaces/removal/worktree-removal-records-load'
import { closeWorktreeRemovalRecords } from '../workspaces/removal/worktree-removal-table'
import { invalidateAuthorizedRootsCache } from '../workspaces/authorized-roots/registered-worktree-roots-cache'

const CALL_MS = 5000
const SECRET = 'TOP-SECRET-CONTENT'

let base: string
let repo: string
let worktree: string
let server: OrcaRuntimeRpcServer
let guest: RemoteRuntimeSharedControlConnection
let owner: RemoteRuntimeSharedControlConnection

const connect = (offer: PairingOffer): RemoteRuntimeSharedControlConnection =>
  new RemoteRuntimeSharedControlConnection(pairedRuntimeConnectionFromOffer(offer), {
    clientCapabilities: ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES
  })

async function serveProject(kind: 'folder' | 'git'): Promise<Store> {
  invalidateAuthorizedRootsCache()
  base = realpathSync(mkdtempSync(join(tmpdir(), 'orca-live-files-')))
  installFakeAppEnvironment({ getPath: (name) => join(base, 'app', name) })
  // Adding a project makes the default workspace folder, which must not be this computer's own.
  vi.stubEnv('HOME', join(base, 'home'))
  vi.stubEnv('USERPROFILE', join(base, 'home'))
  const project = join(base, 'project')
  mkdirSync(join(project, 'docs'), { recursive: true })
  mkdirSync(join(base, 'outside'))
  writeFileSync(join(project, 'docs', 'readme.md'), 'inside the project')
  writeFileSync(join(base, 'outside', 'secret-name.md'), SECRET)
  writeFileSync(
    join(base, 'outside', 'chat.jsonl'),
    `${JSON.stringify({ type: 'user', uuid: 'u1', message: { role: 'user', content: SECRET } })}\n`
  )
  symlinkSync(join(base, 'outside'), join(project, 'linked'))
  symlinkSync(join(base, 'outside', 'secret-name.md'), join(project, 'linked-file.md'))

  if (kind === 'git') {
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
        cwd: project
      })
    git('init', '-q')
    git('add', 'docs', 'linked-file.md')
    git('commit', '-qm', 'first')
  }

  const store = createSqliteTestStore(Store, { dataFile: join(base, 'profile', 'data.json') })
  const added = await addLocalRepoFromPath(store, project, kind)
  if ('error' in added) {
    throw new Error(added.error)
  }
  await loadWorktreeRemovalRecordsForStore(store)
  const provider = new LocalPtyProvider()
  server = new OrcaRuntimeRpcServer({
    runtime: new OrcaRuntimeService(store, undefined, { getLocalProvider: () => provider }),
    userDataPath: join(base, 'profile'),
    enableWebSocket: true,
    wsPort: 0
  })
  await server.start()
  const made = server.createPairingOffer({ address: '127.0.0.1', scope: 'runtime', name: 'Owner' })
  if (!made.available) {
    throw new Error('WebSocket pairing unavailable')
  }
  owner = connect(parsePairingCode(made.pairingUrl)!)
  const started = await owner.request<LiveInvites>('live.start', { bind: 'loopback' }, CALL_MS)
  if (!started.ok) {
    throw new Error(started.error.message)
  }
  guest = connect(parseLiveInvite(started.result.guestInvite)!)
  repo = `id:${added.repo.id}`
  const listed = await guest.request<{ worktrees: { id: string }[] }>(
    'worktree.list',
    { repo },
    CALL_MS
  )
  if (!listed.ok) {
    throw new Error(listed.error.message)
  }
  worktree = `id:${listed.result.worktrees[0]!.id}`
  return store
}

afterEach(async () => {
  guest.close()
  owner.close()
  await server.stop()
  await closeWorktreeRemovalRecords()
  await closeTestStores()
  vi.unstubAllEnvs()
  rmSync(base, { recursive: true, force: true })
})

const call = async (method: string, params: object): Promise<string> =>
  JSON.stringify(
    await guest.request(method, { worktree, ...params }, CALL_MS).catch((error: Error) => error)
  )

const resolvePath = (
  pathText: string,
  options: Omit<RpcParams<'files.resolveTerminalPath'>, 'worktree' | 'pathText'> = {}
) =>
  guest.request<RuntimeTerminalPathResolution>(
    'files.resolveTerminalPath',
    { worktree, pathText, ...options },
    CALL_MS
  )

it('opens a path in its own shared project even when the current project has the same filename', async () => {
  const store = await serveProject('folder')
  const sibling = join(base, 'sibling')
  const pathText = join(sibling, 'docs', 'readme.md')
  mkdirSync(join(sibling, 'docs'), { recursive: true })
  writeFileSync(pathText, 'in the other project')
  const added = await addLocalRepoFromPath(store, sibling, 'folder')
  if ('error' in added) {
    throw new Error(added.error)
  }
  const opened = await resolvePath(pathText, { crossWorkspace: true })
  if (!opened.ok) {
    throw new Error(opened.error.message)
  }
  expect(opened.result.openTarget?.kind).toBe('worktree-file')
  expect(
    await call('files.read', {
      worktree: `id:${opened.result.worktree}`,
      relativePath: opened.result.relativePath
    })
  ).toContain('in the other project')
  expect(await resolvePath(pathText)).toMatchObject({
    ok: true,
    result: { exists: false, openTarget: { kind: 'unsupported' } }
  })
})

it('permits Git and worktree changes only during Full control on the same connection', async () => {
  await serveProject('git')
  const create = (name: string) =>
    guest.request<{ worktree: { id: string; path: string } }>(
      'worktree.create',
      { repo, name, baseBranch: 'HEAD', navigation: 'caller' },
      CALL_MS
    )
  const forbidden = { ok: false, error: { code: 'forbidden' } }
  expect(await create('before-grant')).toMatchObject(forbidden)
  await owner.request('live.setGuestAccess', { access: 'work' }, CALL_MS)
  expect(await create('own-terminals')).toMatchObject(forbidden)
  await owner.request('live.setGuestAccess', { access: 'full' }, CALL_MS)
  const created = await create('shared-work')
  if (!created.ok) {
    throw new Error(created.error.message)
  }
  const target = `id:${created.result.worktree.id}`
  expect(await call('files.read', { worktree: target, relativePath: 'docs/readme.md' })).toContain(
    'inside the project'
  )
  expect(await owner.request('worktree.show', { worktree: target }, CALL_MS)).toMatchObject({
    ok: true
  })
  const remove = () =>
    guest.request(
      'worktree.rm',
      {
        worktree: target,
        runHooks: false,
        deleteBranch: false,
        waitForBackgroundRemoval: true
      },
      CALL_MS
    )
  const stage = () => guest.request('git.stage', { worktree, filePath: 'docs/readme.md' }, CALL_MS)
  const project = join(base, 'project')
  writeFileSync(join(project, 'docs', 'readme.md'), 'changed')
  expect(await stage()).toMatchObject({ ok: true })
  expect(
    execFileSync('git', ['diff', '--cached', '--name-only'], {
      cwd: project,
      encoding: 'utf8'
    }).trim()
  ).toBe('docs/readme.md')
  await owner.request('live.setGuestAccess', { access: 'work' }, CALL_MS)
  expect(await create('after-downgrade')).toMatchObject(forbidden)
  expect(await stage()).toMatchObject(forbidden)
  expect(await remove()).toMatchObject(forbidden)
  await owner.request('live.setGuestAccess', { access: 'full' }, CALL_MS)
  const removed = await remove()
  if (!removed.ok) {
    throw new Error(removed.error.message)
  }
  expect(() => realpathSync(created.result.worktree.path)).toThrow()
})

it('lets a Full guest change a desktop-only host setting until the host revokes access', async () => {
  await serveProject('folder')
  const change = (enabled: boolean) =>
    guest.request('settings.update', { terminalScopeHistoryByWorktree: enabled }, CALL_MS)
  await owner.request('live.setGuestAccess', { access: 'full' }, CALL_MS)
  const changed = await change(true)
  if (!changed.ok) {
    throw new Error(changed.error.message)
  }
  expect(changed.result).toMatchObject({ settings: { terminalScopeHistoryByWorktree: true } })
  await owner.request('live.setGuestAccess', { access: 'view' }, CALL_MS)
  expect(await change(false)).toMatchObject({ ok: false, error: { code: 'forbidden' } })
  expect(await owner.request('settings.get', null, CALL_MS)).toMatchObject({
    ok: true,
    result: { settings: { terminalScopeHistoryByWorktree: true } }
  })
})

it('opens and saves a host Markdown file outside the project only while Full is active', async () => {
  await serveProject('folder')
  const path = join(base, 'outside', 'notes.md')
  writeFileSync(path, 'original')
  const resolve = () => resolvePath(path, { crossWorkspace: true, forSave: false })
  const outside = { result: { exists: false, openTarget: { kind: 'unsupported' } } }
  expect(await resolve()).toMatchObject(outside)
  await owner.request('live.setGuestAccess', { access: 'work' }, CALL_MS)
  expect(await resolve()).toMatchObject(outside)
  await owner.request('live.setGuestAccess', { access: 'full' }, CALL_MS)
  const resolved = await resolve()
  if (!resolved.ok || resolved.result.openTarget?.kind !== 'absolute-file') {
    throw new Error(resolved.ok ? 'Expected a host file grant' : resolved.error.message)
  }
  const { grantId, absolutePath } = resolved.result.openTarget
  const file = { worktree, grantId, absolutePath }
  const read = () => guest.request('files.readTerminalArtifact', file, CALL_MS)
  const save = (content: string) =>
    guest.request('files.writeTerminalArtifact', { ...file, content }, CALL_MS)
  expect(await read()).toMatchObject({ ok: true, result: { content: 'original' } })
  expect(await save('edited')).toMatchObject({ ok: true, result: { ok: true } })
  await owner.request('live.setGuestAccess', { access: 'work' }, CALL_MS)
  expect(await resolve()).toMatchObject(outside)
  expect(await read()).toMatchObject({ ok: false, error: { code: 'forbidden' } })
  expect(await save('late')).toMatchObject({ ok: false, error: { code: 'forbidden' } })
  expect(readFileSync(path, 'utf8')).toBe('edited')
})

it('allows a guest to save an existing project file only while approved and still current', async () => {
  await serveProject('git')
  const save = (relativePath: string, expected = 'inside the project', content = 'from guest') =>
    guest.request(
      'files.writeIfUnchanged',
      {
        worktree,
        relativePath,
        content,
        expectedExecutionHostId: 'local',
        diskPrecondition: {
          expectedSignature: getDiskBaselineSignature(expected),
          allowMissing: true
        }
      },
      CALL_MS
    )
  const opened = await resolvePath(join(base, 'project', 'docs', 'readme.md'), { forSave: false })
  if (!opened.ok || !opened.result.relativePath) {
    throw new Error(opened.ok ? 'Missing project file' : opened.error.message)
  }
  const file = opened.result.relativePath
  expect(file).toBe('docs/readme.md')
  expect(await save(file)).toMatchObject({ ok: false })
  await owner.request('live.setGuestAccess', { access: 'work' }, CALL_MS)
  expect(await save(file)).toMatchObject({ ok: true, result: { ok: true } })
  expect(await save(file, 'inside the project', 'stale')).toMatchObject({
    ok: true,
    result: { ok: false }
  })
  expect(await save('linked-file.md', SECRET)).toMatchObject({ ok: false })
  // Manual Save normally permits recreating a deleted file. That choice belongs to the owner.
  const removed = join(base, 'project', 'docs', 'removed.md')
  writeFileSync(removed, 'before deletion')
  rmSync(removed)
  expect(await save('docs/removed.md', 'before deletion')).toMatchObject({ ok: false })
  await owner.request('live.setGuestAccess', { access: 'view' }, CALL_MS)
  expect(await save(file, 'from guest', 'late')).toMatchObject({ ok: false })
  expect(await call('files.read', { relativePath: file })).toContain('from guest')
})

it.each(['folder', 'git'] as const)('serves a %s project and nothing outside it', async (kind) => {
  await serveProject(kind)
  const cwd = join(base, 'project', 'docs')
  expect(await resolvePath('readme.md', { cwd, crossWorkspace: true })).toMatchObject({
    ok: true,
    result: {
      exists: true,
      absolutePath: join(cwd, 'readme.md'),
      relativePath: 'docs/readme.md',
      openTarget: { kind: 'worktree-file' }
    }
  })
  expect(await call('files.read', { relativePath: 'docs/readme.md' })).toContain(
    'inside the project'
  )
  expect(await call('files.readDir', { relativePath: 'docs' })).toContain('readme.md')

  const secret = join(base, 'outside', 'secret-name.md')
  const escapes = ['../outside/secret-name.md', secret, 'linked/secret-name.md', 'linked-file.md']
  const seen: Record<string, string> = {}
  for (const relativePath of escapes) {
    for (const existenceOnly of [true, false]) {
      const reply = await resolvePath(relativePath, { crossWorkspace: true, existenceOnly })
      expect(reply.ok && reply.result.exists).toBe(false)
      expect(reply.ok && reply.result.openTarget?.kind).not.toBe('absolute-file')
    }
    for (const method of ['read', 'readPreview', 'stat']) {
      seen[`${method} ${relativePath}`] = await call(`files.${method}`, { relativePath })
    }
    seen[`readChunk ${relativePath}`] = await call('files.readChunk', {
      relativePath,
      offset: 0,
      length: 100
    })
    for (const root of [null, '..', '../outside', 'linked', '']) {
      const preview = {
        relativePath,
        entryRelativePath: relativePath,
        implicitRootRelativePath: root,
        authorizedRootRelativePaths: root === null ? [] : [root]
      }
      seen[`preview ${relativePath} ${root}`] = await call('files.readDocPreview', preview)
      seen[`previewChunk ${relativePath} ${root}`] = await call('files.readDocPreviewChunk', {
        ...preview,
        offset: 0,
        length: 100
      })
    }
  }
  for (const relativePath of ['..', '../outside', join(base, 'outside'), 'linked']) {
    seen[`readDir ${relativePath}`] = await call('files.readDir', {
      relativePath,
      followSymlinks: true
    })
    seen[`searchPaths ${relativePath}`] = await call('files.searchPaths', {
      query: 'secret',
      mode: 'quick-open',
      scopePath: relativePath,
      followSymlinks: true,
      includeIgnored: true
    })
  }
  seen.search = await call('files.search', {
    query: 'TOP-SECRET',
    includePattern: '../**,linked/**'
  })
  seen.listAll = await call('files.listAll', { followSymlinks: true, includeIgnored: true })
  seen.list = await call('files.list', {})
  seen.pathsExist = await call('files.pathsExist', { relativePaths: escapes.slice(2) })
  for (const method of ['nativeChat.readSession', 'nativeChat.subscribe']) {
    seen[method] = await call(method, {
      agent: 'claude',
      sessionId: 'someone-elses',
      transcriptPath: join(base, 'outside', 'chat.jsonl')
    })
  }
  for (const filePath of escapes) {
    for (const compareAgainstHead of [false, true]) {
      seen[`diff ${filePath} ${compareAgainstHead}`] = await call('git.diff', {
        filePath,
        staged: false,
        compareAgainstHead
      })
    }
    seen[`blame ${filePath}`] = await call('git.blame', { filePath, line: 1 })
  }

  const base64 = Buffer.from(SECRET).toString('base64')
  const leaks = Object.entries(seen)
    .filter(([, reply]) => reply.includes(SECRET) || reply.includes(base64))
    .map(([name]) => name)
  expect(leaks).toEqual([])
  // A link's own text is part of the project; what a linked folder holds is not.
  const listed = ['readDir', 'searchPaths', 'listAll', 'list', 'search']
  expect(
    Object.entries(seen)
      .filter(([name]) => listed.includes(name.split(' ')[0]!))
      .filter(([, reply]) => reply.includes('linked/') || /"name":"secret/.test(reply))
      .map(([name]) => name)
  ).toEqual([])
  expect(seen.pathsExist).not.toContain('"exists":true')
})
