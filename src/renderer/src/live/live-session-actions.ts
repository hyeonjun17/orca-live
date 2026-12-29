import type {
  LiveAccessRequest,
  LiveGuestAccess,
  LiveInvites
} from '#shared/live/live-session-contract'
import { translate } from '@/i18n/i18n'
import { refreshRuntimeSidebar } from '@/hooks/ipc-events/workspace-catalog/runtime-sidebar-refresh'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { appStoreActions } from '@/store/actions'
import { liveTargetOf, type LiveHostKey } from './live-session-store'

export const startLiveSession = (host: LiveHostKey): Promise<LiveInvites> =>
  callRuntimeRpc<LiveInvites>(liveTargetOf(host), 'live.start', {})

export const stopLiveSession = (host: LiveHostKey): Promise<unknown> =>
  callRuntimeRpc(liveTargetOf(host), 'live.stop', null)

export const setLiveGuestAccess = (
  host: LiveHostKey,
  guestId: string,
  access: LiveGuestAccess | null
): Promise<unknown> =>
  callRuntimeRpc(liveTargetOf(host), 'live.setGuestAccess', {
    guestId,
    access,
    includeDesktopControl: access === 'full'
  })

export const removeLiveGuest = (host: LiveHostKey): Promise<unknown> =>
  callRuntimeRpc(liveTargetOf(host), 'live.removeGuest', null)

export const requestLiveAccess = (host: LiveHostKey, access: LiveAccessRequest): Promise<unknown> =>
  callRuntimeRpc(liveTargetOf(host), 'live.requestWork', { access })

export async function copyGuestInvite(host: LiveHostKey): Promise<void> {
  const { guestInvite } = await callRuntimeRpc<LiveInvites>(
    liveTargetOf(host),
    'live.invites',
    null
  )
  await window.api.ui.writeClipboardText(guestInvite)
}

async function reloadServers(): Promise<void> {
  appStoreActions.setRuntimeEnvironments(await window.api.runtimeEnvironments.list())
}

/** Resolves to the joined host's name; rejects with words to show. */
export async function joinLiveSession(invite: string): Promise<string> {
  const result = await window.api.live?.join({ invite })
  if (!result) {
    throw new Error(translate('live.error.unavailable', 'Live sessions are not available here.'))
  }
  if (!result.ok) {
    throw new Error(joinFailureText(result))
  }
  await reloadServers()
  await appStoreActions.readRuntimeHostStatusSnapshots()
  await refreshRuntimeSidebar(result.environment.id, { refreshGroups: true })
  return result.environment.name
}

/** Forgets the joined host. Only for one that came from an invite. */
export async function leaveLiveSession(environmentId: string): Promise<void> {
  await window.api.runtimeEnvironments.remove({ selector: environmentId })
  await reloadServers()
}

function joinFailureText(failure: { kind: string; message: string; errorCode?: string }): string {
  if (failure.errorCode === 'alreadyPairedAddAgain') {
    return translate(
      'live.error.alreadyPaired',
      'You are already connected to this server, so you don’t need the invite. Its live session is listed here.'
    )
  }
  if (failure.errorCode === 'selfPairingCode') {
    return translate('live.error.ownInvite', 'This invite is for a session on this computer.')
  }
  switch (failure.kind) {
    case 'access-link-invalid':
      return translate(
        'live.error.inviteEnded',
        'This invite doesn’t work anymore. Ask the session owner for a new one.'
      )
    case 'host-unreachable':
      return translate(
        'live.error.unreachable',
        'Can’t reach the session. Check that Tailscale is on and that you are in the owner’s tailnet.'
      )
    default:
      return failure.message
  }
}

/** A refused or failed session call in words. */
export function liveErrorText(error: unknown): string {
  const message = readIpcErrorDetail(error) ?? ''
  if (message.includes('live_guest_changed')) {
    return translate('live.error.guestChanged', 'The guest changed. Review their access again.')
  }
  if (message.includes('live_tailscale_unavailable')) {
    return translate(
      'live.error.noTailscale',
      'Tailscale isn’t running on that computer. Turn it on there and try again.'
    )
  }
  if (message.includes('EADDRINUSE')) {
    return translate(
      'live.error.portInUse',
      'Another program on that computer is using port 6868. Close it and try again.'
    )
  }
  return message || translate('live.error.generic', 'That didn’t work. Try again.')
}
