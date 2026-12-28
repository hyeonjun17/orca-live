import { isTailnetIPv4Address } from '#shared/network/tailnet-address'
import { normalizeSourceAddress } from '../runtime/rpc/transports/websocket/source-admission/network-source-class'
import type { WebSocketSourceGuard } from '../runtime/rpc/transports/websocket/source-admission/ws-network-source-guard'

/** Stricter than a paired server's guard: LAN peers are refused too, and so is an unknown address. */
export function isLiveSourceAddress(remoteAddress: string | undefined): boolean {
  const address = normalizeSourceAddress(remoteAddress)
  return (
    address !== null &&
    (address === '127.0.0.1' || address === '::1' || isTailnetIPv4Address(address))
  )
}

export const LIVE_SOURCE_GUARD: WebSocketSourceGuard = { admit: isLiveSourceAddress }
