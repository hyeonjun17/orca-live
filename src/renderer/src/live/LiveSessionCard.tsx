import React from 'react'
import { toast } from 'sonner'
import type { LivePeer } from '#shared/live/live-session-contract'
import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  askToWork,
  copyGuestInvite,
  leaveLiveSession,
  removeLiveGuest,
  setLiveGuestAccess,
  stopLiveSession
} from './live-session-actions'
import type { LiveHost } from './use-live-hosts'
import { useLiveAction } from './use-live-action'
import { LiveActivityPanel, peerColor } from './LivePresence'

const roleLabel = (peer: LivePeer, t: Translate): string =>
  peer.role === 'owner' ? t('live.role.owner', 'Owner') : t('live.role.guest', 'Guest')

function accessLabel(peer: LivePeer, t: Translate): string {
  if (peer.role === 'owner') {
    return t('live.access.owner', 'Full control')
  }
  if (!peer.connected) {
    return t('live.access.offline', 'Not connected')
  }
  return peer.access === 'work'
    ? t('live.access.work', 'Can open tabs and type in them')
    : t('live.access.view', 'Can only watch')
}

function PeerRow({ peer, me }: { peer: LivePeer; me: boolean }): React.JSX.Element {
  const t = useTranslate()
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
    </li>
  )
}

/** Lets the owner answer the guest. Asking and allowing sit together, so an answer is one click. */
function GuestAccess({ host, guest }: { host: LiveHost; guest: LivePeer }): React.JSX.Element {
  const t = useTranslate()
  const { busy, error, run } = useLiveAction()
  const name = guest.name || t('live.role.guest', 'Guest')
  return (
    <div className="space-y-1.5 rounded-md border border-border p-2">
      <p>
        {guest.asksToWork
          ? t('live.guest.asks', '{{name}} asks to work here.', { name })
          : guest.access === 'work'
            ? t('live.guest.works', '{{name}} can work here.', { name })
            : t('live.guest.watches', '{{name}} can only watch.', { name })}
      </p>
      {guest.access === 'work' ? null : (
        <p className="text-2xs text-muted-foreground">
          {t(
            'live.guest.warning',
            'They can save project files and open terminals. Commands run as your account on this host, with all its permissions.'
          )}
        </p>
      )}
      <div className="flex gap-1.5">
        {guest.access === 'work' ? (
          <Button
            size="xs"
            variant="secondary"
            disabled={busy}
            onClick={() => run(() => setLiveGuestAccess(host.key, 'view'))}
          >
            {t('live.guest.revoke', 'Only Let Them Watch')}
          </Button>
        ) : (
          <Button
            size="xs"
            variant="secondary"
            disabled={busy}
            onClick={() => run(() => setLiveGuestAccess(host.key, 'work'))}
          >
            {t('live.guest.allow', 'Allow Work')}
          </Button>
        )}
        <Button
          size="xs"
          variant="ghost"
          disabled={busy}
          onClick={() => run(() => removeLiveGuest(host.key))}
        >
          {t('live.guest.remove', 'Remove')}
        </Button>
      </div>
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
  return (
    <>
      <div className="flex items-center gap-1.5">
        {me.access === 'work' ? null : (
          <Button
            size="xs"
            disabled={busy || me.asksToWork}
            onClick={() => run(() => askToWork(host.key))}
          >
            {me.asksToWork
              ? t('live.guest.waiting', 'Waiting for the Owner')
              : t('live.guest.ask', 'Ask to Work')}
          </Button>
        )}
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
          <PeerRow key={peer.peerId} peer={peer} me={peer.peerId === session.you} />
        ))}
      </ul>
      <LiveActivityPanel host={host} />
      {me?.role === 'owner' ? <OwnerActions host={host} /> : null}
      {me?.role === 'guest' ? <GuestActions host={host} me={me} /> : null}
    </section>
  )
}
