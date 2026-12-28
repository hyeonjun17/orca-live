// How a guest shares the host's tabs: they look at any, start none, and close only their own.
import type {
  RuntimeMobileSessionTabsResult,
  RuntimeStatus
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RpcCallerScope } from '../runtime/rpc/callers/rpc-caller-scope'
import { mayDriveTerminal } from './live-guest-scope'

type Caller = { runtime: object; callerScope?: RpcCallerScope }

/** Without the layout capabilities a client keeps its own file tabs, so what a guest opens never lands in the owner's tab bar. */
export function statusForCaller<T extends Pick<RuntimeStatus, 'capabilities'>>(
  status: T,
  callerScope: RpcCallerScope | undefined
): T {
  return callerScope?.kind === 'live-guest'
    ? {
        ...status,
        capabilities: status.capabilities?.filter((name) => !name.startsWith('layout.'))
      }
    : status
}

/** Opening a tab starts its stopped terminal or agent; a guest only gets to see what already runs. */
export function guestActivation(
  callerScope: RpcCallerScope | undefined
): { viewOnly: true; intent: 'automatic' } | Record<string, never> {
  return callerScope?.kind === 'live-guest' ? { viewOnly: true, intent: 'automatic' } : {}
}

/** Every terminal of the tab must be one the guest opened: a split can hold the owner's too. */
export async function assertMayCloseTab(
  { runtime, callerScope }: Caller,
  params: { tabId: string; retiredChatSessionId?: string },
  list: () => Promise<Pick<RuntimeMobileSessionTabsResult, 'tabs'>>
): Promise<void> {
  if (callerScope?.kind !== 'live-guest') {
    return
  }
  const { tabs } = await list()
  const named = tabs.find(
    (tab) =>
      tab.id === params.tabId || (tab.type === 'terminal' && tab.parentTabId === params.tabId)
  )
  const panes =
    named?.type === 'terminal'
      ? tabs.filter((tab) => tab.type === 'terminal' && tab.parentTabId === named.parentTabId)
      : []
  const theirs =
    panes.length > 0 &&
    panes.every(
      (pane) =>
        pane.type === 'terminal' &&
        mayDriveTerminal(runtime, callerScope, pane.terminal ?? undefined)
    )
  if (!theirs || params.retiredChatSessionId !== undefined) {
    throw Object.assign(new Error('You can only close tabs you opened.'), { code: 'forbidden' })
  }
}
