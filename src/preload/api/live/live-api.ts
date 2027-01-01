import { ipcRenderer } from 'electron'
import type { LiveJoinRequest } from '#shared/live/live-session-contract'
import type { VerifyAndAddRuntimeEnvironmentResult } from '#shared/remote-runtime/pairing/remote-pairing-verification'
import { subscribeToIpc } from '../subscribe-to-ipc'

export const liveApi = {
  join: (request: LiveJoinRequest): Promise<VerifyAndAddRuntimeEnvironmentResult> =>
    ipcRenderer.invoke('live:join', request),
  onOpenInvite: (callback: (invite: string) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, invite: string): void => callback(invite)
    return subscribeToIpc('live:openInvite', listener)
  },
  onOpenMention: (callback: (id: string) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, id: string): void => callback(id)
    return subscribeToIpc('live:openMention', listener)
  },
  consumePendingInvite: (): Promise<string | null> =>
    ipcRenderer.invoke('live:consumePendingInvite')
}

export type LiveApi = typeof liveApi
