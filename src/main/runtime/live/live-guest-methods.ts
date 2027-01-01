// View and Work are allowlists. Full follows the permissions of a paired desktop.
const names = (prefix: string, methods: string): string[] =>
  methods.split(' ').map((method) => `${prefix}.${method}`)

/** Reads and streams, plus the caller's own subscriptions. Nothing here changes the workstation. */
const VIEW_METHODS: ReadonlySet<string> = new Set([
  'status.get',
  'folderWorkspace.list',
  'projectGroup.list',
  'agent.list',
  'markdown.readTab',
  'session.readTerminalScrollback',
  ...names('live', 'state subscribe unsubscribe requestWork presence mention'),
  ...names('runtime.clientEvents', 'subscribe unsubscribe'),
  ...names('repo', 'list show baseRefDefault gitAvailable searchRefs sparsePresets'),
  ...names('worktree', 'list ps detectedList lineageList show listRetiredNames'),
  // `activate` only shows the tab to the caller: see guestActivation.
  ...names(
    'session.tabs',
    'activate list listAll subscribe subscribeAll unsubscribe unsubscribeAll'
  ),
  ...names(
    'terminal',
    'list show read wait agentId agentStatus isRunningAgent resolveIdentity resolvePane getDisplayMode subscribe unsubscribe multiplex ackOutput'
  ),
  ...names(
    'agentSession',
    'agents conversationOutline currentRequests find history item modelCatalog options subscribe subscribeAvailability subscribeStatus subscribeTurnCompletions unsubscribe workflowAgentTranscript'
  ),
  ...names('agentSessionAttachment', 'read readTextChunk')
])

/** Full may follow paths and transcripts outside the projects. Stop those reads and watches on revocation. */
const PATH_READS: ReadonlySet<string> = new Set([
  ...names(
    'files',
    'list listAll listMarkdownDocuments pathsExist read readChunk readDir readDocPreview readDocPreviewChunk readPreview resolveTerminalPath search searchPaths stat watch unwatch'
  ),
  ...names(
    'git',
    'blame branchCompare branchDiff checkIgnored commitCompare commitDiff conflictOperation diff history localBranches mutationInFlight refs remoteCommitUrl remoteFileUrl status submoduleStatus taskFolderMemberDiff taskFolderStatus upstreamStatus'
  ),
  ...names('agentSession', 'readVisual readVisualImage'),
  ...names('nativeChat', 'readSession subscribe unsubscribe')
])

/** Work permission also allows a save checked against the project's current disk version. */
const OPEN_METHODS: ReadonlySet<string> = new Set([
  'files.clangdSession',
  'files.clangd',
  'session.tabs.createTerminal',
  'terminal.create',
  'files.writeIfUnchanged'
])

/** Acts on the terminal its params name, so the guest must hold that one too. */
const TERMINAL_METHODS: ReadonlySet<string> = new Set(
  names(
    'terminal',
    'send submitInput split close stop rename clearBuffer resetInputModes updateViewport resizeForClient'
  )
)

/** Acts on a tab. The handler checks whose it is, with assertMayCloseTab. */
const TAB_METHODS: ReadonlySet<string> = new Set(['session.tabs.close'])

export type LiveGuestMethodClass = 'view' | 'path' | 'open' | 'terminal' | 'tab' | 'full'

export function liveGuestMethodClass(methodName: string): LiveGuestMethodClass {
  if (VIEW_METHODS.has(methodName)) {
    return 'view'
  }
  if (PATH_READS.has(methodName)) {
    return 'path'
  }
  if (OPEN_METHODS.has(methodName)) {
    return 'open'
  }
  if (TAB_METHODS.has(methodName)) {
    return 'tab'
  }
  return TERMINAL_METHODS.has(methodName) ? 'terminal' : 'full'
}
