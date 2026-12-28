import { useEffect } from 'react'
import type { editor } from 'monaco-editor'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'

type Surface =
  | { kind: 'terminal'; worktreeId: string; id: string; manager: PaneManager }
  | { kind: 'file'; worktreeId: string; id: string; editor: editor.IStandaloneCodeEditor }

const mounted = new Set<Surface>()
const listeners = new Set<() => void>()

function changed(): void {
  for (const notify of listeners) {
    notify()
  }
}

function track(surface: Surface): () => void {
  mounted.add(surface)
  changed()
  return () => {
    mounted.delete(surface)
    changed()
  }
}

export function useLiveTerminal(worktreeId: string, id: string, manager: PaneManager | null): void {
  useEffect(() => {
    if (manager) {
      return track({ kind: 'terminal', worktreeId, id, manager })
    }
    return undefined
  }, [worktreeId, id, manager])
}

export function useLiveEditor(
  worktreeId: string | undefined,
  id: string,
  editor: editor.IStandaloneCodeEditor | null
): void {
  useEffect(() => {
    if (worktreeId && editor) {
      return track({ kind: 'file', worktreeId, id, editor })
    }
    return undefined
  }, [worktreeId, id, editor])
}

export function onLiveSurfaceChange(notify: () => void): () => void {
  listeners.add(notify)
  return () => listeners.delete(notify)
}

export function liveSurfaceFor(worktreeId: string, id: string): Surface | undefined {
  for (const surface of mounted) {
    if (surface.worktreeId !== worktreeId || surface.id !== id) {
      continue
    }
    const element =
      surface.kind === 'terminal'
        ? surface.manager.getActivePane()?.container
        : surface.editor.getDomNode()
    if (element?.checkVisibility({ visibilityProperty: true })) {
      return surface
    }
  }
  return undefined
}
