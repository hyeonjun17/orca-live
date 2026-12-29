import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnProcess } from '@orca/process-host'
import {
  CancellationTokenSource,
  CompletionRequest,
  createProtocolConnection,
  DefinitionRequest,
  DidChangeTextDocumentNotification,
  DidCloseTextDocumentNotification,
  DidOpenTextDocumentNotification,
  HoverRequest,
  InitializedNotification,
  InitializeRequest,
  PublishDiagnosticsNotification,
  ReferencesRequest,
  type CancellationToken,
  type ProtocolConnection
} from 'vscode-languageserver-protocol/node'
import type {
  ClangdAction,
  ClangdEvent,
  ClangdQuery,
  ClangdReply
} from '#shared/rpc-contract/filesystem/clangd'
import { detectLanguage } from '#shared/editor-language/editor-language-detect'
import type { FsChangeEvent } from '#shared/file-watch/filesystem-change-event'
import { editorCompletion, editorLocations, hoverText, insideProject } from './clangd-results'
import { createKeyedTrailingEdgeCoalescer } from '../client/events/keyed-trailing-edge-coalescer'
import { ClangdDocument } from './clangd-document'

export class ClangdClient {
  private readonly child
  private readonly rpc: ProtocolConnection
  private readonly docs = new Map<string, ClangdDocument>()
  private stopped = false
  private writes = Promise.resolve()
  private readonly headerRefresh = createKeyedTrailingEdgeCoalescer(
    () => this.reparseOpenDocuments(),
    { flushMs: 250, maxWaitMs: 1500 }
  )

  constructor(
    program: string,
    private readonly root: string,
    private readonly displayRoot: string,
    private readonly emit: (event: ClangdEvent) => void,
    private readonly failed: () => void
  ) {
    this.child = spawnProcess({
      program,
      args: [
        '-j=2',
        '--background-index=false',
        '--header-insertion=never',
        '--log=error',
        '--limit-results=100'
      ],
      cwd: root,
      stdio: ['pipe', 'pipe', 'pipe']
    })
    this.child.on('error', failed)
    this.child.once('exit', failed)
    this.child.stdin.on('error', failed)
    this.child.stdout.on('error', failed)
    this.child.stderr.on('error', failed)
    this.child.stderr.resume()
    this.rpc = createProtocolConnection(this.child.stdout, this.child.stdin)
    this.rpc.onClose(failed)
    this.rpc.onNotification(
      PublishDiagnosticsNotification.type,
      ({ uri, version, diagnostics }) => {
        if (this.stopped || version === undefined) {
          return
        }
        // clangd and Node may percent-encode the same file URI differently.
        this.docs.get(fileURLToPath(uri))?.diagnose(version, diagnostics)
      }
    )
    this.rpc.listen()
  }

  async initialize(): Promise<void> {
    const timeout = setTimeout(this.failed, 12_000)
    try {
      await this.rpc.sendRequest(InitializeRequest.type, {
        processId: process.pid,
        rootUri: pathToFileURL(this.root).href,
        capabilities: {
          general: { positionEncodings: ['utf-16'] },
          textDocument: {
            hover: { contentFormat: ['plaintext'] },
            completion: { completionItem: { snippetSupport: false } },
            publishDiagnostics: { versionSupport: true }
          }
        }
      })
      await this.rpc.sendNotification(InitializedNotification.type, {})
    } finally {
      clearTimeout(timeout)
    }
  }

  filesChanged(events: FsChangeEvent[]): void {
    if (this.stopped || !this.docs.size) {
      return
    }
    const headerChanged = events.some(
      (event) =>
        event.kind === 'overflow' ||
        (!event.isDirectory &&
          [event.absolutePath, event.oldAbsolutePath].some(
            (path) => path && /\.(?:h|hh|hpp|hxx|h\+\+|inc|inl|ipp|tpp)$/i.test(path)
          ))
    )
    if (headerChanged) {
      this.headerRefresh.schedule(this.root)
    }
  }

  private reparseOpenDocuments(): void {
    // didSave alone can reuse a preamble when a header's size and second-resolution mtime match.
    for (const [path, doc] of this.docs) {
      const refresh = {
        textDocument: { uri: pathToFileURL(path).href, version: doc.version },
        contentChanges: [],
        forceRebuild: true
      }
      void this.rpc
        .sendNotification(DidChangeTextDocumentNotification.type, refresh)
        .catch(this.failed)
    }
  }

  dispose(): void {
    if (this.stopped) {
      return
    }
    this.stopped = true
    this.headerRefresh.dispose()
    this.docs.clear()
    this.rpc.dispose()
    this.child.stdin.end()
    if (this.child.exitCode === null && !this.child.signalCode) {
      this.child.kill()
      const kill = setTimeout(() => {
        if (this.child.exitCode === null && !this.child.signalCode) {
          this.child.kill('SIGKILL')
        }
      }, 1500)
      kill.unref()
      this.child.once('exit', () => clearTimeout(kill))
    }
  }

  async handle(
    action: Exclude<ClangdAction, { kind: 'stop' }>,
    signal?: AbortSignal
  ): Promise<ClangdReply> {
    const { relativePath, version } = action
    const languageId = detectLanguage(relativePath)
    if ((languageId !== 'c' && languageId !== 'cpp') || isAbsolute(relativePath)) {
      throw new Error('clangd_invalid_file')
    }
    const path = resolve(this.root, relativePath)
    if (!insideProject(this.root, path)) {
      throw new Error('clangd_invalid_file')
    }
    const uri = pathToFileURL(path).href
    if (action.kind === 'sync' || action.kind === 'close') {
      // Realpath checks must not reorder didOpen, didChange and didClose across rapid tab changes.
      const write = this.writes.then(async () => {
        if (this.stopped) {
          return
        }
        const old = this.docs.get(path)
        if (action.kind === 'close') {
          if (old?.version === version) {
            this.docs.delete(path)
            await this.rpc.sendNotification(DidCloseTextDocumentNotification.type, {
              textDocument: { uri }
            })
          }
          return
        }
        if (!old) {
          if (
            this.docs.size >= 32 ||
            !insideProject(this.root, await realpath(path)) ||
            !(await stat(path)).isFile()
          ) {
            throw new Error('clangd_invalid_file')
          }
          if (this.stopped) {
            return
          }
        }
        const doc = old ?? new ClangdDocument(relativePath, this.emit)
        if (!doc.update(version, action.text)) {
          return
        }
        this.docs.set(path, doc)
        return old
          ? this.rpc.sendNotification(DidChangeTextDocumentNotification.type, {
              textDocument: { uri, version },
              contentChanges: [{ text: action.text }]
            })
          : this.rpc.sendNotification(DidOpenTextDocumentNotification.type, {
              textDocument: { uri, languageId, version, text: action.text }
            })
      })
      this.writes = write.catch(() => {})
      await write
      return { kind: 'ok' }
    }
    await this.writes
    if (signal?.aborted || this.docs.get(path)?.version !== version) {
      return { kind: 'ok' }
    }
    const source = new CancellationTokenSource()
    const cancel = () => source.cancel()
    const deadline = setTimeout(cancel, 7000)
    signal?.addEventListener('abort', cancel, { once: true })
    try {
      const result = await this.query(uri, action, source.token)
      return this.docs.get(path)?.version === version ? result : { kind: 'ok' }
    } finally {
      clearTimeout(deadline)
      signal?.removeEventListener('abort', cancel)
      source.dispose()
    }
  }

  private async query(
    uri: string,
    action: ClangdQuery,
    token: CancellationToken
  ): Promise<ClangdReply> {
    const params = {
      textDocument: { uri },
      position: { line: action.line, character: action.character }
    }
    switch (action.kind) {
      case 'hover': {
        const hover = await this.rpc.sendRequest(HoverRequest.type, params, token)
        return { kind: 'hover', text: hoverText(hover) }
      }
      case 'completion': {
        const result = await this.rpc.sendRequest(CompletionRequest.type, params, token)
        const items = Array.isArray(result) ? result : (result?.items ?? [])
        return {
          kind: 'completion',
          items: items.slice(0, 100).map(editorCompletion),
          incomplete: !Array.isArray(result) && !!result?.isIncomplete
        }
      }
      case 'references':
      case 'definition': {
        const hits =
          action.kind === 'references'
            ? await this.rpc.sendRequest(
                ReferencesRequest.type,
                { ...params, context: { includeDeclaration: !!action.includeDeclaration } },
                token
              )
            : await this.rpc.sendRequest(DefinitionRequest.type, params, token)
        return {
          kind: 'locations',
          targets: await editorLocations(this.root, this.displayRoot, hits)
        }
      }
    }
  }
}
