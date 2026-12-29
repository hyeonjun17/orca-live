import type { WebSocket } from 'ws'
import type { RpcCallerScope } from '../rpc/callers/rpc-caller-scope'
import type { RpcRequest } from '../rpc/core'
import type { AuthenticatedMobileSocket } from '../rpc/mobile/mobile-socket-wiring'
import type { BuildRpcError } from '../rpc/responses/rpc-response'
import type { PairedDeviceContexts } from '../rpc/server/paired-device-contexts'
import type { DeviceRequests } from '../rpc/server/device-requests'
import type { RuntimeRpcStagedReplies } from '../rpc/server/runtime-rpc-staged-replies'
import type { RpcBinarySender } from '../rpc/transports/rpc-binary-sender'
import type { LiveFullControl, LiveSessionService } from '../../live/live-session-service'
import { liveGuestMethodClass } from './live-guest-methods'
import type { LiveSeat } from '../../live/live-tokens'

/** The owner's own seat acts as a paired desktop does; a guest gets the guest scope. */
const scopeOf = (seat: LiveSeat, fullControl?: LiveFullControl): RpcCallerScope =>
  seat.role === 'owner'
    ? { kind: 'runtime-paired', grants: [] }
    : { kind: 'live-guest', seatId: seat.seatId, fullControl }

/** A link in a project can lead anywhere on the workstation, so View and Work never follow one. */
const withoutLinks = (request: RpcRequest): RpcRequest =>
  request.method.startsWith('files.') && typeof request.params === 'object' && request.params
    ? { ...request, params: { ...request.params, followSymlinks: false } }
    : request

/** Calls over a live seat's socket. They are checked against the session, never the device registry. */
export class LiveDeviceRequests {
  constructor(
    private readonly host: {
      live: Pick<LiveSessionService, 'isSeated' | 'fullControlFor'>
      stagedReplies: Pick<RuntimeRpcStagedReplies, 'admit'>
      deviceRequests: Pick<DeviceRequests, 'dispatch'>
      pairedDeviceContexts: Pick<PairedDeviceContexts, 'liveDesktop'>
      buildError: BuildRpcError
    }
  ) {}

  async dispatch(
    request: RpcRequest,
    rawMessage: string,
    reply: (response: string, method?: string) => void,
    sendBinary: RpcBinarySender,
    ws: WebSocket | undefined,
    socket: AuthenticatedMobileSocket,
    seat: LiveSeat
  ): Promise<void> {
    const refuse = (code: string, message: string): void =>
      reply(JSON.stringify(this.host.buildError(request.id, code, message)))
    if (!this.host.live.isSeated(seat)) {
      return refuse('unauthorized', 'This live session seat has ended')
    }
    const admitted = this.host.stagedReplies.admit(request, rawMessage, seat.seatId, reply)
    if (!admitted) {
      return
    }
    // Checked on the unwrapped call: naming another host would reach the owner's other servers.
    if (admitted.request.executionHost !== undefined) {
      return refuse('forbidden', 'A live session reaches only its own host')
    }
    const fullControl = this.host.live.fullControlFor(seat.seatId)
    const callerScope = scopeOf(seat, fullControl)
    const sent =
      callerScope.kind === 'live-guest' && !fullControl
        ? withoutLinks(admitted.request)
        : admitted.request
    // Terminal and presence streams keep their own per-frame checks across a downgrade.
    const methodClass = liveGuestMethodClass(sent.method)
    const authority =
      methodClass === 'full' || methodClass === 'path' ? fullControl?.signal : undefined
    await this.host.deviceRequests.dispatch(
      sent,
      reply,
      sendBinary,
      ws,
      socket,
      {
        authority,
        deviceId: seat.seatId,
        parentDeviceId: undefined,
        scope: 'runtime',
        principal: socket.device,
        callerScope,
        stager: admitted.stager
      },
      fullControl || seat.role === 'owner'
        ? this.host.pairedDeviceContexts.liveDesktop(seat.seatId, socket.connectionId)
        : undefined
    )
  }
}
