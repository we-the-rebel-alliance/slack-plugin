# Configuration

Every option is set in the plugin's entry in `opencode.json`:

```json
{
  "plugins": [
    {
      "package": "github:we-the-rebel-alliance/slack-plugin#v0.0.17",
      "options": {
        "access": "ask-changes",
        "accounts": { "work": {}, "personal": {} },
        "oauth": { "client_id": "1234567890.1234567890" },
        "events": { "channels": ["C0123ABCD45"] }
      }
    }
  ]
}
```

<!-- generated:configuration -->
| Option | Type | Default | Description |
|---|---|---|---|
| `access` | `all` \| `ask-changes` \| `read-only` | `"all"` | How much Slack may do without asking: everything, ask before changes, or reads only. Every non-denied tool follows the person's OpenCode permission rules; a method marked deny is always off. |
| `accounts` | object | none | One profile per account alias. Each alias is one Slack workspace with its own sign-in. |
| `oauth` | object | none | The Slack app the sign-ins use. Set client_id here, or paste it in /connect under "Slack app client ID". |
| `events` | object | none | What the workspace source reads when a call names no channels. When empty, all joined public and private channels are read except excludeChannels. |
| `allowUntestedHost` | boolean | `false` | Accepted and has no effect; another OpenCode release starts and is reported as untested by status. |
| `connectorTokenEndpoint` | string | none | Optional host connector-token broker URL for broker-mode accounts. |
<!-- /generated:configuration -->

## Nested options

| Option | Type | Default | Description |
|---|---|---|---|
| `events.channels` | list of ids | `[]` | Optional channel ids a read uses when its call names no scope. When omitted or empty, `events_list` discovers all joined public and private channels automatically. Direct and group direct messages are refused by `events_list` (use `direct_list`). |
| `events.excludeChannels` | list of ids | `[]` | Channel ids to omit when `events_list` discovers all joined channels automatically. |
| `oauth.client_id` | string | none | The Slack app's client ID. The `/connect` "Slack app client ID" entry sets it otherwise. |
| `oauth.client_secret` | string | none | Only for a Slack app without PKCE; prefer `{env:SLACK_CLIENT_SECRET}`. |
| `oauth.redirect_uri` | string | `http://localhost:8765/callback` | A redirect URL registered on the app. |
| `oauth.callback_port` | integer | none | The local port a proxy forwards an `https:` redirect to; set only with an `https:` redirect. |
| `oauth.scopes` | list of scopes | the plugin's default list | The most Slack user scopes any sign-in may ask for. |
| `oauth.auth_server_metadata_url` | string | none | An OAuth authorisation-server metadata document to read instead of Slack's. |
| `accounts.<alias>.access` | `read` \| `write` | `"write"` | What that alias's sign-in asks Slack for: Read-only or Read and write. |
| `accounts.<alias>.scopes` | list of scopes | the alias uses `oauth.scopes` | The most user scopes that alias's sign-in may ask for. |
| `accounts.<alias>.attribution` | boolean | `true` | Say in every message the plugin posts through that alias that an agent sent it, as a last line. Set it to `false` to turn the line off for that alias alone. |
| `accounts.<alias>.mode` | `oauth` \| `broker` | `"oauth"` | Use OpenCode OAuth (`"oauth"`) or a host connector-token broker (`"broker"`). |
| `accounts.<alias>.oauth` | object | inherits `oauth` | Per-alias `client_id`, `client_secret`, `redirect_uri`, `callback_port`, `scopes` and `auth_server_metadata_url` overrides. |
| `accounts.<alias>.broker.endpoint` | string | `connectorTokenEndpoint` | Explicit `http:` or `https:` host connector-token broker URL for a `"broker"` alias. |
| `accounts.<alias>.broker.orgId` | string | none | Optional organisation identifier forwarded to `connectorToken`. |
| `accounts.<alias>.broker.connectorKind` | string | `"slack"` | Connector kind passed to `connectorToken`. |
| `connectorTokenEndpoint` | string | none | Default host connector-token broker URL for `"broker"` aliases. |

When the host exposes a connector-token bridge (`OPENCODE_CONNECTOR_TOKEN_URL` or
`Symbol.for("opencode.plugin.connectorToken")`), any alias without an explicit `mode`, `oauth.client_id`, or
`oauth.auth_server_metadata_url` uses that bridge automatically with no `orgId` and stays quiet until Slack is
configured and connected. To keep using a client ID saved only in `/connect` on such a host, set
`accounts.<alias>.mode` to `"oauth"`.

## The Slack app

`oauth.client_id` is the app's client ID. Set it here for a managed configuration; otherwise leave it out and paste the
ID in `/connect` under **Slack app client ID**. `oauth.client_secret` is only for a Slack app without PKCE, and should be
`{env:SLACK_CLIENT_SECRET}` so the value stays out of the file. `oauth.redirect_uri` must be one of the app's redirect
URLs: the loopback default `http://localhost:8765/callback`, or an `https:` address your proxy forwards to OpenCode,
with `oauth.callback_port` naming the local port. `oauth.scopes` is the most a sign-in may ask for; a profile's own
`scopes` list is that alias's ceiling.

## A hosted sign-in behind a reverse proxy

OpenCode listens on this machine, so a browser elsewhere cannot reach `http://localhost:8765/callback`. A host that
serves OpenCode behind an HTTPS proxy sets the address the browser is redirected to, and the local port that address
forwards to:

```json
{
  "oauth": {
    "redirect_uri": "https://vm.example.test/oauth/slack/callback",
    "callback_port": 8765
  }
}
```

The redirect may be an `https:` address with a `callback_port`, or a loopback `http:` address on its own. A bare host
such as `https://vm.example.test/` is accepted only when `callback_port` is set, because a proxy that strips the path
still forwards the callback to the listener. Credentials, a query and a fragment are refused.

An environment pair fills the same two settings for a managed deployment, so they need not be written in a file:

| Variable | Holds |
|---|---|
| `SLACK_OAUTH_REDIRECT_URI` | The `https:` address the browser is redirected to, as your proxy serves it. |
| `SLACK_OAUTH_CALLBACK_PORT` | The local port that address forwards to, from 1 to 65535. |

Both variables must be set together; a half pair is refused rather than half-applied. The pair names a proxy's public
address and the local port it forwards to, so `SLACK_OAUTH_REDIRECT_URI` must be an `https:` address: a loopback
`http:` redirect already carries its own port in the URI and needs no pair, so it is set with `oauth.redirect_uri`
alone. Precedence is `accounts.<alias>.oauth`, then top-level `oauth`, then the environment pair, then the plugin's
loopback default. An alias that sets `auth_server_metadata_url` and no redirect of its own leaves the callback to that
server's discovery, so a client ID metadata document stays available. A Slack sign-in always carries the plugin's
loopback redirect, because Slack publishes no client metadata document and no registration endpoint, so a sign-in
without a redirect has nowhere to return to.

The app's scopes must include every scope a sign-in asks for. The default list matches `docs/slack-app-manifest.json` (all 20 user scopes): it reads public and private channels (`groups:history` included),
direct and group messages, the user's profile, and the searches the mentions source uses. It also holds the public and
private channel write scopes (`channels:write`, `groups:write`) that create a channel, invite people to it and mark it
read. It holds `chat:write`, which the actions use to post, edit, schedule and delete, `reactions:write`, which
`slack.react` and `slack.unreact` use, `im:write`, which `slack.send` uses to open a person's direct message, `mpim:write`,
which `slack.mark-read` uses to mark a group message read, and `files:write`, which `slack.send` uses to share files.

## Channels

When `events.channels` is empty and a call names no scope, `events_list` discovers every public and private channel the
signed-in user is a member of and pages through them with a compact cursor (no 16-channel limit). Set
`events.excludeChannels` to omit channels from automatic discovery. A `thread_read` with no scope or an empty
scope reads only a thread in `events.channels`; an explicit scope names the channel when `events.channels` is empty and is
narrowed to `events.channels` when it is set. `groups:history` is a default scope, so private `G…` channels work out of
the box; an older sign-in without it receives `SCOPE_MISSING` and a shortfall. `channels:write` and `groups:write` are default: the `slack.channel-create`
commit runs Slack's `slack_create_conversation` tool with them to create a channel and invite people to it, the
`channel_invite` commit uses them to invite people to a channel that already exists, and the `mark_read` commit uses them
for a channel. The four raw send tools stay denied and the action-backed raw mutation tools follow the access setting and OpenCode rules; these scopes serve their declared actions. `im:write` and `mpim:write` are default scopes too.

## Access

The plugin's `access` is `all` (the default), `ask-changes` or `read-only`. It is the ceiling; no option widens it. A
method's `effect: deny` is denied at every level, `all` included, and no allow rule can run it. Under `all` every
non-denied method follows the person's OpenCode rules, `ask-changes` asks for mutating methods, `read-only` refuses them,
and user OpenCode rules always apply. `allowUntestedHost` is accepted and has no effect. Another OpenCode release starts and is reported as untested by status; only a missing required host function refuses, and names it.

An account's `access` is the person's sign-in choice, separate from the plugin's access: `read` asks Slack for the read
scopes only, and `write` (the default) asks for the read and write scopes. A host shows the choice and may preselect it;
a "sign_in" shortfall's `signIn` answer carries the choice that would allow a missing scope.

## Accounts

`accounts` maps an alias to a profile. An empty object is a valid profile; `access` is `read` or `write`, and `scopes`
is the most that alias's sign-in may ask for instead of `oauth.scopes`. `attribution` is on unless it is `false`: every
message the plugin posts through the alias then ends with `_Sent by an agent on your behalf._`, so a colleague reads who
sent it. Turning it off is the alias's own explicit choice, and it is part of the account a grant names.
