import { create } from 'zustand'
import { toast } from 'sonner'
import type {
  ClangdAction,
  ClangdEvent,
  ClangdReply,
  ClangdStopReason
} from '#shared/rpc-contract/filesystem/clangd'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { subscribeRuntimeRpc } from '@/runtime/rpc/subscriptions/runtime-rpc-subscribe'

type DiagnosticEvent = Extract<ClangdEvent, { type: 'diagnostics' }>
export type ClangdSession = {
  worktreeId: string
  environmentId: string | null
  ready: boolean
  send: (action: ClangdAction, signal?: AbortSignal) => Promise<ClangdReply>
  diagnostics: Set<(event: DiagnosticEvent) => void>
  stop: () => void
}

export const useClangdStore = create<{ session: ClangdSession | null }>(() => ({ session: null }))

function reportStop(reason: ClangdStopReason): void {
  switch (reason) {
    case 'stopped':
      return
    case 'idle':
      toast.info(translate('editor.clangd.idle', 'clangd stopped after 5 minutes of inactivity.'))
      return
    case 'busy':
      toast.error(
        translate('editor.clangd.busy', 'The project host is already running two clangd sessions.')
      )
      return
    case 'missing':
      toast.error(
        translate(
          'editor.clangd.missing',
          'Install clangd on the project host and make sure it is on PATH.'
        )
      )
      return
    case 'unsupported':
      toast.error(
        translate(
          'editor.clangd.unsupported',
          'Connect to Orca running on the machine that owns this project to use clangd.'
        )
      )
      return
    case 'access':
      toast.info(translate('editor.clangd.access', 'clangd requires Work or Full Control access.'))
      return
    case 'failed':
      toast.error(
        translate(
          'editor.clangd.failed',
          'Could not connect to clangd. Check clangd and the Orca server version on the project host.'
        )
      )
  }
}

export function startClangd(worktreeId: string, environmentId: string | null): void {
  useClangdStore.getState().session?.stop()
  const target: RuntimeClientTarget = environmentId
    ? { kind: 'environment', environmentId }
    : { kind: 'local' }
  let sessionId: string | undefined
  let unsubscribe: (() => void) | undefined
  let ended = false
  const finish = (reason: ClangdStopReason): void => {
    if (ended) {
      return
    }
    ended = true
    unsubscribe?.()
    useClangdStore.setState({ session: null })
    reportStop(reason)
  }
  const session: ClangdSession = {
    worktreeId,
    environmentId,
    ready: false,
    diagnostics: new Set(),
    send: async (action, signal) => {
      if (!sessionId || ended) {
        throw new Error('clangd_session_closed')
      }
      return callRuntimeRpc(
        target,
        'files.clangd',
        { sessionId, action },
        { signal, background: true, timeoutMs: 9000, suppressFeatureInteraction: true }
      )
    },
    stop: () => {
      if (sessionId) {
        void session.send({ kind: 'stop' }).catch(() => {})
      }
      finish('stopped')
    }
  }
  useClangdStore.setState({ session })
  void subscribeRuntimeRpc(
    target,
    'files.clangdSession',
    { worktree: `id:${worktreeId}` },
    {
      onEvent: (result) => {
        if (ended) {
          return
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: files.clangdSession is a typed stream whose sole producer emits ClangdEvent.
        const event = result as ClangdEvent
        switch (event.type) {
          case 'ready':
            sessionId = event.sessionId
            useClangdStore.setState({ session: { ...session, ready: true } })
            break
          case 'diagnostics':
            for (const listener of session.diagnostics) {
              listener(event)
            }
            break
          case 'end':
            finish(event.reason)
            break
        }
      },
      onError: () => finish('failed'),
      onClose: () => finish('failed')
    }
  ).then(
    (stream) => {
      if (ended) {
        stream.unsubscribe()
      } else {
        unsubscribe = stream.unsubscribe
      }
    },
    () => finish('failed')
  )
}
