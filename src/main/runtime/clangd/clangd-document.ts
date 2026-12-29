import { createHash } from 'node:crypto'
import type { Diagnostic } from 'vscode-languageserver-protocol'
import { BoundedMap } from '#shared/collections/bounded-map'
import type { ClangdDiagnostic, ClangdEvent } from '#shared/rpc-contract/filesystem/clangd'
import { editorRange } from './clangd-results'

/** Lives from didOpen to didClose in one user's clangd process. */
export class ClangdDocument {
  private readonly revisions = new BoundedMap<number, string>({ maxEntries: 32 })
  private report?: { version: number; source: string; diagnostics: ClangdDiagnostic[] }
  private revision = 0

  constructor(
    private readonly relativePath: string,
    private readonly emit: (event: ClangdEvent) => void
  ) {}

  get version(): number {
    return this.revision
  }

  update(version: number, text: string): boolean {
    if (version <= this.revision) {
      return false
    }
    this.revision = version
    this.revisions.set(version, createHash('sha256').update(text, 'utf16le').digest('hex'))
    this.publishIfCurrent()
    return true
  }

  diagnose(version: number, diagnostics: Diagnostic[]): void {
    const source = this.revisions.peek(version)
    if (!source || (this.report && version < this.report.version)) {
      return
    }
    this.report = {
      version,
      source,
      diagnostics: diagnostics.slice(0, 200).map((d) => ({
        ...editorRange(d.range),
        severity: d.severity ?? 1,
        message: d.message.slice(0, 2048)
      }))
    }
    this.publishIfCurrent()
  }

  // clangd may skip an identical parse after undo. The report can arrive on either side of the undo.
  private publishIfCurrent(): void {
    if (this.report && this.report.source === this.revisions.peek(this.revision)) {
      this.emit({
        type: 'diagnostics',
        relativePath: this.relativePath,
        version: this.revision,
        diagnostics: this.report.diagnostics
      })
    }
  }
}
