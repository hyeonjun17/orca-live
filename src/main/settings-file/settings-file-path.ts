import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { DEFAULT_LOCAL_ORCA_PROFILE_ID } from '#shared/orca-profiles/orca-profiles'
import { SETTINGS_FILE_NAME } from '#shared/settings/settings-file/settings-file-types'
import { getOrcaProfileDirectory } from '../orca-profiles/profile-storage-paths'
import { APP_FLAVOR } from '#shared/live/app-flavor'

function defaultUserDataPath(home: string): string | null {
  if (process.platform === 'darwin') {
    return join(home, 'Library', 'Application Support', APP_FLAVOR.userDataDir)
  }
  if (process.platform === 'win32') {
    return process.env.APPDATA ? join(process.env.APPDATA, APP_FLAVOR.userDataDir) : null
  }
  return join(process.env.XDG_CONFIG_HOME || join(home, '.config'), APP_FLAVOR.userDataDir)
}

/**
 * The installed app uses ~/.orca/settings.json, beside keybindings.json. Dev builds and custom data
 * folders keep their own file, so running one never edits the user's settings. So does each extra
 * Orca profile, whose settings are separate from the default profile's.
 */
export function resolveSettingsFilePath(
  userDataPath: string,
  profileId: string = DEFAULT_LOCAL_ORCA_PROFILE_ID,
  home = homedir()
): string {
  if (profileId !== DEFAULT_LOCAL_ORCA_PROFILE_ID) {
    return join(getOrcaProfileDirectory(profileId, userDataPath), SETTINGS_FILE_NAME)
  }
  const installed = defaultUserDataPath(home)
  const comparable = (path: string): string =>
    process.platform === 'linux' ? resolve(path) : resolve(path).toLowerCase()
  return installed !== null && comparable(installed) === comparable(userDataPath)
    ? join(home, APP_FLAVOR.homeDir, SETTINGS_FILE_NAME)
    : join(userDataPath, SETTINGS_FILE_NAME)
}
