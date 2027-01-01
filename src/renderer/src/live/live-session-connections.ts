import type { LiveSubscriptionFrame } from '#shared/live/live-session-contract'
import { subscribeRuntimeRpc } from '@/runtime/rpc/subscriptions/runtime-rpc-subscribe'
import { useAppStore } from '@/store/index'
import { setLiveTerminalHost } from '@/lib/pane-manager/terminal-fit/mobile-fit-overrides'
import { livePresenceChannel } from './live-presence'
import { openLiveMention, pruneLiveMentions, receiveLiveMention } from './live-mentions'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import {
  liveTargetOf,
  LOCAL_LIVE_HOST,
  readLiveName,
  setLiveHostState,
  useLiveSessionStore,
  type LiveHostKey
} from './live-session-store'

const RETRY_MS = 5000

type HostFollow = { stop: () => void; refollow: () => void }

/** Follows one host's session until stopped, again after each lost connection. */
function followHost(host: LiveHostKey): HostFollow {
  const presence = livePresenceChannel(host)
  const environmentId = host === LOCAL_LIVE_HOST ? null : host
  const joined = useAppStore
    .getState()
    .runtimeEnvironments.some((row) => row.id === host && row.source === 'live-session')
  if (joined) {
    setLiveTerminalHost(environmentId, true)
  }
  let stopped = false
  let unsubscribe: (() => void) | null = null
  let retry: ReturnType<typeof setTimeout> | undefined
  let attempt = 0
  let fullControl = false

  const drop = (): void => {
    attempt += 1
    presence.clear()
    unsubscribe?.()
    unsubscribe = null
    clearTimeout(retry)
  }
  const lost = (from: number): void => {
    // A failed stream can report both an error and a close; only the current attempt retries.
    if (stopped || from !== attempt) {
      return
    }
    drop()
    setLiveHostState(host, null)
    pruneLiveMentions(host)
    retry = setTimeout(connect, RETRY_MS)
  }
  const connect = (): void => {
    const current = attempt
    void subscribeRuntimeRpc(
      liveTargetOf(host),
      'live.subscribe',
      { name: readLiveName(), acceptsMentions: true },
      {
        onEvent: (result) => {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `live.subscribe` emits only this union.
          const frame = result as LiveSubscriptionFrame
          if (stopped || current !== attempt) {
            return
          }
          if (frame.type === 'state') {
            const { state } = frame
            if (joined && state.active) {
              const full = state.peers.some(
                (peer) => peer.peerId === state.you && peer.access === 'full'
              )
              if (full !== fullControl) {
                fullControl = full
                // The same Live connection gains or loses the server layout stream with Full.
                // Refresh now so opening the next tab needn't discover the new capabilities.
                void useAppStore
                  .getState()
                  .refreshRuntimeEnvironmentStatus(host, undefined, { force: true })
              }
            }
            setLiveTerminalHost(environmentId, joined || state.active)
            setLiveHostState(host, state)
            pruneLiveMentions(host)
            presence.state(state, frame.subscriptionId)
          } else if (frame.type === 'presence') {
            presence.receive(frame)
          } else if (frame.type === 'mention') {
            receiveLiveMention(host, frame)
          } else {
            lost(current)
          }
        },
        onError: () => lost(current),
        onClose: () => lost(current)
      }
    ).then(
      (subscription) => {
        if (stopped || current !== attempt) {
          subscription.unsubscribe()
        } else {
          unsubscribe = () => subscription.unsubscribe()
        }
      },
      () => lost(current)
    )
  }
  connect()
  return {
    stop: () => {
      stopped = true
      drop()
      setLiveTerminalHost(environmentId, false)
      setLiveHostState(host, null)
      pruneLiveMentions(host)
    },
    // Keeps the last state meanwhile: an emptied panel would move the button being clicked.
    refollow: () => {
      drop()
      connect()
    }
  }
}

function reachableHosts(): Set<LiveHostKey> {
  const { runtimeEnvironments, runtimeStatusByEnvironmentId } = useAppStore.getState()
  return new Set([
    LOCAL_LIVE_HOST,
    ...runtimeEnvironments
      .filter(({ id }) => runtimeStatusByEnvironmentId.get(id)?.status)
      .map(({ id }) => id)
  ])
}

let refollowAll: (() => void) | null = null

/** Tells every host the new name by following it again. */
export function refollowLiveHosts(): void {
  refollowAll?.()
}

export function startLiveSessionConnections(): () => void {
  const followed = new Map<LiveHostKey, HostFollow>()
  const update = (): void => {
    const hosts = reachableHosts()
    for (const [host, follow] of followed) {
      if (!hosts.has(host)) {
        follow.stop()
        followed.delete(host)
      }
    }
    for (const host of hosts) {
      if (!followed.has(host)) {
        followed.set(host, followHost(host))
      }
    }
  }
  refollowAll = () => followed.forEach(({ refollow }) => refollow())
  const unsubscribeStore = subscribeAppStoreKeys(
    ['runtimeEnvironments', 'runtimeStatusByEnvironmentId'],
    update
  )
  const openInvite = (invite: string): void =>
    useLiveSessionStore.setState({ pendingInvite: invite, panelOpen: true })
  const unsubscribeInvites = window.api.live?.onOpenInvite(openInvite)
  const unsubscribeMentions = window.api.live?.onOpenMention((id) => void openLiveMention(id))
  void window.api.live
    ?.consumePendingInvite()
    .then((invite) => invite && openInvite(invite))
    .catch(() => {})
  update()
  return () => {
    refollowAll = null
    unsubscribeStore()
    unsubscribeInvites?.()
    unsubscribeMentions?.()
    followed.forEach(({ stop }) => stop())
  }
}
