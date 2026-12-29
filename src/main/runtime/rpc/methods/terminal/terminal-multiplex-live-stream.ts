import { mayDriveTerminal } from '../../../live/live-guest-scope'
import { sendMobileResizeRestream } from './terminal-snapshot-publication'
import { subscribeDesktopFit, updateViewportForClient } from './terminal-viewport-update'
import {
  isMultiplexStreamAttached,
  type MultiplexSubscribeRequest,
  type TerminalMultiplexConnection
} from './terminal-multiplex-connection'
import type { MultiplexPublishedInitialState } from './terminal-multiplex-initial-snapshot'
import type { TerminalMultiplexStream } from './terminal-stream-types'

export function activateMultiplexStream(
  state: TerminalMultiplexConnection,
  request: MultiplexSubscribeRequest,
  stream: TerminalMultiplexStream,
  published: MultiplexPublishedInitialState
): void {
  const { runtime, streams, emit } = state
  const { ptyId } = stream
  const { isMobile, size } = published
  if (!isMobile) {
    stream.unsubscribeFit = subscribeDesktopFit(
      state,
      ptyId,
      stream.remoteDesktopSubscriptionKey,
      stream.terminal,
      (fit) => {
        // This is the desktop's resize boundary. Drain bytes painted at the old
        // width before announcing the new one, including local host resizes.
        stream.outputBatcher.flush()
        emit({ type: 'fit-override-changed', streamId: request.streamId, ...fit })
      },
      size
    )
    stream.unsubscribeDriver = runtime.parts.views.subscribeToDriverChanges(ptyId, (driver) => {
      emit({
        type: 'driver-changed',
        streamId: request.streamId,
        driver
      })
    })
    emit({
      type: 'driver-changed',
      streamId: request.streamId,
      driver: runtime.parts.views.getDriver(ptyId)
    })
  }
  stream.unsubscribeResize = runtime.parts.views.subscribeToTerminalResize(ptyId, (event) => {
    stream.outputBatcher.flush()
    const resizeGeneration = stream.resizeGeneration + 1
    stream.resizeGeneration = resizeGeneration
    const widthChanged = stream.isMobile && event.cols !== stream.lastResizeCols
    if (widthChanged) {
      stream.lastResizeCols = event.cols
      // Replay full scrollback at new columns to rewrap restored hard lines before live output resumes.
      void sendMobileResizeRestream(
        runtime,
        ptyId,
        (opcode, payload) => state.sendFrame(request.streamId, opcode, payload),
        event,
        () =>
          isMultiplexStreamAttached(state, stream) && stream.resizeGeneration === resizeGeneration
      )
        .then((restreamed) => {
          if (
            !isMultiplexStreamAttached(state, stream) ||
            stream.resizeGeneration !== resizeGeneration
          ) {
            return
          }
          if (!restreamed) {
            state.sendResizedFrame(stream, event)
          }
        })
        // Still emit geometry-only Resized when snapshot replay fails.
        .catch(() => {
          if (
            !isMultiplexStreamAttached(state, stream) ||
            stream.resizeGeneration !== resizeGeneration
          ) {
            return
          }
          state.sendResizedFrame(stream, event)
        })
      return
    }
    state.sendResizedFrame(stream, event)
  })
  // Install the resize listener before draining the parked viewport, since applyLayout emits synchronously.
  if (
    !stream.isMobile &&
    stream.client?.id &&
    stream.registeredRemoteDesktopDriver &&
    stream.pendingRemoteDesktopViewport &&
    mayDriveTerminal(runtime, state.callerScope, stream.terminal)
  ) {
    const viewport = stream.pendingRemoteDesktopViewport
    stream.pendingRemoteDesktopViewport = null
    void updateViewportForClient(
      runtime,
      ptyId,
      stream.remoteDesktopSubscriptionKey,
      stream.client,
      viewport,
      'desktop',
      'register',
      !stream.supportsDesktopViewportClaims
    ).catch(() => {})
  }
  void runtime.parts.input
    .waitForTerminal(request.terminal, {
      condition: 'exit',
      signal: stream.exitWaiterAbort.signal
    })
    .then((wait) => {
      if (streams.get(request.streamId) === stream) {
        state.detachStream(
          request.streamId,
          wait.satisfied && wait.condition === 'exit' && wait.status === 'exited'
            ? 'exited'
            : 'unverifiable'
        )
      }
    })
    .catch(() => {
      if (streams.get(request.streamId) === stream) {
        state.detachStream(request.streamId, 'unverifiable')
      }
    })
}
