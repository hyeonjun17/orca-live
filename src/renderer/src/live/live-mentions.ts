import { toast } from 'sonner'
import { create } from 'zustand'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { LIVE_MENTION_NOTIFICATION_PREFIX } from '#shared/notifications/notification-delivery-id'
import { notificationSourceForOwner } from '#shared/notifications/notification-source'
import type {
  LiveMentionFrame,
  LiveMentionResult,
  LivePeer,
  LiveTabLocation
} from '#shared/live/live-session-contract'
import {
  deliverAgentAttentionNotification,
  readAgentAttentionNotificationSound
} from '@/attention/agent-attention-notification-delivery'
import { isActiveWorkspaceUncovered } from '@/attention/agent-auto-ack-targets'
import { isWorkspaceNotificationMutedBySidebarFilters } from '@/attention/hidden-workspace-notification-mute'
import { isWorktreeNotificationDeliveryMuted } from '@/attention/worktree-notification-mute'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStore } from '@/store/index'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { peerName } from './LivePresence'
import { useLivePresence } from './live-presence'
import { liveTabLocation } from './live-presence-surfaces'
import { liveTargetOf, LOCAL_LIVE_HOST, useLiveSessionStore } from './live-session-store'

type PendingMention = LiveMentionFrame & { id: string; host: string }

const MAX_PENDING_PER_HOST = 5
export const useLiveMentions = create<{ pending: PendingMention[] }>(() => ({ pending: [] }))

function connectedPeer(host: string, sessionId: string, peerId: string): LivePeer | undefined {
  const session = useLiveSessionStore.getState().states[host]
  if (
    !session?.active ||
    session.sessionId !== sessionId ||
    !session.you ||
    session.you === peerId
  ) {
    return undefined
  }
  return session.peers.find((peer) => peer.peerId === peerId && peer.connected)
}

export async function sendLiveMention(
  host: string,
  sessionId: string,
  recipientId: string,
  unifiedTabId?: string
): Promise<void> {
  const peer = connectedPeer(host, sessionId, recipientId)
  const location = liveTabLocation(host, unifiedTabId)
  if (!location) {
    toast.error(translate('live.mention.noTab', 'Choose a shared file, terminal or chat tab.'))
    return
  }
  if (useLivePresence.getState()[host]?.paused) {
    delete location.caret
  }
  const unavailable = translate(
    'live.mention.failed',
    'Could not send the tab invitation. Check the Live connection.'
  )
  if (!peer?.canReceiveMentions) {
    toast.error(unavailable)
    return
  }
  try {
    const result = await callRuntimeRpc<LiveMentionResult>(
      liveTargetOf(host),
      'live.mention',
      { sessionId, recipientId, location },
      { timeoutMs: 5000 }
    )
    if (result === 'sent') {
      toast.success(
        translate('live.mention.sent', 'Invited {{name}} to this tab', {
          name: peerName(peer, translate)
        })
      )
    } else if (result === 'cooldown') {
      toast.info(
        translate('live.mention.cooldown', 'Wait a few seconds before sending another invitation.')
      )
    } else {
      toast.error(unavailable)
    }
  } catch {
    toast.error(unavailable)
  }
}

export function mentionLocationLabel({ surface, caret }: LiveTabLocation, t: Translate): string {
  if (surface.kind === 'file') {
    return caret ? `${surface.path}:${caret.line}` : surface.path
  }
  return surface.kind === 'chat'
    ? t('live.mention.chat', 'Chat')
    : surface.title || t('live.activity.terminal', 'Terminal')
}

function removePending(id: string): void {
  useLiveMentions.setState(({ pending }) => ({ pending: pending.filter((item) => item.id !== id) }))
  void window.api.notifications.dismiss([id]).catch(() => {})
}

export function dismissLiveMention(id: string): void {
  removePending(id)
  toast.dismiss(id)
}

export function pruneLiveMentions(host: string): void {
  for (const item of useLiveMentions.getState().pending) {
    if (item.host === host && !connectedPeer(host, item.sessionId, item.peerId)) {
      dismissLiveMention(item.id)
    }
  }
}

export async function openLiveMention(id: string): Promise<void> {
  const { jumpToPeer } = await import('./live-jump')
  const item = useLiveMentions.getState().pending.find((entry) => entry.id === id)
  if (item && connectedPeer(item.host, item.sessionId, item.peerId)) {
    dismissLiveMention(id)
    jumpToPeer(item.host, item.location)
  }
}

function sameTab(a: LiveTabLocation, b: LiveTabLocation): boolean {
  if (a.worktreeId !== b.worktreeId || a.surface.kind !== b.surface.kind) {
    return false
  }
  return a.surface.kind === 'file'
    ? b.surface.kind === 'file' && a.surface.path === b.surface.path
    : b.surface.kind !== 'file' && a.surface.tabId === b.surface.tabId
}

function notifyLiveMention({ host, id, location, sessionId, peerId }: PendingMention): void {
  const state = useAppStore.getState()
  const { worktreeId } = location
  if (
    isWorktreeNotificationDeliveryMuted(state, worktreeId) ||
    isWorkspaceNotificationMutedBySidebarFilters(state, readRuntimeStatuses(), worktreeId)
  ) {
    return
  }
  const runtimeEnvironmentId = host === LOCAL_LIVE_HOST ? null : host
  const executionHostId = runtimeEnvironmentId
    ? toRuntimeExecutionHostId(runtimeEnvironmentId)
    : LOCAL_EXECUTION_HOST_ID
  const current = isActiveWorkspaceUncovered(state, worktreeId) ? liveTabLocation(host) : null
  deliverAgentAttentionNotification(
    {
      source: 'live-mention',
      notificationId: id,
      attentionKey: JSON.stringify(['live-mention', host, sessionId, peerId]),
      worktreeId,
      workspaceExecutionHostId: executionHostId,
      notificationSourceId: notificationSourceForOwner(
        { executionHostId, runtimeEnvironmentId },
        state
      ),
      // A different tab in the same workspace still needs the recipient's attention.
      isActiveWorktree: current !== null && sameTab(current, location)
    },
    readAgentAttentionNotificationSound(state.settings ?? {})
  )
}

export function receiveLiveMention(host: string, frame: LiveMentionFrame): void {
  const peer = connectedPeer(host, frame.sessionId, frame.peerId)
  if (!peer) {
    return
  }
  const id = LIVE_MENTION_NOTIFICATION_PREFIX + createNonSecureContextUuid()
  let kept = 0
  for (const item of useLiveMentions.getState().pending) {
    if (item.host !== host) {
      continue
    }
    const replaced = item.peerId === frame.peerId && sameTab(item.location, frame.location)
    if (replaced || kept >= MAX_PENDING_PER_HOST - 1) {
      dismissLiveMention(item.id)
    } else {
      kept++
    }
  }
  const mention = { ...frame, host, id }
  useLiveMentions.setState(({ pending }) => ({ pending: [mention, ...pending] }))
  toast.message(
    translate('live.mention.received', '{{name}} invited you to a tab', {
      name: peerName(peer, translate)
    }),
    {
      id,
      duration: 12_000,
      onDismiss: () => removePending(id),
      description: mentionLocationLabel(frame.location, translate),
      action: {
        label: translate('live.activity.go', 'Go to tab'),
        onClick: () => void openLiveMention(id)
      }
    }
  )
  notifyLiveMention(mention)
}
