import { z } from 'zod'
import { LIVE_NAME_MAX_CHARACTERS, LIVE_PREVIEW_LIMIT } from '../../live/live-session-contract'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const LiveStart = lazyZodSchema(() =>
  z.object({
    // Loopback serves a guest on this machine or through its own tunnel, and the tests.
    bind: z.enum(['tailnet', 'loopback']).optional()
  })
)

export const LiveSubscribe = lazyZodSchema(() =>
  z.object({
    name: z.string().max(LIVE_NAME_MAX_CHARACTERS).optional(),
    acceptsMentions: z.boolean().optional()
  })
)

export const LiveUnsubscribe = lazyZodSchema(() => z.object({ subscriptionId: z.string().min(1) }))

export const LiveSetGuestAccess = lazyZodSchema(() =>
  z.object({
    // A decline clears the pending request without replaying the owner's last view of the grant.
    access: z.enum(['view', 'work', 'full']).nullable(),
    guestId: z.string().min(1).optional(),
    // Older desktops never informed the host about access to applications outside Orca.
    includeDesktopControl: z.boolean().optional()
  })
)

export const LiveRequestWork = lazyZodSchema(() =>
  z.object({ access: z.enum(['work', 'full']).optional() })
)

export const LiveMention = lazyZodSchema(() => {
  const id = z.string().min(1).max(1024)
  const path = z.string().min(1).max(4096)
  return z.object({
    sessionId: id,
    recipientId: id,
    location: z.object({
      worktreeId: path,
      surface: z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('file'), path }),
        z.object({ kind: z.literal('terminal'), tabId: id, title: z.string().max(128) }),
        z.object({ kind: z.literal('chat'), tabId: id })
      ]),
      caret: z.object({ line: z.number().int().positive().max(100_000_000) }).optional()
    })
  })
})

export const LivePublishPresence = lazyZodSchema(() => {
  const id = z.string().min(1).max(1024)
  const coordinate = z.number().int().positive().max(100_000_000)
  const position = z.object({ line: coordinate, column: coordinate })
  return z.object({
    sessionId: id,
    subscriptionId: id,
    guestId: id,
    sequence: z.number().int().positive(),
    presence: z
      .object({
        worktreeId: z.string().min(1).max(4096),
        surface: z.discriminatedUnion('kind', [
          z.object({
            kind: z.literal('terminal'),
            tabId: id,
            leafId: id,
            title: z.string().max(128)
          }),
          z.object({
            kind: z.literal('file'),
            path: z.string().min(1).max(4096),
            editing: z.boolean()
          }),
          z.object({ kind: z.literal('chat'), tabId: id })
        ]),
        pointer: position.optional(),
        caret: position.optional(),
        preview: z.string().max(LIVE_PREVIEW_LIMIT).optional()
      })
      .nullable()
  })
})
