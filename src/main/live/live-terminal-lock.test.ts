import { setImmediate } from 'node:timers/promises'
import { describe, expect, it } from 'vitest'
import {
  TerminalStreamOpcode,
  encodeTerminalStreamJson,
  encodeTerminalStreamText,
  type TerminalStreamFrame
} from '#shared/terminal/stream/terminal-stream-protocol'
import type { RpcCallerScope } from '../runtime/rpc/callers/rpc-caller-scope'
import { runWithActiveRpcCaller } from '../runtime/rpc/callers/active-call'
import type { TerminalMultiplexConnection } from '../runtime/rpc/methods/terminal/terminal-multiplex-connection'
import { installMultiplexSlotFrames } from '../runtime/rpc/methods/terminal/terminal-multiplex-slot-frames'
import { registerTerminalSubscribeBinaryControlFrames } from '../runtime/rpc/methods/terminal/terminal-subscribe-binary-control-frames'
import type { TerminalMultiplexStream } from '../runtime/rpc/methods/terminal/terminal-stream-types'
import type { TerminalSubscriptionArgs } from '../runtime/rpc/methods/terminal/terminal-subscribe-types'
import { noteCallerOpenedTerminal } from '../runtime/rpc/server/pairing/paired-terminal-creators'
import { liveGuestTerminalView, refuseLiveGuestCall } from '../runtime/live/live-guest-scope'
import { assertMayCloseTab } from '../runtime/live/live-guest-tabs'
import { registerLiveSessionService } from './live-service-registry'
import { LiveSessionService } from './live-session-service'
import { parseLiveInvite } from '#shared/remote-runtime/pairing/live-invite'

const OWNERS = 'terminal-owner'
const GUESTS = 'terminal-guest'
const DESKTOP = { id: 'viewer', type: 'desktop' as const }

async function liveRuntime() {
  const written: string[] = []
  const resized: string[] = []
  const views = {
    getDriver: () => ({ kind: 'desktop' }),
    isHostPaneTerminalQueryOwner: () => false,
    updateRemoteDesktopViewer: (
      ptyId: string,
      _key: string,
      _id: string,
      cols: number,
      rows: number,
      claim: boolean
    ) => {
      resized.push(`${ptyId}:${cols}x${rows}:${claim ? 'claim' : 'resize'}`)
      return true
    }
  }
  const runtime = {
    parts: {
      views,
      input: {
        sendTerminal: async (terminal: string, { text }: { text: string }) => {
          written.push(`${terminal}:${text}`)
          return { handle: terminal, accepted: true, bytesWritten: text.length }
        }
      }
    }
  }
  const service = new LiveSessionService({
    identity: () => ({ publicKeyB64: Buffer.alloc(32, 1).toString('base64') }),
    listen: async (host) => ({ endpoint: `ws://${host}:1` }),
    stopListening: async () => {},
    tailnetAddress: async () => null,
    closeEndedSockets: () => {}
  })
  registerLiveSessionService(runtime, service)
  const { guestInvite } = await service.start('loopback')
  const seat = service.signIn(parseLiveInvite(guestInvite)!.deviceToken)!
  const scope = { kind: 'live-guest' as const, seatId: seat.seatId }
  runWithActiveRpcCaller({ kind: 'paired-device', deviceId: seat.seatId }, () =>
    noteCallerOpenedTerminal(GUESTS)
  )
  return { runtime, service, scope, written, resized }
}

type Live = Awaited<ReturnType<typeof liveRuntime>>

/** A terminal open on the guest's shared stream connection. */
function multiplexed({ runtime }: Live, callerScope: RpcCallerScope | undefined, terminal: string) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: slot frames for an attached desktop stream read only these fields.
  const stream = {
    terminal,
    streamId: 1,
    ptyId: `pty-${terminal}`,
    client: DESKTOP,
    isMobile: false,
    supportsDesktopViewportClaims: true,
    inputSessionId: null,
    unsequencedInputTail: Promise.resolve(),
    desktopClaimTail: Promise.resolve(true)
  } as unknown as TerminalMultiplexStream
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
  const state = {
    runtime,
    callerScope,
    closed: false,
    streams: new Map([[1, stream]]),
    notifyStreamWriteUnavailable: () => {}
  } as unknown as TerminalMultiplexConnection
  installMultiplexSlotFrames(state)
  return (opcode: TerminalStreamOpcode, payload: TerminalStreamFrame['payload']) =>
    state.handleSlotFrame(stream, { opcode, streamId: 1, seq: 0, payload })
}

/** The same terminal on a stream of its own (`terminal.subscribe`). */
function subscribed({ runtime }: Live, callerScope: RpcCallerScope | undefined, terminal: string) {
  let receive: ((frame: TerminalStreamFrame) => void) | undefined
  let claims = Promise.resolve(true)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: control frames read only these fields.
  const args = {
    params: { terminal, client: DESKTOP },
    runtime,
    callerScope,
    ptyId: `pty-${terminal}`,
    clientId: DESKTOP.id,
    isMobile: false,
    supportsDesktopViewportClaims: true,
    registerBinaryStreamHandler: (_id: number, handler: typeof receive) => {
      receive = handler
      return () => {}
    }
  } as unknown as TerminalSubscriptionArgs
  registerTerminalSubscribeBinaryControlFrames(args, 1, 'key', {
    isClosed: () => false,
    isBuffering: () => false,
    setRegisteredRemoteDesktopDriver: () => {},
    setPendingRemoteDesktopViewport: () => {},
    getDesktopClaimTail: () => claims,
    setDesktopClaimTail: (tail) => {
      claims = tail
    },
    sendFrame: () => {}
  })
  return (opcode: TerminalStreamOpcode, payload: TerminalStreamFrame['payload']) =>
    receive!({ opcode, streamId: 1, seq: 0, payload })
}

// Both handlers queue delivery on promise chains. Let those microtasks drain before checking refusals.
const settle = () => setImmediate()
const SIZE = encodeTerminalStreamJson({ cols: 40, rows: 10 })

describe.each([
  ['multiplexed', multiplexed],
  ['single', subscribed]
] as const)('a live guest’s frames on a %s stream', (_name, open) => {
  it('never type in, resize or claim the owner’s terminal, even while allowed to work', async () => {
    const live = await liveRuntime()
    live.service.setGuestAccess('work')
    const send = open(live, live.scope, OWNERS)
    send(TerminalStreamOpcode.Input, encodeTerminalStreamText('echo blocked\r'))
    send(TerminalStreamOpcode.Resize, SIZE)
    send(TerminalStreamOpcode.ClaimViewport, SIZE)
    await settle()
    expect(live.written).toEqual([])
    expect(live.resized).toEqual([])
  })

  it('lets Full resize and type on an existing owner stream, dropping queued changes on downgrade', async () => {
    const live = await liveRuntime()
    const send = open(live, live.scope, OWNERS)
    const type = (text: string) => send(TerminalStreamOpcode.Input, encodeTerminalStreamText(text))
    type('before')
    send(TerminalStreamOpcode.ClaimViewport, SIZE)
    live.service.setGuestAccess('full')
    type('shared')
    send(TerminalStreamOpcode.Resize, SIZE)
    send(TerminalStreamOpcode.ClaimViewport, SIZE)
    await settle()
    type('queued')
    send(TerminalStreamOpcode.Resize, SIZE)
    send(TerminalStreamOpcode.ClaimViewport, SIZE)
    live.service.setGuestAccess('work')
    type('personal')
    await settle()
    expect(live.written).toEqual([`${OWNERS}:shared`])
    expect(live.resized).toEqual([`pty-${OWNERS}:40x10:resize`, `pty-${OWNERS}:40x10:claim`])
  })

  it('reach the guest’s own terminal only while the owner allows work', async () => {
    const live = await liveRuntime()
    const send = open(live, live.scope, GUESTS)
    const type = async (text: string) => {
      send(TerminalStreamOpcode.Input, encodeTerminalStreamText(text))
      await settle()
    }
    await type('before')
    live.service.setGuestAccess('work')
    await type('allowed')
    live.service.setGuestAccess('view')
    await type('withdrawn')
    expect(live.written).toEqual([`${GUESTS}:allowed`])
  })

  it('stop when permission is withdrawn between arrival and delivery', async () => {
    const live = await liveRuntime()
    live.service.setGuestAccess('work')
    const send = open(live, live.scope, GUESTS)
    send(TerminalStreamOpcode.Input, encodeTerminalStreamText('queued'))
    live.service.setGuestAccess('view')
    await settle()
    expect(live.written).toEqual([])
  })

  it('leave the owner’s own typing alone', async () => {
    const live = await liveRuntime()
    const send = open(live, { kind: 'runtime-paired', grants: [] }, OWNERS)
    send(TerminalStreamOpcode.Input, encodeTerminalStreamText('ls\r'))
    await settle()
    expect(live.written).toEqual([`${OWNERS}:ls\r`])
  })
})

describe('a live guest’s terminal calls', () => {
  it('need both the owner’s permission and a terminal the guest opened', async () => {
    const { runtime, service, scope } = await liveRuntime()
    const refused = (method: string, params: unknown) =>
      refuseLiveGuestCall(runtime, scope, method, params) !== null
    expect(refused('terminal.send', { terminal: GUESTS })).toBe(true)
    service.setGuestAccess('work')
    expect(refused('terminal.send', { terminal: GUESTS })).toBe(false)
    expect(refused('terminal.send', { terminal: OWNERS })).toBe(true)
    // Naming none would fall to whichever terminal the owner has open.
    expect(refused('terminal.close', {})).toBe(true)
    expect(refused('terminal.create', { navigation: 'all' })).toBe(true)
    expect(refused('terminal.create', { navigation: 'caller' })).toBe(false)
  })

  it('allows Full to control owner terminals until that approval is withdrawn', async () => {
    const { runtime, service, scope: seat } = await liveRuntime()
    service.setGuestAccess('full')
    const scope = { ...seat, fullControl: service.fullControlFor(seat.seatId) }
    const denied = (method: string, terminal?: string) =>
      refuseLiveGuestCall(runtime, scope, method, { terminal }) !== null
    expect(denied('terminal.send', OWNERS)).toBe(false)
    expect(denied('terminal.close', OWNERS)).toBe(false)
    expect(denied('terminal.close')).toBe(false)
    expect(denied('terminal.resizeForClient', OWNERS)).toBe(false)
    expect(denied('terminal.updateViewport', OWNERS)).toBe(false)
    expect(denied('terminal.updateViewport', GUESTS)).toBe(false)
    expect(denied('live.stop', OWNERS)).toBe(true)
    expect(denied('live.setGuestAccess', OWNERS)).toBe(true)
    service.setGuestAccess('work')
    expect(denied('terminal.close', OWNERS)).toBe(true)
    expect(denied('terminal.updateViewport', OWNERS)).toBe(true)
    expect(denied('terminal.send', GUESTS)).toBe(false)
    service.setGuestAccess('full')
    expect(scope.fullControl?.signal.aborted).toBe(true)
    expect(denied('terminal.close')).toBe(true)
  })

  it('lose the terminal with the seat', async () => {
    const { runtime, service, scope } = await liveRuntime()
    service.setGuestAccess('work')
    service.removeGuest()
    expect(() => service.setGuestAccess('full', scope.seatId)).toThrow('live_guest_changed')
    service.setGuestAccess('full')
    expect(
      refuseLiveGuestCall(runtime, scope, 'terminal.send', { terminal: GUESTS })
    ).not.toBeNull()
  })

  it('shares desktop geometry only for a terminal the guest can control', async () => {
    const { runtime, scope, service } = await liveRuntime()
    const request = {
      terminal: OWNERS,
      client: { id: 'x', type: 'mobile' },
      viewport: { cols: 20, rows: 5 }
    }
    expect(liveGuestTerminalView(runtime, scope, request)).toEqual({
      terminal: OWNERS,
      client: { id: 'x', type: 'desktop' },
      viewport: undefined
    })
    expect(liveGuestTerminalView(runtime, undefined, request)).toBe(request)
    service.setGuestAccess('full')
    expect(liveGuestTerminalView(runtime, scope, request)).toEqual({
      ...request,
      client: { id: 'x', type: 'desktop' }
    })
  })

  it('require control of every live terminal in the tab, including splits', async () => {
    const { runtime, service, scope } = await liveRuntime()
    service.setGuestAccess('work')
    const pane = (tab: string, leafId: string, terminal: string | null) => ({
      type: 'terminal',
      id: `${tab}:${leafId}`,
      parentTabId: tab,
      leafId,
      terminal
    })
    const tabs = [
      pane('theirs', '1', GUESTS),
      pane('owners', '1', OWNERS),
      pane('split', '1', GUESTS),
      pane('split', '2', OWNERS),
      pane('stopped', '1', null),
      { type: 'file', id: 'file' }
    ]
    const closes = (
      tabId: string,
      caller: RpcCallerScope = { ...scope, fullControl: service.fullControlFor(scope.seatId) }
    ) =>
      assertMayCloseTab(
        { runtime, callerScope: caller },
        { tabId },
        async () =>
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check reads only these fields.
          ({ tabs }) as never
      ).then(
        () => true,
        () => false
      )
    expect(await closes('theirs')).toBe(true)
    expect(await closes('theirs:1')).toBe(true)
    for (const tabId of ['owners', 'split', 'split:1', 'stopped', 'file', 'unknown']) {
      expect(await closes(tabId), tabId).toBe(false)
    }
    expect(await closes('owners', { kind: 'runtime-paired', grants: [] })).toBe(true)
    service.setGuestAccess('full')
    expect(await closes('owners')).toBe(true)
    expect(await closes('split')).toBe(true)
    expect(await closes('file')).toBe(true)
    expect(await closes('stopped')).toBe(true)
    service.setGuestAccess('view')
    expect(await closes('theirs')).toBe(false)
  })
})
