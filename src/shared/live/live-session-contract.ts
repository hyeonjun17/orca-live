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

export const LIVE_PREVIEW_LIMIT = 1024

export type LivePosition = { line: number; column: number }

/** Coordinates belong to a document or a terminal grid, never to the desktop. */
export type LivePresence = {
  worktreeId: string
  surface:
    | { kind: 'terminal'; tabId: string; leafId: string; title: string }
    | { kind: 'file'; path: string; editing: boolean }
    | { kind: 'chat'; tabId: string }
  caret?: LivePosition
  pointer?: LivePosition
  preview?: string
}

export type LivePresenceFrame = {
  type: 'presence'
  peerId: string
  sessionId: string
  presence: LivePresence | null
}

export type LiveSubscriptionFrame =
  | { type: 'state'; subscriptionId: string; state: LiveSessionState }
  | LivePresenceFrame
  | { type: 'end' }

export type LiveInvites = { guestInvite: string; ownerInvite: string }

export type LiveJoinRequest = { invite: string }

export const LIVE_NAME_MAX_CHARACTERS = 60
