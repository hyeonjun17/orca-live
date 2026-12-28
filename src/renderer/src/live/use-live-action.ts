import { useEffect, useRef, useState } from 'react'
import { liveErrorText } from './live-session-actions'

/** Runs one of a card's actions at a time and keeps its failure beside the button. */
export function useLiveAction(): {
  busy: boolean
  error: string | null
  clearError: () => void
  run: (action: () => Promise<unknown>) => void
} {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const run = (action: () => Promise<unknown>): void => {
    setBusy(true)
    setError(null)
    void action()
      .catch((failure: unknown) => {
        if (mounted.current) {
          setError(liveErrorText(failure))
        }
      })
      .finally(() => {
        if (mounted.current) {
          setBusy(false)
        }
      })
  }
  return { busy, error, run, clearError: () => setError(null) }
}
