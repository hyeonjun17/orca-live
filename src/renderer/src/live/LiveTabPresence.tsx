import { createContext, useContext, useMemo, type ReactNode } from 'react'
import { relativePathInsideRoot } from '#shared/file-access/cross-platform-path'
import type { LivePresence, LiveRole } from '#shared/live/live-session-contract'
import { useTranslate } from '@/i18n/use-translate'
import { runtimeTargetForWorkspaceOwner } from '@/lib/workspace/ownership/resolve-owner'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { useShallow } from '@/store/shallow'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { peerColor, peerName } from './LivePresence'
import { useLivePresence } from './live-presence'
import { sharedTabId } from './live-presence-surfaces'
import { connectedLivePeer, LOCAL_LIVE_HOST, useLiveSessionStore } from './live-session-store'

export type LiveTabViewer = { role: LiveRole; color: string; label: string }

const LiveTabHost = createContext<string | undefined>(undefined)

export function useLiveTabHost(): string | undefined {
  return useContext(LiveTabHost)
}

const LiveTabContext = createContext<{
  host: string
  worktreeId: string
  kind: LivePresence['surface']['kind']
  id: string
  viewer: LiveTabViewer
} | null>(null)

export function LiveTabPresenceProvider({
  worktreeId,
  children
}: {
  worktreeId: string
  children: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const states = useLiveSessionStore((s) => s.states)
  const host = useAppStoreFieldsWhen(
    Object.values(states).some(connectedLivePeer),
    workspaceOwnerKeys,
    (state) => {
      const target = runtimeTargetForWorkspaceOwner(state, {
        workspaceId: worktreeId,
        hostId:
          state.activeWorktreeId === worktreeId
            ? (state.activeWorkspaceExecutionHostId ?? undefined)
            : undefined
      })
      return target?.kind === 'local' ? LOCAL_LIVE_HOST : target?.environmentId
    },
    undefined
  )
  const peer = host ? connectedLivePeer(states[host]) : undefined
  // Subscribe once per strip. Pointer motion, terminal output and edits don't move the highlight.
  const location = useLivePresence(
    useShallow((state) => {
      const remote = host && peer ? state[host]?.remote : null
      if (!remote || remote.peerId !== peer?.peerId || remote.presence.worktreeId !== worktreeId) {
        return null
      }
      const { surface } = remote.presence
      return { kind: surface.kind, id: surface.kind === 'file' ? surface.path : surface.tabId }
    })
  )
  const value = useMemo(() => {
    if (!peer || !host || !location) {
      return null
    }
    const label = t('live.activity.viewingTab', '{{name}} is viewing this tab', {
      name: peerName(peer, t)
    })
    return {
      host,
      worktreeId,
      ...location,
      viewer: { role: peer.role, color: peerColor(peer.role), label }
    }
  }, [host, worktreeId, location, peer, t])
  return (
    <LiveTabHost value={host}>
      <LiveTabContext value={value}>{children}</LiveTabContext>
    </LiveTabHost>
  )
}

export function useLiveTerminalViewer(
  tabId?: string,
  chatSessionId?: string
): LiveTabViewer | undefined {
  const live = useContext(LiveTabContext)
  if (!live || live.kind === 'file') {
    return undefined
  }
  // Terminal-backed chats share the terminal ID. Standalone chats use the session ID.
  const matches = chatSessionId
    ? live.kind === 'chat' && chatSessionId === live.id
    : tabId && sharedTabId(tabId) === live.id
  return matches ? live.viewer : undefined
}

export function useLiveFileViewer(file: OpenFile, root?: string): LiveTabViewer | undefined {
  const live = useContext(LiveTabContext)
  if (
    live?.kind !== 'file' ||
    !root ||
    file.worktreeId !== live.worktreeId ||
    file.isUntitled ||
    file.externalSshTargetId ||
    file.terminalArtifactGrantId
  ) {
    return undefined
  }
  const route = file.operationProvenance?.generation.route
  const environment = route ? route.runtimeEnvironmentId : file.runtimeEnvironmentId
  if (environment !== undefined && (environment ?? LOCAL_LIVE_HOST) !== live.host) {
    return undefined
  }
  return relativePathInsideRoot(root, file.filePath) === live.id ? live.viewer : undefined
}

export function LiveTabHighlight({ viewer }: { viewer: LiveTabViewer }): React.JSX.Element {
  return (
    <span
      data-live-tab={viewer.role}
      className="pointer-events-none absolute -inset-px rounded-md border"
      style={{
        borderColor: `color-mix(in srgb, ${viewer.color} 65%, transparent)`,
        backgroundColor: `color-mix(in srgb, ${viewer.color} 10%, transparent)`
      }}
    >
      <span className="sr-only">{viewer.label}</span>
    </span>
  )
}
