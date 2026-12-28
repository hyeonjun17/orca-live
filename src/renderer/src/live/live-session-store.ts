import { create } from 'zustand'
import type { LiveSessionState } from '#shared/live/live-session-contract'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'

export const LOCAL_LIVE_HOST = 'local'

/** `local`, or a paired server's id. */
export type LiveHostKey = string

export const liveTargetOf = (host: LiveHostKey): RuntimeClientTarget =>
  host === LOCAL_LIVE_HOST ? { kind: 'local' } : { kind: 'environment', environmentId: host }

type LiveSessionStore = {
  /** What each followed host last said; a host that is unreachable or too old has no entry. */
  states: Readonly<Record<LiveHostKey, LiveSessionState>>
  /** An opened invite waiting for the user to confirm joining. */
  pendingInvite: string | null
  panelOpen: boolean
}

export const useLiveSessionStore = create<LiveSessionStore>(() => ({
  states: {},
  pendingInvite: null,
  panelOpen: false
}))

export function setLiveHostState(host: LiveHostKey, state: LiveSessionState | null): void {
  useLiveSessionStore.setState(({ states }) => {
    const { [host]: _previous, ...others } = states
    return { states: state ? { ...others, [host]: state } : others }
  })
}

const NAME_KEY = 'orca-live.display-name'

export function readLiveName(): string {
  try {
    return localStorage.getItem(NAME_KEY) ?? ''
  } catch {
    return ''
  }
}

export function saveLiveName(name: string): void {
  try {
    localStorage.setItem(NAME_KEY, name.trim())
  } catch {
    // Blocked storage only means typing the name again next time.
  }
}
