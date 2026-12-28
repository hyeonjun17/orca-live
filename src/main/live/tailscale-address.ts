import { networkInterfaces } from 'node:os'
import { runProcess } from '@orca/process-host'
import { isTailnetIPv4Address } from '#shared/network/tailnet-address'

const TAILSCALE_BINARIES = [
  '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
  '/usr/bin/tailscale',
  '/usr/local/bin/tailscale',
  '/opt/homebrew/bin/tailscale',
  '/snap/bin/tailscale',
  'C:\\Program Files\\Tailscale\\tailscale.exe'
]
const TAILSCALE_TIMEOUT_MS = 3000

type Interfaces = Record<string, readonly { address: string }[] | undefined>

async function askTailscale(binary: string): Promise<string> {
  const result = await runProcess({
    program: binary,
    args: ['ip', '-4'],
    timeoutMs: TAILSCALE_TIMEOUT_MS,
    maxOutputBytes: 4096,
    // The macOS app's binary would otherwise be free to start as the app.
    env: { ...process.env, TAILSCALE_BE_CLI: '1' }
  })
  return result.code === 0 && !result.timedOut && !result.outputTruncated ? result.stdout : ''
}

/** Twingate, WARP and carriers share 100.64/10, so an adapter counts only when it is Tailscale's. */
function tailscaleInterfaceAddress(interfaces: Interfaces): string | null {
  for (const [name, addresses = []] of Object.entries(interfaces)) {
    const isTailscale =
      /^tailscale/i.test(name) ||
      addresses.some(({ address }) => address.toLowerCase().startsWith('fd7a:115c:a1e0:'))
    const tailnet = addresses.find(({ address }) => isTailnetIPv4Address(address))
    if (isTailscale && tailnet) {
      return tailnet.address
    }
  }
  return null
}

/** This machine's Tailscale IPv4, or null when it has none the daemon could listen on. */
export async function findTailscaleIPv4(
  ask: (binary: string) => Promise<string> = askTailscale,
  interfaces: Interfaces = networkInterfaces()
): Promise<string | null> {
  const local = new Set(
    Object.values(interfaces).flatMap((addresses = []) => addresses.map(({ address }) => address))
  )
  for (const binary of TAILSCALE_BINARIES) {
    const answer = await ask(binary).catch(() => '')
    const address = answer.split(/\s+/).find(isTailnetIPv4Address)
    // Userspace networking reports an address that no local socket can bind.
    if (address && local.has(address)) {
      return address
    }
  }
  return tailscaleInterfaceAddress(interfaces)
}
