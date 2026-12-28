import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  _electron as electron,
  expect,
  type ElectronApplication,
  type Page,
  type TestInfo
} from '@stablyai/playwright-test'
import { getE2ECompletedOnboardingProfile } from '../../desktop/electron-fixtures/e2e-completed-onboarding-profile'
import {
  assertElectronResolvedIsolatedHome,
  createElectronHomeIsolation
} from '../../desktop/electron-fixtures/electron-home-isolation'
import { getOrcaElectronLaunchArgs } from '../../desktop/electron-fixtures/electron-launch-args'
import {
  cleanupE2EDaemons,
  closeElectronAppForE2E
} from '../../desktop/electron-fixtures/electron-process-shutdown'
import { forwardElectronProcessLogs, test } from '../../desktop/electron-fixtures/orca-app'

/** A second Orca Live with a home and profile of its own, paired with nothing. */
async function launchGuestApp(testInfo: TestInfo): Promise<{
  app: ElectronApplication
  page: Page
  dispose: () => Promise<void>
}> {
  const userDataDir = mkdtempSync(path.join(os.tmpdir(), 'orca-e2e-live-guest-'))
  writeFileSync(
    path.join(userDataDir, 'orca-data.json'),
    JSON.stringify(getE2ECompletedOnboardingProfile())
  )
  const { ELECTRON_RUN_AS_NODE: _unused, ...inheritedEnv } = process.env
  const home = createElectronHomeIsolation({
    inheritedEnv,
    launchEnv: {},
    extraEnv: {},
    userDataDir
  })
  const app = await electron.launch({
    args: getOrcaElectronLaunchArgs(path.join(process.cwd(), 'out', 'main', 'index.js'), false),
    env: { ...home.env, NODE_ENV: 'development', ORCA_E2E_HEADLESS: '1' }
  })
  const dispose = async (): Promise<void> => {
    await closeElectronAppForE2E(app)
    await cleanupE2EDaemons(userDataDir)
    rmSync(userDataDir, { recursive: true, force: true })
  }
  try {
    forwardElectronProcessLogs(app, testInfo)
    assertElectronResolvedIsolatedHome(
      await app.evaluate(({ app: electronApp }) => electronApp.getPath('home')),
      home
    )
    const page = await app.firstWindow({ timeout: 60_000 })
    await page.waitForFunction(() => window.__store?.getState().workspaceSessionReady === true)
    return { app, page, dispose }
  } catch (error) {
    await dispose()
    throw error
  }
}

/** The words below are the English ones, whatever language this computer uses. */
const useEnglish = (page: Page): Promise<unknown> =>
  page.evaluate(() => window.__store?.getState().updateSettings({ uiLanguage: 'en' }))

const statusButton = (page: Page) => page.locator('[data-live-session-status]')

test('a guest joins from an invite link and works only once the owner allows it', async ({
  orcaPage
}, testInfo) => {
  await useEnglish(orcaPage)
  // Loopback, so the test opens nothing on a real tailnet.
  const guestInvite = await orcaPage.evaluate(async () => {
    const started = await window.api.runtime.call({
      method: 'live.start',
      params: { bind: 'loopback' }
    })
    if (!started.ok) {
      throw new Error(started.error.message)
    }
    return (started.result as { guestInvite: string }).guestInvite
  })
  const guest = await launchGuestApp(testInfo)
  const shot = (page: Page, name: string) =>
    page.screenshot({ path: testInfo.outputPath(`${name}.png`) })
  const terminalTabs = (page: Page) => page.locator('[data-testid="sortable-tab"]')
  const allTabs = (page: Page) => page.locator('[data-tab-id]')
  try {
    await useEnglish(guest.page)
    // The link as macOS delivers it.
    await guest.app.evaluate(({ app }, url) => {
      app.emit('open-url', { preventDefault: () => {} }, url)
    }, guestInvite)
    const guestPage = guest.page
    await expect(guestPage.getByLabel('Join with an invite')).toHaveValue(guestInvite)
    // Leaving the name field for the button must not move the button.
    await guestPage.getByLabel('Your name').fill('B')
    await guestPage.getByRole('button', { name: 'Join', exact: true }).click()
    await expect(guestPage.getByText('Can only watch')).toBeVisible({ timeout: 20_000 })

    // Watching: a file the guest opens stays out of the owner's tab bar.
    await guestPage.keyboard.press('Escape')
    await guestPage.locator('[data-worktree-sidebar]').getByText('main', { exact: true }).click()
    await expect(terminalTabs(guestPage)).toHaveCount(1)
    await guestPage.getByText('README.md').first().click()
    await expect(guestPage.getByText('created automatically for Playwright tests')).toBeVisible()
    await expect(allTabs(orcaPage)).toHaveCount(1)
    await shot(guestPage, 'guest-watches')

    await statusButton(orcaPage).click()
    await expect(orcaPage.getByText('B can only watch.')).toBeVisible()
    await statusButton(guestPage).click()
    await guestPage.getByRole('button', { name: 'Ask to Work' }).click()
    await expect(orcaPage.getByText('B asks to work here.')).toBeVisible()
    await shot(orcaPage, 'owner-asked')
    await orcaPage.getByRole('button', { name: 'Allow Work' }).click()
    await expect(guestPage.getByText('Can open tabs and type in them')).toBeVisible()

    // Working: the owner sees the guest's tab arrive and keeps their own in front.
    const activeTab = () => orcaPage.evaluate(() => window.__store?.getState().activeTabId)
    const ownersTab = await activeTab()
    await guestPage.keyboard.press('Escape')
    await guestPage.keyboard.press('Meta+t')
    await expect(terminalTabs(orcaPage)).toHaveCount(2, { timeout: 20_000 })
    await expect(terminalTabs(guestPage)).toHaveCount(2)
    expect(await activeTab()).toBe(ownersTab)
    await expect(guestPage.getByText('Terminal error')).toHaveCount(0)
    await shot(guestPage, 'guest-works')
  } finally {
    await guest.dispose()
  }
})
