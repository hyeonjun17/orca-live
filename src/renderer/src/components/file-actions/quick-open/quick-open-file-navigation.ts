import {
  prepareQuickOpenFiles,
  rankQuickOpenFiles
} from '../../../../../shared/quick-open/quick-open-path-search'
import { statUserOpenedPath } from '@/lib/files/access/user-opened-local-path'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import { lineRevealNeedsSourceView } from '@/lib/editor/view-state/markdown-view-modes'
import { joinPath, getRelativePathInsideRoot } from '@/lib/path'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { useAppStore } from '@/store'
import { isMissingRuntimePathError } from '@/runtime/files/metadata/runtime-file-metadata-client'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import type { RuntimeTerminalPathResolution } from '../../../../../shared/terminal/runtime-terminal-file-path'
import { resolveWslRepoWorktreeBasePath } from '../../../../../shared/file-access/wsl-paths'
import {
  isQuickOpenAbsolutePath,
  type QuickOpenQueryTarget
} from '../../../../../shared/quick-open/quick-open-query-target'
import { hostAbsentRefusal } from '@/lib/files/open/host-file-refusal'
import { hostSavesGrantedFiles } from '@/runtime/files/grants/runtime-terminal-artifact-grant'
import { scheduleEditorLineReveal } from '@/store/slices/editor/focus/editor-focus-reveal'
import {
  captureFileExplorerOperationGuard,
  getFileExplorerOperationOwner,
  getFileExplorerOwnerUnresolvedMessage
} from '@/lib/files/explorer/file-explorer-operation-owner'
import { translate } from '@/i18n/i18n'

function isLiteralQuickOpenSelection(
  selectedPath: string,
  navigation: QuickOpenQueryTarget,
  rawQuery?: string
): boolean {
  const literalQuery = rawQuery?.trim().replace(/\\/g, '/')
  const normalizedSelection = selectedPath.replace(/\\/g, '/')
  return Boolean(
    literalQuery &&
    (normalizedSelection === literalQuery ||
      normalizedSelection.endsWith(`/${literalQuery}`) ||
      (navigation.line !== undefined &&
        normalizedSelection.endsWith(literalQuery.slice(navigation.pathQuery.length)) &&
        rankQuickOpenFiles(literalQuery, prepareQuickOpenFiles([normalizedSelection]), 1).length >
          0))
  )
}

export async function openQuickOpenFile(
  selectedPath: string,
  worktreeId: string,
  root: string,
  navigation: QuickOpenQueryTarget,
  rawQuery?: string,
  assertInteractionCurrent: () => void = () => {},
  /** Runs in the open's own tick, so a dialog drops its focus trap before the editor takes focus. */
  onOpened: () => void = () => {}
): Promise<void> {
  const guard = captureFileExplorerOperationGuard(
    worktreeId,
    getFileExplorerOperationOwner(worktreeId)
  )
  const assertCurrent = (): void => {
    guard.assertCurrent()
    assertInteractionCurrent()
  }
  assertCurrent()
  const route = guard.route
  const target = route.target
  const resolvePastedPath = (path: string): string =>
    target.kind !== 'environment' &&
    !route.connectionId &&
    window.api.platform?.get().platform === 'win32'
      ? resolveWslRepoWorktreeBasePath(root, path)
      : path
  const isAbsolute = isQuickOpenAbsolutePath(selectedPath)
  let filePath = isAbsolute ? resolvePastedPath(selectedPath) : joinPath(root, selectedPath)
  let relativePath = getRelativePathInsideRoot(filePath, root) ?? filePath
  const context = { ...route, worktreeId, worktreePath: root }
  let literalSelected = isLiteralQuickOpenSelection(selectedPath, navigation, rawQuery)
  if (isAbsolute && rawQuery && rawQuery.trim() !== selectedPath && target.kind !== 'environment') {
    try {
      const literalPath = resolvePastedPath(rawQuery.trim())
      const literalStats = await statUserOpenedPath(context, literalPath)
      assertCurrent()
      if (literalStats.isDirectory) {
        throw new Error(chooseFileNotDirectoryMessage())
      }
      filePath = literalPath
      relativePath = literalStats.escapesWorktree
        ? filePath
        : (getRelativePathInsideRoot(filePath, root) ?? filePath)
      literalSelected = true
    } catch (error) {
      if (!isMissingRuntimePathError(error)) {
        throw error
      }
    }
  }
  let terminalArtifactGrantId: string | undefined
  let grantReadOnly = false
  let fileWorktreeId = worktreeId
  if (target.kind === 'environment' && isAbsolute) {
    // Live files belong to their shared project, even when Quick Open started in another one.
    const joined = useAppStore
      .getState()
      .runtimeEnvironments.some(
        (row) => row.id === target.environmentId && row.source === 'live-session'
      )
    const resolvePath = (pathText: string): Promise<RuntimeTerminalPathResolution> =>
      callRuntimeRpc(target, 'files.resolveTerminalPath', {
        worktree: toRuntimeWorktreeSelector(worktreeId),
        pathText,
        forSave: false,
        ...(joined ? { crossWorkspace: true } : {})
      })
    let literal: RuntimeTerminalPathResolution | undefined
    if (rawQuery && rawQuery.trim() !== selectedPath) {
      literal = await resolvePath(rawQuery.trim())
      assertCurrent()
      literalSelected = literal.exists
    }
    const resolved = literalSelected && literal ? literal : await resolvePath(filePath)
    assertCurrent()
    if (resolved.openTarget?.kind === 'unsupported') {
      throw new Error(resolved.openTarget.reason)
    }
    if (resolved.openTarget?.kind === 'absolute-file') {
      // Why: a host file outside its workspaces is readable only through the grant it issued.
      terminalArtifactGrantId = resolved.openTarget.grantId
      grantReadOnly =
        resolved.openTarget.readOnly === true ||
        !(await hostSavesGrantedFiles(target.environmentId))
      filePath = resolved.openTarget.absolutePath
      relativePath = filePath
    } else if (
      !resolved.exists &&
      getRelativePathInsideRoot(resolved.absolutePath ?? filePath, root) === null
    ) {
      throw await hostAbsentRefusal(target.environmentId, resolved.absolutePath ?? filePath)
    } else if (
      !resolved.exists ||
      resolved.isDirectory ||
      !resolved.absolutePath ||
      resolved.relativePath === null
    ) {
      throw new Error(
        translate(
          'auto.components.QuickOpen.hostCouldNotOpenPath',
          'The host could not open this file path.'
        )
      )
    } else {
      filePath = resolved.absolutePath
      relativePath = resolved.relativePath
      if (joined) {
        fileWorktreeId = resolved.worktree
      }
    }
  } else {
    const stats = await statUserOpenedPath(context, filePath)
    assertCurrent()
    if (stats.escapesWorktree) {
      relativePath = filePath
    }
    if (stats.isDirectory) {
      throw new Error(chooseFileNotDirectoryMessage())
    }
  }
  assertCurrent()
  if (target.kind === 'environment' && fileWorktreeId !== worktreeId) {
    const activated = activateAndRevealWorkspace(fileWorktreeId, {
      executionHostId: toRuntimeExecutionHostId(target.environmentId),
      providesInitialSurface: true
    })
    if (!activated) {
      throw new Error(getFileExplorerOwnerUnresolvedMessage())
    }
  }
  const store = useAppStore.getState()
  const opened = store.openFile(
    {
      filePath,
      relativePath,
      worktreeId: fileWorktreeId,
      runtimeEnvironmentId: target.kind === 'environment' ? target.environmentId : null,
      ...(route.connectionId && getRelativePathInsideRoot(filePath, root) === null
        ? { externalSshTargetId: route.connectionId }
        : {}),
      ...(terminalArtifactGrantId
        ? { terminalArtifactGrantId, ...(grantReadOnly ? { readOnly: true } : {}) }
        : {}),
      language: detectLanguage(filePath),
      mode: 'edit'
    },
    {
      focusEditor: true,
      requireSelectionForResult: !literalSelected && navigation.line !== undefined
    }
  )
  onOpened()
  if (!literalSelected && navigation.line !== undefined) {
    const fileId = typeof opened === 'string' ? opened : await opened
    guard.assertCurrent()
    if (!fileId) {
      return
    }
    if (lineRevealNeedsSourceView(filePath, detectLanguage(filePath))) {
      useAppStore.getState().setMarkdownViewMode(fileId, 'source')
    }
    scheduleEditorLineReveal(
      useAppStore.getState,
      filePath,
      navigation.line,
      navigation.column,
      fileId
    )
  }
}

function chooseFileNotDirectoryMessage(): string {
  return translate(
    'auto.components.QuickOpen.chooseFileNotDirectory',
    'Choose a file rather than a directory.'
  )
}
