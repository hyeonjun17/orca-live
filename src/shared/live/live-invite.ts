import { encodePairingOffer, parsePairingCode } from '../remote-runtime/pairing/pairing'
import type { PairingOffer } from '../remote-runtime/pairing/mobile-relay-pairing-offer'
import { PAIRING_INPUT_MAX_CHARACTERS } from '../remote-runtime/pairing/mobile-pairing-protocol-limits'

export const LIVE_INVITE_SCHEME = 'orca-live'
const LIVE_INVITE_HOST = 'join'

/** The offer carries the server's public key: without it a guest could not tell the real daemon
 *  from anyone else answering on that address. */
export function encodeLiveInvite(offer: PairingOffer): string {
  const code = new URL(encodePairingOffer(offer)).searchParams.get('code')
  return `${LIVE_INVITE_SCHEME}://${LIVE_INVITE_HOST}?code=${code}`
}

export function parseLiveInvite(input: string): PairingOffer | null {
  if (input.length > PAIRING_INPUT_MAX_CHARACTERS) {
    return null
  }
  let url: URL
  try {
    url = new URL(input.trim())
  } catch {
    return null
  }
  if (
    url.protocol !== `${LIVE_INVITE_SCHEME}:` ||
    url.hostname !== LIVE_INVITE_HOST ||
    (url.pathname !== '' && url.pathname !== '/')
  ) {
    return null
  }
  const code = url.searchParams.get('code')
  const offer = code ? parsePairingCode(code) : null
  // A phone or Relay offer is no live seat.
  return offer && offer.scope === 'runtime' && !offer.relay ? offer : null
}

export function isLiveInvite(value: string): boolean {
  return value.startsWith(`${LIVE_INVITE_SCHEME}:`) && parseLiveInvite(value) !== null
}
