import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  _electron as electron,
  expect,
  type ElectronApplication,
  type Page,
  type TestInfo
} from '@stablyai/playwright-test'
import { prepareE2ESocketOwnerHelper } from '../../../layout-owner-e2e/helpers/e2e-socket-owner-helper'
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
import { installClaudeStubForGolden } from '../../golden-journeys/multi-window/multi-window-bot-golden-setup'
import { focusActiveTerminalInput } from '../../terminal/input/terminal'
import {
  getTerminalContent,
  resolveActiveTabId
} from '../../terminal/layout/terminal-pane-identity'
import { RuntimeClient } from '../../../../src/cli/runtime/client'
import {
  cliServeProfile,
  spawnUntilReady
} from '../paired-runtime/client-hosts/orca-serve-cli-host'
import { launchPairedElectronClient } from '../paired-runtime/client-hosts/paired-electron-client'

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
    env: {
      ...home.env,
      NODE_ENV: 'development',
      ORCA_E2E_HEADLESS: '1',
      ORCA_BACKGROUND_LAUNCH: '1'
    }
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
  page.evaluate(() =>
    window.__store
      ?.getState()
      .updateSettings({ uiLanguage: 'en', sidebarSectionsIntro: 'dismissed' })
  )

// Use the same row/column order as stty size.
async function terminalGrid(page: Page, proposed = false): Promise<string | null> {
  const tabId = await resolveActiveTabId(page)
  return page.evaluate(
    ({ id, proposed }) => {
      const pane = id && window.__paneManagers?.get(id)?.getActivePane()
      if (!pane) {
        return null
      }
      const grid = proposed ? pane.fitAddon.proposeDimensions() : pane.terminal
      return grid && grid.cols > 2 && grid.rows > 1 ? `${grid.rows} ${grid.cols}` : null
    },
    { id: tabId, proposed }
  )
}

async function resizeDesktop(page: Page, width: number, height: number): Promise<string> {
  const before = await terminalGrid(page, true)
  await page.setViewportSize({ width, height })
  await expect
    .poll(async () => {
      const grid = await terminalGrid(page, true)
      return grid && grid !== before
    })
    .toBe(true)
  const grid = await terminalGrid(page, true)
  if (!grid) {
    throw new Error('Missing terminal geometry after resize')
  }
  return grid
}

// A hidden test window cannot receive native focus. Only emulate it inside Chromium.
async function emulateFocus(page: Page): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })
}

const statusButton = (page: Page) => page.locator('[data-live-session-status]')

/** Open only a loopback listener, even on a host connected to a real tailnet. */
function startLocalSession(page: Page, environmentId?: string): Promise<string> {
  return page.evaluate(async (selector) => {
    const request = { method: 'live.start', params: { bind: 'loopback' } }
    const response = selector
      ? await window.api.runtimeEnvironments.call({ selector, ...request })
      : await window.api.runtime.call(request)
    if (!response.ok) {
      throw new Error(response.error.message)
    }
    const { result } = response
    if (
      !result ||
      typeof result !== 'object' ||
      !('guestInvite' in result) ||
      typeof result.guestInvite !== 'string'
    ) {
      throw new Error('Live session did not return a guest invite')
    }
    return result.guestInvite
  }, environmentId)
}

test('a guest joins from an invite link and works only once the owner allows it', async ({
  orcaPage
}, testInfo) => {
  await useEnglish(orcaPage)
  const guestInvite = await startLocalSession(orcaPage)
  const guest = await launchGuestApp(testInfo)
  const shot = (page: Page, name: string) =>
    page.screenshot({ path: testInfo.outputPath(`${name}.png`), animations: 'disabled' })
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
    await expect(guestPage.getByText('View only', { exact: true })).toBeVisible({ timeout: 20_000 })

    // Watching: a file the guest opens stays out of the owner's tab bar.
    await guestPage.keyboard.press('Escape')
    await guestPage.locator('[data-worktree-sidebar]').getByText('main', { exact: true }).click()
    await expect(terminalTabs(guestPage)).toHaveCount(1)
    await expect(guestPage.locator('[data-live-activity="owner"]')).toBeVisible({ timeout: 10_000 })
    await expect(orcaPage.locator('[data-live-activity="guest"]')).toContainText('B')
    await orcaPage
      .locator('.xterm-screen:visible')
      .first()
      .hover({ position: { x: 120, y: 90 } })
    await expect(guestPage.locator('[data-live-cursor="owner"] svg')).toBeVisible()
    // Local owner resizes bypass the server's remote-desktop layout queue.
    const localGrid = await resizeDesktop(orcaPage, 1480, 850)
    await expect.poll(() => terminalGrid(guestPage)).toBe(localGrid)
    await focusActiveTerminalInput(orcaPage)
    await orcaPage.keyboard.type('echo from-A')
    await expect.poll(() => getTerminalContent(guestPage)).toContain('from-A')
    await shot(guestPage, 'owner-cursor')
    await guestPage.getByText('README.md').first().click()
    await expect(guestPage.getByText('created automatically for Playwright tests')).toBeVisible()
    await expect(allTabs(orcaPage)).toHaveCount(1)
    await expect(orcaPage.locator('[data-live-activity="guest"]')).toContainText('README.md')
    await shot(guestPage, 'guest-watches')

    await statusButton(orcaPage).click()
    await expect(orcaPage.getByRole('button', { name: 'View only', pressed: true })).toBeVisible()
    await statusButton(guestPage).click()
    await guestPage.getByRole('button', { name: 'Ask to Work' }).click()
    await expect(orcaPage.getByText('B asks to work here.')).toBeVisible()
    await shot(orcaPage, 'owner-asked')
    await orcaPage.getByRole('button', { name: 'Work', exact: true }).click()
    await expect(guestPage.getByText('Work', { exact: true })).toBeVisible()

    // Working: the owner sees the guest's tab arrive and keeps their own in front.
    const activeTab = () => orcaPage.evaluate(() => window.__store?.getState().activeTabId)
    const ownersTab = await activeTab()
    await guestPage.keyboard.press('Escape')
    await guestPage.keyboard.press('ControlOrMeta+t')
    await expect(terminalTabs(orcaPage)).toHaveCount(2, { timeout: 20_000 })
    await expect(terminalTabs(guestPage)).toHaveCount(2)
    expect(await activeTab()).toBe(ownersTab)
    await expect(guestPage.getByText('Terminal error')).toHaveCount(0)
    await expect(guestPage.locator('.xterm-screen:visible').first()).toBeVisible()
    await expect.poll(() => getTerminalContent(guestPage)).toMatch(/\S/)
    await focusActiveTerminalInput(guestPage)
    await guestPage.keyboard.type('echo from-B')
    await expect(orcaPage.locator('[data-live-peer-detail="guest"]')).toContainText('from-B', {
      timeout: 10_000
    })
    await orcaPage.getByRole('button', { name: 'Go to tab' }).click()
    await expect.poll(() => getTerminalContent(orcaPage)).toContain('from-B')
    await expect(orcaPage.locator('[data-live-cursor="guest"]')).toBeVisible()
    await shot(guestPage, 'guest-works')
    await shot(orcaPage, 'guest-cursor')
    await statusButton(guestPage).click()
    await guestPage.getByRole('button', { name: 'Pause', exact: true }).click()
    await expect(orcaPage.locator('[data-live-activity="guest"]')).toHaveCount(0)
    await guestPage.getByRole('button', { name: 'Resume', exact: true }).click()
    await expect(orcaPage.locator('[data-live-cursor="guest"]')).toBeVisible()

    // A draft is visible in the guest's Live panel before anyone sends it to an agent.
    const stub = installClaudeStubForGolden(testInfo.outputPath('agent'))
    await orcaPage.evaluate(async (claude) => {
      await window.__store?.getState().updateSettings({
        nativeChatProviders: { claude: true, codex: true },
        defaultTuiAgent: 'claude',
        claudeCodeThemeSyncOffer: 'settled',
        agentCmdOverrides: { claude }
      })
    }, stub.wrapperPath)
    await orcaPage.getByRole('button', { name: 'New tab', exact: true }).last().click()
    await orcaPage
      .getByRole('menuitem', { name: /^Claude(?:\s|$)/i })
      .first()
      .click()
    const prompt = orcaPage.locator('[data-native-chat-root="true"]').last().getByRole('textbox')
    await prompt.click()
    await orcaPage.keyboard.insertText('이 파일의 테스트를 작성해 줘')
    const detail = guestPage.locator('[data-live-peer-detail="owner"]')
    await expect(detail).toContainText('이 파일의 테스트를 작성해 줘')
    await shot(guestPage, 'chat-draft')
    await statusButton(orcaPage).click()
    await expect(detail).not.toContainText('이 파일의 테스트를 작성해 줘')
    await orcaPage.getByRole('button', { name: 'Stop Session' }).click()
    await expect(guestPage.locator('[data-live-cursor]')).toHaveCount(0)
  } finally {
    await guest.dispose()
  }
})

/** Both Macs are clients. Only A has a permanent connection to the workstation. */
test('a paired desktop invites another desktop to work on a separate server', async () => {
  prepareE2ESocketOwnerHelper(process.cwd())
  const testInfo = test.info()
  const base = mkdtempSync(path.join(os.tmpdir(), 'orca-live-remote-'))
  const profile = cliServeProfile(base)
  const project = mkdtempSync(path.join(base, 'project-'))
  const file = path.join(project, 'pair.ts')
  writeFileSync(file, 'export const origin = 1\n')
  const serve = await spawnUntilReady({
    label: 'Live workstation',
    program: profile.env.ORCA_APP_EXECUTABLE!,
    args: [
      ...getOrcaElectronLaunchArgs(path.join(process.cwd(), 'out', 'main', 'index.js'), false),
      '--serve',
      '--serve-json',
      '--serve-port',
      '0',
      '--serve-bind',
      '127.0.0.1',
      '--serve-pairing-address',
      '127.0.0.1'
    ],
    env: { ...profile.env, ORCA_BACKGROUND_LAUNCH: '1' },
    timeoutMs: 45_000,
    parseReady: (out) => /"url"\s*:\s*"(orca:\/\/[^"]+)"/.exec(out)?.[1] ?? null
  })
  let owner: Awaited<ReturnType<typeof launchPairedElectronClient>> | undefined
  let guest: Awaited<ReturnType<typeof launchGuestApp>> | undefined
  try {
    const host = new RuntimeClient(profile.userDataDir, 10_000)
    const added = await host.call<{ repo: { id: string } }>('repo.add', {
      path: project,
      kind: 'folder'
    })
    const listed = await host.call<{ worktrees: { id: string }[] }>('worktree.list', {
      repo: `id:${added.result.repo.id}`
    })
    const workspace = listed.result.worktrees[0]!.id
    owner = await launchPairedElectronClient({ pairingUrl: serve.ready }, testInfo, 'Workstation A')
    const a = owner.page
    await a.setViewportSize({ width: 1680, height: 960 })
    await emulateFocus(a)
    await useEnglish(a)
    const openWorkspace = async (page: Page): Promise<void> => {
      await page.waitForFunction(
        (id) =>
          window.__store
            ?.getState()
            .allWorktrees()
            .some((wt) => wt.id === id),
        workspace,
        { timeout: 20_000 }
      )
      await page.evaluate((id) => {
        const state = window.__store!.getState()
        const wt = state.allWorktrees().find((row) => row.id === id)!
        state.setActiveView('terminal')
        state.setActiveWorktree(id, wt.hostId)
      }, workspace)
    }
    const link = await startLocalSession(a, owner.environmentId)
    await openWorkspace(a)
    await expect.poll(() => getTerminalContent(a), { timeout: 15_000 }).toMatch(/\S/)
    const listedTerminals = await host.call<{ terminals: { handle: string }[] }>('terminal.list', {
      worktree: `id:${workspace}`
    })
    // Send from the workstation without a viewport, so typing in a desktop cannot repair a missed resize.
    const checkPty = async (label: string, grid: string) => {
      if (process.platform === 'win32') {
        return
      }
      await host.call('terminal.send', {
        terminal: listedTerminals.result.terminals[0]!.handle,
        text: `echo "${label}-$(stty size)"`,
        enter: true
      })
      await expect.poll(() => getTerminalContent(a)).toContain(`${label}-${grid}`)
    }
    const initialGrid = await terminalGrid(a, true)
    if (!initialGrid) {
      throw new Error('Missing initial terminal geometry')
    }
    await expect.poll(() => terminalGrid(a)).toBe(initialGrid)
    await checkPty('initial', initialGrid)
    const originalOwnerGrid = await resizeDesktop(a, 1560, 900)
    await expect.poll(() => terminalGrid(a)).toBe(originalOwnerGrid)
    await checkPty('solo', originalOwnerGrid)
    guest = await launchGuestApp(testInfo)
    const b = guest.page
    await b.setViewportSize({ width: 1320, height: 770 })
    await emulateFocus(b)
    await useEnglish(b)
    await guest.app.evaluate(
      ({ app }, url) => app.emit('open-url', { preventDefault: () => {} }, url),
      link
    )
    await b.getByLabel('Your name').fill('B')
    await b.getByRole('button', { name: 'Join', exact: true }).click()
    await expect(b.getByText('View only', { exact: true })).toBeVisible({ timeout: 20_000 })
    await b.keyboard.press('Escape')
    await openWorkspace(b)
    await expect(b.locator('[data-live-cursor="owner"]')).toBeVisible({ timeout: 15_000 })
    await expect.poll(() => terminalGrid(b)).toBe(originalOwnerGrid)
    expect(await resizeDesktop(b, 1870, 1040)).not.toBe(originalOwnerGrid)
    await checkPty('watching', originalOwnerGrid)
    await expect.poll(() => terminalGrid(b)).toBe(originalOwnerGrid)

    await statusButton(b).click()
    await b.getByRole('button', { name: 'Ask to Work' }).click()
    await statusButton(a).click()
    await expect(a.getByText('B asks to work here.')).toBeVisible()
    await a.getByRole('button', { name: 'Work', exact: true }).click()
    await expect(b.getByText('Work', { exact: true })).toBeVisible()
    // The same owner terminal stays open across the grant and the downgrade.
    await b.getByRole('button', { name: 'Request Full Control' }).click()
    await expect(a.getByText('B requests full control.')).toBeVisible()
    await a.getByRole('button', { name: 'Decline', exact: true }).click()
    await expect(b.getByText('Work', { exact: true })).toBeVisible()
    await b.getByRole('button', { name: 'Request Full Control' }).click()
    await expect(a.getByText('B requests full control.')).toBeVisible()
    await a.getByRole('button', { name: 'Full control', exact: true }).click()
    await expect(b.getByText('Full control', { exact: true })).toBeVisible()
    await b.keyboard.press('Escape')
    // The first browser open can start server layout frames during creation. An earlier
    // frame must not erase the pending tab and turn the grant into an apparent user close.
    const browserTabs = async () => {
      const response = await host.call<{ tabs: unknown[] }>('browser.tabList', {
        worktree: `id:${workspace}`
      })
      return response.result.tabs.length
    }
    const guestTabs = b.locator('[data-tab-id]')
    await expect(guestTabs).toHaveCount(1)
    await b.evaluate((id) => {
      const state = window.__store!.getState()
      return state.openNewBrowserTabInActiveWorkspace(state.activeGroupIdByWorktree[id])
    }, workspace)
    await expect(guestTabs).toHaveCount(2)
    await expect.poll(browserTabs).toBe(1)
    await b.getByRole('button', { name: 'Close tab', exact: true }).click()
    await expect.poll(browserTabs).toBe(0)
    await expect(guestTabs).toHaveCount(1)
    const guestGrid = await resizeDesktop(b, 1360, 790)
    expect(guestGrid).not.toBe(originalOwnerGrid)
    await expect.poll(() => terminalGrid(a)).toBe(guestGrid)
    await expect.poll(() => terminalGrid(b)).toBe(guestGrid)
    await checkPty('shared', guestGrid)
    await a.keyboard.press('Escape')
    await focusActiveTerminalInput(a)
    await a.keyboard.type('echo live-workstation')
    await expect.poll(() => getTerminalContent(b)).toContain('live-workstation')
    // Typing on a smaller or larger desktop must not silently resize the running program.
    await expect.poll(() => terminalGrid(a)).toBe(guestGrid)
    await expect.poll(() => terminalGrid(b)).toBe(guestGrid)
    await focusActiveTerminalInput(b)
    await b.keyboard.type('-shared')
    await expect.poll(() => getTerminalContent(a)).toContain('live-workstation-shared')
    await expect.poll(() => terminalGrid(a)).toBe(guestGrid)
    const ownerGrid = await resizeDesktop(a, 1470, 830)
    await expect.poll(() => terminalGrid(b)).toBe(ownerGrid)
    await expect.poll(() => terminalGrid(a)).toBe(ownerGrid)
    // Withdraw control while the guest holds the grid. Keep the last size without its write rights.
    const lastGuestGrid = await resizeDesktop(b, 1520, 940)
    await expect.poll(() => terminalGrid(a)).toBe(lastGuestGrid)
    await statusButton(a).click()
    await a.getByRole('button', { name: 'Work', exact: true }).click()
    await statusButton(b).click()
    await expect(b.getByText('Work', { exact: true })).toBeVisible()
    await b.keyboard.press('Escape')
    await expect.poll(() => terminalGrid(a)).toBe(lastGuestGrid)
    await expect.poll(() => terminalGrid(b)).toBe(lastGuestGrid)
    await resizeDesktop(b, 1640, 860)
    await focusActiveTerminalInput(b)
    await b.keyboard.type('-blocked')
    await a.keyboard.press('Escape')
    await focusActiveTerminalInput(a)
    await a.keyboard.type('-owner')
    await expect.poll(() => getTerminalContent(b)).toContain('live-workstation-shared-owner')
    await expect.poll(() => terminalGrid(a)).toBe(lastGuestGrid)
    await expect.poll(() => terminalGrid(b)).toBe(lastGuestGrid)
    await b.keyboard.press('ControlOrMeta+t')
    await expect(b.locator('[data-testid="sortable-tab"]')).toHaveCount(2, { timeout: 15_000 })
    await expect.poll(() => getTerminalContent(b)).toMatch(/\S/)
    await focusActiveTerminalInput(b)
    await b.keyboard.type('echo guest-workstation')
    await statusButton(a).click()
    await expect(a.locator('[data-live-peer-detail="guest"]')).toContainText('guest-workstation')
    await a.getByRole('button', { name: 'Go to tab' }).click()
    await expect.poll(() => getTerminalContent(a)).toContain('guest-workstation')
    const personalGrid = await resizeDesktop(b, 1280, 820)
    await expect.poll(() => terminalGrid(a)).toBe(personalGrid)
    await expect.poll(() => terminalGrid(b)).toBe(personalGrid)

    await b.getByText('pair.ts', { exact: true }).first().click()
    const editor = (page: Page) => page.locator('.monaco-editor:visible .view-lines').first()
    await expect(editor(b)).toContainText('origin')
    await statusButton(a).click()
    await expect(a.locator('[data-live-peer-detail="guest"]')).toContainText('pair.ts')
    await a.getByRole('button', { name: 'Go to tab' }).click()
    await expect(editor(a)).toContainText('origin')
    await editor(b).click({ position: { x: 40, y: 8 } })
    await b.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End')
    await b.keyboard.insertText(' // from B')
    await expect(a.locator('[data-live-cursor="guest"]')).toBeVisible()
    await statusButton(a).click()
    await expect(a.locator('[data-live-peer-detail="guest"]')).toContainText('from B')
    await expect(a.locator('[data-live-edit-preview]')).toContainText('from B')
    await a.screenshot({ path: testInfo.outputPath('live-file.png'), animations: 'disabled' })
    await b.keyboard.press('Enter')
    await b.keyboard.press('Enter')
    await b.keyboard.insertText('export const added = 2')
    await expect(a.locator('[data-live-edit-preview]')).toContainText('export const added')
    expect(readFileSync(file, 'utf8')).toBe('export const origin = 1\n')
    await b.keyboard.press('ControlOrMeta+s')
    await expect.poll(() => readFileSync(file, 'utf8')).toContain('export const added')
    await expect(editor(a)).toContainText('added')
    await a.getByRole('button', { name: 'View only', exact: true }).click()
    await expect(a.getByRole('button', { name: 'View only', pressed: true })).toBeVisible()
    await statusButton(b).click()
    await expect(b.getByText('View only', { exact: true })).toBeVisible()
    await b.keyboard.press('Escape')
    await editor(b).click({ position: { x: 40, y: 8 } })
    await b.keyboard.type('denied')
    await expect(editor(b)).not.toContainText('denied')
    await a.getByRole('button', { name: 'Stop Session' }).click()
    await expect(b.locator('[data-live-activity]')).toHaveCount(0)
  } finally {
    await guest?.dispose()
    await owner?.dispose()
    await serve.stop()
    await cleanupE2EDaemons(profile.userDataDir)
    rmSync(base, { recursive: true, force: true })
  }
})
