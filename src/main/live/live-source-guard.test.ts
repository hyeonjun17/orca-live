import { describe, expect, it } from 'vitest'
import { isLiveSourceAddress } from './live-source-guard'
import { findTailscaleIPv4 } from './tailscale-address'

describe('live session source addresses', () => {
  it.each([
    '100.64.0.0',
    '100.101.102.103',
    '100.127.255.255',
    '127.0.0.1',
    '::1',
    '::ffff:100.64.0.1',
    '::ffff:127.0.0.1'
  ])('admits %s', (address) => expect(isLiveSourceAddress(address)).toBe(true))

  it.each([
    '100.63.255.255',
    '100.128.0.0',
    '192.168.0.10',
    '10.0.0.1',
    '172.16.0.1',
    '8.8.8.8',
    '127.0.0.2',
    '::ffff:192.168.0.10',
    'fe80::1%en0',
    'fd7a:115c:a1e0::1',
    '100.64.0.1.evil.example',
    '',
    undefined
  ])('refuses %s', (address) => expect(isLiveSourceAddress(address)).toBe(false))
})

const address = (value: string, family: 'IPv4' | 'IPv6' = 'IPv4') => ({
  address: value,
  family,
  internal: false,
  mac: '00:00:00:00:00:00',
  netmask: '',
  cidr: null,
  ...(family === 'IPv6' ? { scopeid: 0 } : {})
})

describe('finding the Tailscale address', () => {
  const noCli = () => Promise.reject(new Error('ENOENT'))
  const tailscale = { utun4: [address('100.70.1.2'), address('fd7a:115c:a1e0::1', 'IPv6')] }

  it('takes the first installed CLI’s answer', async () => {
    const asked: string[] = []
    const found = await findTailscaleIPv4(async (binary) => {
      asked.push(binary)
      return binary === '/usr/bin/tailscale' ? '100.70.1.2\n' : noCli()
    }, tailscale as never)
    expect(found).toBe('100.70.1.2')
    expect(asked.at(-1)).toBe('/usr/bin/tailscale')
  })

  it('never offers an address this machine cannot listen on', async () => {
    expect(
      await findTailscaleIPv4(async () => '100.70.9.9\n', {
        en0: [address('192.168.0.2')]
      } as never)
    ).toBe(null)
  })

  it('falls back to Tailscale’s own adapter, not another VPN in the same range', async () => {
    expect(await findTailscaleIPv4(noCli, tailscale as never)).toBe('100.70.1.2')
    expect(await findTailscaleIPv4(noCli, { utun7: [address('100.80.0.1')] } as never)).toBe(null)
  })
})
