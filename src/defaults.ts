/**
 * The constants only Slack knows: its default sign-in scopes and the ids a read accepts.
 *
 * A Read-only sign-in asks for the consent-list reads (`channels:read`, `groups:read`, `im:read`, `mpim:read`),
 * public-channel search, the user profile, the private and direct-message search the mentions source uses, and
 * direct-message and group-message history. A Read and write sign-in adds the public and private channel write scopes
 * and the scopes the actions need. Those write scopes let Slack's `slack_create_conversation` tool create a channel and
 * invite the people named in `user_ids`, let `channel_invite` add people to a channel that already exists, and let
 * `mark_read` mark a channel read. `chat:write` lets `reply` and `send` post with `chat.postMessage` and `delete`
 * remove the account's own message with `chat.delete`; `im:write` lets `plan_send` open the direct message with a
 * person (`conversations.open`) and lets `mark_read` mark one read; `files:write` lets `send` share the files it
 * previewed (`files.completeUploadExternal`). A private **channel**'s history needs `groups:history`, which is
 * deliberately not a default: the plugin never reads a private channel's history unless a person adds that scope, and
 * `docs/configuration.md` says so beside the channels setting.
 */

/** The loopback redirect the Slack app should list; the plugin's default. */
export const DEFAULT_REDIRECT_URI = "http://localhost:8765/callback"

/** What a sign-in may do: read only, or read and write. */
export const SIGN_IN_ACCESS = ["read", "write"] as const
export type SlackAccess = (typeof SIGN_IN_ACCESS)[number]

/** The scopes a read-only sign-in asks for: nothing here can change, send, share or delete. */
export const READ_SCOPES: readonly string[] = [
  "channels:history",
  "channels:read",
  "groups:read",
  "im:history",
  "im:read",
  "mpim:history",
  "mpim:read",
  "search:read.public",
  "search:read.private",
  "search:read.im",
  "search:read.mpim",
  "users:read",
]

/** What a Read and write sign-in adds: creating a channel and inviting people, posting, sharing files and marking read. */
export const WRITE_SCOPES: readonly string[] = [
  "channels:write",
  "chat:write",
  "files:write",
  "groups:write",
  "im:write",
]

/** The user scopes every sign-in may ask for unless the alias's profile names fewer. */
export const DEFAULT_SCOPES: readonly string[] = [
  "channels:history",
  "channels:read",
  "channels:write",
  "chat:write",
  "files:write",
  "groups:read",
  "groups:write",
  "im:history",
  "im:read",
  "im:write",
  "mpim:history",
  "mpim:read",
  "search:read.public",
  "search:read.private",
  "search:read.im",
  "search:read.mpim",
  "users:read",
]

/** The scopes a sign-in asks for at each choice. */
export const ACCESS_SCOPES: Readonly<Record<SlackAccess, readonly string[]>> = {
  read: READ_SCOPES,
  write: DEFAULT_SCOPES,
}

/** The most channels one read and its cursor take: 16 ids with the longest cursors stay within the cursor's 1,024 characters. */
export const MAX_CHANNELS = 16

/** A channel (`C…`), private channel or group (`G…`), direct message (`D…`), or a user whose direct messages to read (`U…`, `W…`). */
export const CHANNEL_ID = /^[CDGUW][A-Z0-9]{8,12}$/

/** A workspace (`T…`) or an Enterprise Grid organization (`E…`), as Slack's ids carry them. */
export const TEAM_ID = /^[TE][A-Z0-9]{2,20}$/

/** A person's Slack id, `U…`, or an Enterprise Grid `W…`. */
export const USER_ID = /^[UW][A-Z0-9]{2,20}$/
