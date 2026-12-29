import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { realpath } from 'node:fs/promises'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { resolveExecutableCommandAsync } from '#shared/shell/command-resolution/node-cli-command-async-resolution'
import {
  ClangdRequest,
  type ClangdReply,
  type ClangdEvent,
  type ClangdStopReason
} from '#shared/rpc-contract/filesystem/clangd'
import { WorktreeSelector } from '#shared/rpc-contract/filesystem/files-target-params'
import { liveSessionServiceOf } from '../../../../live/live-service-registry'
import type { ClangdClient } from '../../../clangd/clangd-client'
import { defineMethod, defineStreamingMethod, type RpcContext } from '../../core'

const DESKTOP = {
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' }
} as const
const IDLE_MS = 5 * 60_000
const MAX_CLIENTS = 2
type Lease = {
  id: string
  client: ClangdClient
  stop: (reason: ClangdStopReason) => void
  touch: () => void
}
const sessions = new WeakMap<RpcContext['runtime'], Map<string, Lease>>()

// The subscription and subsequent queries can travel over different sockets.
function actor({ callerScope, pairedDeviceId }: RpcContext): string {
  if (callerScope?.kind === 'live-guest') {
    return `guest:${callerScope.seatId}`
  }
  if (pairedDeviceId) {
    return `device:${pairedDeviceId}`
  }
  if (callerScope && callerScope.kind !== 'owner') {
    throw new Error('clangd_unavailable')
  }
  return 'local'
}

async function serve(
  worktree: string,
  context: RpcContext,
  emit: (event: ClangdEvent) => void
): Promise<void> {
  const { runtime, connectionId, signal, callerScope } = context
  const owner = actor(context)
  const target = await runtime.parts.commands.resolveRuntimeFileTarget(worktree)
  if (target.executionHostId !== LOCAL_EXECUTION_HOST_ID) {
    emit({ type: 'end', reason: 'unsupported' })
    return
  }
  const [root, program, { ClangdClient }] = await Promise.all([
    realpath(target.worktree.path),
    resolveExecutableCommandAsync('clangd'),
    import('../../../clangd/clangd-client')
  ])
  if (!program || !isAbsolute(program)) {
    emit({ type: 'end', reason: 'missing' })
    return
  }
  if (signal?.aborted) {
    return
  }
  const guest = callerScope?.kind === 'live-guest' ? callerScope.seatId : undefined
  const live = guest ? liveSessionServiceOf(runtime) : undefined
  if (guest && !live?.guestMayWork(guest)) {
    emit({ type: 'end', reason: 'access' })
    return
  }
  const pool = sessions.get(runtime) ?? new Map<string, Lease>()
  sessions.set(runtime, pool)
  if (!pool.has(owner) && pool.size >= MAX_CLIENTS) {
    emit({ type: 'end', reason: 'busy' })
    return
  }
  pool.get(owner)?.stop('stopped')
  const id = randomUUID()
  const key = `clangd:${id}`
  await new Promise<void>((resolve) => {
    let stopped = false
    let idle: ReturnType<typeof setTimeout>
    let reason: ClangdStopReason = 'stopped'
    const stop = (why: ClangdStopReason): void => {
      if (stopped) {
        return
      }
      reason = why
      runtime.cleanupSubscription(key)
    }
    const abort = () => stop('stopped')
    const touch = (): void => {
      clearTimeout(idle)
      idle = setTimeout(() => stop('idle'), IDLE_MS)
      idle.unref()
    }
    const client = new ClangdClient(program, root, target.worktree.path, emit, () => stop('failed'))
    const watchController = new AbortController()
    // Share the explorer's root watch. If it is unavailable, document edits still drive clangd.
    const watch = runtime
      .watchFileExplorer(
        worktree,
        (events) => client.filesChanged(events),
        undefined,
        watchController.signal
      )
      .catch(() => undefined)
    const unlisten =
      guest && live
        ? live.onGuestAccessChange(() => {
            if (!live.guestMayWork(guest)) {
              stop('access')
            }
          })
        : undefined
    runtime.registerSubscriptionCleanup(
      key,
      async () => {
        if (!stopped) {
          stopped = true
          if (pool.get(owner)?.id === id) {
            pool.delete(owner)
          }
          clearTimeout(idle)
          watchController.abort()
          unlisten?.()
          signal?.removeEventListener('abort', abort)
          client.dispose()
          resolve()
          emit({ type: 'end', reason })
        }
        const release = await watch
        await release?.()
      },
      connectionId
    )
    pool.set(owner, { id, client, stop, touch })
    signal?.addEventListener('abort', abort, { once: true })
    touch()
    void client.initialize().then(
      () => {
        if (!stopped) {
          emit({ type: 'ready', sessionId: id })
        }
      },
      () => stop('failed')
    )
  })
}

export const FILE_CLANGD_METHODS = [
  defineStreamingMethod({
    name: 'files.clangdSession',
    ...DESKTOP,
    params: WorktreeSelector,
    handler: ({ worktree }, context, emit) => serve(worktree, context, emit)
  }),
  defineMethod({
    name: 'files.clangd',
    ...DESKTOP,
    params: ClangdRequest,
    handler: async ({ sessionId, action }, context): Promise<ClangdReply> => {
      const lease = sessions.get(context.runtime)?.get(actor(context))
      if (!lease || lease.id !== sessionId) {
        throw new Error('clangd_session_closed')
      }
      if (action.kind === 'stop') {
        lease.stop('stopped')
        return { kind: 'ok' }
      }
      lease.touch()
      return lease.client.handle(action, context.signal)
    }
  })
]
