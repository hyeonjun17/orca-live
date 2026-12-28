import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import type { LiveRole } from '#shared/live/live-session-contract'

const LIVE_TOKEN_BYTES = 32

/** One role's place in one session. A new token is a new seat, so an old holder never keeps it. */
export type LiveSeat = { seatId: string; role: LiveRole; sessionId: string }

export type LiveCredential = LiveSeat & { token: string; digest: Buffer }

const digestOf = (token: string): Buffer => createHash('sha256').update(token).digest()

export function mintLiveCredential(role: LiveRole, sessionId: string): LiveCredential {
  const token = randomBytes(LIVE_TOKEN_BYTES).toString('hex')
  return { seatId: `live-${role}-${randomUUID()}`, role, sessionId, token, digest: digestOf(token) }
}

/** Compares digests of equal length in constant time, against every seat whether or not one matched. */
export function findLiveCredential(
  credentials: readonly LiveCredential[],
  token: string
): LiveCredential | null {
  const presented = digestOf(token)
  let found: LiveCredential | null = null
  for (const credential of credentials) {
    if (timingSafeEqual(credential.digest, presented)) {
      found = credential
    }
  }
  return found
}
