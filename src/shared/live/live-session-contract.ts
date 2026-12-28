// What a live session's people see of each other. The daemon owns this state; clients only read it.
export type LiveRole = 'owner' | 'guest'

/** `view`: sees everything and changes nothing. `work`: also opens tabs, and types in those. */
export type LiveGuestAccess = 'view' | 'work'

export type LivePeer = {
  /** Assigned by the daemon from the connection's credential, never sent by a client. */
  peerId: string
  name: string
  role: LiveRole
  connected: boolean
  access: LiveGuestAccess
  /** The guest asked to work and the owner has not answered yet. */
  asksToWork: boolean
}

export type LiveSessionState =
  | { active: false }
  | {
      active: true
      sessionId: string
      endpoint: string
      /** The reader's own seat. */
      you: string | null
      peers: LivePeer[]
    }

export type LiveSubscriptionFrame =
  | { type: 'state'; subscriptionId: string; state: LiveSessionState }
  | { type: 'end' }

export type LiveInvites = { guestInvite: string; ownerInvite: string }

export const LIVE_GUEST_REFUSED = 'live_guest_refused'
export const LIVE_NAME_MAX_CHARACTERS = 60
