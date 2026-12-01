/**
 * The constants only Slack knows: its default sign-in scopes and the ids a read accepts.
 *
 * The default scopes are the consent-list reads (`channels:read`, `groups:read`, `im:read`, `mpim:read`), public-channel
 * search, the user profile, the private and direct-message search the mentions source uses, direct-message and
 * group-message history, the public and private channel write scopes, and the scopes the actions need. Those write
 * scopes let Slack's `slack_create_conversation` tool create a channel and invite the people named in `user_ids`, let
 * `channel_invite` add people to a channel that already exists, and let `mark_read` mark a channel read. `chat:write`
 * lets `reply` and `send` post with `chat.postMessage` and `delete` remove the account's own message with `chat.delete`;
 * `im:write` lets `plan_send` open the direct message with a person (`conversations.open`) and lets `mark_read` mark one
 * read; `files:write` lets `send` share the files it previewed (`files.completeUploadExternal`). A private **channel**'s
 * history needs `groups:history`, which is deliberately not a default: the plugin never reads a private channel's
 * history unless a person adds that scope, and `docs/configuration.md` says so beside the channels setting.
 */

/** The loopback redirect the Slack app should list; the plugin's default. */
export const DEFAULT_REDIRECT_URI = "http://localhost:8765/callback"

/** The user scopes every sign-in asks for unless the alias's profile lists its own. */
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

/** The most channels one read and its cursor take: 16 ids with the longest cursors stay within the cursor's 1,024 characters. */
export const MAX_CHANNELS = 16

/** A channel (`C…`), private channel or group (`G…`), direct message (`D…`), or a user whose direct messages to read (`U…`, `W…`). */
export const CHANNEL_ID = /^[CDGUW][A-Z0-9]{8,12}$/
