// Orca Live must leave an installed Orca's files alone. The test config names the upstream flavor,
// so each case loads its modules afresh as Orca Live, in a home folder of its own.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import type * as nodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

let home: string

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'orca-live-isolation-'))
  vi.stubEnv('ORCA_LIVE_TEST_AS_UPSTREAM', '')
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  for (const name of ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR']) {
    vi.stubEnv(name, undefined)
  }
  vi.resetModules()
  vi.doMock('node:os', async (original) => {
    const os = await original<typeof nodeOs>()
    return { ...os, homedir: () => home, default: { ...os, homedir: () => home } }
  })
})

afterEach(() => {
  vi.doUnmock('node:os')
  vi.unstubAllEnvs()
  vi.resetModules()
  rmSync(home, { recursive: true, force: true })
})

function seed(path: string, contents: string): void {
  const file = join(home, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, contents)
}

/** Every file under the home folder with its contents and write time. */
async function snapshot(): Promise<Record<string, string>> {
  const files: Record<string, string> = {}
  for (const entry of await readdir(home, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) {
      const path = join(entry.parentPath, entry.name)
      files[path] = `${(await stat(path)).mtimeMs}:${readFileSync(path, 'utf8')}`
    }
  }
  return files
}

const INSTALLED_HOOK = '/bin/sh "${HOME-}/.orca/agent-hooks/claude-hook.sh"'
const hooksJson = (command: string) =>
  JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command }] }] } })

function seedInstalledOrca(): void {
  seed('.orca/agent-hooks/claude-hook.sh', '#!/bin/sh\n# installed Orca\n')
  seed('.orca/agent-hooks/codex-hook.sh', '#!/bin/sh\n# installed Orca\n')
  seed('.claude/settings.json', hooksJson(INSTALLED_HOOK))
  seed('.codex/hooks.json', hooksJson('/bin/sh "$HOME/.orca/agent-hooks/codex-hook.sh"'))
  seed('.codex/config.toml', 'model = "gpt"\n')
  seed('.config/opencode/plugins/orca-opencode-status.js', '// ORCA_AGENT_HOOK_ installed Orca\n')
  seed('.pi/agent/extensions/orca-agent-status.ts', '// @orca-managed-pi-extension installed\n')
}

describe('Orca Live beside an installed Orca', () => {
  it('leaves agent hooks as they are when hooks are installed, refreshed, switched off or removed', async () => {
    seedInstalledOrca()
    const before = await snapshot()
    const controls = await import('../agent-hooks/installation/managed-agent-hook-controls')
    await controls.refreshManagedAgentHookScripts()
    await controls.installManagedAgentHooks(null, { skipCliCheck: true })
    await controls.applyAgentStatusHooksEnabled(true)
    await controls.applyAgentStatusHooksEnabled(false)
    await controls.removeManagedAgentHooks()
    await controls.removeManagedAgentHooksAsync()
    const plugins = await import('../agent-hooks/installation/opencode-pi-plugin-hook-files')
    await plugins.removePluginHookFiles({ homeDir: home, env: {} })
    expect(await snapshot()).toEqual(before)
  })

  it('leaves them alone on the paths a terminal or agent launch takes', async () => {
    seedInstalledOrca()
    const before = await snapshot()
    const codex = await import('../codex/hooks/reconciliation/codex-real-home-hook-install')
    const args = { hashes: null, isEnabled: () => true, convertOlderForms: true }
    await codex.reconcileRealHomeCodexHookEntries(args)
    await codex.removeRealHomeCodexHookForOptOut([])
    const legacy = await import('../codex/hooks/reconciliation/codex-hook-legacy-cleanup')
    await legacy.cleanupLegacyManagedHookRepresentations()
    await legacy.cleanupLegacySystemManagedHooks()
    const view = await import('../claude/agent-view/agent-view-config')
    await view.reconcileClaudeAgentViewConfig(join(home, '.claude', 'settings.json'), true)
    await view.reconcileClaudeAgentViewConfig(join(home, '.claude', 'settings.json'), false)
    const openCode = await import('../opencode/status-hooks/opencode-plugin-config-writer')
    openCode.writeOpenCodePluginConfig({
      configDir: join(home, '.config', 'opencode'),
      pluginFileName: 'orca-opencode-status.js',
      getSource: () => '// older build',
      installsTuiPlugin: true,
      tuiOnlyDirectory: undefined,
      ownership: 'canonical'
    })
    expect(await snapshot()).toEqual(before)
  })

  it('sweeps only its own fish history', async () => {
    const now = Date.UTC(2026, 0, 1)
    const old = new Date(now - 60 * 60_000)
    const names = ['orca_abc123_history', 'orcalive_abc123_history', 'fish_history']
    for (const name of names) {
      seed(`.local/share/fish/${name}`, 'cmd')
      utimesSync(join(home, '.local/share/fish', name), old, old)
    }
    const fish = await import('../pty/history/fish-history-session')
    const dir = join(home, '.local/share/fish')
    expect(await fish.sweepOrphanedFishHistoryFiles(new Set(['ffff']), [dir], 1000, now)).toBe(1)
    expect(names.map((name) => existsSync(join(dir, name)))).toEqual([true, false, true])
    expect(fish.isSafeFishHistorySession('orca_abc123')).toBe(false)
    const env: Record<string, string | undefined> = { fish_history: 'orca_abc123' }
    fish.dropInheritedOrcaFishHistory(env)
    expect(env).toEqual({})
  })

  it('keeps its data, server install, services and ports under its own names', async () => {
    const { resolveUserDataPath } = await import('../orcad/host-runtime/orcad-app-paths')
    const { orcaUserDir } = await import('../credentials/orca-user-directory')
    const { profileStateRoot } = await import('../bots/core/profile-state-root')
    const { RELAY_REMOTE_DIR } = await import('../managed-server/install/remote-install-root')
    const { SERVE_LAUNCHD_LABEL_PREFIX, macCoordinationRoot } =
      await import('#shared/remote-runtime/serve-supervisor/serve-bundle-coordination')
    const { DEFAULT_WS_PORT } = await import('../runtime/rpc/server/runtime-rpc-pairing-types')
    const { getDefaultWorkspaceDir } = await import('#shared/orca-profiles/constants')
    const { defaultProjectsDirectory } =
      await import('../runtime/repositories/default-create-project-parent')
    expect(getDefaultWorkspaceDir(home)).toBe(`${home}/orca-live/workspaces`)
    expect(defaultProjectsDirectory(home)).toBe(join(home, 'orca-live', 'projects'))
    const own = join(home, '.orca-live')
    expect(resolveUserDataPath()).toBe(own)
    expect(orcaUserDir()).toBe(own)
    expect(profileStateRoot({ userData: own, appData: join(home, 'data'), home })).toBe(own)
    expect(RELAY_REMOTE_DIR).toBe('.orca-live-remote')
    expect(macCoordinationRoot(home)).toMatch(/orca-live$/)
    expect(SERVE_LAUNCHD_LABEL_PREFIX.startsWith('com.stablyai.orca')).toBe(false)
    // Upstream's port and the 31 it falls back to.
    expect(DEFAULT_WS_PORT < 6768 || DEFAULT_WS_PORT > 6800).toBe(true)
  })
})

it('never runs an installed Orca as the server’s browser', async () => {
  const { installedElectronCandidates } =
    await import('../orcad/browser-providers/orcad-browser-provider')
  const env = { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local', ProgramFiles: 'C:\\Program Files' }
  for (const platform of ['darwin', 'linux', 'win32'] as const) {
    expect(installedElectronCandidates(platform, home, env), platform).toEqual([])
  }
})
