import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { RpcCallerScope } from '../../callers/rpc-caller-scope'
import type { TerminalFitEvent } from '../../../terminal/layout/terminal-size-events'
import { mayDriveTerminal, onLiveGuestAccessChange } from '../../../live/live-guest-scope'
import type { TerminalViewportClient } from './terminal-stream-types'

/** Send each desktop the PTY grid and whether it may take over that grid. */
export function subscribeDesktopFit(
  { runtime, callerScope }: { runtime: OrcaRuntimeService; callerScope?: RpcCallerScope },
  ptyId: string,
  subscriptionKey: string,
  terminal: string,
  emit: (fit: TerminalFitEvent & { canClaimLiveViewport?: boolean }) => void,
  initialSize?: { cols: number; rows: number } | null
): () => void {
  const { views } = runtime.parts
  const guest = callerScope?.kind === 'live-guest'
  const allowed = () => mayDriveTerminal(runtime, callerScope, terminal)
  let canClaim = allowed()
  const sendFit = (event?: TerminalFitEvent): void => {
    const fit = event ?? views.getTerminalFitOverride(ptyId)
    const hold =
      fit?.mode === 'mobile-fit' ? null : views.getRemoteDesktopFitHold(ptyId, subscriptionKey)
    const size = fit ?? hold ?? initialSize
    emit({
      mode:
        fit?.mode === 'mobile-fit'
          ? 'mobile-fit'
          : canClaim
            ? (hold?.mode ?? 'desktop-fit')
            : 'remote-desktop-fit',
      cols: size?.cols ?? 0,
      rows: size?.rows ?? 0,
      // Fit and presence travel independently. The terminal must know how to
      // render this grid even if the Live panel has not connected yet.
      ...((guest || views.remoteDesktopFloor?.liveSessionActive) && {
        canClaimLiveViewport: canClaim
      })
    })
  }
  const unsubscribe = views.subscribeToFitOverrideChanges(ptyId, sendFit)
  const release = () => {
    // A demoted viewer must not regain the grid when another desktop disconnects.
    void views.unregisterRemoteDesktopViewer(ptyId, subscriptionKey).catch(() => {})
  }
  const stopWatching = guest
    ? onLiveGuestAccessChange(runtime, () => {
        const next = allowed()
        if (canClaim === next) {
          return
        }
        canClaim = next
        if (!canClaim) {
          release()
        }
        sendFit()
      })
    : views.remoteDesktopFloor?.onLiveSessionChange(sendFit)
  if (!canClaim) {
    // Access can change during the snapshot, before this subscription starts listening.
    release()
  }
  if (initialSize !== undefined || guest) {
    sendFit()
  }
  return () => {
    stopWatching?.()
    unsubscribe()
  }
}

export async function updateViewportForClient(
  runtime: OrcaRuntimeService,
  ptyId: string,
  subscriptionKey: string,
  client: TerminalViewportClient,
  viewport: { cols: number; rows: number },
  defaultType: 'mobile' | 'desktop',
  // One-shot RPC can only refresh a cleanup-owned floor; streams register theirs.
  registration: 'register' | 'refresh' = 'register',
  claim = false
): Promise<{ updated: boolean; applied: boolean }> {
  const type = client.type ?? defaultType
  if (type === 'mobile') {
    return runtime.parts.views.updateMobileViewport(ptyId, client.id, viewport, claim)
  }
  // Attachment observes geometry; later claims make it authoritative.
  const updated =
    registration === 'refresh'
      ? await runtime.parts.views.refreshRemoteDesktopViewer(
          ptyId,
          client.id,
          viewport.cols,
          viewport.rows,
          claim
        )
      : await runtime.parts.views.updateRemoteDesktopViewer(
          ptyId,
          subscriptionKey,
          client.id,
          viewport.cols,
          viewport.rows,
          claim
        )
  return { updated, applied: updated }
}

export function chainPassiveDesktopResize(
  claimTail: Promise<boolean>,
  supportsDesktopViewportClaims: boolean,
  applyViewport: () => Promise<{ applied: boolean }>
): Promise<boolean> {
  return claimTail.then(async (priorClaimed) => {
    const result = await applyViewport().catch(() => null)
    // Passive geometry updates cannot revoke an established input claim.
    return supportsDesktopViewportClaims ? priorClaimed : result?.applied === true
  })
}
