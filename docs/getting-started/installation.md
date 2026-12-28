# Installation

Use this plugin only for Slack. For email, calendars, cloud documents, notes or other chat services, install that
service's own plugin instead.

## Requirements

- OpenCode `2.6.7`.
- A Slack workspace, and permission to install an app in it, or an app you already have.
- Node 24 only for a development install; a release install needs no build.

## Install a release

Install from a release tag:

```sh
opencode plugin add github:we-the-rebel-alliance/slack-plugin#v0.0.0-beta.11
```

The beta tag for this package version is `v0.0.0-beta.11`; a later beta pins its own tag. A Git install does not update by itself: remove the
exact tag you installed and add the next one. Start a new OpenCode session after the install.

## Create the Slack app

The plugin signs in through one Slack app, and every workspace uses it. The manifest in
[`docs/slack-app-manifest.json`](../slack-app-manifest.json) declares the app's 20 user scopes and default loopback redirect URL.

1. Create an app from that manifest at [api.slack.com/apps](https://api.slack.com/apps).
2. Add the redirect URL `http://localhost:8765/callback` under **OAuth & Permissions** for standalone OpenCode, unless it is already there. A hosted broker deployment replaces that URL with its own HTTPS callback URL (`<issuer>/v1/connectors/slack/callback`).
3. Keep PKCE on if you do not paste a client secret. A secret is only for an app that cannot use PKCE. Enabling PKCE on Slack is a one-way change and makes refresh tokens expire after 30 days.

The plugin requests all 20 user scopes in the manifest by default. [Configuration](../configuration.md) lists every default scope.
The alias's `access` is the person's choice: Read-only asks the read scopes (including `groups:history` for private channels), and Read and write (the default) asks the
read and write scopes (including `mpim:write` for marking group messages read and `reactions:write` for reactions). The public and private channel write scopes (`channels:write`, `groups:write`) are in the write
set, so Slack's create-conversation tool can create a channel and invite named people. `chat:write`, `reactions:write`,
`im:write`, `mpim:write` and `files:write` are in it too, so the actions can post, edit, schedule, delete, react, open a person's direct
message, mark group messages read and share files.

Scopes are fixed when a sign-in is granted. After an upgrade that adds a scope, open `/mcps`, choose the server and sign
in again (or run `opencode mcp auth <server>`).

## Sign in

The Slack app client ID must be saved before OpenCode can list any `slack` server in `/mcps`:

1. **Save the Slack app client ID (global):** in OpenCode, run `/connect` and choose **Slack app client ID**. Paste the
   app's client ID. Every alias signs in through the same app. (Or set `oauth.client_id` in configuration; see
   [Configuration](../configuration.md).)
2. **Restart OpenCode.** The plugin registers one Slack MCP server per alias, `slack` for `default` and
   `slack-<alias>` for another, with that app's client ID.
3. **Sign in to each workspace:** open `/mcps`, choose that alias's server (`slack` or `slack-<alias>`) and sign in, or
   run `opencode mcp auth <server>`. Repeat for each alias.

## First check

Ask the agent to call `tools.slack.status`. It reports the plugin and OpenCode versions, one entry for each alias with
`ready`, `needs_sign_in` or `error`, and one next step. `tools.slack.probe` confirms one alias with Slack and reports
the signed-in owner, without content.

## Next

[Quick start](quickstart.md) reads a channel, a thread and the workspace feed.
