import { describe, expect, it } from 'vitest'
import type { ClangdEvent } from '#shared/rpc-contract/filesystem/clangd'
import { ClangdDocument } from './clangd-document'

const missing = {
  range: { start: { line: 0, character: 8 }, end: { line: 0, character: 9 } },
  message: "Use of undeclared identifier 'x'"
}
const invalid = 'int n = x;'
const valid = 'int n = 0;'

describe('clangd diagnostics across undo', () => {
  it('uses a late report for the restored text even if clangd skips the final revision', () => {
    const events: ClangdEvent[] = []
    const doc = new ClangdDocument('main.cpp', (event) => events.push(event))
    doc.update(1, invalid)
    doc.update(2, valid)
    doc.update(3, invalid)
    doc.diagnose(1, [missing])
    doc.diagnose(2, [])

    expect(events).toEqual([
      {
        type: 'diagnostics',
        relativePath: 'main.cpp',
        version: 3,
        diagnostics: [
          { line: 1, column: 9, endLine: 1, endColumn: 10, severity: 1, message: missing.message }
        ]
      }
    ])
  })

  it('restores an existing report only for identical text and protects a newer result', () => {
    const events: ClangdEvent[] = []
    const doc = new ClangdDocument('main.c', (event) => events.push(event))
    doc.update(1, invalid)
    doc.diagnose(1, [missing])
    doc.update(2, valid)
    doc.update(3, invalid)
    doc.update(4, valid)
    doc.diagnose(4, [])
    doc.diagnose(3, [missing])
    doc.update(5, invalid)

    expect(events).toMatchObject([
      { version: 1, diagnostics: [{ message: missing.message }] },
      { version: 3, diagnostics: [{ message: missing.message }] },
      { version: 4, diagnostics: [] }
    ])
  })

  it('rejects an earlier open document’s pending diagnostics after a close and reopen', () => {
    const events: ClangdEvent[] = []
    const reopened = new ClangdDocument('main.c', (event) => events.push(event))
    reopened.update(6, valid)
    reopened.diagnose(5, [missing])
    expect(reopened.update(4, invalid)).toBe(false)
    reopened.diagnose(6, [])

    expect(events).toEqual([
      { type: 'diagnostics', relativePath: 'main.c', version: 6, diagnostics: [] }
    ])
  })
})
