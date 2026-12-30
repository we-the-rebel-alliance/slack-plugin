/**
 * What a handler asks the provider for, independent of how it is answered. The real provider reads Slack through the
 * account's MCP server and its Web API calls; the tests answer the same interface with recorded synthetic data.
 */

/** Whose sign-in answered: the workspace, its owner and the ids a probe reports. */
export interface SlackIdentity {
  /** The workspace id, `T…`, or an Enterprise Grid org's `E…` id. */
  readonly teamId: string
  /** The workspace's name, when Slack gives one. */
  readonly teamName?: string
  /** The Enterprise Grid organisation, `E…`; absent outside a grid. */
  readonly enterpriseId?: string
  /** The grid organisation's name, when Slack gives one. */
  readonly enterpriseName?: string
  /** The signed-in user, `U…` or `W…`. */
  readonly userId: string
  /** The user's name, when Slack gives one. */
  readonly userName?: string
  /** The workspace's address, such as `example.slack.com`, when Slack gives one. */
  readonly host?: string
  /** The scopes Slack says the sign-in holds, from `auth.test`'s `x-oauth-scopes` header; absent when it sends none. */
  readonly scopes?: readonly string[]
  /** A trusted revision of the credential generation that answered, when this sign-in path can establish one. */
  readonly credentialRevision?: string
}

/** One signed-in account: the OpenCode credential that holds it, and the workspace and user Slack names. */
export interface SignedInAccount {
  /** The credential's OpenCode id, which never changes when the account is made active or another is signed in. */
  readonly credentialID: string
  /** A trusted revision of the credential generation, when this sign-in path can establish one. */
  readonly credentialRevision?: string
  /** True for the credential OpenCode uses when a call on this server names no other. */
  readonly active: boolean
  readonly identity: SlackIdentity
}

/** One message as Slack's answers give it. */
export interface SlackMessage {
  readonly ts: string
  readonly user?: string
  readonly name?: string
  readonly text: string
  readonly threadTs?: string
  readonly replies?: number
  readonly permalink?: string
}

/** One page of a channel or thread read: its messages, and the cursor of the next page when Slack sends one. */
export interface ChannelPage {
  readonly messages: readonly SlackMessage[]
  readonly next?: string
}

/** One conversation a person may confirm as a scope value. */
export interface ChannelOption {
  readonly id: string
  readonly label?: string
}

/**
 * One account's conversations as one read answers them: the options, and whether Slack had more than the read took.
 * The read follows a bounded number of pages and keeps at most 64 options, so `truncated` is true when it stopped with
 * a page still unread, never a guess about how many more there are.
 */
export interface ChannelListing {
  readonly options: readonly ChannelOption[]
  readonly truncated: boolean
}

/** One page of `assistant.search.context`: Slack's own result items, the next page's cursor, and whether Slack stopped paging early. */
export interface SearchPage {
  readonly messages: readonly unknown[]
  readonly next?: string
  /** True when Slack reports `page_limit_reached: true` and stops paging early even with an empty `next_cursor`. */
  readonly pageLimitReached?: boolean
}

/** One person, as `users.info` names them. */
export interface SlackUser {
  /** The user id, `U…` or `W…`. */
  readonly id: string
  /** The person's display name, or their real name, or their handle, when Slack gives one. */
  readonly name?: string
  /** True for a deactivated account, which cannot receive a message. */
  readonly deleted: boolean
}

/** One workspace's people as `users.list` answers them: the rows read, and whether Slack had more than the read took. */
export interface UserListing {
  readonly users: readonly SlackUser[]
  readonly truncated: boolean
}

/** What kind of conversation `conversations.info` describes. */
export type ConversationKind = "public" | "private" | "mpim" | "im"

/** One conversation, as `conversations.info` describes it. */
export interface SlackConversation {
  readonly id: string
  readonly kind: ConversationKind
  /** True when `conversations.info` did not send boolean `is_im` and `is_mpim` flags to distinguish channels from DMs. */
  readonly kindUnknown?: true
  /** The channel's name, without `#`, when Slack gives one. */
  readonly name?: string
  /** How many people are in it, when Slack counts them. */
  readonly members?: number
  /** A direct message's other person, `U…` or `W…`. */
  readonly user?: string
  readonly archived: boolean
}

/** One file, as `files.info` describes it. */
export interface SlackFile {
  readonly id: string
  /** The file's original filename, when Slack gives one. */
  readonly name?: string
  /** The file's title in Slack, when Slack gives one. */
  readonly title?: string
}

/** One file the account uploaded and has not shared yet, by its id, with the title it is shared under. */
export interface PendingFile {
  readonly id: string
  readonly title?: string
}

/** The call a handler runs in, as the MCP tool executor needs it. */
export interface ToolCall {
  readonly sessionID: string
  readonly agent: string
  readonly messageID: string
  readonly id: string
  readonly signal: AbortSignal
  progress(update?: Readonly<Record<string, unknown>>): Promise<void>
}

/** What one of Slack's own MCP tools answered: its structured output, when it gave one, and its text parts. */
export interface ToolAnswer {
  readonly output?: unknown
  readonly text: string
}

/** The input of one channel read, as Slack's `slack_read_channel` tool takes it. */
export interface ChannelRead {
  readonly channel_id: string
  readonly oldest?: string
  readonly latest?: string
  readonly cursor?: string
  readonly limit?: number
}

/** The input of one thread read, as Slack's `slack_read_thread` tool takes it. */
export interface ThreadRead {
  readonly channel_id: string
  readonly message_ts: string
  readonly cursor?: string
  readonly limit?: number
}

/**
 * One account's Slack reads and writes. Every method takes the account alias; the provider resolves that alias's own
 * MCP server and credential, so two workspaces never share a token.
 */
export interface SlackProvider {
  /** When the answer was read, UTC ISO. */
  asOf(): string
  /** `auth.test`: the workspace, the user and the scopes its sign-in holds. Never reads content. */
  identity(alias: string, signal?: AbortSignal, sessionID?: string): Promise<SlackIdentity>
  /** Every credential the alias's server holds, each resolved without making it active. */
  accounts(alias: string, signal?: AbortSignal, sessionID?: string): Promise<readonly SignedInAccount[]>
  /** `slack_read_channel`, through the alias's own MCP server. */
  readChannel(alias: string, input: ChannelRead, call: ToolCall): Promise<ChannelPage>
  /** `slack_read_thread`, through the alias's own MCP server. */
  readThread(alias: string, input: ThreadRead, call: ToolCall): Promise<ChannelPage>
  /** `slack_list_user_channels`, through the alias's own MCP server (or `users.conversations` in broker mode): the options, and whether a page was left unread. */
  listChannels(alias: string, call: ToolCall): Promise<ChannelListing>
  /** All public and private channels the user is a member of, for zero-config workspace discovery. */
  listAllChannels?(
    alias: string,
    call: ToolCall,
    options?: { readonly types?: string; readonly excludeArchived?: boolean; readonly excludeDirect?: boolean },
  ): Promise<ChannelListing>
  /** `assistant.search.context`, as the alias's own sign-in. */
  search(alias: string, input: Readonly<Record<string, string>>, signal?: AbortSignal, sessionID?: string): Promise<SearchPage>
  /** `conversations.mark`, as the alias's own sign-in. */
  mark(alias: string, input: { readonly channel: string; readonly ts: string }, signal?: AbortSignal, sessionID?: string): Promise<void>
  /** `conversations.invite`, as the alias's own sign-in: the people in `users` join `channel`. */
  invite(alias: string, input: { readonly channel: string; readonly users: readonly string[] }, signal?: AbortSignal, sessionID?: string): Promise<void>
  /** `chat.postMessage`, as the alias's own sign-in: `text` in `channel`, under `threadTs` when given. Answers the posted ts. */
  postMessage(alias: string, input: { readonly channel: string; readonly text: string; readonly threadTs?: string }, signal?: AbortSignal, sessionID?: string): Promise<{ readonly channel: string; readonly ts: string }>
  /** `chat.update`, as the alias's own sign-in: replaces the text of one of the account's own messages. */
  editMessage(alias: string, input: { readonly channel: string; readonly ts: string; readonly text: string }, signal?: AbortSignal, sessionID?: string): Promise<void>
  /** `chat.scheduleMessage`: posts `text` in `channel` at `postAt`, a Unix time in seconds. Answers the message's own ts. */
  scheduleMessage(alias: string, input: { readonly channel: string; readonly text: string; readonly postAt: string; readonly threadTs?: string }, signal?: AbortSignal, sessionID?: string): Promise<{ readonly channel: string; readonly ts?: string; readonly scheduledID?: string }>
  /** `reactions.add`, as the alias's own sign-in: the account's reaction `name` on one message. */
  react(alias: string, input: { readonly channel: string; readonly ts: string; readonly name: string }, signal?: AbortSignal, sessionID?: string): Promise<void>
  /** `reactions.remove`, as the alias's own sign-in: takes the account's reaction `name` off one message. */
  unreact(alias: string, input: { readonly channel: string; readonly ts: string; readonly name: string }, signal?: AbortSignal, sessionID?: string): Promise<void>
  /** One of Slack's own MCP tools, run through the alias's server: the vendor tool decides its input and answer. */
  invoke(alias: string, tool: string, input: Readonly<Record<string, unknown>>, call: ToolCall): Promise<ToolAnswer>
  /** `users.info`: who one user id is. */
  user(alias: string, id: string, signal?: AbortSignal, sessionID?: string): Promise<SlackUser>
  /** `users.list`: the workspace's people, bounded to the rows one read takes. */
  listUsers(alias: string, signal?: AbortSignal, sessionID?: string): Promise<UserListing>
  /** `conversations.setTopic`: set one channel's topic. */
  setTopic(alias: string, input: { readonly channel: string; readonly topic: string }, signal?: AbortSignal, sessionID?: string): Promise<void>
  /** `conversations.archive`: archive one channel. */
  archiveChannel(alias: string, input: { readonly channel: string }, signal?: AbortSignal, sessionID?: string): Promise<void>
  /** `chat.deleteScheduledMessage`: delete one scheduled message before it posts. */
  deleteScheduledMessage(alias: string, input: { readonly channel: string; readonly scheduledMessageId: string }, signal?: AbortSignal, sessionID?: string): Promise<void>
  /** `conversations.info`: what one conversation is and how many people it reaches. */
  conversation(alias: string, id: string, signal?: AbortSignal, sessionID?: string): Promise<SlackConversation>
  /** `files.info`: a file's real name and title, when Slack lets this sign-in read it. */
  file?(alias: string, id: string, signal?: AbortSignal, sessionID?: string): Promise<SlackFile | undefined>
  /** `conversations.open`: the direct message with one person, opened when there is none. Answers its id and its other person. */
  openDirect(alias: string, user: string, signal?: AbortSignal, sessionID?: string): Promise<{ readonly channel: string; readonly user?: string }>
  /** `conversations.replies`: one message, by its conversation, its ts and the thread it sits in; undefined when Slack has none. */
  message(alias: string, input: { readonly channel: string; readonly ts: string; readonly threadTs: string }, signal?: AbortSignal, sessionID?: string): Promise<SlackMessage | undefined>
  /** `files.completeUploadExternal`: share uploaded files in `channel`, with `text` as their message. Answers the ts when Slack gives one. */
  shareFiles(alias: string, input: { readonly channel: string; readonly text: string; readonly files: readonly PendingFile[] }, signal?: AbortSignal, sessionID?: string): Promise<{ readonly channel: string; readonly ts?: string }>
  /** `chat.delete`: delete one message. */
  deleteMessage(alias: string, input: { readonly channel: string; readonly ts: string }, signal?: AbortSignal, sessionID?: string): Promise<void>
}
