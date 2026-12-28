// Packages Orca Live from Orca's own settings under a name of its own, so it installs beside an
// existing Orca and never updates from, or over, it. Names match src/shared/live/app-flavor.ts.
const { readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
// The shared config reads this on import. A 1.4.214 prerelease cannot update a 1.4.214 host.
process.env.ORCA_LOCAL_BUILD_VERSION ??= '1.4.215-live.dev.1'
const upstream = require('./electron-builder.config.cjs')

const APP_NAME = 'Orca Live'

// The servers build-live-linux-server.mjs makes; upstream's packaging checks expect all of its own.
process.env.ORCA_PACKAGED_SERVER_TARGETS ??= 'linux-x64-glibc,linux-x64-musl'

/** The bundled `orca` command starts this app and looks for a runtime in this app's own folder. */
function renameLauncher(resourcesDir) {
  const launcher = join(resourcesDir, 'bin', 'orca')
  let script = readFileSync(launcher, 'utf8')
  for (const [theirs, ours] of [
    ['ELECTRON="$CONTENTS/MacOS/Orca"', `ELECTRON="$CONTENTS/MacOS/${APP_NAME}"`],
    [
      '"$HOME/Library/Application Support/Orca" "$HOME/Library/Application Support/orca"',
      '"$HOME/Library/Application Support/orca-live"'
    ]
  ]) {
    if (script.split(theirs).length !== 2) {
      throw new Error(`[orca-live] ${launcher} changed upstream; expected one ${theirs}`)
    }
    script = script.replace(theirs, () => ours)
  }
  writeFileSync(launcher, script)
}

/** @type {import('electron-builder').Configuration} */
module.exports = {
  ...upstream,
  appId: 'com.orca-live.desktop',
  productName: APP_NAME,
  protocols: [{ name: APP_NAME, schemes: ['orca-live'] }],
  // Electron names the profile folder and the Keychain entry after these.
  extraMetadata: { ...upstream.extraMetadata, name: 'orca-live', productName: APP_NAME },
  directories: { ...upstream.directories, output: 'dist-live' },
  // A staged build can use another output directory. Never embed the previous app or its ZIP.
  files: [...upstream.files, '!dist-live{,/**/*}', '!out/live-linux-helpers{,/**/*}'],
  // Ad hoc: without a Developer ID an unsealed app opens as damaged on another Mac. The hardened
  // runtime needs a team ID to load Electron's framework.
  mac: { ...upstream.mac, identity: '-', hardenedRuntime: false },
  publish: null,
  afterPack: async (context) => {
    if (context.electronPlatformName === 'darwin') {
      const app = `${context.packager.appInfo.productFilename}.app`
      if (app !== `${APP_NAME}.app`) {
        throw new Error(
          `[orca-live] refusing to package ${app}: it would replace an installed Orca`
        )
      }
      renameLauncher(join(context.appOutDir, app, 'Contents', 'Resources'))
    }
    await upstream.afterPack(context)
  }
}
