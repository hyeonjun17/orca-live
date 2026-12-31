import type * as Monaco from 'monaco-editor'
import { PIERRE_TOKEN_PREFIX } from '../editor/appearance/plugin-monaco-token-rules'
import { ensurePierreThemes, PIERRE_TOKEN_TO_SCOPE } from './markdown-monaco-theme-rules'

function diffScope(name: string): string {
  // Pierre calls hunk headers attributes and file operations labels.
  const token = name === 'attribute' || name === 'label' ? 'keyword' : name
  const scope = PIERRE_TOKEN_TO_SCOPE.get(token)
  return scope ? `${PIERRE_TOKEN_PREFIX}${scope}` : 'source.diff'
}

export function registerDiffLanguage(monaco: Pick<typeof Monaco, 'languages' | 'editor'>): void {
  monaco.languages.register({
    id: 'diff',
    extensions: ['.diff', '.patch'],
    aliases: ['Diff', 'Patch']
  })
  monaco.languages.registerTokensProviderFactory('diff', {
    async create() {
      const [{ createPierreTokensProvider, readPierreLineTokens }] = await Promise.all([
        import('./pierre-token-provider'),
        ensurePierreThemes(monaco)
      ])
      return createPierreTokensProvider('diff', diffScope, (tokenizer, index, line, names) => {
        // Pierre splits the sign from the change, including on empty added or removed lines.
        if (line.startsWith('+') || line.startsWith('-')) {
          return [
            { startIndex: 0, scopes: diffScope(line[0] === '+' ? 'diff.plus' : 'diff.minus') }
          ]
        }
        return readPierreLineTokens(tokenizer, index, names, diffScope)
      })
    }
  })
}
