import {
  TERMINAL_STREAM_INPUT_FLAG_QUERY_REPLY,
  TerminalStreamOpcode,
  decodeTerminalStreamJson,
  decodeTerminalStreamText
} from '#shared/terminal/stream/terminal-stream-protocol'
import { isTerminalInputLockedForClient, sendTerminalStreamInput } from './terminal-input-delivery'
import type { TerminalSubscriptionArgs } from './terminal-subscribe-types'
import { chainPassiveDesktopResize, updateViewportForClient } from './terminal-viewport-update'
import { mayDriveTerminal } from '../../../live/live-guest-scope'

type TerminalSubscribeBinaryControlState = {
  isClosed: () => boolean
  isBuffering: () => boolean
  setRegisteredRemoteDesktopDriver: () => void
  setPendingRemoteDesktopViewport: (viewport: { cols: number; rows: number }) => void
  getDesktopClaimTail: () => Promise<boolean>
  setDesktopClaimTail: (tail: Promise<boolean>) => void
  sendFrame: (opcode: TerminalStreamOpcode, payload?: Uint8Array<ArrayBufferLike>) => void
}

export function registerTerminalSubscribeBinaryControlFrames(
  args: TerminalSubscriptionArgs,
  streamId: number,
  remoteDesktopSubscriptionKey: string,
  controls: TerminalSubscribeBinaryControlState
): () => void {
  const {
    params,
    runtime,
    registerBinaryStreamHandler,
    ptyId,
    clientId,
    isMobile,
    supportsDesktopViewportClaims,
    supportsWriteUnavailable
  } = args
  if (!registerBinaryStreamHandler) {
    return () => {}
  }
  let inputTail: Promise<unknown> = Promise.resolve()
  const canDrive = () =>
    !controls.isClosed() && mayDriveTerminal(runtime, args.callerScope, params.terminal)
  return registerBinaryStreamHandler(streamId, (frame) => {
    if (!canDrive()) {
      return
    }
    if (frame.opcode === TerminalStreamOpcode.Input) {
      const text = decodeTerminalStreamText(frame.payload)
      if (!text) {
        return
      }
      if (isTerminalInputLockedForClient(runtime, ptyId, params.client)) {
        return
      }
      const claimTail = controls.getDesktopClaimTail()
      const arrivedAt = performance.now()
      inputTail = inputTail
        .then(() => claimTail)
        .then(async (claimed) => {
          if (
            !canDrive() ||
            !claimed ||
            isTerminalInputLockedForClient(runtime, ptyId, params.client)
          ) {
            return
          }
          const outcome = await sendTerminalStreamInput(runtime, {
            terminal: params.terminal,
            text,
            client: params.client,
            isMobile,
            getDesktopBridgeRequesterPeerKey: args.getDesktopBridgeRequesterPeerKey,
            isQueryReply: ((frame.flags ?? 0) & TERMINAL_STREAM_INPUT_FLAG_QUERY_REPLY) !== 0,
            arrivedAt
          })
          if (!controls.isClosed() && outcome === 'rejected' && supportsWriteUnavailable) {
            controls.sendFrame(TerminalStreamOpcode.WriteUnavailable)
          }
        })
        .catch(() => undefined)
      return
    }
    if (frame.opcode === TerminalStreamOpcode.Resize && params.client) {
      const viewport = decodeTerminalStreamJson<{ cols?: unknown; rows?: unknown }>(frame.payload)
      if (!viewport || typeof viewport.cols !== 'number' || typeof viewport.rows !== 'number') {
        return
      }
      const cols = viewport.cols
      const rows = viewport.rows
      if (clientId) {
        controls.setRegisteredRemoteDesktopDriver()
        if (controls.isBuffering()) {
          controls.setPendingRemoteDesktopViewport({ cols: viewport.cols, rows: viewport.rows })
          return
        }
      }
      controls.setDesktopClaimTail(
        chainPassiveDesktopResize(
          controls.getDesktopClaimTail(),
          supportsDesktopViewportClaims,
          () =>
            canDrive()
              ? updateViewportForClient(
                  runtime,
                  ptyId,
                  remoteDesktopSubscriptionKey,
                  params.client!,
                  { cols, rows },
                  'desktop',
                  'register',
                  !supportsDesktopViewportClaims
                )
              : Promise.resolve({ applied: false })
        )
      )
      return
    }
    if (
      frame.opcode === TerminalStreamOpcode.ClaimViewport &&
      params.client &&
      clientId &&
      !isMobile
    ) {
      const viewport = decodeTerminalStreamJson<{ cols?: unknown; rows?: unknown }>(frame.payload)
      if (!viewport || typeof viewport.cols !== 'number' || typeof viewport.rows !== 'number') {
        return
      }
      const cols = viewport.cols
      const rows = viewport.rows
      controls.setRegisteredRemoteDesktopDriver()
      const claim = () =>
        canDrive() &&
        runtime.parts.views.updateRemoteDesktopViewer(
          ptyId,
          remoteDesktopSubscriptionKey,
          clientId,
          cols,
          rows,
          true
        )
      controls.setDesktopClaimTail(
        controls
          .getDesktopClaimTail()
          .then(claim, claim)
          .catch(() => false)
      )
    }
  })
}
