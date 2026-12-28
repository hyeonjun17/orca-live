import type { ClientAdmission } from '../runtime/rpc/server/client-admission'
import type { ClientSockets } from '../runtime/rpc/server/client-sockets'
import type { HostPairingIdentity } from '../runtime/rpc/server/pairing/host-pairing-identity'
import { formatWsEndpoint } from '../runtime/rpc/server/runtime-rpc-pairing-types'
import { WebSocketTransport } from '../runtime/rpc/transports/websocket/ws-transport'
import { LIVE_SOURCE_GUARD } from './live-source-guard'

export const LIVE_PORT = 6868

/** A second listener beside the daemon's own, bound to one address and open only during a session.
 *  Only live credentials sign in here, so a leaked pairing token gains nothing from it. */
export class LiveListener {
  private serving: { transport: WebSocketTransport; detach: () => void } | null = null

  constructor(
    private readonly host: {
      identity: Pick<HostPairingIdentity, 'deviceRegistry' | 'e2eeKeypair' | 'botShareDevices'>
      admission: Pick<ClientAdmission, 'guardSources'>
      sockets: Pick<ClientSockets, 'ensureWiring'>
    },
    private readonly port = LIVE_PORT
  ) {}

  async start(bindHost: string): Promise<{ endpoint: string }> {
    const { deviceRegistry, e2eeKeypair, botShareDevices } = this.host.identity
    if (!deviceRegistry || !e2eeKeypair) {
      throw new Error('live_identity_unavailable')
    }
    const transport = new WebSocketTransport({
      host: bindHost,
      port: this.port,
      ...this.host.admission.guardSources(LIVE_SOURCE_GUARD)
    })
    const wiring = this.host.sockets.ensureWiring(deviceRegistry, e2eeKeypair, botShareDevices)
    const detach = wiring.attachTransport(transport, (ws) => ({
      ...transport.peerSourceOf(ws),
      live: true as const
    }))
    try {
      await transport.start()
    } catch (error) {
      detach()
      throw error
    }
    this.serving = { transport, detach }
    return { endpoint: formatWsEndpoint(bindHost, transport.resolvedPort) }
  }

  async stop(): Promise<void> {
    const serving = this.serving
    this.serving = null
    await serving?.transport.stop()
    serving?.detach()
  }
}
