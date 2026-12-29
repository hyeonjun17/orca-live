// The guest's caller scope and every decision read from it. Handlers ask here, never re-check a role.
import type { LiveFullControl } from '../../live/live-session-service'
import type { RpcCallerScope } from '../rpc/callers/rpc-caller-scope'
import {
  RUNTIME_PAIRED_STANDARD,
  type RpcMethodPermission
} from '../rpc/callers/rpc-method-permission'
import { pairedCreatorOfTerminal } from '../rpc/server/pairing/paired-terminal-creators'
import { liveGuestMethodClass } from './live-guest-methods'
import { liveSessionServiceOf } from '../../live/live-service-registry'

export type LiveGuestCallerScope = {
  kind: 'live-guest'
  seatId: string
  /** Supplied only by the server for the lifetime of the host's approval. */
  fullControl?: LiveFullControl
}

const VIEW_ONLY = 'The session owner has not let you work here yet.'
const NOT_YOURS = 'You can only type in terminals you opened.'

/** Short calls use the grant attached at admission. A later approval cannot revive it. */
export function hasFullLiveControl(scope: RpcCallerScope | undefined): boolean {
  return scope?.kind === 'live-guest' && scope.fullControl?.signal.aborted === false
}

export function isLimitedLiveGuest(scope: RpcCallerScope | undefined): boolean {
  return scope?.kind === 'live-guest' && !hasFullLiveControl(scope)
}

export function denyLiveGuestMethod(
  scope: LiveGuestCallerScope,
  methodName: string,
  permission: RpcMethodPermission | undefined
): string | null {
  if (liveGuestMethodClass(methodName) !== 'full') {
    return null
  }
  // The approving desktop can delegate only capabilities it actually holds.
  const delegated = permission === 'desktop-control' && scope.fullControl?.desktopControl
  // A Live seat cannot issue owner invites, manage its grant or become a persistent pairing.
  if (
    !permission ||
    (!RUNTIME_PAIRED_STANDARD.has(permission) && !delegated) ||
    methodName.startsWith('live.') ||
    methodName.startsWith('pairing.')
  ) {
    return `Method '${methodName}' is not available to a live session guest`
  }
  return !hasFullLiveControl(scope)
    ? `Method '${methodName}' requires Full control from the session host.`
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
  params: unknown,
  permission?: RpcMethodPermission
): string | null {
  const methodClass = liveGuestMethodClass(methodName)
  if (methodClass === 'full') {
    return denyLiveGuestMethod(scope, methodName, permission)
  }
  if (hasFullLiveControl(scope)) {
    return null
  }
  // View and Work can only navigate the caller's own screen.
  const navigation = field(params, 'navigation')
  if (navigation !== undefined && navigation !== 'caller') {
    return 'A guest cannot move another person’s screen.'
  }
  if (methodClass === 'view' || methodClass === 'path') {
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
