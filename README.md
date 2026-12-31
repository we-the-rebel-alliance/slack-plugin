# Slack plugin for OpenCode

<!-- header:start -->
<!-- header:meta {"title":"Slack","tagline_1":"Slack in OpenCode.","tagline_2":"Messages, threads, channels, canvases and files.","strip":"plugin-contract \u00b7 MCP \u00b7 OpenMono docs","licence":"MIT","lang":"TypeScript","has_release":true} -->

<div align="center">

[![ci](https://github.com/we-the-rebel-alliance/slack-plugin/actions/workflows/ci.yml/badge.svg?branch=master)](https://github.com/we-the-rebel-alliance/slack-plugin/actions/workflows/ci.yml)
[![docs](https://img.shields.io/badge/docs-mkdocs%20material-blue.svg)](https://we-the-rebel-alliance.github.io/slack-plugin/)
[![release](https://img.shields.io/github/v/release/we-the-rebel-alliance/slack-plugin?include_prereleases&label=release&logo=github)](https://github.com/we-the-rebel-alliance/slack-plugin/releases)
[![licence](https://img.shields.io/badge/licence-MIT-yellow.svg)](LICENSE)
[![runtime](https://img.shields.io/badge/runtime-TypeScript-orange.svg)](#development)

</div>

```text
 ____  _            _
/ ___|| | __ _  ___| | __
\___ \| |/ _` |/ __| |/ /
 ___) | | (_| | (__|   <
|____/|_|\__,_|\___|_|\_\

   Slack in OpenCode.
   Messages, threads, channels, canvases and files.
```

<div align="center">

**Slack in OpenCode. Messages, threads, channels, canvases and files.**
plugin-contract · MCP · OpenMono docs

[Docs](https://we-the-rebel-alliance.github.io/slack-plugin/) · [Quickstart](#30-second-start) · [Contract](docs/reference/contract.md) · [Development](#development) · [Security](https://github.com/we-the-rebel-alliance/slack-plugin/security/policy)

</div>

<!-- header:end -->

Slack's messages, threads, channels, people, canvases, lists and files in OpenCode, through Slack's own MCP server and
its Web API. Each account alias is one workspace with its own sign-in, so an agent can work in several workspaces at
once without one alias's credential reaching another's tools. It is for a person who works in Slack from OpenCode, and
for the teams whose agents read and change their Slack content.

On stock OpenCode, every declared method works through the contract's own permission gate and plugin-local execution
journal: previews answer a plan, `access: "all"` allows every non-denied method by default, `ask-changes` asks for
mutating methods, `read-only` refuses them, user OpenCode rules always apply, and the four raw send, draft, schedule and
file-share tools stay denied (`effect: "deny"`).

## What it does

- Searches Slack and reads a channel, a thread, a person, a canvas or a list through Slack's own MCP tools.
- Reads the workspace feed, a thread detail, the conversation list a person confirms, the workspace people directory,
  the user's mentions and the user's direct feed (direct messages, group messages, mentions and own replies) as pages
  with a cursor. Each item carries its sender, its conversation, its thread and its Slack permalink, so it can open the
  thread and be answered.
- Sends a message to one person, by their user id, or to one channel, with files if it has any. The send action
  resolves the conversation, shows who the message reaches and the exact text, and posts only after the person confirms.
  Every posted message ends with a line saying an agent sent it, which an alias turns off for itself alone with
  `attribution: false`.
- Replies to a message from its permalink behind one confirmation: the reply action shows the conversation, the thread
  and the exact text, and posts them only after the person confirms. It carries the same line saying an agent sent it.
- Deletes a message the account itself posted, behind one confirmation.
- Edits the account's own message, schedules a message for a later time and deletes a scheduled message before it posts.
- Reacts to a message, takes its own reaction off, and requests an upload address.
- Creates a channel and invites named people to it, invites people to a channel that already exists, sets a channel
  topic, archives a channel, and creates and updates canvases and lists and their records.
- Marks a conversation read and tells an app that the workspace changed.
- Works in several workspaces at once, one account alias for each.

## Contract

- **For:** a person who works in Slack from OpenCode, and the teams whose agents read and change their Slack content,
  with one Slack workspace per account alias.
- **Not for:** Slack itself, its API, its MCP server or its web app, which Slack runs; or the plugin contract and the
  OpenCode host, which `we-the-rebel-alliance/plugin-contract` and OpenCode hold.
- **Publishes:** a GitHub Release at `v<version>` with `we-the-rebel-alliance-slack-plugin-<version>.tgz` (the package
  `@we-the-rebel-alliance/slack-plugin`, with its contract manifest at schema version 2, connection presentation,
  icons and the OpenCode plugin entry),
  `conformance.json` and `SHA256SUMS`; no npm package. The beta line is `0.0.N-beta`, then `0.0.N-beta.1` and so on, and the version `package.json`
  names is the one the tag carries.
- **Consumes:** `@we-the-rebel-alliance/plugin-contract` `v0.8.3`, pinned in `package.json`; OpenCode,
  with `@opencode/plugin` and `@opencode/sdk` supplied for the beta target build; and Slack's hosted MCP server at
  `https://mcp.slack.com/mcp` and its Web API at `https://slack.com/api/`.
- **Run by:** the OpenCode hosts that install it: a managed host or a person's own OpenCode.

## Highlights

- **Slack's tools, passed through.** The 27 Slack MCP pass-through tools keep Slack's own names, behaviour and updates; the
  plugin classifies them for access and does not proxy them.
- **One workspace, one server.** Each alias gets its own Slack MCP server, `slack` or `slack-<alias>`, with its own
  sign-in, cursors and tool rules.
- **Reads Slack's server lacks.** `events_list`, `thread_read`, `channels_list`, `channels_snapshot`, `users_snapshot`,
  `mentions_list`, `direct_list`, `direct_thread_read`, `accounts_list` and `probe` use the same account's sign-in.
- **Twenty-one declared actions.** `slack.send` resolves the conversation from a person's user id or a channel id and names
  who the message reaches; `slack.reply` answers the message a permalink names in its thread; `slack.edit` replaces the
  account's own text; `slack.schedule` posts a message later, up to 120 days ahead, and `slack.schedule-delete` deletes
  one before it posts; `slack.react` and `slack.unreact` add and remove the account's reaction; `slack.delete` removes the account's own
  message; `slack.mark-read` marks a conversation read; `slack.channel-invite` adds people to an existing channel;
  `slack.channel-create` creates one with named people; `slack.channel-topic` sets a channel topic and
  `slack.channel-archive` archives one; the canvas, list and upload actions change canvases and lists and request an
  upload address; and `slack.revoke` disconnects one alias. Each previews and binds the exact verified Slack workspace
  and signed-in user, then commits only that plan after checking both still match, including after a same-workspace
  reauthorisation. All twenty-one actions, including the eight that run Slack's own MCP tools, preview and commit on
  stock OpenCode through the contract's permission gate and plugin-local journal.
- **Every door from one manifest.** Each method is a tool, a Code Mode call and an RPC method, all generated from
  `package.json`.
- **Confirmed writes.** Every action previews a plan, and its commit runs through the host permission gate. Under
  `access: "all"` every non-denied method follows the person's OpenCode rules; `ask-changes` asks for mutating methods;
  `read-only` refuses them; a method marked `deny` is always off. A `PLAN_USED` or other unresolved write outcome is
  never retried automatically: check status and reconcile Slack's state first.
- **Raw mutations.** Slack's four raw send, draft, schedule and file-share tools stay denied at every access level.
  The eight raw canvas, list, channel-creation and upload-address tools back declared actions and follow the access
  setting and OpenCode rules; prefer the declared actions, which show more before the person decides and bind the
  reviewed plan. The raw reaction tool is class `write` and follows the access level. Slack's text, permissions and raw
  tools stay outside the confirmed plan.
- **What works on stock OpenCode.** All 80 methods, including the eight tool-backed actions, preview and commit on
  stock OpenCode.
- **Sensitive reads follow rules.** Slack's private search (`slack_search_public_and_private`), file read
  (`slack_read_file`), canvas read (`slack_read_canvas`) and list read (`slack_read_list`) are raw MCP tools that follow
  the person's access setting and OpenCode rules, as do `mentions_list`, `direct_list` and `direct_thread_read`.
  `events_list` and `thread_read` refuse direct and group direct messages (pointing to `direct_list` and
  `direct_thread_read`), and raw `slack_read_channel` and `slack_read_thread` follow the person's rules for every
  conversation id. `direct_thread_read` takes the
  stable `slack-thread:<channel>:<ts>` field from a selected `direct_list` event, pins its live bounded in-memory page
  snapshot(s) at entry, and requires the same account, workspace, user, session, scopes and trusted credential revision.
  It revalidates the binding, revocation and pinned snapshots after async work before delivery, refuses paths without a
  trusted revision, missing, stale, evicted or legacy proof, excluded or missing events, secrets and filtered items,
  and never returns a partial detail. Status keeps honest identity readiness but adds a shortfall when `direct_list` or
  `direct_thread_read` binding is unsupported; malformed or contradictory Slack pages are refused rather than treated as
  complete.
- **Untrusted by default.** Every page and event carries `trust: "untrusted"`; Slack's text never becomes an
  instruction or a status line.
- **No tokens stored.** OpenCode holds the sign-in; the plugin writes no token to disk and logs none. Previews and results are kept in a local SQLite file under the person's data folder (see [Security](docs/security.md)).

## 30-second start

Stock OpenCode, and a Slack workspace.

```sh
opencode plugin add github:we-the-rebel-alliance/slack-plugin#v0.0.17
```

Create the Slack app from [`docs/slack-app-manifest.json`](docs/slack-app-manifest.json) with the redirect URL
`http://localhost:8765/callback`.

1. **Register the app's client ID (global):** start a new session, run `/connect`, paste the app's client ID under
   **Slack app client ID**, and restart OpenCode so the plugin registers the `slack` MCP server.
2. **Sign in to the workspace:** open `/mcps`, choose `slack` and sign in, or run `opencode mcp auth slack`.
   In an app that has no `/mcps`, open its list of MCP servers in the settings and sign in there.

Ask the agent for `tools.slack.status`; it reports each alias, its state and the one step that comes next.
[Installation](docs/getting-started/installation.md) has every step.

A host that serves OpenCode behind an HTTPS proxy sets `oauth.redirect_uri` and `oauth.callback_port`, or the
`SLACK_OAUTH_REDIRECT_URI` and `SLACK_OAUTH_CALLBACK_PORT` environment pair, so the browser is redirected to the host
and the callback reaches the local listener. [Configuration](docs/configuration.md#a-hosted-sign-in-behind-a-reverse-proxy)
has the details.

## Documentation

The site is at **https://we-the-rebel-alliance.github.io/slack-plugin/**.

| Section | Pages |
|---|---|
| Getting started | [Installation](docs/getting-started/installation.md), [Quick start](docs/getting-started/quickstart.md) |
| Guides | [Several workspaces](docs/guides/several-workspaces.md), [Troubleshooting](docs/guides/troubleshooting.md) |
| Reference | [Contract](docs/reference/contract.md), [Capabilities](docs/capabilities.md), [Configuration](docs/configuration.md), [Accounts](docs/accounts.md), [Automations](docs/automations.md), [Security](docs/security.md) |
| Development | [Architecture](docs/development/architecture.md), [Testing](docs/development/testing.md), [CI](docs/development/ci.md), [Release](docs/development/release.md) |

The two skills are [slack](skills/slack/SKILL.md), for Slack routing, accounts and confirmed writes, and
[slack-search](skills/slack-search/SKILL.md), for Slack searches and reads.

On builds with the presentation export, hosts can build a [connection screen](docs/accounts.md#connection-screens) from
the package exports `./presentation.v1.json` and `./package.json` without starting the server. The Slack mark is available as
`./icon.svg`, `./icon-128.png` and `./icon-256.png`. The host supplies its own branding and the workspace's actual
sign-in request.

## Capabilities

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

## Errors

<!-- generated:errors -->
| Code | Meaning |
|---|---|
| `NEEDS_SIGN_IN` | the account is not signed in |
| `SCOPE_MISSING` | the call needs a scope the person has not confirmed |
| `ACCOUNT_REQUIRED` | the plugin serves several accounts and the call names none |
| `ACCOUNT_UNKNOWN` | the call names an alias the plugin does not serve |
| `ACCOUNT_MISMATCH` | the item belongs to another account |
| `CURSOR_INVALID` | the cursor is malformed, or belongs to another source, account or scope |
| `CURSOR_EXPIRED` | the provider no longer keeps the history the cursor names |
| `RATE_LIMITED` | the provider asked the plugin to slow down |
| `BUDGET_EXCEEDED` | the read would cost more than the person allows |
| `SOURCE_DISABLED` | the person turned this source or action off |
| `TOO_LARGE` | the answer is larger than the source's maxBytes |
| `INPUT_INVALID` | the input does not match the method's schema |
| `SOURCE_UNKNOWN` | the plugin declares no such source |
| `NOT_FOUND` | the requested item does not exist |
| `SCHEMA_VIOLATION` | an answer does not keep the contract's shape |
| `PERMISSION_DENIED` | the person's grant does not cover the call, or the person declined the change |
| `PLAN_INVALID` | the plan is missing, or belongs to another method |
| `PLAN_USED` | the plan is already in flight or failed after starting |
| `GRANT_INVALID` | the action grant did not verify, or was already spent |
| `HOST_UNTESTED` | OpenCode is outside the plugin's tested range |
| `OPTIONS_INVALID` | the plugin's options do not match their schema |
| `UNAVAILABLE` | the provider could not be reached |
<!-- /generated:errors -->

## Development

Node 24, and Python 3 for the docs site.

```sh
npm ci --ignore-scripts
npm run check

python3 -m venv .cache/docs-venv
.cache/docs-venv/bin/pip install -r docs/requirements.txt
.cache/docs-venv/bin/mkdocs build --strict
```

`npm run check` runs what CI runs: typecheck, bundle, unit tests, pack test, host test, actionlint, `plugin-kit check`
and `plugin-kit docs --check`. `.cache` is outside the tree `plugin-kit check` scans, and Git ignores it.
[CONTRIBUTING.md](CONTRIBUTING.md) has the layout and the rules.

## Release

A release is prepared in one pull request, `chore(release): prepare <version>`, with the version and the changelog
section. Once it is merged and CI passed, the owner pushes the tag. The reusable Release workflow checks the tag and
publishes a GitHub release with the packed tarball, the conformance report and bare-filename `SHA256SUMS`. A host installs it as
`github:we-the-rebel-alliance/slack-plugin#v<version>`. The steps are in
[Release](docs/development/release.md).

## Licence

MIT. See [LICENSE](LICENSE).
