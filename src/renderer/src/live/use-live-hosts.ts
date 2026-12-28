import type { LivePeer, LiveSessionState } from '#shared/live/live-session-contract'
import { getLocalExecutionHostLabel } from '#shared/execution-host/execution-host'
import { useTranslate } from '@/i18n/use-translate'
import { translateLocalExecutionHostLabel } from '@/runtime/hosts/display/execution-host-label'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { LOCAL_LIVE_HOST, useLiveSessionStore, type LiveHostKey } from './live-session-store'

export type LiveHost = {
  key: LiveHostKey
  name: string
  session: Extract<LiveSessionState, { active: true }> | null
  /** This person's own seat in the session. */
  me: LivePeer | undefined
  guest: LivePeer | undefined
  /** Came from an invite, so leaving forgets it. */
  joined: boolean
}

/** Every host that answered about live sessions, this computer first. */
export function useLiveHosts(): LiveHost[] {
  const t = useTranslate()
  const states = useLiveSessionStore((store) => store.states)
  const environments = useAppStoreKey('runtimeEnvironments')
  const listed = [
    {
      key: LOCAL_LIVE_HOST,
      name: translateLocalExecutionHostLabel(getLocalExecutionHostLabel(null), t),
      joined: false
    },
    ...environments.map(({ id, name, source }) => ({
      key: id,
      name,
      joined: source === 'live-session'
    }))
  ]
  return listed.flatMap((host) => {
    const state = states[host.key]
    if (!state) {
      return []
    }
    const session = state.active ? state : null
    return {
      ...host,
      session,
      me: session?.peers.find(({ peerId }) => peerId === session.you),
      guest: session?.peers.find(({ role }) => role === 'guest')
    }
  })
}
