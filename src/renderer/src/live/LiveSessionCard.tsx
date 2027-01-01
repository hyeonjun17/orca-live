import React from 'react'
import { BellRing } from 'lucide-react'
import { toast } from 'sonner'
import type {
  LiveAccessRequest,
  LiveGuestAccess,
  LivePeer
} from '#shared/live/live-session-contract'
import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  copyGuestInvite,
  leaveLiveSession,
  removeLiveGuest,
  requestLiveAccess,
  setLiveGuestAccess,
  stopLiveSession
} from './live-session-actions'
import type { LiveHost } from './use-live-hosts'
import { useLiveAction } from './use-live-action'
import { LiveActivityPanel, peerColor, peerName } from './LivePresence'
import { LiveMentionList } from './LiveTabMentions'
import { sendLiveMention } from './live-mentions'

const roleLabel = (peer: LivePeer, t: Translate): string =>
  peer.role === 'owner' ? t('live.role.owner', 'Owner') : t('live.role.guest', 'Guest')

function guestAccessLabel(access: LiveGuestAccess, t: Translate): string {
  switch (access) {
    case 'view':
      return t('live.access.view', 'View only')
    case 'work':
      return t('live.access.work', 'Work')
    case 'full':
      return t('live.access.full', 'Full control')
  }
}

function pendingRequest(peer: LivePeer): LiveAccessRequest | null {
  return peer.requestedAccess ?? (peer.asksToWork ? 'work' : null)
}

function accessLabel(peer: LivePeer, t: Translate): string {
  if (peer.role === 'owner') {
    return t('live.access.owner', 'Session owner')
  }
  return peer.connected
    ? guestAccessLabel(peer.access, t)
    : t('live.access.offline', 'Not connected')
}

function PeerRow({ peer, host }: { peer: LivePeer; host: LiveHost }): React.JSX.Element {
  const t = useTranslate()
  const session = host.session
  const me = session?.you === peer.peerId
  return (
    <li className="flex items-center gap-2">
      <span
        aria-hidden
        className="size-1.5 shrink-0 rounded-full bg-muted-foreground/40"
        style={{ backgroundColor: peer.connected ? peerColor(peer.role) : undefined }}
      />
      <span className="min-w-0 truncate font-medium">
        {peer.name || roleLabel(peer, t)}
        {me ? ` ${t('live.panel.you', '(you)')}` : ''}
      </span>
      <span className="ml-auto shrink-0 text-2xs text-muted-foreground">
        {accessLabel(peer, t)}
      </span>
      {session?.you && !me && peer.connected && peer.canReceiveMentions ? (
        <Button
          size="xs"
          variant="secondary"
          aria-label={t('live.mention.invite', 'Invite {{name}} to this tab', {
            name: peerName(peer, t)
          })}
          onClick={() => void sendLiveMention(host.key, session.sessionId, peer.peerId)}
        >
          <BellRing />
          {t('live.mention.call', 'Invite to tab')}
        </Button>
      ) : null}
    </li>
  )
}

function legacyFullNotice(t: Translate): string {
  return t(
    'live.guest.legacyFull',
    'This Live server only adds access to host terminals. Update the server to use worktrees, browsers and other tools.'
  )
}

function GuestAccess({ host, guest }: { host: LiveHost; guest: LivePeer }): React.JSX.Element {
  const t = useTranslate()
  const { busy, error, run } = useLiveAction()
  const name = guest.name || t('live.role.guest', 'Guest')
  const requested = pendingRequest(guest)
  const levels: LiveGuestAccess[] = host.session?.supportsFullAccess
    ? ['view', 'work', 'full']
    : ['view', 'work']
  const decide = (access: LiveGuestAccess | null) =>
    run(() => setLiveGuestAccess(host.key, guest.peerId, access))
  return (
    <div className="space-y-2 rounded-md border border-border p-2">
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 break-words font-medium">
          {requested === 'full'
            ? t('live.guest.asksFull', '{{name}} requests full control.', { name })
            : requested === 'work'
              ? t('live.guest.asks', '{{name}} asks to work here.', { name })
              : t('live.guest.permissions', 'Guest access')}
        </span>
        {requested ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={busy}
            onClick={() => decide(host.session?.supportsFullAccess ? null : 'view')}
          >
            {t('live.guest.decline', 'Decline')}
          </Button>
        ) : null}
        <Button
          size="xs"
          variant="ghost"
          disabled={busy}
          onClick={() => run(() => removeLiveGuest(host.key))}
        >
          {t('live.guest.remove', 'Remove')}
        </Button>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {levels.map((level) => (
          <Button
            key={level}
            size="xs"
            variant={level === guest.access ? 'default' : 'secondary'}
            aria-pressed={level === guest.access}
            disabled={busy || level === guest.access}
            onClick={() => decide(level)}
          >
            {guestAccessLabel(level, t)}
          </Button>
        ))}
      </div>
      <p className="text-2xs text-muted-foreground">
        {t(
          'live.guest.warning',
          'Work lets guests save files and run commands in their own terminals using your account.'
        )}{' '}
        {host.session?.supportsFullRuntimeAccess
          ? t(
              'live.guest.fullWarning',
              'Full control lets guests use this server as you do, including files outside projects, browsers, accounts and settings. If you have desktop control, guests can also control other apps.'
            )
          : host.session?.supportsFullAccess
            ? legacyFullNotice(t)
            : t('live.guest.upgrade', 'Update the Live server to enable full control.')}
      </p>
      {error ? <p className="text-2xs text-destructive">{error}</p> : null}
    </div>
  )
}

function OwnerActions({ host }: { host: LiveHost }): React.JSX.Element {
  const t = useTranslate()
  const { busy, error, run } = useLiveAction()
  return (
    <>
      {host.guest?.connected ? <GuestAccess host={host} guest={host.guest} /> : null}
      <div className="flex items-center gap-1.5">
        <Button
          size="xs"
          disabled={busy}
          onClick={() =>
            run(async () => {
              await copyGuestInvite(host.key)
              toast.success(
                t('live.panel.inviteCopied', 'Invite copied. Send it only to the person joining.')
              )
            })
          }
        >
          {t('live.panel.copyInvite', 'Copy Guest Invite')}
        </Button>
        <Button
          size="xs"
          variant="ghost"
          disabled={busy}
          onClick={() => run(() => stopLiveSession(host.key))}
        >
          {t('live.panel.stop', 'Stop Session')}
        </Button>
      </div>
      {error ? <p className="text-2xs text-destructive">{error}</p> : null}
    </>
  )
}

function GuestActions({ host, me }: { host: LiveHost; me: LivePeer }): React.JSX.Element {
  const t = useTranslate()
  const { busy, error, run } = useLiveAction()
  const requested = pendingRequest(me)
  return (
    <>
      <p className="text-2xs text-muted-foreground">
        {me.access === 'full'
          ? host.session?.supportsFullRuntimeAccess
            ? t(
                'live.guest.hasFull',
                'You can use the remote workspace, including all terminals, worktrees, browsers, settings and files outside projects.'
              )
            : legacyFullNotice(t)
          : me.access === 'work'
            ? t('live.guest.hasWork', 'You can save files and control only the terminals you open.')
            : t('live.guest.hasView', 'You can view files and watch shared terminals.')}
      </p>
      {requested ? (
        <p role="status">
          {requested === 'full'
            ? t('live.guest.waitingFull', 'Waiting for full control approval')
            : t('live.guest.waiting', 'Waiting for work approval')}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-1.5">
        {!requested && me.access === 'view' ? (
          <Button
            size="xs"
            disabled={busy}
            onClick={() => run(() => requestLiveAccess(host.key, 'work'))}
          >
            {t('live.guest.ask', 'Ask to Work')}
          </Button>
        ) : null}
        {!requested && me.access !== 'full' && host.session?.supportsFullAccess ? (
          <Button
            size="xs"
            variant="secondary"
            disabled={busy}
            onClick={() => run(() => requestLiveAccess(host.key, 'full'))}
          >
            {t('live.guest.askFull', 'Request Full Control')}
          </Button>
        ) : null}
        {host.joined ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={busy}
            onClick={() => run(() => leaveLiveSession(host.key))}
          >
            {t('live.panel.leave', 'Leave')}
          </Button>
        ) : null}
      </div>
      {error ? <p className="text-2xs text-destructive">{error}</p> : null}
    </>
  )
}

export function LiveSessionCard({ host }: { host: LiveHost }): React.JSX.Element | null {
  const { session, me } = host
  if (!session) {
    return null
  }
  return (
    <section aria-label={host.name} className="space-y-2 px-3 py-2.5">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="min-w-0 truncate font-medium">{host.name}</h3>
        <span className="shrink-0 font-mono text-2xs text-muted-foreground">
          {session.endpoint.replace(/^wss?:\/\//, '')}
        </span>
      </div>
      <ul className="space-y-1">
        {session.peers.map((peer) => (
          <PeerRow key={peer.peerId} peer={peer} host={host} />
        ))}
      </ul>
      <LiveMentionList host={host} />
      <LiveActivityPanel host={host} />
      {me?.role === 'owner' ? <OwnerActions host={host} /> : null}
      {me?.role === 'guest' ? <GuestActions host={host} me={me} /> : null}
    </section>
  )
}
