// A guest's computer keeps one entry per host, and an invite never replaces a lasting pairing.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { encodeLiveInvite, parseLiveInvite } from '#shared/remote-runtime/pairing/live-invite'
import type { LiveInvites } from '#shared/live/live-session-contract'
import { listEnvironments } from '#shared/remote-runtime/host-store/runtime-environment-store'
import { verifyAndAddRuntimeEnvironmentFromPairingCode } from '../runtime/environments/pairing/runtime-environment-pairing-verification'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../runtime/rpc/server/runtime-rpc'
import { joinLiveSession } from '../runtime/live/live-join'
import { liveSessionServiceOf } from './live-service-registry'

let base: string
let guestData: string
let runtime: OrcaRuntimeService
let server: OrcaRuntimeRpcServer

beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), 'orca-live-join-'))
  guestData = join(base, 'guest')
  mkdirSync(guestData)
  mkdirSync(join(base, 'host'))
  runtime = new OrcaRuntimeService()
  server = new OrcaRuntimeRpcServer({
    runtime,
    userDataPath: join(base, 'host'),
    enableWebSocket: true,
    wsPort: 0
  })
  await server.start()
})

afterEach(async () => {
  await server.stop()
  rmSync(base, { recursive: true, force: true })
})

const start = (): Promise<LiveInvites> => liveSessionServiceOf(runtime)!.start('loopback')
const accept = (invite: string) => joinLiveSession(guestData, { invite }, () => {})

it('joins by invite, renews the same entry for a later session, and refuses an ended one', async () => {
  const first = await start()
  expect(await accept(first.guestInvite)).toMatchObject({ ok: true })
  const [joined] = await listEnvironments(guestData)
  expect(joined).toMatchObject({ source: 'live-session' })

  await liveSessionServiceOf(runtime)!.stop()
  const second = await start()
  // The ended session's credential, at the address the new one answers on.
  const { deviceToken } = parseLiveInvite(first.guestInvite)!
  const ended = encodeLiveInvite({ ...parseLiveInvite(second.guestInvite)!, deviceToken })
  expect(await accept(ended)).toMatchObject({ ok: false, kind: 'access-link-invalid' })
  expect(await accept(second.guestInvite)).toMatchObject({ ok: true, updatedExisting: true })
  expect((await listEnvironments(guestData)).map(({ id }) => id)).toEqual([joined!.id])
  expect(await accept('https://example.com')).toMatchObject({ ok: false })
})

it('keeps a lasting pairing when its owner opens an invite, and lets one replace a live seat', async () => {
  const { guestInvite, ownerInvite } = await start()
  await accept(guestInvite)
  const offer = server.createPairingOffer({ address: '127.0.0.1', scope: 'runtime', name: 'Mac' })
  const pair = () =>
    verifyAndAddRuntimeEnvironmentFromPairingCode(guestData, {
      name: 'Workstation',
      pairingCode: offer.available ? offer.pairingUrl : '',
      allowLoopback: true
    })
  expect(await pair()).toMatchObject({ ok: true, updatedExisting: true })
  const [paired] = await listEnvironments(guestData)
  expect(paired!.source).toBeUndefined()
  expect(await accept(ownerInvite)).toMatchObject({ ok: false, errorCode: 'alreadyPairedAddAgain' })
  expect((await listEnvironments(guestData))[0]).toEqual(paired)
})
