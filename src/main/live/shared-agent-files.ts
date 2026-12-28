import { getAppEnvironment, hasAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { isPathInsideOrEqual } from '#shared/file-access/cross-platform-path'
import { APP_FLAVOR } from '#shared/live/app-flavor'

/** Whether this app may edit an agent's config at this path: its own copies, never the user's. */
export function mayWriteAgentConfig(path: string): boolean {
  return (
    APP_FLAVOR.ownsSharedFiles ||
    (hasAppEnvironment() && isPathInsideOrEqual(getAppEnvironment().getPath('userData'), path))
  )
}
