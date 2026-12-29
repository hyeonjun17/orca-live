import { realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type {
  CompletionItem,
  Hover,
  Location,
  LocationLink,
  Range
} from 'vscode-languageserver-protocol'
import type {
  ClangdCompletion,
  ClangdRange,
  ClangdTarget
} from '#shared/rpc-contract/filesystem/clangd'

export function insideProject(root: string, path: string): string | null {
  const name = relative(root, path)
  return !name || name === '..' || name.startsWith(`..${sep}`) || isAbsolute(name)
    ? null
    : name.split(sep).join('/')
}

export function editorRange({ start, end }: Range): ClangdRange {
  return {
    line: start.line + 1,
    column: start.character + 1,
    endLine: end.line + 1,
    endColumn: end.character + 1
  }
}

export function hoverText(hover: Hover | null): string {
  if (!hover) {
    return ''
  }
  const blocks = Array.isArray(hover.contents) ? hover.contents : [hover.contents]
  return blocks
    .map((block) => (typeof block === 'string' ? block : block.value))
    .join('\n\n')
    .slice(0, 16384)
}

export function editorCompletion(item: CompletionItem): ClangdCompletion {
  const edit = item.textEdit
  const range = edit && ('range' in edit ? edit.range : edit.insert)
  return {
    label: item.label.trim(),
    insertText: edit?.newText ?? item.insertText ?? item.label.trim(),
    detail: item.detail,
    sortText: item.sortText,
    filterText: item.filterText,
    kind: item.kind,
    ...(range ? { range: editorRange(range) } : {})
  }
}

// The editor can follow only catalogued project files, never arbitrary file URIs returned by clangd.
export async function editorLocations(
  root: string,
  displayRoot: string,
  locations: Location | (Location | LocationLink)[] | null
): Promise<ClangdTarget[]> {
  const hits = Array.isArray(locations) ? locations : locations ? [locations] : []
  const files = new Map<string, Promise<string | null>>()
  async function resolveLocation(uri: string): Promise<string | null> {
    try {
      const path = fileURLToPath(uri)
      const name = insideProject(root, path)
      return name && insideProject(root, await realpath(path)) ? name : null
    } catch {
      return null
    }
  }
  const results = await Promise.all(
    hits.slice(0, 200).map(async (hit) => {
      const uri = 'uri' in hit ? hit.uri : hit.targetUri
      let resolved = files.get(uri)
      if (!resolved) {
        resolved = resolveLocation(uri)
        files.set(uri, resolved)
      }
      const relativePath = await resolved
      if (!relativePath) {
        return null
      }
      return {
        filePath: join(displayRoot, relativePath),
        relativePath,
        ...editorRange('range' in hit ? hit.range : hit.targetSelectionRange)
      }
    })
  )
  return results.filter((target) => target !== null)
}
