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
 * previewed (`files.completeUploadExternal`). `groups:history` reads private channel history and `mpim:write` marks
 * group messages read; both are in the default scope list so `DEFAULT_SCOPES` matches `docs/slack-app-manifest.json`.
 */

/** The loopback redirect the Slack app should list; the plugin's default. */
export const DEFAULT_REDIRECT_URI = "http://localhost:8765/callback"

/** The most seconds ahead Slack schedules a message: 120 days. */
export const SCHEDULE_AHEAD_SECONDS = 120 * 24 * 60 * 60

/** What a sign-in may do: read only, or read and write. */
export const SIGN_IN_ACCESS = ["read", "write"] as const
export type SlackAccess = (typeof SIGN_IN_ACCESS)[number]

/** The scopes a read-only sign-in asks for: nothing here can change, send, share or delete. */
export const READ_SCOPES: readonly string[] = [
  "channels:history",
  "channels:read",
  "groups:history",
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

/** What a Read and write sign-in adds: creating a channel and inviting people, posting, reacting, sharing files and marking read. */
export const WRITE_SCOPES: readonly string[] = [
  "channels:write",
  "chat:write",
  "files:write",
  "groups:write",
  "im:write",
  "mpim:write",
  "reactions:write",
]

/** The user scopes every sign-in may ask for unless the alias's profile names fewer. Matches `docs/slack-app-manifest.json`. */
export const DEFAULT_SCOPES: readonly string[] = [
  "channels:history",
  "channels:read",
  "channels:write",
  "chat:write",
  "files:write",
  "groups:history",
  "groups:read",
  "groups:write",
  "im:history",
  "im:read",
  "im:write",
  "mpim:history",
  "mpim:read",
  "mpim:write",
  "reactions:write",
  "search:read.public",
  "search:read.private",
  "search:read.im",
  "search:read.mpim",
  "users:read",
]

/** Minimal read-only scopes for `slack.workspace` (`events_list`, `thread_read`). */
export const WORKSPACE_READ_SCOPES: readonly string[] = [
  "channels:history",
  "channels:read",
  "groups:history",
  "groups:read",
  "search:read.private",
  "search:read.public",
  "users:read",
]

/** Minimal read-only scopes for `slack.mentions` (`mentions_list`). */
export const MENTIONS_READ_SCOPES: readonly string[] = [
  "search:read.im",
  "search:read.mpim",
  "search:read.private",
  "search:read.public",
  "users:read",
]

/** Minimal read-only scopes for `slack.direct` (`direct_list`, `direct_thread_read`). */
export const DIRECT_READ_SCOPES: readonly string[] = [
  "channels:history",
  "groups:history",
  "im:history",
  "mpim:history",
  "search:read.im",
  "search:read.mpim",
  "search:read.private",
  "search:read.public",
  "users:read",
]

/** Minimal read-only scopes for `slack.channels` (`channels_list`, `channels_snapshot`). */
export const CHANNELS_READ_SCOPES: readonly string[] = [
  "channels:read",
  "groups:read",
  "im:read",
  "mpim:read",
  "users:read",
]

/** Minimal read-only scopes for `slack.users` (`users_snapshot`). */
export const USERS_READ_SCOPES: readonly string[] = [
  "users:read",
]

/** The scopes a sign-in asks for at each choice. */
export const ACCESS_SCOPES: Readonly<Record<SlackAccess, readonly string[]>> = {
  read: READ_SCOPES,
  write: DEFAULT_SCOPES,
}

/** The most channels the legacy per-channel cursor holds; larger reads use the compact cursor. */
export const MAX_CHANNELS = 16

/** The most channels an explicit `events.channels` or `events.excludeChannels` list or auto-discovery holds. */
export const MAX_DISCOVERED_CHANNELS = 1000

/** A channel (`C…`), private channel or group (`G…`), direct message (`D…`), or a user whose direct messages to read (`U…`, `W…`). */
export const CHANNEL_ID = /^[CDGUW][A-Z0-9]{8,12}$/
