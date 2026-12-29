// The guest's caller scope and every decision read from it. Handlers ask here, never re-check a role.
import type { RpcCallerScope } from '../rpc/callers/rpc-caller-scope'
import { pairedCreatorOfTerminal } from '../rpc/server/pairing/paired-terminal-creators'
import { liveGuestMethodClass } from './live-guest-methods'
import { liveSessionServiceOf } from '../../live/live-service-registry'

export type LiveGuestCallerScope = { kind: 'live-guest'; seatId: string }

const VIEW_ONLY = 'The session owner has not let you work here yet.'
const NOT_YOURS = 'You can only type in terminals you opened.'

export function denyLiveGuestMethod(methodName: string): string | null {
  return liveGuestMethodClass(methodName) === 'refused'
    ? `Method '${methodName}' is not available to a live session guest`
    : null
}

/** The person who can type in a terminal can also set its shared PTY size. */
export function mayDriveTerminal(
  runtime: object,
  scope: RpcCallerScope | undefined,
  terminal: string | undefined
): boolean {
  if (scope?.kind !== 'live-guest') {
    return true
  }
  const access = liveSessionServiceOf(runtime)?.guestAccessFor(scope.seatId)
  if (!terminal?.trim() || !access || access === 'view') {
    return false
  }
  return access === 'full' || pairedCreatorOfTerminal(terminal) === scope.seatId
}

export function onLiveGuestAccessChange(
  runtime: object,
  listener: () => void
): (() => void) | undefined {
  return liveSessionServiceOf(runtime)?.onGuestAccessChange(listener)
}

const field = (params: unknown, key: string): unknown =>
  typeof params === 'object' && params !== null ? Reflect.get(params, key) : undefined

/** What the method name alone cannot decide: the owner's current answer and what the params name. */
export function refuseLiveGuestCall(
  runtime: object,
  scope: LiveGuestCallerScope,
  methodName: string,
  params: unknown
): string | null {
  // Any navigation but the caller's own moves other people's screens.
  const navigation = field(params, 'navigation')
  if (navigation !== undefined && navigation !== 'caller') {
    return 'A guest cannot move another person’s screen.'
  }
  const methodClass = liveGuestMethodClass(methodName)
  if (methodClass === 'refused') {
    return denyLiveGuestMethod(methodName)
  }
  if (methodClass === 'view') {
    return null
  }
  if (!liveSessionServiceOf(runtime)?.guestMayWork(scope.seatId)) {
    return VIEW_ONLY
  }
  if (methodClass === 'open' || methodClass === 'tab') {
    return null
  }
  const terminal = field(params, 'terminal')
  return typeof terminal === 'string' && mayDriveTerminal(runtime, scope, terminal)
    ? null
    : NOT_YOURS
}

/** Viewers follow the shared grid. A Live guest is always a desktop. */
export function liveGuestTerminalView<
  T extends {
    terminal: string
    client?: { id: string; type?: string }
    viewport?: { cols: number; rows: number }
  }
>(runtime: object, scope: RpcCallerScope | undefined, request: T): T {
  if (scope?.kind !== 'live-guest') {
    return request
  }
  return {
    ...request,
    ...(request.client ? { client: { ...request.client, type: 'desktop' } } : {}),
    ...(mayDriveTerminal(runtime, scope, request.terminal) ? {} : { viewport: undefined })
  }
}
