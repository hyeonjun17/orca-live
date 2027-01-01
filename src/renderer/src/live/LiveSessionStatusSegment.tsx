import React from 'react'
import { Bell, Users } from 'lucide-react'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from '@/components/status-bar/composition/status-bar-context-menu-policy'
import { isXtermHelperTextarea } from '@/components/terminal-pane/input/focus/regular-terminal-focus-ownership'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useLiveSessionStore } from './live-session-store'
import { useLiveHosts } from './use-live-hosts'
import { LiveActivityIndicator } from './LivePresence'
import { useLiveMentions } from './live-mentions'

const LiveSessionPanel = lazyWithPreload(() =>
  import('./LiveSessionPanel').then((module) => ({ default: module.LiveSessionPanel }))
)
const preloadPanel = (): void => LiveSessionPanel.preload()

export function LiveSessionStatusSegment(): React.JSX.Element {
  const t = useTranslate()
  const open = useLiveSessionStore((store) => store.panelOpen)
  const pending = useLiveMentions((state) => state.pending.length)
  const hosts = useLiveHosts()
  const sessions = hosts.filter(({ session }) => session)
  const people = sessions.reduce(
    (count, { session }) => count + (session?.peers.filter((peer) => peer.connected).length ?? 0),
    0
  )
  const asking = sessions.some(
    ({ me, guest }) => me?.role === 'owner' && (guest?.requestedAccess || guest?.asksToWork)
  )
  const status =
    sessions.length === 0
      ? t('live.status.off', 'Live session')
      : asking
        ? t('live.status.asking', 'Live session, a guest requested access')
        : t('live.status.on', 'Live session, {{count}} people here', {
            count: people,
            defaultValue_one: 'Live session, {{count}} person here'
          })

  const label = pending
    ? `${status} · ${t('live.mention.pending', 'Tab invitations')} (${pending})`
    : status
  return (
    <Popover open={open} onOpenChange={(panelOpen) => useLiveSessionStore.setState({ panelOpen })}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button
              type="button"
              {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
              data-live-session-status=""
              onPointerEnter={preloadPanel}
              onFocus={preloadPanel}
              className="relative inline-flex cursor-pointer items-center gap-1.5 rounded px-1 py-0.5 text-muted-foreground transition-colors hover:bg-accent/70 hover:text-foreground"
              aria-label={label}
            >
              <Users className={sessions.length > 0 ? 'size-3 text-foreground' : 'size-3'} />
              {sessions.map((host) => (
                <LiveActivityIndicator host={host} key={host.key} />
              ))}
              {sessions.length > 0 ? (
                <span className="text-2xs font-medium tabular-nums">{people}</span>
              ) : null}
              {pending > 0 ? (
                <span
                  data-live-mention-count=""
                  className="inline-flex items-center gap-0.5 text-2xs font-medium text-status-warning tabular-nums"
                >
                  <Bell aria-hidden className="size-3" />
                  {pending}
                </span>
              ) : null}
              {asking ? (
                <span className="absolute top-0 right-0 size-1.5 rounded-full bg-status-warning" />
              ) : null}
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={6}>
          {label}
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        side="top"
        align="end"
        sideOffset={8}
        onCloseAutoFocus={(event) => {
          // A delayed focus return to the Live button can interrupt typing after Escape.
          if (isXtermHelperTextarea(document.activeElement)) {
            event.preventDefault()
          }
        }}
        {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
        tone="panel"
        wheelScroll
        className="w-88 max-w-[calc(100vw-2rem)]"
      >
        <div className="max-h-[min(85vh,var(--radix-popover-content-available-height))] overflow-y-auto scrollbar-sleek">
          <LiveSessionPanel.WithFallback fallback={null} hosts={hosts} />
        </div>
      </PopoverContent>
    </Popover>
  )
}
