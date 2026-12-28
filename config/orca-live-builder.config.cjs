// Packages Orca Live from Orca's own settings under a name of its own, so it installs beside an
// existing Orca and never updates from, or over, it. Names match src/shared/live/app-flavor.ts.
const upstream = require('./electron-builder.config.cjs')

/** @type {import('electron-builder').Configuration} */
module.exports = {
  ...upstream,
  appId: 'com.orca-live.desktop',
  productName: 'Orca Live',
  protocols: [{ name: 'Orca Live', schemes: ['orca-live'] }],
  // Electron names the profile folder and the Keychain entry after these.
  extraMetadata: { ...upstream.extraMetadata, name: 'orca-live', productName: 'Orca Live' },
  directories: { ...upstream.directories, output: 'dist-live' },
  // resources/darwin/bin/orca starts Contents/MacOS/Orca.
  mac: { ...upstream.mac, executableName: 'Orca' },
  publish: null
}
