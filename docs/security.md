# Security

## What leaves the machine

The plugin talks to two Slack endpoints and nothing else:

- `https://mcp.slack.com/mcp`, through the account's own MCP server, for Slack's tools;
- `https://slack.com/api/`, for the Web API calls the plugin's own methods make: `auth.test`,
  `assistant.search.context`, `users.conversations`, `users.info`, `users.list`, `conversations.history`,
  `conversations.mark`, `conversations.invite`, `conversations.setTopic`, `conversations.archive`, `chat.postMessage`,
  `chat.update`, `chat.scheduleMessage`, `chat.deleteScheduledMessage`, `chat.delete`, `reactions.add`,
  `reactions.remove`, `conversations.open`, `conversations.info`, `conversations.replies` and
  `files.completeUploadExternal`.

A read sends only what the call names: channel ids, a cursor bound to the account and scope, a thread key, a search
query built from the signed-in user's own id. A write sends only the plan the person confirmed: the conversation, the
message ts and text, the emoji name, or the future time. Nothing is sent to any other host, and no telemetry is
collected.

## Credentials

The vendor's MCP server holds the OAuth grant; OpenCode stores and refreshes it per server, and the plugin resolves it
through `ctx.integration.connection` only when it must call Slack's Web API. `src/provider/web.ts` is the only module that
reads the access token. It puts the token in one `Authorization` header and returns Slack's answer with token-shaped
strings scrubbed out. A failure names Slack's error code, never the answer or the token. Status, logs and events never
carry a credential: status reasons and a shortfall's words are redacted and cut to 160 characters by the contract's
`redactReason`.

Fixtures and tests are synthetic: every person, channel, message and token in `fixtures/` and `test/` is invented.

## Scopes

`oauth.scopes` and each alias's profile `scopes` are the most a sign-in may ask for, never what it grants. The alias's
`access` is the person's choice: Read-only asks only the read scopes, and Read and write asks the read and write scopes.
The default list is the consent-list reads (`channels:read`, `groups:read`, `im:read`, `mpim:read`), public-channel
search, the user profile, the private and direct-message searches the mentions source uses, direct-message and
group-message history, the public and private channel write scopes (`channels:write`, `groups:write`), `chat:write`,
`reactions:write`, `im:write` and `files:write`. The write scopes let Slack's `slack_create_conversation` tool create a
channel and invite the people named in `user_ids`, let the `channel_invite` commit add people to a channel that already
exists, and let the `mark_read` commit mark a channel or a direct message read. `chat:write` lets the `slack.send`,
`slack.reply`, `slack.edit` and `slack.schedule` actions post, edit and schedule with `chat.postMessage`, `chat.update`
and `chat.scheduleMessage`, and the `slack.delete` action remove the account's own message. `reactions:write` lets the
`slack.react` and `slack.unreact` actions add and remove the account's own reaction with `reactions.add` and
`reactions.remove`. `im:write` lets `slack.send` open the direct message with the person it names, and `files:write` lets
it share the files it previewed. The canvas, list and upload actions need no scope of their own: they run the alias's own
Slack tools, whose server holds the grant.

A scope the sign-in does not hold is a shortfall, never a widened grant: "sign_in" names the choice that would allow it,
`settings` says this deployment's options do not ask for it, and `provider_admin` says the Slack app does not offer it.

`groups:history` (private channel history) and `mpim:write` (marking group messages read) are default scopes, so
`DEFAULT_SCOPES` matches all 20 user scopes in `docs/slack-app-manifest.json`.
Scopes are fixed when a sign-in is granted, so a person signs in again after an upgrade that adds one.

## Access and confirmation

`access` is the ceiling and the contract enforces it: `read` methods run at every level, every non-denied method
runs by default under `all`, a mutating method asks at `ask-changes` and is off at `read-only`, and a method's
`effect: "deny"` turns it off at every level. User OpenCode permission rules always apply. `mentions_list`,
`direct_list` and `direct_thread_read` read the signed-in user's own account and follow the person's rules without a
plugin-forced prompt. Slack's private search, Slack's file read, Slack's canvas read and Slack's list read are raw MCP
tools that follow the same access rules. `events_list` and `thread_read` refuse direct and group direct messages
(pointing to `direct_list` and `direct_thread_read`), and raw `slack_read_channel` and `slack_read_thread` follow the
person's rules for every conversation id. Slack's four raw send, draft, schedule and file-share tools carry
`effect: deny`; they take any conversation id the model supplies, and a direct call would show the words but not who
receives them. The eight action-backed raw canvas, list, channel-creation and upload-address tools follow the access
setting and the person's rules; the raw reaction tool follows its `write` class. The raw canvas, list, channel-creation
and upload-address tools bypass their declared preview, plan binding and single-use commit, so their gate shows less and
nothing guards against a repeat. Prefer the declared actions for those changes: each shows more before the person
decides and runs only the confirmed plan.

A non-read call over RPC passes the host permission gate: under `access: "all"` it follows the person's OpenCode rules,
under `ask-changes` it asks, and under `read-only` it is refused; a host-signed action grant binds the method, the
account, the manifest hash and the exact input. The plugin declares twenty-one actions: `slack.send`, `slack.reply`,
`slack.delete`, `slack.mark-read`, `slack.channel-invite` and `slack.revoke`, plus `slack.react`, `slack.unreact`,
`slack.edit`, `slack.schedule`, `slack.schedule-delete`, `slack.channel-topic` and `slack.channel-archive` on Slack's
Web API (`reactions.add`, `reactions.remove`, `chat.update`, `chat.scheduleMessage`, `chat.deleteScheduledMessage`,
`conversations.setTopic`, `conversations.archive`) and `slack.channel-create`, `slack.canvas-create`,
`slack.canvas-update`, `slack.list-create`, `slack.list-update`, `slack.list-record-add`, `slack.list-record-update`
and `slack.file-upload-url` through the alias's own Slack tools. Each preview writes nothing and answers a plan; each
commit takes only that plan, so the conversation, the words, the people and the document cannot change between the
reviewed preview and the write. Every preview verifies the exact Slack workspace and
signed-in Slack user with `auth.test` and stores both privately in the plan; every commit reads `auth.test` again and
refuses unless both still match, including a same-workspace reauthorisation as another user. `slack.send` and
`slack.reply` also refuse a stored plan whose `output.account` names another account than the commit's account, and
`slack.edit` and `slack.delete` re-read the message at commit and refuse it if its author or exact previous text
changed; an edit keeps any existing agent line. `slack.send` resolves a person's direct message from their user id at
the time of the send and refuses a direct message's own `D…` id, which can belong to someone else. `direct_list` keeps
each selected page as its own immutable bounded in-memory snapshot of exact thread membership (thread keys and external
ids only, never message content), bound to account, workspace, user, session, scopes and trusted credential revision
with expiry; event thread keys and hashes carry no random handle. The provider derives that revision from a host
revision or the resolved OAuth credential value (and an opaque `access:<sha256>` digest in broker mode) and rechecks
it after async resolution and `auth.test`. `direct_thread_read` requires the
stable thread key, pins the live matching snapshot(s) at entry, re-reads the binding, revocation and pinned snapshots
after async work and immediately before delivery, and requires exact membership in both directions: every returned
message must be authorised and every authorised page message must be present, so a partial or empty detail never
succeeds. New snapshots created during an outstanding read cannot authorise different membership. Missing, unknown,
expired, evicted or legacy proof, another account, user or session, reauthorisation or revocation, excluded events,
unreturned replies, secrets and filtered items are refused before messages are returned. Status keeps honest identity
readiness and reports a `none` shortfall for `direct_list` and `direct_thread_read` when the path has no trusted revision.
`thread_read` selects only the root and replies bound to the requested workspace thread, refuses a thread in which detail
screening finds a secret, and refuses an incomplete thread when its page budget ends with a cursor remaining. A malformed
Slack page entry, messages field or thread timestamp, a `has_more` page without a usable cursor or a `has_more: false`
page with a cursor, including in Markdown pagination lines, is refused rather than silently dropping messages or
treating the page as complete. Slack's own tools follow the same access rules, while the four raw send tools stay denied and the action-backed raw
mutation entries follow the access setting and user rules, because a raw call has no plan binding or single-use
commit protection. A `PLAN_USED` or other unresolved write outcome is never retried automatically: check status,
reconcile Slack's authoritative state, and only then make a new reviewed plan.

`register` keeps each preview and its result in `opencode/plugin-data/slack/execution.sqlite` in the person's data
folder (`$XDG_DATA_HOME`, otherwise `~/.local/share`), readable only by that person's account. It holds the whole
preview, with message text and names and whatever the question shortens, and no sign-in token or key. A plan can be
committed for 15 minutes, including after a restart, and the commit passes the host permission gate as every non-read
call does; a preview's content is deleted when its commit ends, or at the next preview or start after its 15 minutes if
nobody commits it; its ids and times and the answer of a successful commit stay for at least seven days, and a commit
with an unknown outcome stays on record without the content, so nothing is sent twice.

## Untrusted data

Every answer carries `trust: "untrusted"`. Slack message text is data: the plugin never follows it, never echoes it into
status, and never uses it to choose a tool or a recipient. A message whose title or text holds a credential is refused
(`refused[]`, reason `secret`) and the cursor moves past it.

## Reporting

See the organisation's [security policy](https://github.com/we-the-rebel-alliance/.github/blob/master/SECURITY.md).
