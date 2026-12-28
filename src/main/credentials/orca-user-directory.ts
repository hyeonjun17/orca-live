import { mkdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { APP_FLAVOR } from '#shared/live/app-flavor'

export function orcaUserDir(): string {
  return join(homedir(), APP_FLAVOR.homeDir)
}

export async function ensureOrcaUserDir(): Promise<void> {
  const dir = orcaUserDir()
  try {
    await stat(dir)
  } catch {
    await mkdir(dir, { recursive: true })
  }
}
