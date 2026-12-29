import type { ClientAdmission } from '../rpc/server/client-admission'
import type { ClientSockets } from '../rpc/server/client-sockets'
import type { HostPairingIdentity } from '../rpc/server/pairing/host-pairing-identity'
import type { OrcaRuntimeService } from '../orca-runtime'
import { LIVE_PORT, LiveListener } from './live-listener'
import { registerLiveSessionService } from '../../live/live-service-registry'
import { LiveSessionService } from '../../live/live-session-service'
import { findTailscaleIPv4 } from '../../live/tailscale-address'

type LiveServerParts = {
  identity: () => HostPairingIdentity
  admission: Pick<ClientAdmission, 'guardSources'>
  sockets: () => ClientSockets
  anyPort: boolean
}

/** Joins the live session to the RPC server that carries it. The getters break the parts' cycle. */
export function createLiveSessionService(
  runtime: OrcaRuntimeService,
  { identity, admission, sockets, anyPort }: LiveServerParts
): LiveSessionService {
  let listener: LiveListener | null = null
  const service: LiveSessionService = new LiveSessionService({
    identity: () => {
      const { publicKeyB64, hostDescriptor } = identity()
      return publicKeyB64 ? { publicKeyB64, ...(hostDescriptor ? { hostDescriptor } : {}) } : null
    },
    listen: async (host) => {
      const opened = new LiveListener(
        { identity: identity(), admission, sockets: sockets() },
        anyPort ? 0 : LIVE_PORT
      )
      const serving = await opened.start(host)
      listener = opened
      runtime.parts.views.remoteDesktopFloor.setLiveSessionActive(true)
      return serving
    },
    stopListening: async () => {
      const closing = listener
      listener = null
      runtime.parts.views.remoteDesktopFloor.setLiveSessionActive(false)
      await closing?.stop()
    },
    tailnetAddress: () => findTailscaleIPv4(),
    closeEndedSockets: () =>
      sockets().close(({ device }) => device.live !== undefined && !service.isSeated(device.live))
  })
  registerLiveSessionService(runtime, service)
  return service
}
