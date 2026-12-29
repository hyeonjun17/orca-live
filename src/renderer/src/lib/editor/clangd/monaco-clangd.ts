import type * as monaco from 'monaco-editor'
import {
  CLANGD_MAX_CHARS,
  type ClangdEvent,
  type ClangdQuery,
  type ClangdRange,
  type ClangdReply
} from '#shared/rpc-contract/filesystem/clangd'
import { resolveEditorModelOwner } from '@/lib/editor/monaco/editor-model-owner'
import { useAppStore } from '@/store'
import { firstOpenFileById } from '@/store/slices/editor/tabs/workspace-editor-files'
import type { ClangdSession } from './clangd-session'

type Model = monaco.editor.ITextModel
const MARKER_OWNER = 'orca-clangd'
const bindings = new WeakMap<Model, ReturnType<typeof bindDocument>>()
let nextVersion = 0

function rangeOf(range: ClangdRange): monaco.IRange {
  return {
    startLineNumber: range.line,
    startColumn: range.column,
    endLineNumber: range.endLine,
    endColumn: range.endColumn
  }
}

function bindDocument(
  api: typeof monaco,
  model: Model,
  session: ClangdSession,
  relativePath: string
) {
  const markers = api.MarkerSeverity
  const severity = [markers.Error, markers.Error, markers.Warning, markers.Info, markers.Hint]
  let timer: ReturnType<typeof setTimeout> | undefined
  let disposed = false
  let sent = 0
  let version = 0
  let inFlight: Promise<ClangdReply> | undefined
  const current = () => !disposed && !model.isDisposed() && model.getVersionId() === sent
  const clear = () => {
    if (!model.isDisposed()) {
      api.editor.setModelMarkers(model, MARKER_OWNER, [])
    }
  }
  const receive = (event: Extract<ClangdEvent, { type: 'diagnostics' }>) => {
    if (event.relativePath !== relativePath || event.version !== version || !current()) {
      return
    }
    api.editor.setModelMarkers(
      model,
      MARKER_OWNER,
      event.diagnostics.map((d) => ({
        ...rangeOf(d),
        severity: severity[d.severity] ?? markers.Error,
        message: d.message,
        source: 'clangd'
      }))
    )
  }
  async function sync(): Promise<void> {
    clearTimeout(timer)
    while (inFlight) {
      await inFlight
    }
    if (disposed || model.isDisposed() || model.getValueLength() > CLANGD_MAX_CHARS) {
      return
    }
    if (current()) {
      return
    }
    version = ++nextVersion
    sent = model.getVersionId()
    const request = session.send({ kind: 'sync', relativePath, version, text: model.getValue() })
    inFlight = request
    try {
      await request
    } catch (error) {
      sent = 0
      throw error
    } finally {
      inFlight = undefined
    }
  }
  const refresh = () => {
    void sync().catch(() => {})
  }
  session.diagnostics.add(receive)
  const change = model.onDidChangeContent(() => {
    clear()
    clearTimeout(timer)
    timer = setTimeout(refresh, 300)
  })
  refresh()
  return {
    users: 1,
    session,
    query: async (
      kind: ClangdQuery['kind'],
      position: monaco.IPosition,
      token: monaco.CancellationToken,
      includeDeclaration?: boolean
    ): Promise<ClangdReply | null> => {
      const revision = model.getVersionId()
      const controller = new AbortController()
      const sub = token.onCancellationRequested(() => controller.abort())
      try {
        await sync()
        if (token.isCancellationRequested || !current() || revision !== sent) {
          return null
        }
        const reply = await session.send(
          {
            kind,
            relativePath,
            version,
            line: position.lineNumber - 1,
            character: position.column - 1,
            includeDeclaration
          },
          controller.signal
        )
        return !token.isCancellationRequested && current() && revision === sent ? reply : null
      } catch {
        return null
      } finally {
        sub.dispose()
      }
    },
    dispose: () => {
      disposed = true
      session.diagnostics.delete(receive)
      clearTimeout(timer)
      change.dispose()
      clear()
      if (version) {
        const close = () => session.send({ kind: 'close', relativePath, version })
        void (inFlight ? inFlight.then(close, close) : close()).catch(() => {})
      }
    }
  }
}

export function attachClangdModel(
  api: typeof monaco,
  model: Model,
  fileId: string,
  session: ClangdSession
): () => void {
  const state = useAppStore.getState()
  const file = firstOpenFileById(state.openFiles, fileId)
  if (
    !file ||
    file.worktreeId !== session.worktreeId ||
    file.mode !== 'edit' ||
    file.externalSshTargetId ||
    file.terminalArtifactGrantId ||
    file.isUntitled ||
    !file.relativePath ||
    (model.getLanguageId() !== 'c' && model.getLanguageId() !== 'cpp') ||
    resolveEditorModelOwner(file, state).environmentId !== session.environmentId
  ) {
    return () => {}
  }
  const existing = bindings.get(model)
  if (existing && existing.session !== session) {
    existing.dispose()
  }
  const binding =
    existing?.session === session ? existing : bindDocument(api, model, session, file.relativePath)
  if (binding === existing) {
    binding.users++
  }
  bindings.set(model, binding)
  return () => {
    if (--binding.users === 0 && bindings.get(model) === binding) {
      bindings.delete(model)
      binding.dispose()
    }
  }
}

export function hasClangdModel(model: Model): boolean {
  return bindings.has(model)
}

export async function clangdLocations(
  model: Model,
  kind: 'definition' | 'references',
  position: monaco.IPosition,
  token: monaco.CancellationToken,
  includeDeclaration?: boolean
) {
  const reply = await bindings.get(model)?.query(kind, position, token, includeDeclaration)
  return reply?.kind === 'locations' && reply.targets.length ? reply.targets : null
}

export async function clangdHover(
  model: Model,
  position: monaco.IPosition,
  token: monaco.CancellationToken
): Promise<monaco.languages.Hover | null> {
  const reply = await bindings.get(model)?.query('hover', position, token)
  if (reply?.kind !== 'hover' || !reply.text) {
    return null
  }
  // The server returns plain text from project comments. Keep it literal in Monaco's Markdown renderer.
  const value = reply.text
    .split(/\r?\n/)
    .map((line) => `    ${line}`)
    .join('\n')
  return { contents: [{ value, isTrusted: false, supportHtml: false }] }
}

export function installClangdCompletion(api: typeof monaco): monaco.IDisposable {
  const K = api.languages.CompletionItemKind
  const kinds = [
    K.Text,
    K.Text,
    K.Method,
    K.Function,
    K.Constructor,
    K.Field,
    K.Variable,
    K.Class,
    K.Interface,
    K.Module,
    K.Property,
    K.Unit,
    K.Value,
    K.Enum,
    K.Keyword,
    K.Snippet,
    K.Color,
    K.File,
    K.Reference,
    K.Folder,
    K.EnumMember,
    K.Constant,
    K.Struct,
    K.Event,
    K.Operator,
    K.TypeParameter
  ]

  return api.languages.registerCompletionItemProvider(['c', 'cpp'], {
    triggerCharacters: ['.', '>', ':'],
    async provideCompletionItems(model, position, _context, token) {
      const reply = await bindings.get(model)?.query('completion', position, token)
      if (reply?.kind !== 'completion') {
        return undefined
      }
      const word = model.getWordUntilPosition(position)
      const range = new api.Range(
        position.lineNumber,
        word.startColumn,
        position.lineNumber,
        word.endColumn
      )
      return {
        incomplete: reply.incomplete,
        suggestions: reply.items.map((item) => ({
          label: item.label,
          detail: item.detail,
          filterText: item.filterText,
          sortText: item.sortText,
          insertText: item.insertText,
          kind: kinds[item.kind ?? 0] ?? K.Text,
          range: item.range ? rangeOf(item.range) : range
        }))
      }
    }
  })
}
