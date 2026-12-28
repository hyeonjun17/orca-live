// Orca Live runs beside an installed Orca on the same computers, so every name and place the two
// would share is chosen here.
type AppFlavor = {
  appName: string
  appId: string
  /** Under the home folder: `~/<homeDir>` holds this app's own state. */
  homeDir: string
  /** Under the home folder: new projects and worktrees go in `~/<workDir>`. */
  workDir: string
  /** Under the home folder of an SSH host: where its server is installed. */
  remoteInstallDir: string
  /** Under the platform's app data folder. */
  userDataDir: string
  devUserDataDir: string
  xdgDataDir: string
  serviceName: string
  linkScheme: string
  fishHistoryPrefix: string
  wsPort: number
  /** Agent configs and the `orca` command belong to the user's account, not to one app. The installed
   *  Orca keeps them; two builds rewriting them would undo each other. */
  ownsSharedFiles: boolean
  updatesFromUpstream: boolean
}

const UPSTREAM: AppFlavor = {
  appName: 'Orca',
  appId: 'com.stablyai.orca',
  homeDir: '.orca',
  workDir: 'orca',
  remoteInstallDir: '.orca-remote',
  userDataDir: 'orca',
  devUserDataDir: 'orca-dev',
  xdgDataDir: 'Orca',
  serviceName: 'orca-serve',
  linkScheme: 'orca',
  fishHistoryPrefix: 'orca_',
  wsPort: 6768,
  ownsSharedFiles: true,
  updatesFromUpstream: true
}

const LIVE: AppFlavor = {
  appName: 'Orca Live',
  appId: 'com.orca-live.desktop',
  homeDir: '.orca-live',
  workDir: 'orca-live',
  remoteInstallDir: '.orca-live-remote',
  userDataDir: 'orca-live',
  devUserDataDir: 'orca-live-dev',
  xdgDataDir: 'OrcaLive',
  serviceName: 'orca-live-serve',
  linkScheme: 'orca-live',
  fishHistoryPrefix: 'orcalive_',
  // Clear of upstream's 6768 and its fallbacks, and of the live session's 6868.
  wsPort: 6900,
  ownsSharedFiles: false,
  updatesFromUpstream: false
}

/** Set only by the test config: upstream's tests describe upstream's names. Anything that forgets
 *  to choose is Orca Live, so a missed entry point cannot reach the installed app. */
export const UPSTREAM_FLAVOR_TEST_ENV = 'ORCA_LIVE_TEST_AS_UPSTREAM'

export const APP_FLAVOR: AppFlavor =
  typeof process !== 'undefined' && process.env?.[UPSTREAM_FLAVOR_TEST_ENV] === '1'
    ? UPSTREAM
    : LIVE
