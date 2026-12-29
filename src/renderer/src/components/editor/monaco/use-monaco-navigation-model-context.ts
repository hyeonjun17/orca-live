import { useEffect } from 'react'
import type { editor } from 'monaco-editor'
import { useClangdStore } from '@/lib/editor/clangd/clangd-session'
import { attachClangdModel } from '@/lib/editor/clangd/monaco-clangd'
import { monaco } from '@/lib/editor/monaco/monaco-setup'
import { registerNavigationModelContext } from '@/lib/editor/navigation/monaco-code-navigation'

/** Keeps Monaco go-to-definition / navigation context bound to the mounted editor's active model. */
export function useMonacoNavigationModelContext(params: {
  clangdFileId?: string
  mountedEditor: editor.IStandaloneCodeEditor | null
  modelUri: string
  worktreeId: string | undefined
  filePath: string
  relativePath: string
}): void {
  const { mountedEditor, modelUri, worktreeId, filePath, relativePath, clangdFileId } = params
  const clangd = useClangdStore(({ session }) =>
    clangdFileId && session?.ready && session.worktreeId === worktreeId ? session : null
  )
  useEffect(() => {
    if (!mountedEditor || !worktreeId) {
      return
    }
    const registerCurrent = (): (() => void) => {
      const model = mountedEditor.getModel()
      if (!model) {
        return () => {}
      }
      const unregisterNav = registerNavigationModelContext(model.uri.toString(), {
        worktreeId,
        filePath,
        relativePath
      })
      const detach =
        clangd && clangdFileId && model.uri.toString() === modelUri
          ? attachClangdModel(monaco, model, clangdFileId, clangd)
          : undefined
      return () => {
        detach?.()
        unregisterNav()
      }
    }
    let unregister = registerCurrent()
    const modelSub = mountedEditor.onDidChangeModel(() => {
      unregister()
      unregister = registerCurrent()
    })
    return () => {
      modelSub.dispose()
      unregister()
    }
  }, [mountedEditor, modelUri, worktreeId, filePath, relativePath, clangd, clangdFileId])
}
