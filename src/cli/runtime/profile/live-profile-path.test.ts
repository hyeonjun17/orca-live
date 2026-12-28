import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

it.each(['darwin', 'linux'] as const)(
  'never defaults to the installed Orca’s profile on %s',
  async (platform) => {
    vi.stubEnv('ORCA_LIVE_TEST_AS_UPSTREAM', '')
    vi.resetModules()
    const { getPlatformUserDataPath } = await import('./metadata.js')
    expect(getPlatformUserDataPath(platform, '/home/a')).toMatch(/\/orca-live$/)
  }
)
