import { randomUUID } from 'node:crypto'
import {
  LIVE_NAME_MAX_CHARACTERS,
  liveAccessAllowsWork,
  type LiveAccessRequest,
  type LiveGuestAccess,
  type LiveInvites,
  type LiveMentionFrame,
  type LiveMentionResult,
  type LivePeer,
  type LivePresence,
  type LivePresenceFrame,
  type LiveRole,
  type LiveSessionState,
  type LiveTabLocation
} from '#shared/live/live-session-contract'
import { encodeLiveInvite } from '#shared/remote-runtime/pairing/live-invite'
import {
  PAIRING_OFFER_VERSION,
  type PairingOffer
} from '#shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import {
  findLiveCredential,
  mintLiveCredential,
  type LiveCredential,
  type LiveSeat
} from './live-tokens'

export type LiveBind = 'tailnet' | 'loopback'

type LiveSessionHost = {
  /** The daemon's public key and name, which every invite carries. */
  identity: () => Pick<PairingOffer, 'publicKeyB64' | 'hostDescriptor'> | null
  listen: (host: string) => Promise<{ endpoint: string }>
  stopListening: () => Promise<void>
  tailnetAddress: () => Promise<string | null>
  /** Ends every signed-in live socket whose seat is gone. */
  closeEndedSockets: () => void
}

export type LiveFullControl = {
  readonly signal: AbortSignal
  readonly desktopControl: boolean
}

type Session = {
  id: string
  endpoint: string
  owner: LiveCredential
  guest: LiveCredential
  guestAccess: LiveGuestAccess
  fullControl?: { controller: AbortController; grant: LiveFullControl }
  guestRequest: LiveAccessRequest | null
  nextMention: Map<string, number>
}

type Follower = {
  peerId: string
  role: LiveRole
  name: string
  subscriptionId: string
  acceptsMentions?: boolean
  sequence: number
  nextFrame: number
  notify: () => void
  send: (frame: LivePresenceFrame | LiveMentionFrame) => void
}

/** One live session at a time: who may join, what the guest may do, and who is here now. */
export class LiveSessionService {
  private session: Session | null = null
  private changing: Promise<unknown> = Promise.resolve()
  private readonly followers = new Set<Follower>()
  private readonly accessListeners = new Set<() => void>()
  private readonly seatSockets = new Map<string, number>()
  private readonly seatNames = new Map<string, string>()

  constructor(private readonly host: LiveSessionHost) {}

  start(bind: LiveBind): Promise<LiveInvites> {
    return this.inTurn(async () => {
      if (!this.session) {
        const address = bind === 'loopback' ? '127.0.0.1' : await this.host.tailnetAddress()
        if (!address) {
          throw new Error('live_tailscale_unavailable')
        }
        const { endpoint } = await this.host.listen(address)
        const id = randomUUID()
        this.session = {
          id,
          endpoint,
          owner: mintLiveCredential('owner', id),
          guest: mintLiveCredential('guest', id),
          guestAccess: 'view',
          guestRequest: null,
          nextMention: new Map()
        }
        this.changed()
      }
      return this.invites()
    })
  }

  stop(): Promise<void> {
    return this.inTurn(async () => {
      if (!this.session) {
        return
      }
      // Credentials end before the listener does, so nothing signs in while it closes.
      const ended = this.session
      this.session = null
      ended.fullControl?.controller.abort()
      this.seatNames.clear()
      this.host.closeEndedSockets()
      this.changed()
      await this.host.stopListening()
    })
  }

  invites(): LiveInvites {
    const session = this.required()
    return {
      guestInvite: this.inviteFor(session, session.guest),
      ownerInvite: this.inviteFor(session, session.owner)
    }
  }

  /** Ends the guest's seat and every copy of its invite; a new invite must be sent to rejoin. */
  removeGuest(): LiveInvites {
    const session = this.required()
    this.seatNames.delete(session.guest.seatId)
    session.nextMention.delete(session.guest.seatId)
    session.guest = mintLiveCredential('guest', session.id)
    this.changeAccess(session, 'view')
    session.guestRequest = null
    this.host.closeEndedSockets()
    this.changed()
    return this.invites()
  }

  onGuestAccessChange(listener: () => void): () => void {
    this.accessListeners.add(listener)
    return () => this.accessListeners.delete(listener)
  }

  setGuestAccess(
    access: LiveGuestAccess | null,
    guestId?: string,
    desktopControl = false
  ): LiveGuestAccess {
    const session = this.required()
    // A delayed approval must not grant access to a replacement guest.
    if (guestId !== undefined && guestId !== session.guest.seatId) {
      throw new Error('live_guest_changed')
    }
    if (
      access !== null &&
      (session.guestAccess !== access ||
        (access === 'full' && session.fullControl?.grant.desktopControl !== desktopControl))
    ) {
      this.changeAccess(session, access, desktopControl)
    }
    session.guestRequest = null
    this.changed()
    return session.guestAccess
  }

  // Each approval has a distinct lifetime. Regranting Full never reactivates an old stream.
  private changeAccess(session: Session, access: LiveGuestAccess, desktopControl = false): void {
    const prior = session.fullControl
    session.guestAccess = access
    if (access === 'full') {
      const controller = new AbortController()
      session.fullControl = { controller, grant: { signal: controller.signal, desktopControl } }
    } else {
      session.fullControl = undefined
    }
    prior?.controller.abort()
    for (const listener of this.accessListeners) {
      listener()
    }
  }

  fullControlFor(seatId: string): LiveFullControl | undefined {
    return this.session?.guest.seatId === seatId ? this.session.fullControl?.grant : undefined
  }

  requestWork(seatId: string | undefined, access: LiveAccessRequest = 'work'): void {
    const session = this.required()
    if (session.guest.seatId !== seatId) {
      throw new Error('live_guest_only')
    }
    if (
      session.guestAccess === 'full' ||
      session.guestAccess === access ||
      session.guestRequest === access
    ) {
      return
    }
    session.guestRequest = access
    this.changed()
  }

  signIn(token: string): LiveSeat | null {
    const session = this.session
    const found = session && findLiveCredential([session.owner, session.guest], token)
    return found ? { seatId: found.seatId, role: found.role, sessionId: found.sessionId } : null
  }

  isSeated(seat: LiveSeat): boolean {
    return this.session?.[seat.role].seatId === seat.seatId
  }

  /** Read at each call and each input frame, so a withdrawn permission stops at once. */
  guestAccessFor(seatId: string): LiveGuestAccess {
    return this.session?.guest.seatId === seatId ? this.session.guestAccess : 'view'
  }

  guestMayWork(seatId: string): boolean {
    return liveAccessAllowsWork(this.guestAccessFor(seatId))
  }

  socketOpened({ seatId }: LiveSeat): void {
    this.seatSockets.set(seatId, (this.seatSockets.get(seatId) ?? 0) + 1)
    this.changed()
  }

  socketClosed({ seatId }: LiveSeat): void {
    const left = (this.seatSockets.get(seatId) ?? 1) - 1
    if (left > 0) {
      this.seatSockets.set(seatId, left)
    } else {
      this.seatSockets.delete(seatId)
    }
    this.changed()
  }

  /** Older subscribers treat an unknown frame as the end of their stream. */
  mention(
    peerId: string,
    sessionId: string,
    recipientId: string,
    location: LiveTabLocation
  ): LiveMentionResult {
    const session = this.session
    if (!session || session.id !== sessionId || recipientId === peerId) {
      return 'unavailable'
    }
    const active = [...this.followers].filter(
      (peer) =>
        peer.role === 'owner' ||
        (peer.peerId === session.guest.seatId && this.seatSockets.has(peer.peerId))
    )
    const recipients = active.filter((peer) => peer.peerId === recipientId && peer.acceptsMentions)
    if (!active.some((peer) => peer.peerId === peerId) || !recipients.length) {
      return 'unavailable'
    }
    const now = performance.now()
    if (now < (session.nextMention.get(peerId) ?? 0)) {
      return 'cooldown'
    }
    session.nextMention.set(peerId, now + 3000)
    for (const recipient of recipients) {
      recipient.send({ type: 'mention', sessionId, peerId, location })
    }
    return 'sent'
  }

  /** A cursor dies with its subscription. Never record text or replay it to a later guest. */
  publish(
    peerId: string,
    update: {
      sessionId: string
      guestId: string
      subscriptionId: string
      sequence: number
      presence: LivePresence | null
    }
  ): boolean {
    const session = this.session
    if (!session || session.id !== update.sessionId || session.guest.seatId !== update.guestId) {
      return false
    }
    const from = [...this.followers].find(
      (f) => f.peerId === peerId && f.subscriptionId === update.subscriptionId
    )
    if (
      !from ||
      from.sequence >= update.sequence ||
      (from.role === 'guest' && peerId !== session.guest.seatId)
    ) {
      return false
    }
    from.sequence = update.sequence
    const now = performance.now()
    if (update.presence && now < from.nextFrame) {
      return false
    }
    from.nextFrame = now + 30
    let presence = update.presence
    if (presence && from.role === 'guest' && !this.guestMayWork(peerId)) {
      presence = { ...presence, preview: undefined }
    }
    for (const peer of this.followers) {
      if (
        peer.peerId !== peerId &&
        (peer.role === 'owner' || peer.peerId === session.guest.seatId)
      ) {
        peer.send({ type: 'presence', peerId, sessionId: session.id, presence })
      }
    }
    return true
  }

  /** A client showing this session. Its declared name is a label only, never authority. */
  follow(
    peer: {
      peerId: string
      role: LiveRole
      name: string | undefined
      subscriptionId: string
      acceptsMentions?: boolean
    },
    emit: (state: LiveSessionState) => void,
    send: Follower['send']
  ): () => void {
    const name = peer.name?.trim().slice(0, LIVE_NAME_MAX_CHARACTERS) || ''
    if (name) {
      this.seatNames.set(peer.peerId, name)
    }
    const follower: Follower = {
      subscriptionId: peer.subscriptionId,
      acceptsMentions: peer.acceptsMentions,
      sequence: 0,
      nextFrame: 0,
      send,
      peerId: peer.peerId,
      role: peer.role,
      name,
      notify: () => emit(this.stateFor(peer.peerId))
    }
    this.followers.add(follower)
    this.changed()
    return () => {
      if (this.followers.delete(follower)) {
        const session = this.session
        if (session && ![...this.followers].some((f) => f.peerId === peer.peerId)) {
          for (const remaining of this.followers) {
            remaining.send({
              type: 'presence',
              sessionId: session.id,
              peerId: peer.peerId,
              presence: null
            })
          }
        }
        this.changed()
      }
    }
  }

  stateFor(peerId: string | null): LiveSessionState {
    const session = this.session
    if (!session) {
      return { active: false }
    }
    const owners = new Map<string, LivePeer>()
    const { seatId } = session.guest
    let guestMentions: true | undefined
    for (const { peerId: id, role, name, acceptsMentions } of this.followers) {
      if (role === 'owner') {
        owners.set(id, {
          peerId: id,
          name,
          role,
          connected: true,
          canReceiveMentions: acceptsMentions ? true : owners.get(id)?.canReceiveMentions,
          access: 'work',
          asksToWork: false
        })
      } else if (id === seatId && acceptsMentions) {
        guestMentions = true
      }
    }
    // By its sockets, not its follows: a client that connects without saying so is still shown.
    const guestHere = this.seatSockets.has(seatId)
    const guest: LivePeer = {
      peerId: seatId,
      name: this.seatNames.get(seatId) ?? '',
      role: 'guest',
      connected: guestHere,
      canReceiveMentions: guestMentions,
      access: session.guestAccess,
      asksToWork: session.guestRequest === 'work',
      requestedAccess: session.guestRequest
    }
    const known = guestHere || this.seatNames.has(seatId)
    return {
      active: true,
      sessionId: session.id,
      endpoint: session.endpoint,
      supportsFullAccess: true,
      supportsFullRuntimeAccess: true,
      you: peerId,
      peers: [...owners.values(), ...(known ? [guest] : [])]
    }
  }

  private inviteFor(session: Session, credential: LiveCredential): string {
    const identity = this.host.identity()
    if (!identity) {
      throw new Error('live_identity_unavailable')
    }
    return encodeLiveInvite({
      v: PAIRING_OFFER_VERSION,
      endpoint: session.endpoint,
      deviceToken: credential.token,
      scope: 'runtime',
      ...identity
    })
  }

  private required(): Session {
    if (!this.session) {
      throw new Error('live_session_inactive')
    }
    return this.session
  }

  private changed(): void {
    for (const { notify } of this.followers) {
      notify()
    }
  }

  /** Starting and stopping bind and release one port, so they never overlap. */
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const turn = this.changing.then(work, work)
    this.changing = turn.catch(() => undefined)
    return turn
  }
}
