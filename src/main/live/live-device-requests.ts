import type { WebSocket } from 'ws'
import type { RpcCallerScope } from '../runtime/rpc/callers/rpc-caller-scope'
import type { RpcRequest } from '../runtime/rpc/core'
import type { AuthenticatedMobileSocket } from '../runtime/rpc/mobile/mobile-socket-wiring'
import type { BuildRpcError } from '../runtime/rpc/responses/rpc-response'
import type { DeviceRequests } from '../runtime/rpc/server/device-requests'
import type { RuntimeRpcStagedReplies } from '../runtime/rpc/server/runtime-rpc-staged-replies'
import type { RpcBinarySender } from '../runtime/rpc/transports/rpc-binary-sender'
import type { LiveSessionService } from './live-session-service'
import type { LiveSeat } from './live-tokens'

/** The owner's own seat acts as a paired desktop does; a guest gets the guest scope. */
const scopeOf = (seat: LiveSeat): RpcCallerScope =>
  seat.role === 'owner'
    ? { kind: 'runtime-paired', grants: [] }
    : { kind: 'live-guest', seatId: seat.seatId }

/** A link in a project can lead anywhere on the workstation, so a guest's listings never follow one. */
const withoutLinks = (request: RpcRequest): RpcRequest =>
  request.method.startsWith('files.') && typeof request.params === 'object' && request.params
    ? { ...request, params: { ...request.params, followSymlinks: false } }
    : request

/** Calls over a live seat's socket. They are checked against the session, never the device registry. */
export class LiveDeviceRequests {
  constructor(
    private readonly host: {
      live: Pick<LiveSessionService, 'isSeated'>
      stagedReplies: Pick<RuntimeRpcStagedReplies, 'admit'>
      deviceRequests: Pick<DeviceRequests, 'dispatch'>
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
    const callerScope = scopeOf(seat)
    const sent =
      callerScope.kind === 'live-guest' ? withoutLinks(admitted.request) : admitted.request
    await this.host.deviceRequests.dispatch(sent, reply, sendBinary, ws, socket, {
      deviceId: seat.seatId,
      parentDeviceId: undefined,
      scope: 'runtime',
      principal: socket.device,
      callerScope,
      stager: admitted.stager
    })
  }
}
