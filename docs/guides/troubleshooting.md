# Troubleshooting

Start with `tools.slack.status` or the `/slack` command. Every alias has a state, `ready`, `needs_sign_in` or `error`,
and status names one next step. `tools.slack.probe` confirms one alias with Slack.

## The plugin does not start

| Message | What to do |
|---|---|
| `UNAVAILABLE: slack needs ctx.…` | This OpenCode lacks a function that the plugin needs, and the message names it. Install OpenCode `2.6.7`. Another version that has these functions starts, and `status` reports it as untested. |
| `OPTIONS_INVALID` | The failure names the option and its next step. [Configuration](../configuration.md) has every field and its rules. |

## An alias is not ready

- **`NEEDS_SIGN_IN`**: open `/mcps`, choose that alias's server (`slack` or `slack-work`) and sign in, or run
  `opencode mcp auth <server>`. If the row is missing, no server was registered: set the Slack app's client ID first and
  restart OpenCode.
- **No server at all**: the plugin registers a server only when it resolves the app's client ID. Paste it in `/connect`
  under **Slack app client ID**, or set `oauth.client_id`, then restart OpenCode and sign in through `/mcps`.
- **`error`**: status gives the reason and the next step. A reason is redacted and cut, and never carries a token.
- **A write tool is absent, or the account cannot do something yet**: `status` lists a shortfall for each default scope
  the sign-in does not hold, with what it cannot do and its `fix`. "sign_in": sign in again, choosing Read and write for
  a write scope. `settings`: this deployment's options do not ask for it; add it to `oauth.scopes` and the alias's
  `scopes`. `provider_admin`: the Slack app does not offer it, so its administrator adds it to the app's user scopes
  from [`docs/slack-app-manifest.json`](../slack-app-manifest.json), then people sign in again. `none`: nothing allows
  it for that account.

## A call is refused

| Code | Next step |
|---|---|
| `SCOPE_MISSING` | Slack named a scope the sign-in lacks, and the refusal carries the account and a shortfall. Follow the shortfall's `fix`: sign in again with Read and write for "sign_in"; add the scope to `oauth.scopes` and the alias's `scopes` for `settings`; ask the Slack app's administrator for `provider_admin`; for `none`, nothing allows it. A private channel's history needs `groups:history`; a group message marked read needs `mpim:write`; a send or a reply needs `chat:write`, a send to a person `im:write` and a send with files `files:write`, which are defaults; deleting a message in a private channel needs `groups:history`. Editing a message (`chat.update`) and scheduling one (`chat.scheduleMessage`) need `chat:write`; reacting or taking a reaction off (`reactions.add`, `reactions.remove`) needs `reactions:write`; both are defaults. Creating a channel and inviting people uses the default `channels:write` and `groups:write`; sign in again after an upgrade so the new defaults are granted. |
| `ACCOUNT_REQUIRED`, `ACCOUNT_UNKNOWN` | Pass one of the aliases the failure lists. [Several workspaces](several-workspaces.md) has the steps. |
| `CURSOR_INVALID` | The cursor belongs to another account, source or scope. Read again without it. |
| `CURSOR_EXPIRED` | Slack no longer keeps that history. Read again without the cursor. |
| `TOO_LARGE` | Read a narrower window or a smaller thread. The plugin never cuts a detail page. |
| `RATE_LIMITED` | For a read, wait the time the failure names and try once more. For a write, do not retry automatically: reconcile its current state first. |
| `PLAN_INVALID` | The plan is missing, expired, for another method or account, or the message changed since preview. Do not assume nothing ran; reconcile Slack's current state before any new plan. |
| `PLAN_USED` | The plan is already in flight or failed after starting, so the change may have run. Do not plan again or retry automatically. |
| `PERMISSION_DENIED` | The agent's rules or the person's grant do not cover the call, or the account is now signed in as another Slack user than the one who planned the change. Ask for it, never widen it yourself; sign in again as the original Slack user or plan the change again. |
| `UNAVAILABLE` | Slack could not be reached. Read `tools.slack.status` and follow its next step. |

A timeout, a lost answer, `RATE_LIMITED`, `PLAN_USED` or any other failure after a commit may have changed Slack. Never
automatically retry a write or replace its plan. Check `tools.slack.status` and reconcile the target's authoritative
Slack state by reading the conversation, thread, reaction, canvas, list or upload as appropriate. Tell the person what
is known, and make a new reviewed plan only after confirming no effect occurred.

## A private read asks

`mentions_list`, `direct_list`, `direct_thread_read`, `slack_slack_search_public_and_private`,
`slack_slack_read_file`, `slack_slack_read_canvas` and `slack_slack_read_list` carry `effect: ask`. They ask freshly
every time with `metadata.required: true` and no saved answer at every access level, `all` included. A declined ask
runs nothing. `events_list` and `thread_read` refuse direct and group direct messages (pointing to `direct_list` and
`direct_thread_read`), and raw `slack_slack_read_channel` and `slack_slack_read_thread` force a question unless the id
is already known as a channel.

## Raw mutation tools

Slack's four raw send, draft, schedule and file-share tools (`slack_slack_send_message`,
`slack_slack_send_message_draft`, `slack_slack_schedule_message` and `slack_slack_complete_file_upload`) carry
`effect: deny` at every access level, all included, because they have no preview, plan or duplicate protection. The
eight action-backed raw canvas, list, channel-creation and upload-address tools (`slack_slack_create_canvas`,
`slack_slack_update_canvas`, `slack_slack_create_list`, `slack_slack_update_list`, `slack_slack_add_list_record`,
`slack_slack_update_list_record`, `slack_slack_create_conversation` and `slack_slack_get_file_upload_url`) carry
`effect: ask` and ask every time on direct calls, because they bypass their declared actions and
cannot give the same preview and replay safety. The raw reaction tool `slack_slack_add_reaction` is class
`write` and follows the access level. Use the declared action instead: for example `slack.send` previews with
`plan_send` using the person's user id, found with a user lookup now, or a channel id, then commits with `send` and its
`planId`. A direct message's `D…` id is refused; pass the person's user id. The other actions follow the same preview
then commit pattern.

## A write does not run

Every write needs a confirmation: an OpenCode ask, or a host-signed action grant over RPC. An allow rule alone is not a
confirmation. `read-only` turns every write off; `ask-changes` asks first. The actions are the same: a preview writes
nothing, and its commit runs only with the person's confirmation, at every access level but `read-only`.

The Web API commits are `reply`, `send`, `delete`, `mark_read`, `channel_invite`, `revoke`, `react` and `unreact`
(`reactions.add` and `reactions.remove`), `edit` (`chat.update`) and `schedule` (`chat.scheduleMessage`), each with its
`plan_*` preview. The commits whose write is one of Slack's own tools are `channel_create`, `canvas_create`,
`canvas_update`, `list_create`, `list_update`, `list_record_add`, `list_record_update` and `file_upload_url`, each with
its `plan_*` preview; each commit asks once in total and runs its declared vendor tool. A tool missing from the account's server is a `NEEDS_SIGN_IN` refusal. `direct_thread_read` requires a stable thread key and live bounded immutable snapshot(s) of a
selected `direct_list` page pinned at entry for the same account, workspace, user, session, scopes and trusted
credential revision; it revalidates the binding, revocation and pinned snapshots after async work before delivery and
requires exact membership in both directions. Paths without a trusted credential revision, missing, unknown, expired,
evicted or legacy proof, reauthorisation, excluded or missing events, partial or empty details, unreturned replies and
filtered items are refused. Status retains honest identity readiness with a `none` shortfall for `direct_list` and
`direct_thread_read` when direct binding is unsupported. `thread_read` selects only exact thread members, refuses a thread whose detail screening finds a secret,
and refuses an incomplete thread when its page budget ends with a cursor remaining.

## Next

- [Configuration](../configuration.md) for every option and default.
- [Accounts](../accounts.md) for the sign-in mechanism.
- [Capabilities](../capabilities.md) for what each method reads or writes.
