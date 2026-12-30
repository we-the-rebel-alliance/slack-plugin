# Slack plugin

Slack's messages, threads, channels, people, canvases, lists and files in OpenCode, through Slack's own MCP server and
its Web API. Each account alias is one workspace with its own sign-in, so an agent can work in several workspaces at
once without one alias's credential reaching another's tools. It is for a person who works in Slack from OpenCode, and
for the teams whose agents read and change their Slack content.

On top of Slack's tools the plugin adds the reads Slack's MCP server has no tool for: a cursor-based workspace feed, a
thread detail, the conversation list a person confirms, the user's mentions, the user's direct feed (direct messages,
group messages, mentions and own replies), a snapshot of the conversations an account can see, a snapshot of the
workspace's people, and a probe of the signed-in owner. It declares twenty-one actions, each previewed and then committed
through the host permission gate: `slack.send` writes to one person, by their user id, or one channel, and names who it
reaches; `slack.reply` answers a permalink's message in its thread; `slack.edit` replaces the account's own message text;
`slack.schedule` posts a message later and `slack.schedule-delete` deletes one before it posts; `slack.react` and
`slack.unreact` add and remove the account's reaction; `slack.delete` removes the account's own message;
`slack.mark-read` marks a conversation read; `slack.channel-invite` invites people to an existing channel;
`slack.channel-create` creates one with named people; `slack.channel-topic` sets a channel topic and
`slack.channel-archive` archives one; the canvas, list and upload actions change a canvas, change or add to a list, and
request an upload address; and `slack.revoke` disconnects one alias. Its own writes are those commits. Slack's four raw
send, draft, schedule and file-share tools are denied and every other method follows the access setting and OpenCode
rules. A message goes only where `slack.send` resolved it, and the declared channel, canvas, list and upload actions
show more before the person decides; the raw reaction tool follows its `write` class. The `slack.channel-create` action runs
Slack's create-conversation tool and invites the people named in the same `share` call; a Read and write sign-in asks
for the write scopes these need, and a Read-only one does not. `status` lists what a ready account
cannot do yet and whether a new sign-in, this deployment's settings, or the Slack app's administrator would allow it.

## How it fits together

```mermaid
flowchart LR
  Agent["OpenCode agent"] --> Plugin["Slack plugin"]
  Plugin -->|"27 MCP tools"| MCP["Slack's MCP server"]
  Plugin -->|"events_list, thread_read, mentions_list, direct_list, direct_thread_read, probe and the actions' plans and commits"| API["Slack Web API"]
  MCP --> Slack["Your workspaces"]
  API --> Slack
```

OpenCode holds the Slack sign-in, one grant for each alias's MCP server. The plugin writes no token to disk and logs
none; previews and results are kept in a local SQLite file under the person's data folder (see [Security](security.md)). Use this plugin only for Slack; for email, calendars, cloud documents, notes or other chat services,
use that service's own plugin tools.

## Where to start

| Goal | Page |
|---|---|
| Install the plugin, create the Slack app and sign in | [Installation](getting-started/installation.md) |
| Read a channel, a thread and the workspace feed | [Quick start](getting-started/quickstart.md) |
| Work in several workspaces at once | [Several workspaces](guides/several-workspaces.md) |
| Set every option | [Configuration](configuration.md) |
| Read each method, source and event | [Capabilities](capabilities.md) |
| React to new messages on a timer | [Automations](automations.md) |
| When a call fails | [Troubleshooting](guides/troubleshooting.md) |
| Work on the plugin | [Architecture](development/architecture.md) |
