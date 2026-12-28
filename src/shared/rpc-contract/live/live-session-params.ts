import { z } from 'zod'
import { LIVE_NAME_MAX_CHARACTERS } from '../../live/live-session-contract'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const LiveStart = lazyZodSchema(() =>
  z.object({
    // Loopback serves a guest on this machine or through its own tunnel, and the tests.
    bind: z.enum(['tailnet', 'loopback']).optional()
  })
)

export const LiveSubscribe = lazyZodSchema(() =>
  z.object({ name: z.string().max(LIVE_NAME_MAX_CHARACTERS).optional() })
)

export const LiveUnsubscribe = lazyZodSchema(() => z.object({ subscriptionId: z.string().min(1) }))

export const LiveSetGuestAccess = lazyZodSchema(() =>
  z.object({ access: z.enum(['view', 'work']) })
)
