import { parseLiveInvite } from '#shared/remote-runtime/pairing/live-invite'
import type { LiveJoinRequest } from '#shared/live/live-session-contract'
import { defaultServerNameForAccessLink } from '#shared/remote-runtime/host-catalog/runtime-host-default-name'
import { listEnvironments } from '#shared/remote-runtime/host-store/runtime-environment-store'
import { encodePairingOffer } from '#shared/remote-runtime/pairing/pairing'
import type { VerifyAndAddRuntimeEnvironmentResult } from '#shared/remote-runtime/pairing/remote-pairing-verification'
import { verifyAndAddRuntimeEnvironmentFromPairingCode } from '../environments/pairing/runtime-environment-pairing-verification'
import { publishVerifiedPairing } from '../environments/pairing/runtime-environment-verified-pairing-publish'

/** Saves the session's host as a server of this client. A later invite to it renews the same entry. */
export async function joinLiveSession(
  userDataPath: string,
  { invite }: LiveJoinRequest,
  invalidateTransport: (environmentId: string) => Promise<void> | void
): Promise<VerifyAndAddRuntimeEnvironmentResult> {
  const offer = parseLiveInvite(invite)
  if (!offer) {
    return {
      ok: false,
      kind: 'access-link-invalid',
      message: 'This is not a live session invite.'
    }
  }
  const pairingCode = encodePairingOffer(offer)
  const result = await verifyAndAddRuntimeEnvironmentFromPairingCode(userDataPath, {
    name: defaultServerNameForAccessLink(pairingCode, await listEnvironments(userDataPath)),
    pairingCode,
    // A session on this computer, or one reached through the guest's own tunnel.
    allowLoopback: true,
    source: 'live-session'
  })
  if (result.ok) {
    await publishVerifiedPairing(
      userDataPath,
      result,
      result.updatedExisting ? { invalidateTransport } : null
    )
  }
  return result
}
