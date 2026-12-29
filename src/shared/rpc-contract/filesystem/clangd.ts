import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const CLANGD_MAX_CHARS = 512 * 1024

export const ClangdRequest = lazyZodSchema(() => {
  const document = z.object({
    relativePath: z.string().min(1).max(4096),
    version: z.number().int().positive()
  })
  return z.object({
    sessionId: z.string().min(1).max(100),
    action: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('stop') }),
      document.extend({ kind: z.literal('close') }),
      document.extend({ kind: z.literal('sync'), text: z.string().max(CLANGD_MAX_CHARS) }),
      document.extend({
        kind: z.enum(['definition', 'references', 'hover', 'completion']),
        line: z.number().int().nonnegative(),
        character: z.number().int().nonnegative(),
        includeDeclaration: z.boolean().optional()
      })
    ])
  })
})

export type ClangdAction = z.infer<typeof ClangdRequest>['action']
export type ClangdQuery = Extract<ClangdAction, { line: number }>
export type ClangdRange = { line: number; column: number; endLine: number; endColumn: number }
export type ClangdTarget = ClangdRange & { filePath: string; relativePath: string }
export type ClangdDiagnostic = ClangdRange & { message: string; severity: number }
export type ClangdCompletion = {
  label: string
  insertText: string
  detail?: string
  sortText?: string
  filterText?: string
  kind?: number
  range?: ClangdRange
}
export type ClangdReply =
  | { kind: 'ok' }
  | { kind: 'hover'; text: string }
  | { kind: 'locations'; targets: ClangdTarget[] }
  | { kind: 'completion'; items: ClangdCompletion[]; incomplete: boolean }

export type ClangdStopReason =
  | 'idle'
  | 'stopped'
  | 'missing'
  | 'busy'
  | 'failed'
  | 'unsupported'
  | 'access'
export type ClangdEvent =
  | { type: 'ready'; sessionId: string }
  | { type: 'diagnostics'; relativePath: string; version: number; diagnostics: ClangdDiagnostic[] }
  | { type: 'end'; reason: ClangdStopReason }
