import { createPortal } from 'react-dom'
import { FilePenLine, MessageSquare, MousePointer2, Terminal } from 'lucide-react'
import {
  liveAccessAllowsWork,
  type LivePeer,
  type LivePresence,
  type LiveRole
} from '#shared/live/live-session-contract'
import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { sameLiveSurface, type LiveView } from './live-presence-surfaces'
import { pauseLiveSharing, useLivePresence } from './live-presence'
import { connectedLivePeer } from './live-session-store'
import type { LiveHost } from './use-live-hosts'

async function openPeerTab(host: string, presence: LivePresence): Promise<void> {
  const { jumpToPeer } = await import('./live-jump')
  jumpToPeer(host, presence)
}

export const peerColor = (role: LiveRole): string =>
  role === 'owner' ? 'var(--chart-2)' : 'var(--status-success)'

function activityTitle({ surface, caret }: LivePresence, t: Translate): string {
  switch (surface.kind) {
    case 'terminal':
      return surface.title || t('live.activity.terminal', 'Terminal')
    case 'file': {
      const path = caret ? `${surface.path}:${caret.line}` : surface.path
      return surface.editing ? t('live.activity.editing', 'Editing {{path}}', { path }) : path
    }
    case 'chat':
      return t('live.activity.prompt', 'Chat prompt')
  }
}

export function peerName(peer: LivePeer, t: Translate): string {
  return (
    peer.name ||
    (peer.role === 'owner' ? t('live.role.owner', 'Owner') : t('live.role.guest', 'Guest'))
  )
}

function PeerCursor({
  view,
  presence,
  peer
}: {
  view: LiveView
  presence: LivePresence
  peer: LivePeer
}): React.ReactPortal | null {
  const t = useTranslate()
  const { anchor } = view
  if (!anchor || !anchor.element.isConnected || !sameLiveSurface(view.presence, presence)) {
    return null
  }
  const caret = presence.caret && anchor.locate(presence.caret)
  const pointer = presence.pointer && anchor.locate(presence.pointer)
  const point = pointer || caret
  // A new line may not exist in our copy until the peer saves it.
  const draft = presence.surface.kind === 'file' && presence.surface.editing && presence.preview
  if (!point && !draft) {
    return null
  }
  const color = peerColor(peer.role)
  const name = peerName(peer, t)
  return createPortal(
    <div
      aria-hidden
      data-live-cursor={peer.role}
      className="pointer-events-none absolute inset-0 z-30 overflow-hidden select-none"
    >
      {caret && (
        <span
          className="absolute w-0.5 ring-1 ring-background/70"
          style={{ ...caret, backgroundColor: color }}
        />
      )}
      {pointer && (
        <MousePointer2
          className="absolute size-4 text-background drop-shadow-sm"
          fill={color}
          style={{ top: pointer.top, left: pointer.left }}
        />
      )}
      {draft && (
        <div
          data-live-edit-preview=""
          className="absolute bottom-3 left-3 flex max-w-[90%] items-center gap-2 rounded-md border border-border bg-popover px-2 py-1 font-sans text-2xs text-popover-foreground shadow-xs"
        >
          <span className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: color }} />
          <span className="max-w-24 truncate font-medium">{name}</span>
          {presence.caret && (
            <span className="shrink-0 font-mono text-muted-foreground">
              {presence.caret.line}:{presence.caret.column}
            </span>
          )}
          <code className="truncate font-mono whitespace-pre">{draft}</code>
        </div>
      )}
      {point && (
        <span
          className="absolute max-w-32 truncate rounded-sm border-l-4 bg-popover px-1.5 font-sans text-2xs leading-4 font-medium text-popover-foreground shadow-xs"
          style={{
            borderColor: color,
            left: Math.max(
              0,
              Math.min(point.left + (pointer ? 10 : 0), anchor.element.clientWidth - 132)
            ),
            top: point.top < 20 ? point.top + point.height : point.top - 18
          }}
        >
          {name}
        </span>
      )}
    </div>,
    anchor.element
  )
}

export function LiveActivityIndicator({ host }: { host: LiveHost }): React.JSX.Element | null {
  const t = useTranslate()
  const view = useLivePresence((s) => s[host.key])
  const remote = view?.remote
  const peer = connectedLivePeer(host.session)
  if (!peer) {
    return null
  }
  const presence = remote?.peerId === peer.peerId ? remote.presence : null
  return (
    <>
      {presence && view?.local && <PeerCursor view={view.local} presence={presence} peer={peer} />}
      <span
        data-live-online={peer.role}
        data-live-activity={presence ? peer.role : undefined}
        className="flex max-w-60 min-w-0 items-center gap-1 text-2xs"
      >
        <span
          className="size-1.5 shrink-0 rounded-full"
          style={{ backgroundColor: peerColor(peer.role) }}
        />
        <span className="max-w-16 truncate font-medium text-foreground">{peerName(peer, t)}</span>
        <span className="truncate">
          {presence ? activityTitle(presence, t) : t('live.activity.online', 'Online')}
        </span>
      </span>
    </>
  )
}

export function LiveActivityPanel({ host }: { host: LiveHost }): React.JSX.Element {
  const t = useTranslate()
  const view = useLivePresence((s) => s[host.key])
  const remote = view?.remote
  const peer = connectedLivePeer(host.session)
  const presence = remote && remote.peerId === peer?.peerId ? remote.presence : null
  const Icon =
    presence?.surface.kind === 'file'
      ? FilePenLine
      : presence?.surface.kind === 'chat'
        ? MessageSquare
        : Terminal
  return (
    <div className="space-y-1.5">
      {peer && presence && (
        <div
          className="space-y-1 rounded-md border bg-muted/30 p-2"
          data-live-peer-detail={peer.role}
        >
          <div className="flex items-center gap-1.5">
            <Icon className="size-3.5 shrink-0" style={{ color: peerColor(peer.role) }} />
            <span
              className="min-w-0 flex-1 truncate font-medium"
              title={activityTitle(presence, t)}
            >
              {activityTitle(presence, t)}
            </span>
            <Button
              size="xs"
              variant="secondary"
              onClick={() => void openPeerTab(host.key, presence)}
            >
              {t('live.activity.go', 'Go to tab')}
            </Button>
          </div>
          {presence.preview && (
            <pre
              dir="auto"
              className="max-h-28 overflow-y-auto font-mono text-2xs whitespace-pre-wrap break-all select-text scrollbar-sleek"
            >
              {presence.surface.kind === 'chat' && presence.caret ? (
                <>
                  {presence.preview.slice(0, presence.caret.column - 1)}
                  <span className="border-l-2" style={{ borderColor: peerColor(peer.role) }} />
                  {presence.preview.slice(presence.caret.column - 1)}
                </>
              ) : (
                presence.preview
              )}
            </pre>
          )}
        </div>
      )}
      <div className="flex items-center justify-between gap-2">
        <p className="text-2xs text-muted-foreground">
          {view?.paused
            ? t('live.activity.paused', 'Cursor and draft sharing paused. Terminals remain shared.')
            : liveAccessAllowsWork(host.me?.access)
              ? t('live.activity.sharing', 'Sharing your cursor, current edit and chat draft.')
              : t('live.activity.watching', 'Sharing your cursor and current tab.')}
        </p>
        <Button size="xs" variant="ghost" onClick={() => pauseLiveSharing(host.key, !view?.paused)}>
          {view?.paused ? t('live.activity.resume', 'Resume') : t('live.activity.pause', 'Pause')}
        </Button>
      </div>
    </div>
  )
}
