import { BellRing, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ContextMenuItem } from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { peerName } from './LivePresence'
import { useLiveTabHost } from './LiveTabPresence'
import {
  dismissLiveMention,
  mentionLocationLabel,
  openLiveMention,
  sendLiveMention,
  useLiveMentions
} from './live-mentions'
import { useLiveSessionStore } from './live-session-store'
import type { LiveHost } from './use-live-hosts'

export function LiveMentionMenuItems({
  unifiedTabId
}: {
  unifiedTabId: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const host = useLiveTabHost()
  const session = useLiveSessionStore((state) => (host ? state.states[host] : undefined))
  if (!host || !session?.active || !session.you) {
    return null
  }
  return (
    <>
      {session.peers.map((peer) =>
        peer.connected && peer.canReceiveMentions && peer.peerId !== session.you ? (
          <ContextMenuItem
            key={peer.peerId}
            onSelect={() =>
              void sendLiveMention(host, session.sessionId, peer.peerId, unifiedTabId)
            }
          >
            <BellRing className="size-3.5" />
            <span className="max-w-64 truncate">
              {t('live.mention.invite', 'Invite {{name}} to this tab', { name: peerName(peer, t) })}
            </span>
          </ContextMenuItem>
        ) : null
      )}
    </>
  )
}

export function LiveMentionList({ host }: { host: LiveHost }): React.JSX.Element {
  const t = useTranslate()
  const pending = useLiveMentions((state) => state.pending)
  return (
    <>
      {pending.map((item) => {
        if (item.host !== host.key || item.sessionId !== host.session?.sessionId) {
          return null
        }
        const peer = host.session.peers.find(({ peerId }) => peerId === item.peerId)
        if (!peer) {
          return null
        }
        const label = mentionLocationLabel(item.location, t)
        return (
          <div
            key={item.id}
            data-live-mention=""
            className="flex items-center gap-1.5 rounded-md border bg-muted/30 p-2"
          >
            <BellRing aria-hidden className="size-3.5 shrink-0 text-foreground" />
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">
                {t('live.mention.received', '{{name}} invited you to a tab', {
                  name: peerName(peer, t)
                })}
              </p>
              <p
                dir="auto"
                title={label}
                className="truncate font-mono text-2xs text-muted-foreground"
              >
                {label}
              </p>
            </div>
            <Button size="xs" onClick={() => void openLiveMention(item.id)}>
              {t('live.activity.go', 'Go to tab')}
            </Button>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={t('live.mention.dismiss', 'Dismiss invitation')}
              onClick={() => dismissLiveMention(item.id)}
            >
              <X />
            </Button>
          </div>
        )
      })}
    </>
  )
}
