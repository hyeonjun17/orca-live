import React, { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { joinLiveSession, liveErrorText, startLiveSession } from './live-session-actions'
import { LiveSessionCard } from './LiveSessionCard'
import { refollowLiveHosts } from './live-session-connections'
import { readLiveName, saveLiveName, useLiveSessionStore } from './live-session-store'
import type { LiveHost } from './use-live-hosts'
import { useLiveAction } from './use-live-action'

function NameField(): React.JSX.Element {
  const t = useTranslate()
  const [name, setName] = useState(readLiveName)
  const save = (): void => {
    if (name.trim() !== readLiveName()) {
      saveLiveName(name)
      refollowLiveHosts()
    }
  }
  return (
    <div className="flex items-center gap-2">
      <Label htmlFor="live-name" className="shrink-0 text-xs">
        {t('live.panel.name', 'Your name')}
      </Label>
      <Input
        id="live-name"
        value={name}
        maxLength={60}
        placeholder={t('live.panel.namePlaceholder', 'Shown to the other person')}
        className="h-7 text-xs md:text-xs"
        onChange={(event) => setName(event.target.value)}
        onBlur={save}
      />
    </div>
  )
}

function StartRow({ host }: { host: LiveHost }): React.JSX.Element {
  const t = useTranslate()
  const { busy, error, run } = useLiveAction()
  return (
    <li className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate text-xs">{host.name}</span>
        <Button
          size="xs"
          variant="secondary"
          disabled={busy}
          onClick={() => run(() => startLiveSession(host.key))}
        >
          {t('live.panel.start', 'Start Live Session')}
        </Button>
      </div>
      {error ? <p className="text-2xs text-destructive">{error}</p> : null}
    </li>
  )
}

function JoinForm(): React.JSX.Element {
  const t = useTranslate()
  const pending = useLiveSessionStore((store) => store.pendingInvite)
  const [typed, setTyped] = useState('')
  const [failure, setFailure] = useState<string | null>(null)
  const [joining, setJoining] = useState(false)
  const invite = pending ?? typed

  const join = async (): Promise<void> => {
    setJoining(true)
    setFailure(null)
    try {
      const name = await joinLiveSession(invite.trim())
      useLiveSessionStore.setState({ pendingInvite: null })
      setTyped('')
      toast.success(t('live.panel.joined', 'Joined {{name}}', { name }))
    } catch (error) {
      setFailure(liveErrorText(error))
    } finally {
      setJoining(false)
    }
  }

  return (
    <form
      className="space-y-1.5"
      onSubmit={(event) => {
        event.preventDefault()
        void join()
      }}
    >
      <Label htmlFor="live-invite" className="text-xs">
        {t('live.panel.joinTitle', 'Join with an invite')}
      </Label>
      <div className="flex items-center gap-2">
        <Input
          id="live-invite"
          value={invite}
          placeholder={t('live.panel.invitePlaceholder', 'orca-live://join?code=…')}
          className="h-7 font-mono text-xs md:text-xs"
          onChange={(event) => {
            setTyped(event.target.value)
            setFailure(null)
            useLiveSessionStore.setState({ pendingInvite: null })
          }}
        />
        <Button type="submit" size="xs" disabled={joining || !invite.trim()}>
          {t('live.panel.join', 'Join')}
        </Button>
      </div>
      {failure ? <p className="text-2xs text-destructive">{failure}</p> : null}
    </form>
  )
}

export function LiveSessionPanel({ hosts }: { hosts: LiveHost[] }): React.JSX.Element {
  const t = useTranslate()
  const running = hosts.filter(({ session }) => session)
  const idle = hosts.filter(({ session, joined }) => !session && !joined)
  return (
    <div className="divide-y divide-border text-xs">
      <div className="space-y-2 px-3 py-2.5">
        <h2 className="text-xs font-semibold">{t('live.panel.title', 'Live session')}</h2>
        <NameField />
      </div>
      {running.map((host) => (
        <LiveSessionCard key={host.key} host={host} />
      ))}
      {idle.length > 0 ? (
        <div className="space-y-2 px-3 py-2.5">
          <p className="text-2xs text-muted-foreground">
            {t(
              'live.panel.startHelp',
              'For remote work, choose the SSH server on your tailnet. Your guest can see all projects on that host, the line you’re editing and your chat drafts.'
            )}
          </p>
          <ul className="space-y-1.5">
            {idle.map((host) => (
              <StartRow key={host.key} host={host} />
            ))}
          </ul>
        </div>
      ) : null}
      <div className="px-3 py-2.5">
        <JoinForm />
      </div>
    </div>
  )
}
