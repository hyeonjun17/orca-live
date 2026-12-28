import { create } from 'zustand'
import {
  liveAccessAllowsWork,
  type LivePosition,
  type LivePresence,
  type LivePresenceFrame,
  type LiveSessionState
} from '#shared/live/live-session-contract'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import {
  installWindowVisibilityInterval,
  isWindowVisible
} from '@/lib/window-activity/window-visibility-interval'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { onLiveSurfaceChange } from './live-surface-registry'
import { frontLiveView, type LiveView } from './live-presence-surfaces'
import { liveTargetOf } from './live-session-store'

type PresenceView = {
  local?: LiveView | null
  remote?: { peerId: string; presence: LivePresence } | null
  paused?: boolean
}

export const useLivePresence = create<Record<string, PresenceView>>(() => ({}))

function update(host: string, patch: PresenceView): void {
  useLivePresence.setState((state) => ({ [host]: { ...state[host], ...patch } }))
}

export function pauseLiveSharing(host: string, paused: boolean): void {
  update(host, { paused })
}

const FRAME_MS = 60
const HEARTBEAT_MS = 2000

type Session = Extract<LiveSessionState, { active: true }>

function startPublishing(
  host: string,
  session: Session,
  subscriptionId: string,
  guestId: string,
  nextSequence: () => number
): () => void {
  const me = session.peers.find((p) => p.peerId === session.you)
  let stopped = false
  let queued = false
  let inFlight = false
  let previous: string | null = null
  let lastSent = 0
  let lastRefresh = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let anchor: HTMLElement | undefined
  let unlisten: (() => void) | undefined
  let pointer: LivePosition | undefined
  let pointerAt = 0
  let local: LiveView | null = null

  const schedule = (): void => {
    if (!stopped && !timer) {
      timer = setTimeout(refresh, Math.max(0, lastRefresh + FRAME_MS - performance.now()))
    }
  }

  function refresh(): void {
    timer = undefined
    lastRefresh = performance.now()
    local = isWindowVisible() ? frontLiveView(host) : null
    if (local?.anchor?.element !== anchor) {
      unlisten?.()
      anchor = local?.anchor?.element
      pointer = undefined
      unlisten = local?.anchor?.listen(schedule)
    }
    if (lastRefresh - pointerAt > 3500) {
      pointer = undefined
    }
    update(host, { local })
    if (inFlight) {
      queued = true
      return
    }
    const presence =
      !local || useLivePresence.getState()[host]?.paused
        ? null
        : {
            ...local.presence,
            preview: liveAccessAllowsWork(me?.access) ? local.presence.preview : undefined,
            pointer
          }
    const fingerprint = JSON.stringify(presence)
    if (
      fingerprint === previous &&
      (!presence || lastRefresh - lastSent < HEARTBEAT_MS - FRAME_MS)
    ) {
      return
    }
    previous = fingerprint
    lastSent = lastRefresh
    inFlight = true
    void callRuntimeRpc<{ delivered: boolean }>(
      liveTargetOf(host),
      'live.presence',
      { sessionId: session.sessionId, subscriptionId, guestId, sequence: nextSequence(), presence },
      { timeoutMs: 2500, suppressFeatureInteraction: true, background: true }
    )
      .then(
        (reply) => {
          if (!reply.delivered) {
            previous = null
          }
        },
        () => {
          previous = null
        }
      )
      .finally(() => {
        inFlight = false
        if (queued) {
          queued = false
          schedule()
        }
      })
  }

  const move = (event: PointerEvent): void => {
    const surface = local?.anchor
    const root = surface?.element.closest('.xterm') ?? surface?.element
    const next =
      surface && event.target instanceof Node && root?.contains(event.target)
        ? surface.hit(event.clientX, event.clientY)
        : undefined
    pointerAt = performance.now()
    if (next?.line !== pointer?.line || next?.column !== pointer?.column) {
      pointer = next
      schedule()
    }
  }
  const onPrompt = (event: Event): void => {
    if (
      event.target instanceof Element &&
      event.target.closest('[data-native-chat-prompt-editor]')
    ) {
      schedule()
    }
  }
  const offStore = subscribeAppStoreKeys(
    [
      ...workspaceOwnerKeys,
      'activeView',
      'activeWorkspaceKey',
      'activeGroupIdByWorktree',
      'groupsByWorktree',
      'unifiedTabsByWorktree',
      'activeTabId',
      'activeFileId',
      'openFiles',
      'activeTabType'
    ],
    schedule
  )
  const offPause = useLivePresence.subscribe((state, before) => {
    if (state[host]?.paused !== before[host]?.paused) {
      schedule()
    }
  })
  const offMount = onLiveSurfaceChange(schedule)
  const stopHeartbeat = installWindowVisibilityInterval({ run: schedule, intervalMs: HEARTBEAT_MS })
  // Clear the other client's preview immediately when this window becomes hidden.
  document.addEventListener('visibilitychange', schedule)
  document.addEventListener('pointermove', move, true)
  document.addEventListener('focusin', schedule, true)
  document.addEventListener('focusout', schedule, true)
  document.addEventListener('input', onPrompt, true)
  document.addEventListener('selectionchange', schedule)
  schedule()
  return () => {
    stopped = true
    stopHeartbeat()
    document.removeEventListener('visibilitychange', schedule)
    clearTimeout(timer)
    unlisten?.()
    offMount()
    offStore()
    offPause()
    document.removeEventListener('pointermove', move, true)
    document.removeEventListener('focusin', schedule, true)
    document.removeEventListener('focusout', schedule, true)
    document.removeEventListener('input', onPrompt, true)
    document.removeEventListener('selectionchange', schedule)
  }
}

export function livePresenceChannel(host: string) {
  let current: Session | null = null
  let key = ''
  let stopPublishing: (() => void) | undefined
  let expiry: ReturnType<typeof setTimeout> | undefined
  let sequence = 0
  function clear(): void {
    stopPublishing?.()
    stopPublishing = undefined
    clearTimeout(expiry)
    current = null
    key = ''
    if (useLivePresence.getState()[host]) {
      update(host, { local: null, remote: null })
    }
  }
  function state(frame: LiveSessionState, subscriptionId: string): void {
    const guest = frame.active && frame.peers.find((p) => p.role === 'guest' && p.connected)
    if (!frame.active || !guest || !frame.peers.some((p) => p.role === 'owner' && p.connected)) {
      clear()
      return
    }
    const next = JSON.stringify([frame.sessionId, subscriptionId, guest.peerId, guest.access])
    if (next !== key) {
      clear()
      key = next
      stopPublishing = startPublishing(host, frame, subscriptionId, guest.peerId, () => ++sequence)
    }
    current = frame
  }
  function receive({ peerId, sessionId, presence }: LivePresenceFrame): void {
    if (
      !current ||
      current.sessionId !== sessionId ||
      peerId === current.you ||
      !current.peers.some((p) => p.peerId === peerId && p.connected)
    ) {
      return
    }
    clearTimeout(expiry)
    update(host, { remote: presence ? { peerId, presence } : null })
    if (presence) {
      expiry = setTimeout(() => update(host, { remote: null }), HEARTBEAT_MS * 3 + 500)
    }
  }
  return { state, receive, clear }
}
