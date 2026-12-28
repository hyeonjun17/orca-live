import type { E2EEAuthenticatedDevice } from '../rpc/server/mobile-e2ee-authenticated-device'
import type { LiveSessionService } from '../../live/live-session-service'

export type LiveSeats = Pick<LiveSessionService, 'signIn' | 'isSeated'>

/** The seat a live listener's socket signs in as, or null when its token is not this session's. */
export function resolveLiveDevice(
  seats: LiveSeats | undefined,
  token: string
): E2EEAuthenticatedDevice | null {
  const live = seats?.signIn(token)
  return live
    ? {
        deviceId: live.seatId,
        scope: 'runtime',
        // Never the bearer: this id reaches other clients as the terminal viewer.
        clientId: live.seatId,
        callerFingerprint: `live:${live.seatId}`,
        credentialRevision: 0,
        deviceToken: token,
        live
      }
    : null
}
