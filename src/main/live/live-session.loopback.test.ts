// One daemon, its owner and a guest on 127.0.0.1, over the real listener, encryption and admission.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '#shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import { parseLiveInvite } from '#shared/remote-runtime/pairing/live-invite'
import type {
  LiveInvites,
  LiveMentionFrame,
  LiveSessionState,
  LiveSubscriptionFrame,
  LivePresenceFrame
} from '#shared/live/live-session-contract'
import { RemoteRuntimeSharedControlConnection } from '#shared/remote-runtime/control/remote-runtime-shared-control-connection'
import { pairedRuntimeConnectionFromOffer } from '#shared/remote-runtime/pairing/paired-runtime-connection'
import { parsePairingCode } from '#shared/remote-runtime/pairing/pairing'
import type { PairingOffer } from '#shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import { loadAllRpcMethods } from '../runtime/rpc/methods/rpc-method-registry'
import {
  denyRpcMethodForCaller,
  type RpcCallerScope
} from '../runtime/rpc/callers/rpc-caller-scope'
import { refuseLiveGuestCall } from '../runtime/live/live-guest-scope'
import { liveSessionServiceOf } from './live-service-registry'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../runtime/rpc/server/runtime-rpc'

const CALL_MS = 5000
const FORBIDDEN = { ok: false, error: { code: 'forbidden' } }

let userDataPath: string
let server: OrcaRuntimeRpcServer
let runtime: OrcaRuntimeService
let open: RemoteRuntimeSharedControlConnection[]
let owner: RemoteRuntimeSharedControlConnection
let ownerPairing: PairingOffer

function connect(offer: PairingOffer, desktop = false): RemoteRuntimeSharedControlConnection {
  const connection = new RemoteRuntimeSharedControlConnection(
    pairedRuntimeConnectionFromOffer(offer),
    desktop ? { clientCapabilities: ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } : {}
  )
  open.push(connection)
  return connection
}

async function startSession(): Promise<LiveInvites> {
  const started = await owner.request<LiveInvites>('live.start', { bind: 'loopback' }, CALL_MS)
  if (!started.ok) {
    throw new Error(started.error.message)
  }
  return started.result
}

async function follow(
  connection: RemoteRuntimeSharedControlConnection,
  name: string,
  acceptsMentions?: boolean
) {
  const seen: { state: LiveSessionState | null } = { state: null }
  let subscriptionId = ''
  const updates: LivePresenceFrame[] = []
  const mentions: LiveMentionFrame[] = []
  await connection.subscribe<LiveSubscriptionFrame>(
    'live.subscribe',
    { name, acceptsMentions },
    CALL_MS,
    {
      onResponse: (response) => {
        if (response.ok && response.result.type === 'state') {
          subscriptionId = response.result.subscriptionId
          seen.state = response.result.state
        } else if (response.ok && response.result.type === 'presence') {
          updates.push(response.result)
        } else if (response.ok && response.result.type === 'mention') {
          mentions.push(response.result)
        }
      },
      onError: () => {}
    }
  )
  return {
    updates,
    mentions,
    me: () => (seen.state?.active ? seen.state.you : null),
    subscription: () => ({
      sessionId: seen.state?.active ? seen.state.sessionId : '',
      subscriptionId
    }),
    guest: () =>
      seen.state?.active ? seen.state.peers.find(({ role }) => role === 'guest') : undefined,
    names: () => (seen.state?.active ? seen.state.peers.map((peer) => peer.name) : [])
  }
}

const refusal = (connection: RemoteRuntimeSharedControlConnection): Promise<string> =>
  connection.request('live.state', null, CALL_MS).then(
    (response) => (response.ok ? 'admitted' : response.error.code),
    () => 'closed'
  )

beforeEach(async () => {
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-live-loopback-'))
  open = []
  runtime = new OrcaRuntimeService()
  server = new OrcaRuntimeRpcServer({
    runtime,
    userDataPath,
    enableWebSocket: true,
    wsPort: 0
  })
  await server.start()
  const made = server.createPairingOffer({ address: '127.0.0.1', scope: 'runtime', name: 'Owner' })
  if (!made.available) {
    throw new Error('WebSocket pairing unavailable')
  }
  ownerPairing = parsePairingCode(made.pairingUrl)!
  owner = connect(ownerPairing)
})

afterEach(async () => {
  for (const connection of open) {
    connection.close()
  }
  await server.stop()
  rmSync(userDataPath, { recursive: true, force: true })
})

describe('live session over loopback', () => {
  it('routes tab mentions only to compatible recipients and drops stale invitations and drafts', async () => {
    const { guestInvite } = await startSession()
    const a = await follow(owner, 'A', true)
    const guest = connect(parseLiveInvite(guestInvite)!)
    const legacy = await follow(guest, 'B')
    await vi.waitFor(() => expect(a.guest()?.connected).toBe(true))
    const sessionId = a.subscription().sessionId
    const location = {
      worktreeId: 'project',
      surface: { kind: 'file', path: 'main.c' },
      caret: { line: 7 }
    }
    const invite = { sessionId, recipientId: a.guest()!.peerId, location }
    const send = (params: object) => owner.request('live.mention', params, CALL_MS)
    expect(await send(invite)).toMatchObject({ result: 'unavailable' })
    const b = await follow(guest, 'B', true)
    await vi.waitFor(() => expect(a.guest()?.canReceiveMentions).toBe(true))
    expect(await send({ ...invite, recipientId: a.me() })).toMatchObject({ result: 'unavailable' })
    expect(await send({ ...invite, sessionId: 'ended' })).toMatchObject({ result: 'unavailable' })
    expect(
      await send({ ...invite, peerId: b.me(), location: { ...location, preview: 'draft' } })
    ).toMatchObject({ result: 'sent' })
    await vi.waitFor(() =>
      expect(b.mentions).toEqual([{ type: 'mention', peerId: a.me(), sessionId, location }])
    )
    expect(legacy.mentions).toEqual([])
    expect(a.mentions).toEqual([])
    expect(await send(invite)).toMatchObject({ result: 'cooldown' })
    expect(
      await guest.request('live.mention', { ...invite, recipientId: a.me() }, CALL_MS)
    ).toMatchObject({ result: 'sent' })
    await vi.waitFor(() => expect(a.mentions[0]?.peerId).toBe(b.me()))
    const next = await owner.request<LiveInvites>('live.removeGuest', null, CALL_MS)
    if (!next.ok) {
      throw new Error('Could not replace the guest')
    }
    const c = await follow(connect(parseLiveInvite(next.result.guestInvite)!), 'C', true)
    await vi.waitFor(() => expect(c.me()).toBeTruthy())
    expect(await send(invite)).toMatchObject({ result: 'unavailable' })
    expect(c.mentions).toEqual([])
  })

  it('routes cursors by subscription and never delivers delayed drafts to a replacement guest', async () => {
    const { guestInvite } = await startSession()
    const a = await follow(owner, 'A')
    const guest = connect(parseLiveInvite(guestInvite)!)
    const b = await follow(guest, 'B')
    await vi.waitFor(() => expect(a.guest()?.connected).toBe(true))
    const guestId = a.guest()!.peerId
    const presence = {
      worktreeId: 'workspace',
      surface: { kind: 'file', path: 'src/hello.ts', editing: true },
      caret: { line: 2, column: 4 },
      preview: 'new text'
    }
    const update = { ...a.subscription(), guestId, presence, sequence: 1 }
    expect(await guest.request('live.presence', update, CALL_MS)).toMatchObject({
      result: { delivered: false }
    })
    await owner.request('live.presence', update, CALL_MS)
    await vi.waitFor(() => expect(b.updates[0]).toMatchObject({ presence }))
    await guest.request('live.presence', { ...update, ...b.subscription() }, CALL_MS)
    await vi.waitFor(() => expect(a.updates[0]?.presence?.caret).toEqual(presence.caret))
    expect(a.updates[0]!.presence?.preview).toBeUndefined()
    const replacement = await owner.request<LiveInvites>('live.removeGuest', null, CALL_MS)
    if (!replacement.ok) {
      throw new Error('Could not replace the guest')
    }
    const next = await follow(connect(parseLiveInvite(replacement.result.guestInvite)!), 'C')
    expect(await owner.request('live.presence', { ...update, sequence: 2 }, CALL_MS)).toMatchObject(
      { result: { delivered: false } }
    )
    expect(next.updates).toEqual([])
  })

  it('shows both people to each other and lets the guest work only while the owner allows it', async () => {
    const { guestInvite } = await startSession()
    const ownerView = await follow(owner, 'A')
    const guest = connect(parseLiveInvite(guestInvite)!)
    const guestView = await follow(guest, 'B')
    await vi.waitFor(() => {
      expect(ownerView.names()).toEqual(['A', 'B'])
      expect(guestView.names()).toEqual(['A', 'B'])
    })
    expect(ownerView.guest()).toMatchObject({ connected: true, access: 'view' })

    const openTab = () => guest.request('terminal.create', { worktree: 'id:none' }, CALL_MS)
    expect(await openTab()).toMatchObject(FORBIDDEN)

    await guest.request('live.requestWork', null, CALL_MS)
    await vi.waitFor(() => expect(ownerView.guest()?.asksToWork).toBe(true))
    await owner.request('live.setGuestAccess', { access: 'work' }, CALL_MS)
    await vi.waitFor(() =>
      expect(guestView.guest()).toMatchObject({ access: 'work', asksToWork: false })
    )
    // Admitted now: it fails on the made-up workspace instead of on permission.
    const admitted = await openTab()
    expect(admitted.ok).toBe(false)
    expect(admitted).not.toMatchObject(FORBIDDEN)

    await owner.request('live.setGuestAccess', { access: 'view' }, CALL_MS)
    expect(await openTab()).toMatchObject(FORBIDDEN)
  })

  it('keeps Full requests pending until the owner grants or declines them', async () => {
    const { guestInvite } = await startSession()
    const ownerView = await follow(owner, 'A')
    const guest = connect(parseLiveInvite(guestInvite)!)
    const guestView = await follow(guest, 'B')
    const decide = (access: string | null) =>
      owner.request('live.setGuestAccess', { access }, CALL_MS)
    const ask = () => guest.request('live.requestWork', { access: 'full' }, CALL_MS)
    await ask()
    await vi.waitFor(() =>
      expect(ownerView.guest()).toMatchObject({ access: 'view', requestedAccess: 'full' })
    )
    expect(await guest.request('live.setGuestAccess', { access: 'full' }, CALL_MS)).toMatchObject(
      FORBIDDEN
    )
    await decide('work')
    await ask()
    await vi.waitFor(() =>
      expect(ownerView.guest()).toMatchObject({ access: 'work', requestedAccess: 'full' })
    )
    await decide(null)
    await vi.waitFor(() =>
      expect(guestView.guest()).toMatchObject({ access: 'work', requestedAccess: null })
    )
    await decide('full')
    await vi.waitFor(() =>
      expect(guestView.guest()).toMatchObject({ access: 'full', requestedAccess: null })
    )
    for (const method of [
      'live.stop',
      'live.removeGuest',
      'live.invites',
      'live.setGuestAccess',
      'pairing.listDevices'
    ]) {
      expect(await guest.request(method, null, CALL_MS), method).toMatchObject(FORBIDDEN)
    }
    await decide('view')
    // A stale Decline from another owner window cannot restore a previous grant.
    expect(await decide(null)).toMatchObject({ result: { access: 'view' } })
    await vi.waitFor(() => expect(guestView.guest()?.access).toBe('view'))
  })

  it('grants all remote operations except session and pairing management until demotion', async () => {
    const { guestInvite } = await startSession()
    const guest = connect(parseLiveInvite(guestInvite)!, true)
    const state = await guest.request<LiveSessionState>('live.state', null, CALL_MS)
    if (!state.ok || !state.result.active || !state.result.you) {
      throw new Error('Missing guest seat')
    }
    const seatId = state.result.you
    await owner.request(
      'live.setGuestAccess',
      { access: 'full', includeDesktopControl: true },
      CALL_MS
    )
    const grant = liveSessionServiceOf(runtime)?.fullControlFor(seatId)
    if (!grant) {
      throw new Error('Missing approval')
    }
    // A normal paired desktop cannot grant OS control it does not itself hold.
    expect(grant.desktopControl).toBe(false)
    const scope = { kind: 'live-guest' as const, seatId, fullControl: grant }
    // Inspect declarations only. No method handler is invoked by this comparison.
    const methods = await loadAllRpcMethods()
    const admitted = (caller: RpcCallerScope) =>
      methods
        .filter(
          ({ name, permission, share }) =>
            !denyRpcMethodForCaller(caller, name, permission, share) &&
            (caller.kind !== 'live-guest' ||
              !refuseLiveGuestCall(runtime, caller, name, {}, permission))
        )
        .map(({ name }) => name)
    const operations = (names: string[]) =>
      names.filter((name) => !name.startsWith('live.') && !name.startsWith('pairing.'))
    const desktop = admitted({ kind: 'runtime-paired', grants: [] })
    const full = admitted(scope)
    const delegated = admitted({ ...scope, fullControl: { ...grant, desktopControl: true } })
    expect(operations(full)).toEqual(operations(desktop))
    expect(operations(delegated)).toEqual(
      operations(admitted({ kind: 'runtime-paired', grants: ['desktop-control'] }))
    )
    expect(full.filter((name) => name.startsWith('pairing.'))).toEqual([])
    const client = { clientInstanceId: 'live-test-client' }
    expect(await guest.request('host.declareClient', client, CALL_MS)).toMatchObject({ ok: true })
    expect(
      await guest.request('host.declareAccount', { ...client, account: null }, CALL_MS)
    ).toMatchObject({ ok: true })
    expect(await guest.request('host.peerDesktops', client, CALL_MS)).toMatchObject({ ok: true })
    await owner.request('live.setGuestAccess', { access: 'view' }, CALL_MS)
    expect(admitted(scope)).toEqual(admitted({ kind: 'live-guest', seatId }))
  })

  it('withdraws an active browser host when Full ends without dropping the Live connection', async () => {
    const { guestInvite } = await startSession()
    const guest = connect(parseLiveInvite(guestInvite)!, true)
    const browserHostClientId = 'guest-desktop'
    const attach = {
      authorityRuntimeId: runtime.getRuntimeId(),
      browserHostClientId,
      hostCapabilities: ['webview'],
      pageCommandProtocolVersion: 1
    }
    const selectHost = () => runtime.parts.browser.hostLeases.select(browserHostClientId)
    await owner.request('live.setGuestAccess', { access: 'full' }, CALL_MS)
    const frames: string[] = []
    await guest.subscribe<{ type: string }>('browser.clientHost.attach', attach, CALL_MS, {
      onResponse: (reply) => frames.push(reply.ok ? reply.result.type : reply.error.code),
      onError: (error) => frames.push(error.message)
    })
    await vi.waitFor(() => expect(frames).toEqual(['ready']))
    expect(selectHost().browserHostClientId).toBe(browserHostClientId)
    await owner.request('live.setGuestAccess', { access: 'work' }, CALL_MS)
    await vi.waitFor(() => expect(frames).toEqual(['ready', 'forbidden']))
    expect(selectHost).toThrow('browser_host_unavailable')
    expect(await guest.request('live.state', null, CALL_MS)).toMatchObject({ ok: true })
    await owner.request('live.setGuestAccess', { access: 'full' }, CALL_MS)
    expect(selectHost).toThrow('browser_host_unavailable')
  })

  it('refuses a guest every owner power, in or out of a wrapped call', async () => {
    const { guestInvite } = await startSession()
    const guest = connect(parseLiveInvite(guestInvite)!)
    await owner.request('live.setGuestAccess', { access: 'work' }, CALL_MS)
    const calls: [string, unknown][] = [
      ['live.setGuestAccess', { access: 'work' }],
      ['live.invites', null],
      ['live.stop', null],
      ['pairing.listDevices', null],
      ['settings.get', null],
      ['accounts.list', null],
      ['files.write', { worktree: 'id:none', relativePath: 'a', content: 'b' }],
      ['terminal.send', { terminal: 'term_owner', text: 'rm -rf /' }],
      ['agentSession.send', {}],
      ['rpc.callInParts', { method: 'live.invites', params: null }],
      ['no.suchMethod', null]
    ]
    for (const [method, params] of calls) {
      const answer = await guest.request(method, params, CALL_MS)
      expect(answer, method).toMatchObject({ ok: false })
      expect(JSON.stringify(answer), method).not.toContain('orca-live://')
    }
    expect(
      await guest.request('terminal.send', { terminal: 'x', text: 'y' }, CALL_MS)
    ).toMatchObject(FORBIDDEN)
  })

  it('keeps live and pairing credentials to their own listeners', async () => {
    const live = parseLiveInvite((await startSession()).guestInvite)!
    const guestOnDaemonPort = connect({ ...live, endpoint: ownerPairing.endpoint })
    const pairingOnLivePort = connect({ ...ownerPairing, endpoint: live.endpoint })
    const guessed = connect({ ...live, deviceToken: 'f'.repeat(live.deviceToken.length) })
    for (const connection of [guestOnDaemonPort, pairingOnLivePort, guessed]) {
      expect(await refusal(connection)).toBe('closed')
    }
    expect(await refusal(connect(live))).toBe('admitted')
  })

  it('gives the owner invite the owner’s powers', async () => {
    const { ownerInvite, guestInvite } = await startSession()
    expect(parseLiveInvite(ownerInvite)!.deviceToken).toHaveLength(64)
    const second = connect(parseLiveInvite(ownerInvite)!)
    expect(await second.request('live.invites', null, CALL_MS)).toMatchObject({
      ok: true,
      result: { guestInvite }
    })
  })

  it('cuts a removed guest off at once and retires its invite', async () => {
    const old = parseLiveInvite((await startSession()).guestInvite)!
    const guest = connect(old)
    expect(await refusal(guest)).toBe('admitted')
    const removed = await owner.request<LiveInvites>('live.removeGuest', null, CALL_MS)
    expect(await refusal(guest)).toBe('closed')
    expect(await refusal(connect(old))).toBe('closed')
    const next = removed.ok ? parseLiveInvite(removed.result.guestInvite)! : null
    expect(await refusal(connect(next!))).toBe('admitted')
  })

  it('closes the listener and every seat when the session stops', async () => {
    const live = parseLiveInvite((await startSession()).guestInvite)!
    const guest = connect(live)
    expect(await refusal(guest)).toBe('admitted')
    await owner.request('live.stop', null, CALL_MS)
    expect(await refusal(guest)).toBe('closed')
    expect(await owner.request('live.state', null, CALL_MS)).toMatchObject({
      ok: true,
      result: { active: false }
    })
    const again = parseLiveInvite((await startSession()).guestInvite)!
    expect(again.deviceToken).not.toBe(live.deviceToken)
    expect(await refusal(connect({ ...live, endpoint: again.endpoint }))).toBe('closed')
  })
})
