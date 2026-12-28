import { win32 } from 'node:path'
import { APP_FLAVOR } from '#shared/live/app-flavor'

export function isOrcaDevProfile(env: NodeJS.ProcessEnv): boolean {
  const path = env.ORCA_USER_DATA_PATH
  if (!path) {
    return false
  }
  if (path === env.ORCA_DEV_USER_DATA_PATH) {
    return true
  }

  // Match the shared and per-worktree profiles from dev-instance-isolation on either separator.
  const name = win32.basename(path)
  return (
    name === APP_FLAVOR.devUserDataDir ||
    (win32.basename(win32.dirname(path)) === `${APP_FLAVOR.devUserDataDir}-wt` &&
      /^[\da-f]{10}$/.test(name))
  )
}
