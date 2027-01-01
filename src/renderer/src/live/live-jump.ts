import { toast } from 'sonner'
import type { LiveTabLocation } from '#shared/live/live-session-contract'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import { runtimeTargetForWorkspaceOwner } from '@/lib/workspace/ownership/resolve-owner'
import { translate } from '@/i18n/i18n'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { openAnnotationLocation } from '@/components/editor/check-details/actions/check-annotation-open'
import { resolveAnnotationPathInsideWorktree } from '@/components/editor/check-details/actions/check-annotation-path'
import { LOCAL_LIVE_HOST, useLiveSessionStore } from './live-session-store'
import { sharedTabId } from './live-presence-surfaces'

/** A peer can suggest a location. Only an explicit click opens a verified local catalog entry. */
export function jumpToPeer(host: string, { worktreeId, surface, caret }: LiveTabLocation): void {
  const state = useAppStore.getState()
  const executionHostId = host === LOCAL_LIVE_HOST ? undefined : toRuntimeExecutionHostId(host)
  const workspace = state.getKnownWorktreeById(worktreeId, executionHostId)
  const hostId = executionHostId ?? workspace?.hostId
  const target = runtimeTargetForWorkspaceOwner(state, { workspaceId: worktreeId, hostId })
  const unavailable = (): void => {
    toast.error(
      translate('live.activity.unavailable', 'This tab is not available on this computer.')
    )
  }
  if (
    !workspace ||
    !target ||
    (target.kind === 'local' ? LOCAL_LIVE_HOST : target.environmentId) !== host
  ) {
    unavailable()
    return
  }
  if (surface.kind === 'file') {
    if (!resolveAnnotationPathInsideWorktree(workspace.path, surface.path)) {
      unavailable()
      return
    }
    openAnnotationLocation({
      worktreeId,
      path: surface.path,
      line: caret?.line,
      executionHostId: hostId
    })
  } else {
    const tab = state.unifiedTabsByWorktree[worktreeId]?.find(
      (candidate) =>
        (candidate.contentType === 'terminal'
          ? sharedTabId(candidate.entityId)
          : candidate.entityId) === surface.tabId &&
        (candidate.contentType === 'terminal' ||
          (surface.kind === 'chat' && candidate.contentType === 'agent-session')) &&
        (!candidate.executionHostId || candidate.executionHostId === hostId)
    )
    if (!tab) {
      unavailable()
      return
    }
    activateAndRevealWorktree(worktreeId, { providesInitialSurface: true, executionHostId: hostId })
    appStoreActions.activateTab(tab.id, { worktreeId, preservePreview: true })
  }
  useLiveSessionStore.setState({ panelOpen: false })
}
