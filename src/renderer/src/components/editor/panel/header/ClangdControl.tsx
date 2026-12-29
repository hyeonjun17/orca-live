import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { startClangd, useClangdStore } from '@/lib/editor/clangd/clangd-session'
import { resolveEditorModelOwner } from '@/lib/editor/monaco/editor-model-owner'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { useLiveEditorReadOnly } from '@/live/live-session-store'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { useAppStoreFields } from '@/store/use-app-store-keys'

export function ClangdControl({ file }: { file: OpenFile }): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const environmentId = useAppStoreFields(
    workspaceOwnerKeys,
    (state) => resolveEditorModelOwner(file, state).environmentId
  )
  const watching = useLiveEditorReadOnly(file.worktreeId, environmentId)
  const session = useClangdStore((s) => s.session)
  const active = session?.environmentId === environmentId && session.worktreeId === file.worktreeId
  const status = active
    ? session.ready
      ? t('editor.clangd.running', 'Running')
      : t('editor.clangd.starting', 'Starting…')
    : t('editor.clangd.off', 'Off')
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="xs"
          aria-label={t('editor.clangd.status', 'clangd · {{status}}', { status })}
          data-clangd-state={active ? (session.ready ? 'running' : 'starting') : 'off'}
        >
          {active && (
            <span
              aria-hidden
              className={
                session.ready
                  ? 'size-1.5 rounded-full bg-status-success'
                  : 'size-1.5 rounded-full bg-muted-foreground'
              }
            />
          )}
          {t('editor.clangd.label', 'clangd')}
        </Button>
      </PopoverTrigger>
      <PopoverContent side="bottom" align="end" sideOffset={6} className="w-76">
        <div className="space-y-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium">{t('editor.clangd.title', 'C/C++ · clangd')}</span>
            <span className="text-muted-foreground">{status}</span>
          </div>
          <p className="text-muted-foreground">
            {watching
              ? t('editor.clangd.access', 'clangd requires Work or Full Control access.')
              : active
                ? t(
                    'editor.clangd.private',
                    'Only you use this language server. It stops after 5 minutes of inactivity.'
                  )
                : t(
                    'editor.clangd.trust',
                    'Run clangd on the project host for C/C++ navigation, completion and diagnostics. It reads project settings and your unsaved code. Start it only for projects you trust.'
                  )}
          </p>
          {!active && session && !watching && (
            <p>
              {t(
                'editor.clangd.switch',
                'Starting here stops your other clangd session in this window.'
              )}
            </p>
          )}
          {(!watching || active) && (
            <div className="flex justify-end">
              <Button
                size="xs"
                variant={active ? 'secondary' : 'default'}
                onClick={() => {
                  setOpen(false)
                  if (active) {
                    session.stop()
                  } else {
                    startClangd(file.worktreeId, environmentId)
                  }
                }}
              >
                {active
                  ? t('editor.clangd.stop', 'Stop clangd')
                  : t('editor.clangd.start', 'Start clangd')}
              </Button>
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}
