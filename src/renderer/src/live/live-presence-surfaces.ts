import type { editor } from 'monaco-editor'
import { relativePathInsideRoot } from '#shared/file-access/cross-platform-path'
import {
  toHostSessionTabId,
  HOST_TERMINAL_SURFACE_SEPARATOR
} from '#shared/workspace-layout/terminal-surface-id'
import {
  LIVE_PREVIEW_LIMIT,
  type LivePosition,
  type LivePresence,
  type LiveTabLocation
} from '#shared/live/live-session-contract'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import { runtimeTargetForWorkspaceOwner } from '@/lib/workspace/ownership/resolve-owner'
import { resolveEditorModelOwner } from '@/lib/editor/monaco/editor-model-owner'
import { useAppStore } from '@/store/index'
import { firstOpenFileById } from '@/store/slices/editor/tabs/workspace-editor-files'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { liveSurfaceFor } from './live-surface-registry'
import { LOCAL_LIVE_HOST } from './live-session-store'

export type LiveAnchor = {
  element: HTMLElement
  locate: (position: LivePosition) => { left: number; top: number; height: number } | null
  hit: (x: number, y: number) => LivePosition | undefined
  listen: (refresh: () => void) => () => void
}

export type LiveView = { presence: LivePresence; anchor?: LiveAnchor }

export const sharedTabId = (entityId: string): string =>
  toHostSessionTabId(entityId).split(HOST_TERMINAL_SURFACE_SEPARATOR)[0]!

function terminalView(
  worktreeId: string,
  tabId: string,
  title: string,
  pane: ManagedPane
): LiveView {
  const { terminal, leafId } = pane
  const element = pane.container.querySelector<HTMLElement>('.xterm-screen')
  const surface = { kind: 'terminal', tabId, leafId, title: title.slice(0, 128) } as const
  if (!element) {
    return { presence: { worktreeId, surface } }
  }
  const buffer = terminal.buffer.active
  const row = buffer.baseY + buffer.cursorY
  const caret = { line: buffer.cursorY + 1, column: Math.min(terminal.cols, buffer.cursorX + 1) }
  // Only text echoed to the shared PTY. Passwords typed with echo off never enter this path.
  const preview = buffer.getLine(row)?.translateToString(true).slice(-LIVE_PREVIEW_LIMIT)
  return {
    presence: { worktreeId, surface, caret, preview },
    anchor: {
      element,
      locate: ({ line, column }) => {
        const current = terminal.buffer.active
        const y = current.baseY - current.viewportY + line - 1
        if (y < 0 || y >= terminal.rows || column > terminal.cols) {
          return null
        }
        const height = element.clientHeight / terminal.rows
        return {
          left: ((column - 1) * element.clientWidth) / terminal.cols,
          top: y * height,
          height
        }
      },
      hit: (x, y) => {
        const box = element.getBoundingClientRect()
        const current = terminal.buffer.active
        const line =
          Math.floor(((y - box.top) * terminal.rows) / box.height) +
          1 +
          current.viewportY -
          current.baseY
        const column = Math.floor(((x - box.left) * terminal.cols) / box.width) + 1
        return line > 0 && line <= terminal.rows && column > 0 && column <= terminal.cols
          ? { line, column }
          : undefined
      },
      listen: (refresh) => {
        const handles = [
          terminal.onCursorMove(refresh),
          terminal.onScroll(refresh),
          terminal.onResize(refresh),
          terminal.onWriteParsed(refresh)
        ]
        return () => handles.forEach((handle) => handle.dispose())
      }
    }
  }
}

function fileView(
  worktreeId: string,
  path: string,
  editing: boolean,
  ed?: editor.IStandaloneCodeEditor
): LiveView {
  const presence: LivePresence = { worktreeId, surface: { kind: 'file', path, editing } }
  const element = ed?.getDomNode()
  const model = ed?.getModel()
  const position = ed?.getPosition()
  if (!ed || !element || !model || !position) {
    return { presence }
  }
  const { lineNumber: line, column } = position
  presence.caret = { line, column }
  if (editing) {
    const start = Math.max(0, column - 1 - Math.floor(LIVE_PREVIEW_LIMIT / 2))
    presence.preview = model.getLineContent(line).slice(start, start + LIVE_PREVIEW_LIMIT)
  }
  return {
    presence,
    anchor: {
      element,
      locate: (pos) => {
        if (model.isDisposed() || pos.line > model.getLineCount()) {
          return null
        }
        const actual = model.validatePosition({ lineNumber: pos.line, column: pos.column })
        const point = ed.getScrolledVisiblePosition(actual)
        if (
          !point ||
          point.top < 0 ||
          point.top + point.height > element.clientHeight ||
          point.left < ed.getLayoutInfo().contentLeft ||
          point.left >= element.clientWidth
        ) {
          return null
        }
        return point
      },
      hit: (x, y) => {
        const hit = ed.getTargetAtClientPoint(x, y)?.position
        return hit ? { line: hit.lineNumber, column: hit.column } : undefined
      },
      listen: (refresh) => {
        const handles = [
          ed.onDidChangeCursorPosition(refresh),
          ed.onDidChangeModelContent(refresh),
          ed.onDidScrollChange(refresh),
          ed.onDidLayoutChange(refresh)
        ]
        return () => handles.forEach((handle) => handle.dispose())
      }
    }
  }
}

function promptView(worktreeId: string, tabId: string, root?: Element | null): LiveView {
  const field = root?.querySelector<HTMLElement>(
    '[data-composer-field] [data-native-chat-prompt-editor="true"]'
  )
  const presence: LivePresence = { worktreeId, surface: { kind: 'chat', tabId } }
  if (
    field &&
    field.checkVisibility({ visibilityProperty: true }) &&
    field.contains(document.activeElement)
  ) {
    const prompt = field.innerText
    const start = Math.max(0, prompt.length - LIVE_PREVIEW_LIMIT)
    presence.preview = prompt.slice(start)
    const selection = document.getSelection()
    if (selection?.focusNode && field.contains(selection.focusNode)) {
      const before = document.createRange()
      before.selectNodeContents(field)
      before.setEnd(selection.focusNode, selection.focusOffset)
      const offset = before.toString().length - start
      if (offset >= 0) {
        presence.caret = { line: 1, column: Math.min(presence.preview.length, offset) + 1 }
      }
    }
  }
  return { presence }
}

/** Local, SSH and joined clients have different server IDs. Resolve locally and send only daemon IDs. */
function liveTabSource(host: string, unifiedTabId?: string) {
  const state = useAppStore.getState()
  const worktreeId = state.activeWorktreeId
  if (!worktreeId) {
    return null
  }
  const tab = unifiedTabId
    ? state.unifiedTabsByWorktree[worktreeId]?.find((entry) => entry.id === unifiedTabId)
    : selectFrontTab(state)
  if (!tab || tab.worktreeId !== worktreeId) {
    return null
  }
  const hostId = state.activeWorkspaceExecutionHostId ?? tab.executionHostId
  if (hostId && tab.executionHostId && tab.executionHostId !== hostId) {
    return null
  }
  const target = runtimeTargetForWorkspaceOwner(state, { workspaceId: worktreeId, hostId })
  if (!target || (target.kind === 'local' ? LOCAL_LIVE_HOST : target.environmentId) !== host) {
    return null
  }
  const id = tab.entityId
  if (tab.contentType === 'agent-session' || tab.contentType === 'terminal') {
    return { kind: tab.contentType, worktreeId, tab } as const
  }
  if (tab.contentType === 'editor' || tab.contentType === 'diff') {
    const file = firstOpenFileById(state.openFiles, id)
    const root = state.getKnownWorktreeById(worktreeId, hostId)?.path
    if (
      !root ||
      !file ||
      file.worktreeId !== worktreeId ||
      file.isUntitled ||
      file.externalSshTargetId ||
      file.terminalArtifactGrantId ||
      (resolveEditorModelOwner(file, state).environmentId ?? LOCAL_LIVE_HOST) !== host
    ) {
      return null
    }
    const path = relativePathInsideRoot(root, file.filePath)
    if (!path || path.length > 4096) {
      return null
    }
    const found = liveSurfaceFor(worktreeId, id)
    return {
      kind: 'file',
      worktreeId,
      path,
      editing: file.isDirty,
      editor: found?.kind === 'file' ? found.editor : undefined
    } as const
  }
  return null
}

/** Resolve the clicked tab even when it has no visible pane. Never read a draft for a mention. */
export function liveTabLocation(host: string, unifiedTabId?: string): LiveTabLocation | null {
  const source = liveTabSource(host, unifiedTabId)
  if (!source) {
    return null
  }
  const { worktreeId } = source
  if (source.kind === 'file') {
    const line = source.editor?.getPosition()?.lineNumber
    return {
      worktreeId,
      surface: { kind: 'file', path: source.path },
      caret: line ? { line } : undefined
    }
  }
  const { tab } = source
  return {
    worktreeId,
    surface:
      source.kind === 'agent-session'
        ? { kind: 'chat', tabId: tab.entityId }
        : {
            kind: 'terminal',
            tabId: sharedTabId(tab.entityId),
            title: (tab.customLabel || tab.label).slice(0, 128)
          }
  }
}

export function frontLiveView(host: string): LiveView | null {
  const source = liveTabSource(host)
  if (!source) {
    return null
  }
  const { worktreeId } = source
  if (source.kind === 'file') {
    return fileView(worktreeId, source.path, source.editing, source.editor)
  }
  const { tab } = source
  const id = tab.entityId
  if (source.kind === 'agent-session') {
    return promptView(
      worktreeId,
      id,
      document.querySelector(
        `[data-structured-agent-session-overlay-tab-id="${CSS.escape(tab.id)}"]`
      )
    )
  }
  const found = liveSurfaceFor(worktreeId, id)
  const pane = found?.kind === 'terminal' ? found.manager.getActivePane() : null
  if (!pane) {
    return null
  }
  const chat = pane.container.querySelector('.native-chat-pane-shell')
  return chat
    ? promptView(worktreeId, sharedTabId(id), chat)
    : terminalView(worktreeId, sharedTabId(id), tab.customLabel || tab.label, pane)
}

export function sameLiveSurface(a: LivePresence, b: LivePresence): boolean {
  if (a.worktreeId !== b.worktreeId) {
    return false
  }
  const left = a.surface
  const right = b.surface
  if (left.kind === 'file' && right.kind === 'file') {
    return left.path === right.path
  }
  return (
    left.kind === 'terminal' &&
    right.kind === 'terminal' &&
    left.tabId === right.tabId &&
    left.leafId === right.leafId
  )
}
