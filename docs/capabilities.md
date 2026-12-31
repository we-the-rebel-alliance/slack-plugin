# What the plugin reads and does

The manifest in `package.json` is the source of truth; this page adds what each entry is for.

<!-- generated:capabilities -->
### Methods

| Method | Class | Accounts | Operations |
|---|---|---|---|
| `status` | read | none | `auth.test` |
| `accounts_list` | read | none | `auth.test` |
| `probe` | read | optional | `auth.test`, `slack_read_user_profile` |
| `events_list` | read | optional | `auth.test`, `assistant.search.context`, `conversations.info`, `conversations.history`, `users.conversations`, `slack_list_user_channels`, `slack_read_channel` |
| `thread_read` | read | optional | `auth.test`, `conversations.info`, `conversations.replies`, `slack_read_thread` |
| `channels_list` | read | optional | `users.conversations`, `slack_list_user_channels` |
| `mentions_list` | read | optional | `auth.test`, `assistant.search.context` |
| `direct_list` | read | optional | `auth.test`, `assistant.search.context` |
| `direct_thread_read` | read | optional | `auth.test`, `assistant.search.context`, `conversations.replies`, `slack_read_thread` |
| `plan_reply` | read | optional | `auth.test`, `conversations.info`, `users.info` |
| `reply` | send | optional | `auth.test`, `chat.postMessage` |
| `plan_send` | read | optional | `auth.test`, `users.info`, `conversations.info`, `files.info` |
| `send` | send | optional | `auth.test`, `conversations.open`, `conversations.info`, `chat.postMessage`, `files.completeUploadExternal` |
| `plan_delete` | read | optional | `auth.test`, `conversations.replies`, `conversations.info`, `users.info` |
| `delete` | delete | optional | `auth.test`, `conversations.replies`, `chat.delete` |
| `plan_mark_read` | read | optional | `auth.test` |
| `mark_read` | write | optional | `auth.test`, `conversations.mark` |
| `plan_channel_invite` | read | optional | `auth.test`, `conversations.info`, `users.info` |
| `channel_invite` | share | optional | `auth.test`, `conversations.invite` |
| `plan_revoke` | read | optional | `auth.test` |
| `revoke` | write | optional | `auth.test` |
| `mcp:slack_add_list_record` | write | optional | none |
| `mcp:slack_add_reaction` | write | optional | none |
| `mcp:slack_complete_file_upload` | send | optional | none |
| `mcp:slack_create_canvas` | write | optional | none |
| `mcp:slack_create_conversation` | share | optional | none |
| `mcp:slack_create_list` | write | optional | none |
| `mcp:slack_get_file_upload_url` | write | optional | none |
| `mcp:slack_get_reactions` | read | optional | none |
| `mcp:slack_list_channel_members` | read | optional | none |
| `mcp:slack_list_user_channels` | read | optional | none |
| `mcp:slack_read_canvas` | read | optional | none |
| `mcp:slack_read_channel` | read | optional | none |
| `mcp:slack_read_file` | read | optional | none |
| `mcp:slack_read_list` | read | optional | none |
| `mcp:slack_read_thread` | read | optional | none |
| `mcp:slack_read_user_profile` | read | optional | none |
| `mcp:slack_schedule_message` | send | optional | none |
| `mcp:slack_search_channels` | read | optional | none |
| `mcp:slack_search_emojis` | read | optional | none |
| `mcp:slack_search_public` | read | optional | none |
| `mcp:slack_search_public_and_private` | read | optional | none |
| `mcp:slack_search_users` | read | optional | none |
| `mcp:slack_send_message` | send | optional | none |
| `mcp:slack_send_message_draft` | send | optional | none |
| `mcp:slack_update_canvas` | write | optional | none |
| `mcp:slack_update_list` | write | optional | none |
| `mcp:slack_update_list_record` | write | optional | none |
| `plan_react` | read | optional | `auth.test` |
| `react` | write | optional | `auth.test`, `reactions.add` |
| `plan_unreact` | read | optional | `auth.test` |
| `unreact` | write | optional | `auth.test`, `reactions.remove` |
| `plan_edit` | read | optional | `auth.test`, `conversations.replies`, `conversations.info`, `users.info` |
| `edit` | send | optional | `auth.test`, `conversations.replies`, `chat.update` |
| `plan_schedule` | read | optional | `auth.test`, `users.info`, `conversations.info` |
| `schedule` | send | optional | `auth.test`, `conversations.open`, `conversations.info`, `chat.scheduleMessage` |
| `plan_channel_create` | read | optional | `auth.test`, `users.info` |
| `channel_create` | share | optional | `auth.test`, `slack_create_conversation` |
| `plan_canvas_create` | read | optional | `auth.test` |
| `canvas_create` | write | optional | `auth.test`, `slack_create_canvas` |
| `plan_canvas_update` | read | optional | `auth.test`, `files.info` |
| `canvas_update` | write | optional | `auth.test`, `slack_update_canvas` |
| `plan_list_create` | read | optional | `auth.test` |
| `list_create` | write | optional | `auth.test`, `slack_create_list` |
| `plan_list_update` | read | optional | `auth.test`, `files.info` |
| `list_update` | write | optional | `auth.test`, `slack_update_list` |
| `plan_list_record_add` | read | optional | `auth.test`, `files.info` |
| `list_record_add` | write | optional | `auth.test`, `slack_add_list_record` |
| `plan_list_record_update` | read | optional | `auth.test`, `files.info` |
| `list_record_update` | write | optional | `auth.test`, `slack_update_list_record` |
| `plan_file_upload_url` | read | optional | `auth.test` |
| `file_upload_url` | write | optional | `auth.test`, `slack_get_file_upload_url` |
| `channels_snapshot` | read | optional | `users.conversations`, `slack_list_user_channels` |
| `users_snapshot` | read | optional | `users.list` |
| `plan_schedule_delete` | read | optional | `auth.test`, `conversations.info` |
| `schedule_delete` | delete | optional | `auth.test`, `chat.deleteScheduledMessage` |
| `plan_channel_topic` | read | optional | `auth.test`, `conversations.info` |
| `channel_topic` | write | optional | `auth.test`, `conversations.setTopic` |
| `plan_channel_archive` | read | optional | `auth.test`, `conversations.info` |
| `channel_archive` | write | optional | `auth.test`, `conversations.archive` |

### Sources

| Source | Kind | Reads or output | Method | Category | Private | Operations | Cost |
|---|---|---|---|---|---|---|---|
| `slack.channels` | snapshot | `table` | `channels_snapshot` | chat | true | `users.conversations`, `slack_list_user_channels` | free |
| `slack.users` | snapshot | `table` | `users_snapshot` | chat | true | `users.list` | free |
| `slack.workspace` | events | `message` | `events_list` | chat | true | `auth.test`, `assistant.search.context`, `conversations.info`, `conversations.history`, `slack_read_channel` | free |
| `slack.mentions` | events | `message` | `mentions_list` | chat | true | `auth.test`, `assistant.search.context` | free |
| `slack.direct` | events | `message` | `direct_list` | chat | true | `auth.test`, `assistant.search.context` | free |

### Actions

| Action | Effects | Preview | Commit |
|---|---|---|---|
| `slack.reply` | notify | `plan_reply` | `reply` |
| `slack.send` | notify | `plan_send` | `send` |
| `slack.delete` | irreversible | `plan_delete` | `delete` |
| `slack.mark-read` | local | `plan_mark_read` | `mark_read` |
| `slack.channel-invite` | notify | `plan_channel_invite` | `channel_invite` |
| `slack.revoke` | local | `plan_revoke` | `revoke` |
| `slack.react` | local | `plan_react` | `react` |
| `slack.unreact` | local | `plan_unreact` | `unreact` |
| `slack.edit` | notify | `plan_edit` | `edit` |
| `slack.schedule` | notify | `plan_schedule` | `schedule` |
| `slack.channel-create` | notify | `plan_channel_create` | `channel_create` |
| `slack.canvas-create` | local | `plan_canvas_create` | `canvas_create` |
| `slack.canvas-update` | local | `plan_canvas_update` | `canvas_update` |
| `slack.list-create` | local | `plan_list_create` | `list_create` |
| `slack.list-update` | local | `plan_list_update` | `list_update` |
| `slack.list-record-add` | local | `plan_list_record_add` | `list_record_add` |
| `slack.list-record-update` | local | `plan_list_record_update` | `list_record_update` |
| `slack.file-upload-url` | local | `plan_file_upload_url` | `file_upload_url` |
| `slack.schedule-delete` | local | `plan_schedule_delete` | `schedule_delete` |
| `slack.channel-topic` | local | `plan_channel_topic` | `channel_topic` |
| `slack.channel-archive` | local | `plan_channel_archive` | `channel_archive` |

### Bus events

`rpc.slack.changed`
<!-- /generated:capabilities -->

## The five sources

`slack.workspace` is the messages around a person: the configured channels, or every joined public and private channel
when `events.channels` is empty (omitting `events.excludeChannels`). Its scope key is `channels`; `channels_list` suggests the values a person can
confirm. `groups:history` is a default scope, so private `G…` channels are read out of the box when granted. The source's detail
read is `thread_read`, from a listed event's own `thread` field. A missing or empty `scope` on `thread_read` inherits
the configured `events.channels`, and an explicit scope must name the thread's channel; a missing or empty scope with no
configured channel refuses rather than reading every channel the account can see. Thread details reconcile every piece of
original evidence before assigning membership: an explicit Thread TS and a Markdown or permalink identity must agree with
the requested root, roots may carry a top-level permalink, and non-root replies fail closed when their parent linkage is
absent, unverified or contradictory.

`slack.mentions` is the messages that mention the signed-in user, found with `assistant.search.context` as that user. It
has no scope: the search is the person's own mentions, and nothing narrower is available. Each event carries its sender,
its conversation and thread and its Slack permalink. A permalink Slack supplies is kept only when it names the same
verified workspace, channel, message timestamp and parent or reply thread; otherwise the plugin builds the canonical
link from the verified workspace address and ids, so a link never points at another workspace or message. A missing
workspace host, or a host with an arbitrary suffix, never verifies a link or a permalink action. That permalink is what
the attention feed opens and what `slack.reply` targets.

`slack.direct` is the signed-in user's direct messages (`to:me`), group direct messages, `<@self>` mentions and own
replies (`from:me`) across the workspace, read oldest first with `assistant.search.context` and deduplicated by
`channel_id:message_ts`. Each call sends at most 9 search requests; when a busy window exceeds one call's page budget,
`direct_list` stops at the earliest incomplete timestamp and answers `more: true` so the consumer drains the window over
several pages, paced against Slack's 10 requests per minute user limit (a `RATE_LIMITED` refusal leaves the cursor where
it was so nothing is lost). Messages authored by the signed-in user carry `actors[].self: true` so a consumer can close
open loops when the person replies in Slack. Once caught up, its bound cursor keeps a 45-second overlap lookback window
so late-indexed search results are not missed, and consumers deduplicate by `external_id` and `hash`. Its detail read is
`direct_thread_read` (`slack.direct.thread`), from a listed event's own stable `thread` field
(`slack-thread:<channel>:<ts>`), which returns `source: "direct"` and marks the signed-in user's own replies with
`actors[].self: true`. Both thread detail readers reconcile explicit Thread TS and original permalink evidence before
accepting membership, and fail closed for a non-root reply whose linkage is absent, unverified or contradictory. Each selected `direct_list` page is retained as its own immutable bounded in-memory snapshot of
exact thread memberships (thread keys and external ids only, never message content), bound to its account, workspace,
user, session, scopes and trusted credential revision with expiry; the event hash contains no random handle. The
detail pins the live selected-page snapshot(s) at entry, re-reads the binding, revocation and pinned snapshots after
async work and immediately before delivery, and requires exact membership in both directions so missing authorised
messages or empty details are refused. It refuses sign-in paths without a trusted credential revision, missing, unknown, expired, evicted or legacy proof, another account, user or session, reauthorisation or
revocation, excluded events, unreturned replies, secrets and filtered items before messages are returned. Broker mode
derives an opaque `access:<sha256>` credential revision from the current token so `direct_list` and `direct_thread_read`
bind and revalidate cleanly. Status keeps honest identity readiness for a path without a trusted revision and lists a
`none` shortfall for `direct_list` and `direct_thread_read`.

`slack.channels` is the conversations the signed-in user can see, read with `users.conversations` in broker mode or the
account's own `slack_list_user_channels` tool in MCP mode, and answered as the contract's `table` output: one row per conversation with its id, its kind (channel, private
channel or direct message) and its label (the name Slack gave it, or the id when it gave none). It reads no message, so
it is the snapshot a dashboard binds to when it needs the list of conversations rather than their content. The read
follows at most five pages and keeps at most 64 conversations, the most a scope confirm screen takes; when Slack still
had more, the table's `truncated` is true, and it is never a guess at how many rows were left unread.

`slack.users` is the signed-in workspace's people directory, read with `users.list` and answered as the contract's
`table` output: one row per person with their id, their display name (or id when Slack gave none) and whether Slack
marks the account deactivated. The read follows at most five pages and keeps at most 500 people; when Slack still had
more, the table's `truncated` is true. It reads no message and no profile field beyond the display name.

All five sources are private and free. A message that holds a secret is refused for good (`refused[]`) and the cursor
moves past it.

## The plugin's own methods

| Method | Reads | Notes |
|---|---|---|
| `status` | nothing | The versions, each alias's state and owner, what a ready account cannot do yet as a shortfall with its fix, and the agents the access rules miss. |
| `accounts_list` | `auth.test`, once per credential | Every signed-in account by OpenCode credential id, with Slack's workspace and user names and which credential is active. |
| `probe` | `auth.test` (the profile read is declared for the inventory, not called) | The account and owner, with `orgs` naming the workspace and, on a grid, the organisation. No content. |
| `events_list` | the workspace source | Oldest first; the cursor is bound to the account and scope. |
| `thread_read` | a listed workspace event's thread | The `slack.workspace` detail read. A thread over the source's limit is `TOO_LARGE`, never cut. |
| `channels_list` | the account's conversations | Ids and names only, for a scope a person confirms. |
| `mentions_list` | `assistant.search.context` | The user's mentions, oldest first, each with its sender, its conversation and thread and its permalink. |
| `direct_list` | `assistant.search.context` | The user's direct messages, group direct messages, mentions and own replies (`self: true`), oldest first with a 45-second overlap lookback cursor. |
| `direct_thread_read` | `auth.test`, a stored direct page snapshot, `conversations.replies` (broker) or `slack_read_thread` (MCP) | The `slack.direct` detail read, returning `source: "direct"` and marking own replies with `self: true`. The stable `thread` key requires a live bounded immutable snapshot of a selected `direct_list` page for the same account, workspace, user, session, scopes and trusted credential revision, pinned at entry; it revalidates binding, revocation and pinned snapshots after async work before delivery and requires exact thread/channel/root-time membership in both directions, refusing unsupported sign-in paths, missing, unknown, expired, evicted or legacy proof, reauthorisation, excluded or missing events, unreturned replies and filtered items, so no partial or empty detail succeeds. A secret in the thread refuses the whole detail, and a detail whose budget ends with a cursor remaining is `TOO_LARGE`, never cut. |
| `plan_reply` | `auth.test` | The preview of the `slack.reply` action: it verifies the signed-in workspace and Slack user, then shows the conversation, thread and exact text a permalink names, ending with the line that says an agent sent it. It writes nothing. |
| `reply` | `auth.test`; writes | `chat.postMessage` for one reply, after checking the stored `output.account` matches the commit account, the permalink names the account's workspace and the same verified workspace and Slack user still hold. Emits `changed` for `slack.workspace` and `slack.direct` after the write. |
| `plan_send` | `auth.test`, `users.info`, `conversations.open`, `conversations.info` | The preview of the `slack.send` action: it resolves the conversation from a user id or a channel id, binds the verified workspace and Slack user, names who it reaches, and shows the text ending with the line that says an agent sent it. It posts nothing. |
| `send` | `auth.test`; writes | `chat.postMessage`, or `files.completeUploadExternal` when the plan shares files, in the planned conversation only, after checking the stored `output.account` matches the commit account and the same verified workspace and Slack user still hold. Emits `changed` for `slack.workspace` and `slack.direct` after the write. |
| `plan_delete` | `auth.test`, `conversations.replies`, `conversations.info`, `users.info` | The preview of the `slack.delete` action: the account's own message, its conversation and who it reached, bound to the verified workspace and Slack user. It deletes nothing. |
| `delete` | `auth.test`, `conversations.replies`; writes | `chat.delete` for one of the account's own messages, after checking the same verified workspace and Slack user and reading it again. Emits `changed` for `slack.workspace` and `slack.direct` after the write. |
| `plan_mark_read` | `auth.test` | The preview of the `slack.mark-read` action: it verifies the signed-in workspace and Slack user and shows the conversation and message ts it will mark read. It writes nothing. |
| `mark_read` | `auth.test`; writes | `conversations.mark` for the planned conversation after checking the same verified workspace and Slack user. Emits `changed` for `slack.workspace` and `slack.direct` after the write. |
| `plan_channel_invite` | `auth.test` | The preview of the `slack.channel-invite` action: it verifies the signed-in workspace and Slack user and shows the channel and the people it will invite. It invites nobody. |
| `channel_invite` | `auth.test`; writes | `conversations.invite` for the planned one to 100 people in an existing public or private channel after checking the same verified workspace and Slack user. Emits `changed` for `slack.workspace` after the write. |
| `channels_snapshot` | the account's conversations | The `slack.channels` snapshot: one table row per conversation, with no message read. |
| `users_snapshot` | `users.list` | The `slack.users` snapshot: one table row per person with id, name and deactivated flag, with no message read. |
| `plan_react` and `react` | `auth.test` | The preview and commit of the `slack.react` action: the preview binds the verified workspace and Slack user and the commit checks them again before adding one emoji on one message with `reactions.add`. An already-given reaction is not an error, and is not claimed reversible. Emits `changed` for `slack.workspace` and `slack.direct`. |
| `plan_unreact` and `unreact` | `auth.test` | The preview and commit of the `slack.unreact` action: the preview binds the verified workspace and Slack user and the commit checks them again before removing the account's own reaction with `reactions.remove`. An absent reaction is not an error, and is not claimed reversible. Emits `changed` for `slack.workspace` and `slack.direct`. |
| `plan_edit` | `auth.test`, `conversations.replies`, `conversations.info`, `users.info` | The preview of the `slack.edit` action: the account's own message, its current and new text, and who can read it, bound to the verified workspace and Slack user. It changes nothing. |
| `edit` | `auth.test`, `conversations.replies`; writes | `chat.update` for one of the account's own messages, after checking the same verified workspace and Slack user and reading it again. Emits `changed` for `slack.workspace` and `slack.direct`. |
| `plan_schedule` | `auth.test`, `users.info`, `conversations.open`, `conversations.info` | The preview of the `slack.schedule` action: it resolves the conversation, binds the verified workspace and Slack user, names who it reaches, and shows the text and the time. It schedules nothing. |
| `schedule` | `auth.test`; writes | `chat.scheduleMessage` for the planned text at the planned time, in the planned conversation only, after checking the same verified workspace and Slack user. Emits `changed` for `slack.workspace` and `slack.direct`. |
| `plan_schedule_delete` | `auth.test`, `conversations.info` | The preview of the `slack.schedule-delete` action: it resolves the conversation, binds the verified workspace and Slack user, and shows the scheduled message id. It deletes nothing. |
| `schedule_delete` | `auth.test`; writes | `chat.deleteScheduledMessage` for the planned scheduled message after checking the same verified workspace and Slack user. Emits `changed` for `slack.workspace` and `slack.direct`. |
| `plan_channel_topic` | `auth.test`, `conversations.info` | The preview of the `slack.channel-topic` action: it resolves the channel, binds the verified workspace and Slack user, and shows the exact new topic. It changes nothing. |
| `channel_topic` | `auth.test`; writes | `conversations.setTopic` for the planned channel and topic after checking the same verified workspace and Slack user. Emits `changed` for `slack.workspace`. |
| `plan_channel_archive` | `auth.test`, `conversations.info` | The preview of the `slack.channel-archive` action: it resolves the channel, binds the verified workspace and Slack user, and shows what archiving changes. It archives nothing. |
| `channel_archive` | `auth.test`; writes | `conversations.archive` for the planned channel after checking the same verified workspace and Slack user. Emits `changed` for `slack.workspace` and `slack.channels`. |
| `plan_channel_create` and `channel_create` | `auth.test` | The preview binds the verified workspace and Slack user; the commit checks them again and creates a channel and the people invited to it with Slack's create-conversation tool. Emits `changed` for `slack.workspace`. |
| `plan_canvas_create`, `canvas_create`, `plan_canvas_update`, `canvas_update` | `auth.test` | The previews bind the verified workspace and Slack user; the commits check them again and use Slack's create-canvas and update-canvas tools. Each emits `changed` for `slack.workspace`. |
| `plan_list_create`, `list_create`, `plan_list_update`, `list_update`, `plan_list_record_add`, `list_record_add`, `plan_list_record_update`, `list_record_update` | `auth.test` | The previews bind the verified workspace and Slack user; the commits check them again and use Slack's create-list, update-list, add-list-record and update-list-record tools. Each emits `changed` for `slack.workspace`. |
| `plan_file_upload_url` and `file_upload_url` | `auth.test` | The preview binds the verified workspace and Slack user; the commit checks them again and asks for an upload address from Slack's get-file-upload-url tool, with nothing uploaded. Emits `changed` for `slack.workspace`. |

## The actions

The plugin declares twenty-one actions. Each is previewed by a read that writes nothing and answers a `planId`, then
committed by a method that takes only that `planId` through the host permission gate. The conversation, the words, the files
and the people a person confirms are the ones the commit uses: nothing an agent passes later can change them. Every
preview verifies the exact Slack workspace and signed-in Slack user with `auth.test`, and stores both privately in the
plan; every commit reads `auth.test` again and refuses unless both still match, including when the same alias is
reauthorised as another user in the same workspace. A plan belongs to the method that made it and to the account that
confirmed it, so a commit never runs one account's change under another's. `slack.send` and `slack.reply` also compare
the stored `output.account` with the commit's account.

### Reply

`slack.reply` answers a message in its thread. A client previews it with `plan_reply`, whose input is a message's
permalink and the text: the preview verifies the signed-in workspace and Slack user with `auth.test`, reads the
permalink into the conversation and thread, and shows the exact text and who it reaches; it writes nothing. The preview
refuses a permalink from another workspace, or one whose workspace host cannot be verified, before it reads the
conversation. The text the preview shows ends with the line
that says an agent sent it, so the person reads exactly what will be posted; a profile with `"attribution": false` turns
that line off for its alias alone. The person then confirms, and the commit posts the same words with `chat.postMessage`
as the account's own Slack user after rechecking the exact verified workspace and principal. The commit also refuses a
permalink from another workspace or without a verified workspace host, and a Slack answer that names another
conversation than the planned one or carries no valid timestamp, and it answers the reply's ts and permalink.

The action is `notify`, because a reply reaches other people, and its commit follows the access setting and OpenCode rules. The
`chat:write` scope is a default, so a sign-in can post.

### Send

`slack.send` writes a new message to one person or one channel. Its input is `to`, the exact `text`, and optionally
`files`:

- `to` is one person's user id (`U…`, `W…`) or a channel id (`C…`, `G…`). A direct message's own `D…` id is refused,
  because an id seen earlier can belong to someone else. A person is always addressed by their user id, looked up at the
  time of the send.
- `files` lists up to ten files this account uploaded and has not shared yet, each by its `F…` id with an optional
  title.

The preview, `plan_send`, resolves who the message reaches without opening a conversation. For a person it looks up
the person with `users.info` and refuses a deactivated account. For a channel it reads the channel with
`conversations.info` and refuses an archived one. It answers `reaches`: the person's Slack name, or the channel's name
and member count. It also answers the exact text, any broadcast mention warnings and the files (with their real Slack
names when `files.info` is available). The text ends with the line that says an agent sent it, which a profile turns
off for its alias alone with `"attribution": false`. It posts and opens nothing.

The commit, `send`, takes only `{ planId }`. For a person it opens or finds the direct message with
`conversations.open`, reads it back with `conversations.info`, and refuses unless that person is its other member. It
posts exactly the planned text with `chat.postMessage`, or shares the planned files with that text as their message
with `files.completeUploadExternal`, after checking the same exact verified Slack workspace and user the preview bound
still hold. It answers the message's ts and permalink when Slack gives them.

The action is `notify`, and its commit follows the access setting and OpenCode rules. It needs `chat:write`, `im:write` for a person and
`files:write` for files; all three are default scopes.

### Delete

`slack.delete` removes a message the account itself posted. Its input is the message's permalink, as `send` or `reply`
answered it. The preview, `plan_delete`, verifies and stores the exact Slack workspace address, reads the message with
`conversations.replies`, and refuses it unless the signed-in user wrote it, so a workspace admin's sign-in never
deletes another person's message through it. It shows the conversation, who it reached and the text. The commit,
`delete`, takes only `{ planId }`, rechecks the same verified preview workspace address and user, reads the message
again, checks the same author and the exact previous text, refuses a message that changed since the preview, and deletes
it with `chat.delete`. A stored plan without the verified workspace field fails closed as `PLAN_INVALID`.

The action is `irreversible`, and its commit follows the access setting and OpenCode rules. Reading a message in a private channel uses
`groups:history`, which is a default scope; an older sign-in without it answers `SCOPE_MISSING`.

### Mark read

`slack.mark-read` marks one conversation read up to a message. Its input is the conversation id (`C…`, `G…` or `D…`) and
the message ts. The preview, `plan_mark_read`, verifies the signed-in workspace and Slack user with `auth.test`, checks
both and shows the conversation and ts, with nothing written. The commit, `mark_read`, takes only `{ planId }`, checks
the same verified workspace and user, marks that same conversation read with `conversations.mark`, and answers the
account, the channel, the ts, `marked_read: true` and `trust: "untrusted"`.

The action is `local`, because it changes only the signed-in user's read state, and its commit follows the access
setting and OpenCode rules. A public channel needs `channels:write`, a private one `groups:write`, and a direct or group message `im:write` or
`mpim:write`; all four are default scopes.

### Channel invite

`slack.channel-invite` adds people to a channel that already exists. Its input is the channel id (`C…` or `G…`) and one
to 100 user ids (`U…` or `W…`). The preview, `plan_channel_invite`, verifies the signed-in workspace and Slack user with
`auth.test`, checks the ids and shows the channel and the people, with nobody invited. The commit, `channel_invite`, takes
only `{ planId }`, checks the same verified workspace and user, and invites exactly those people with
`conversations.invite`. Slack refuses the whole list when any named person cannot join; a list of one person already in
the channel is its answer, because that person is already there.

The action is `notify`, because the people it names gain access and are notified, and its commit follows the access
setting and OpenCode rules. A public channel needs `channels:write`, a private one `groups:write`; both are default scopes for a Read and
write sign-in.

### React and unreact

`slack.react` adds the account's own reaction to one message, and `slack.unreact` takes it off. Their input is the
conversation id (`C…`, `G…` or `D…`), the message ts and `emoji`, the emoji's Slack name without colons (`name` is not
the field, so a recorded fixture keeps the emoji rather than redacting it as a person's name). The previews verify the
signed-in workspace and Slack user with `auth.test` and write nothing; the commits check the same verified workspace and
user, then add the reaction with `reactions.add` or remove it with `reactions.remove`, as the signed-in user.
Slack's `already_reacted` and `no_reaction` answers meet the intent, so a reaction the account already gave, or one it
never gave, is not an error. Both are `local` and touch only the account's own reaction, and neither claims to be
reversible: a no-op or repeated change cannot prove that the prior state is restored, so neither action declares an undo
reference. They need `reactions:write`, which is a default scope.

### Edit

`slack.edit` replaces the text of a message the account itself posted. Its input is the message's permalink and the new
text. The preview, `plan_edit`, verifies and stores the exact Slack workspace address, reads the message with
`conversations.replies`, refuses it unless the signed-in user wrote it, and shows the conversation, who can read it, the
current text and the new one. The commit, `edit`, takes only `{ planId }`, rechecks the same verified preview workspace
address and user, reads the message again, checks the same author and the exact previous text, refuses a message that
changed since the preview, and replaces its text with `chat.update`. A stored plan without the verified workspace field
fails closed as `PLAN_INVALID`. Slack marks the message as edited. The action is `notify`, and it needs `chat:write`.
An edit keeps an existing agent line and never adds one to a message that did not carry it.

### Schedule

`slack.schedule` posts a message at a future time. Its input is `to` (a person's user id, or a channel id), the exact
`text` and "post_at", a Unix time in seconds in the future and at most 120 days ahead. The preview, `plan_schedule`,
refuses a time in the past or more than 120 days ahead, resolves the conversation the way `plan_send` does, binds the
verified workspace and Slack user, and shows who it reaches, the text and the time; the text ends with the line that
says an agent sent it, which an alias turns off for itself alone. The commit, `schedule`, takes only `{ planId }`,
checks the same verified workspace and user and that the planned time is still valid before opening a direct message,
before dispatch and again at the wire after credential resolution, and schedules the planned text with
`chat.scheduleMessage`. Slack's own refusal beyond its 120-day limit is an input error too. A direct message's
`D…` id is refused, as for a send. The action is `notify`, and it needs `chat:write`.

### Channel, canvas and list changes

`slack.schedule-delete` deletes a scheduled message before Slack posts it. Its input is the conversation id and the
`scheduled_id` that `plan_schedule` or `schedule` answered. The preview, `plan_schedule_delete`, resolves the
conversation, binds the verified workspace and Slack user, and shows the scheduled message; the commit,
`schedule_delete`, checks the same verified workspace and user and calls `chat.deleteScheduledMessage`. It is `local`,
and it needs `chat:write`.

`slack.channel-create` creates a channel or group direct message and invites named people to it with Slack's
create-conversation tool. Its input is the optional channel name, whether it is private, the people to invite (`U…` or
`W…`), and optional `extra` vendor fields (for example group direct message options). It is `notify`: everyone invited
gains access and is notified.

`slack.channel-topic` sets an existing public or private channel's topic. Its input is the channel id and the new
`topic` (at most 250 characters); `plan_channel_topic` resolves the channel, binds the verified workspace and Slack user
and shows the exact topic, and `channel_topic` calls `conversations.setTopic`. It is `local`, and it needs
`channels:write` for a public channel or `groups:write` for a private one. `slack.channel-archive` archives an existing
channel; its input is the channel id, `plan_channel_archive` resolves it and explains the change, and `channel_archive`
calls `conversations.archive`. It is `local` and needs the same write scopes.

`slack.canvas-create`, `slack.canvas-update`, `slack.list-create`, `slack.list-update`, `slack.list-record-add` and
`slack.list-record-update` change a canvas or a list through Slack's own tools. Each previews with a read that writes
nothing and shows what changes (including content, field values, sections, columns, any `extra` vendor fields, and what
is replaced or lost); each commit follows the access setting and OpenCode rules and runs the alias's own tool. The commit carries exactly the parameter names the tool declares, and a plugin-side name maps to it once:
`slack_create_canvas` takes `{ title, content }`, `slack_update_canvas` takes `canvas_id` with `action` (`append`,
`prepend` or `replace`) and `content`, `sections` and/or `extra`, `slack_create_list` takes `name` with optional
`description` and `columns`, `slack_update_list` takes `list_id` with optional `name`, `description`, `columns` and
`extra`, `slack_add_list_record` takes `columns`, and `slack_update_list_record` takes `updated_columns`. They are
`local`, because a canvas or a list is not a message: a client that shows the workspace re-reads it, and Slack's own
notifications apply.

### Upload address

`slack.file-upload-url` requests an upload address from Slack's get-file-upload-url tool for a named file and its size.
Nothing is uploaded or shared: the address is what a later upload uses, and the reviewed `slack.send` action is how the
file is shared in a message. It is `local`.

### Attribution

Every message `send` and `reply` post through a person's Slack account ends with `_Sent by an agent on your behalf._`.
Slack shows the signed-in person's name on a message its sign-in posts, so without the line a colleague reads it as the
person's own words. The plugin adds the line when it plans the message, so the preview the person approves shows it, and
the commit posts the planned text unchanged, so an agent cannot drop it. An alias turns the line off for itself alone
with `"attribution": false` in its profile; the profile is part of the account a grant names.

## Slack's tools, passed through

The 27 `mcp:slack_*` entries are Slack's own tools. Their server holds the tool and its sign-in; the plugin declares each
one so access can be decided per alias and per tool, and never registers or proxies one. The classes follow what the tool
does: `slack_complete_file_upload` is `send` (with a channel it shares the file there), `slack_create_conversation` is
`share` (it can grant up to 1000 people membership), `slack_send_message`, `slack_send_message_draft` and
`slack_schedule_message` are `send`, and the rest are `read` or `write` as their names say. The raw reads pass
through; the eight action-backed raw mutation tools follow the access setting and the person's rules, the four raw
send tools carry `effect: deny`, and the raw reaction tool follows its `write` class. Prefer the declared action for
a mutation that has one: the commit runs the alias's own tool, so the tool's behaviour is Slack's and
the plan binding and single-use commit protection are the plugin's.

The plugin's own `slack.channel-create`, `slack.canvas-create`, `slack.canvas-update`, `slack.list-create`,
`slack.list-update`, `slack.list-record-add`, `slack.list-record-update` and `slack.file-upload-url`
actions are the confirmation in front of the tools those same entries declare. Each previews with a read that writes
nothing, and its commit follows the access setting and OpenCode rules and runs the alias's own tool. Slack's four raw
send tools stay `effect: deny` (`slack_send_message`, `slack_send_message_draft`, `slack_schedule_message` and
`slack_complete_file_upload`); the eight action-backed raw mutation tools (`slack_create_canvas`, `slack_update_canvas`,
`slack_create_list`, `slack_update_list`, `slack_add_list_record`, `slack_update_list_record`,
`slack_create_conversation` and `slack_get_file_upload_url`) follow the access setting and user rules; and
`slack_add_reaction` is class `write` and follows the access level.

### The raw mutation tools

The four raw send, draft, schedule and file-share tools carry `effect: deny`, so they are denied at every access level,
`all` included. The eight action-backed raw canvas, list, channel-creation and upload-address tools follow the access
setting and OpenCode rules: `all` allows them, `ask-changes` asks for them and `read-only` refuses them. The send tools
take any conversation id the model supplies, and a direct call would show the words but not who receives them. The
other eight bypass their typed action's preview and plan binding, so the same single-use safety cannot be applied. The
raw reaction tool follows its `write` class. For example `slack.send` resolves the conversation and names who the
message reaches before the person confirms, and `slack.channel-create`, `slack.canvas-create`, `slack.canvas-update`,
`slack.list-create`, `slack.list-update`, `slack.list-record-add`, `slack.list-record-update`, `slack.react` and
`slack.file-upload-url` each preview then commit the exact plan.

### Creating a channel and inviting people

The raw `slack_create_conversation` tool follows the access setting and user rules; to see more before deciding, use the plugin's own
`slack.channel-create` action. It previews the channel name, privacy, people and any extra vendor fields with
`plan_channel_create`, then commits with `channel_create`, which runs the alias's own `slack_create_conversation` tool
with the planned input. It is a
`share`; it runs under the access setting and OpenCode rules. The default sign-in scopes include `channels:write` for a
public channel and `groups:write` for a private one, which are the scopes Slack's MCP server needs to offer the tool.
For a channel that already exists, the plugin's own `slack.channel-invite` action previews the channel and the people
with `plan_channel_invite`, then invites them with `channel_invite` and `conversations.invite`. It is a `share` too:
it follows the access setting and OpenCode rules, and it is off at `read-only`. Its commit answers the account, the channel id, the ids it invited
and `trust: "untrusted"`. Slack refuses the whole list when any named person cannot join, and the plugin reports that
refusal; a call that names one person already in the channel is its answer, because that person is already there. If a
tool is missing, call `status`: it lists a shortfall for each default scope the sign-in lacks, with what the account
cannot do and its fix. A "sign_in" shortfall asks for Read and write; a `provider_admin` one is a scope the Slack app
does not offer, which its administrator adds from [`docs/slack-app-manifest.json`](slack-app-manifest.json).

## The sensitive reads

`slack_search_public_and_private`, `slack_read_file`, `slack_read_canvas` and `slack_read_list` are raw MCP tools that
reach private content, files or documents. They follow the person's access setting and OpenCode rules, as do the
own-account reads `mentions_list`, `direct_list` and `direct_thread_read`, while keeping secret screening and binding
checks. `events_list` and `thread_read` refuse direct and group direct messages (pointing to `direct_list` and
`direct_thread_read`), and raw `slack_read_channel` and `slack_read_thread` follow the person's rules for every
conversation id.

## The bus

The plugin emits `rpc.slack.changed` with `{ capability, account, reason }` for both `slack.workspace` and `slack.direct`
after `mark_read`, `reply`, `send`, `delete`, `react`, `unreact`, `edit`, `schedule` or `schedule_delete` writes, for
`slack.workspace` after `channel_invite`, `channel_create`, `channel_topic`, `channel_archive`, `canvas_create`,
`canvas_update`, `list_create`, `list_update`, `list_record_add`, `list_record_update` or `file_upload_url` writes, and
for `slack.channels` after `channel_archive` writes. It carries no content: an app re-reads the changed source for that
account.
