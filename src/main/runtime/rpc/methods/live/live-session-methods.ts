import {
  LiveMention,
  LivePublishPresence,
  LiveRequestWork,
  LiveSetGuestAccess,
  LiveStart,
  LiveSubscribe,
  LiveUnsubscribe
} from '#shared/rpc-contract/live/live-session-params'
import type { LiveSubscriptionFrame } from '#shared/live/live-session-contract'
import { liveSessionServiceOf } from '../../../../live/live-service-registry'
import type { LiveSessionService } from '../../../../live/live-session-service'
import { defineMethod, defineStreamingMethod, type RpcContext } from '../../core'

function live({ runtime }: Pick<RpcContext, 'runtime'>): LiveSessionService {
  const service = liveSessionServiceOf(runtime)
  if (!service) {
    throw new Error('live_unavailable')
  }
  return service
}

/** Who is calling, from what their connection proved. */
function callerPeer({ callerScope, pairedDeviceId, connectionId, windowKey }: RpcContext) {
  return callerScope?.kind === 'live-guest'
    ? { peerId: callerScope.seatId, role: 'guest' as const }
    : {
        peerId: `owner:${pairedDeviceId ?? connectionId ?? windowKey ?? 'host'}`,
        role: 'owner' as const
      }
}

let subscriptionSeq = 0
const cleanupKey = (connectionId: string | undefined, subscriptionId: string): string =>
  `live:${connectionId ?? 'local'}:${subscriptionId}`

const OWNER_ONLY = {
  permission: 'host-admin',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' }
} as const
// Also on the guest's allowlist (live-guest-methods.ts).
const EVERY_PEER = { ...OWNER_ONLY, permission: 'workspace' } as const

export const LIVE_SESSION_METHODS = [
  defineMethod({
    name: 'live.start',
    ...OWNER_ONLY,
    params: LiveStart,
    handler: ({ bind }, context) => live(context).start(bind ?? 'tailnet')
  }),
  defineMethod({
    name: 'live.stop',
    ...OWNER_ONLY,
    params: null,
    handler: async (_params, context) => {
      await live(context).stop()
      return { stopped: true }
    }
  }),
  defineMethod({
    name: 'live.invites',
    ...OWNER_ONLY,
    params: null,
    handler: async (_params, context) => live(context).invites()
  }),
  defineMethod({
    name: 'live.removeGuest',
    ...OWNER_ONLY,
    params: null,
    handler: async (_params, context) => live(context).removeGuest()
  }),
  defineMethod({
    name: 'live.setGuestAccess',
    ...OWNER_ONLY,
    params: LiveSetGuestAccess,
    handler: async ({ access, guestId, includeDesktopControl }, context) => {
      const caller = context.callerScope
      const canControlDesktop =
        !caller ||
        caller.kind === 'owner' ||
        (caller.kind === 'runtime-paired' && caller.grants.includes('desktop-control'))
      return {
        access: live(context).setGuestAccess(
          access,
          guestId,
          includeDesktopControl === true && canControlDesktop
        )
      }
    }
  }),
  defineMethod({
    name: 'live.requestWork',
    ...EVERY_PEER,
    params: LiveRequestWork,
    handler: async ({ access }, context) => {
      live(context).requestWork(callerPeer(context).peerId, access)
      return { asked: true }
    }
  }),
  defineMethod({
    name: 'live.state',
    ...EVERY_PEER,
    params: null,
    handler: async (_params, context) => live(context).stateFor(callerPeer(context).peerId)
  }),
  defineMethod({
    name: 'live.mention',
    ...EVERY_PEER,
    params: LiveMention,
    handler: async ({ sessionId, recipientId, location }, context) =>
      live(context).mention(callerPeer(context).peerId, sessionId, recipientId, location)
  }),
  defineMethod({
    name: 'live.presence',
    ...EVERY_PEER,
    params: LivePublishPresence,
    handler: async (params, context) => ({
      delivered: live(context).publish(callerPeer(context).peerId, params)
    })
  }),
  defineStreamingMethod({
    name: 'live.subscribe',
    ...EVERY_PEER,
    params: LiveSubscribe,
    handler: async ({ name, acceptsMentions }, context, emit) => {
      const { runtime, connectionId, signal } = context
      const service = live(context)
      const subscriptionId = `live-${++subscriptionSeq}`
      const key = cleanupKey(connectionId, subscriptionId)
      const send = (frame: LiveSubscriptionFrame): void => emit(frame)
      await new Promise<void>((resolve) => {
        const release = (): void => runtime.cleanupSubscription(key)
        const unfollow = service.follow(
          { ...callerPeer(context), name, subscriptionId, acceptsMentions },
          (state) => send({ type: 'state', subscriptionId, state }),
          send
        )
        runtime.registerSubscriptionCleanup(
          key,
          () => {
            unfollow()
            signal?.removeEventListener('abort', release)
            send({ type: 'end' })
            resolve()
          },
          connectionId
        )
        signal?.addEventListener('abort', release, { once: true })
        if (signal?.aborted) {
          release()
        }
      })
    }
  }),
  defineMethod({
    name: 'live.unsubscribe',
    ...EVERY_PEER,
    params: LiveUnsubscribe,
    handler: async ({ subscriptionId }, { runtime, connectionId }) => {
      runtime.cleanupSubscription(cleanupKey(connectionId, subscriptionId))
      return { unsubscribed: true }
    }
  })
]
