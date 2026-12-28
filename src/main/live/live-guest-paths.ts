// Where a guest's request names a file itself, the answer must come from a project or a chat the
// owner has open. Everyone else passes through unchanged.
import { realpath } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import type { RpcCallerScope } from '../runtime/rpc/callers/rpc-caller-scope'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { liveSessionServiceOf } from './live-service-registry'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'

const OUTSIDE = 'path_not_found'

function staysInside(root: string, path: string): boolean {
  const within = relative(root, path)
  return within !== '..' && !within.startsWith(`..${sep}`) && !isAbsolute(within)
}

/** Only the daemon that owns the project can verify an existing file's real location. */
export async function assertGuestSaveInside(
  runtime: OrcaRuntimeService,
  seatId: string,
  request: { worktree: string; relativePath: string }
): Promise<void> {
  const target = await runtime.parts.commands.resolveRuntimeFileTarget(request.worktree)
  if (target.executionHostId !== LOCAL_EXECUTION_HOST_ID) {
    throw new Error(OUTSIDE)
  }
  const root = target.worktree.path
  const file = resolve(root, request.relativePath)
  if (
    !staysInside(root, file) ||
    !staysInside(await realpath(root), await realpath(file)) ||
    !liveSessionServiceOf(runtime)?.guestMayWork(seatId)
  ) {
    throw new Error(OUTSIDE)
  }
}

/** Git reads a changed file through a linked folder on its way; the file's own link it shows as text. */
export async function assertGuestDiffInside(
  { runtime, callerScope }: { runtime: OrcaRuntimeService; callerScope?: RpcCallerScope },
  request: { worktree: string; filePath: string; oldPath?: string },
  memberRootPath?: string
): Promise<void> {
  if (callerScope?.kind !== 'live-guest') {
    return
  }
  const target = await runtime.parts.commands.resolveRuntimeFileTarget(request.worktree)
  // Links on a further SSH host cannot be checked from here.
  if (target.executionHostId !== LOCAL_EXECUTION_HOST_ID) {
    throw new Error(OUTSIDE)
  }
  const root = memberRootPath ?? target.worktree.path
  const realRoot = await realpath(root)
  for (const path of [request.filePath, request.oldPath]) {
    if (path === undefined) {
      continue
    }
    const folder = dirname(resolve(root, path))
    // A deleted folder has no real path, and nothing in it to read either.
    const realFolder = await realpath(folder).catch(() => null)
    if (!staysInside(root, folder) || (realFolder && !staysInside(realRoot, realFolder))) {
      throw new Error(OUTSIDE)
    }
  }
}

/** A guest reads only transcripts an agent here reported, never a path or session of their choosing. */
export function assertGuestTranscript(
  { runtime, callerScope }: { runtime: OrcaRuntimeService; callerScope?: RpcCallerScope },
  request: { sessionId: string; transcriptPath?: string }
): void {
  if (callerScope?.kind !== 'live-guest') {
    return
  }
  const reported = runtime.parts.agents
    .getAgentProviderSessionRows()
    .some(
      ({ providerSession }) =>
        providerSession?.id === request.sessionId &&
        (request.transcriptPath === undefined ||
          providerSession.transcriptPath === request.transcriptPath)
    )
  if (!reported) {
    throw new Error('session_not_found')
  }
}
