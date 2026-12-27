# Quick start

With one workspace there is nothing to configure: the `default` alias is that workspace. Add aliases only to work in
more than one workspace at once ([Several workspaces](../guides/several-workspaces.md)).

## Read a channel or a thread

Slack's own MCP tools arrive with each alias's server. Ask the agent to read a channel, or call the tool yourself:

```js
await tools.slack_slack_read_channel({ channel_id: "C0123ABCD45", limit: 20 })
```

The alias is in the server name: `slack_slack_read_channel` for `default`, and
`slack-work_slack_read_channel` for `work`. A listed event names its thread as `slack-thread:<channel>:<ts>`;
`tools.slack.thread_read` reads a `slack.workspace` thread as a whole page of events under the confirmed channel scope,
selecting only the root and replies bound to that thread; a thread over the source's limit or with more pages than one
detail read takes is `TOO_LARGE` rather than cut.
A `thread_read` with no scope or an empty scope reads only a thread in the configured `events.channels`; a scope that
names the channel is required when no channel is configured, and never expands beyond the configured channels.
`tools.slack.direct_thread_read` (`effect: ask`, asked freshly every time) takes the stable `thread` field from a selected `direct_list` event
(`slack-thread:<channel>:<ts>`), pins the live bounded immutable snapshot(s) of that selected page at entry, and
requires the same account, workspace, user, session, scopes and trusted credential revision within expiry. It
revalidates the binding, revocation and pinned snapshots after async work before delivery, requires exact membership
in both directions, and refuses sign-in paths without a trusted revision, missing, unknown, expired, evicted or legacy
proof, reauthorisation, excluded or missing events, unreturned replies, secrets and filtered items before messages are
returned. Status keeps identity readiness and lists a `none` shortfall for `direct_list` and `direct_thread_read` when direct
binding is unsupported.

## Read the workspace feed

`events_list` lists the messages of the confirmed channels, oldest first. Direct and group direct messages are refused;
read them with `direct_list`. Confirm the channels with `channels_list`, then pass their ids:

```js
const page = await tools.slack.events_list({
  account: "work",
  source: "workspace",
  scope: { channels: ["C0123ABCD45"] },
})
for (const event of page.events) console.log(event.kind, event.title)
```

Keep `page.cursor` in the automation's state and pass it with the same account next time. Without a cursor the read
starts 24 hours back. [Automations](../automations.md) has the timer recipe.

## Read the user's mentions and direct feed

`mentions_list` lists the messages that mention the signed-in user, and `direct_list` lists direct messages, group
messages, mentions and own replies together. Both are `effect: ask`, so they ask freshly every time with
`metadata.required: true` and no saved answer at every access level:

```js
const page = await tools.slack.mentions_list({ account: "work" })
const direct = await tools.slack.direct_list({ account: "work" })
```

## Search

Use Slack's own search tools: `slack_slack_search_public`, `slack_slack_search_channels` and
`slack_slack_search_users`. For private channels and direct messages, `slack_slack_search_public_and_private` is
`effect: ask` for the same reason as `mentions_list` and `direct_list`. The `slack-search` skill covers the full read workflow.

## Where the account goes

Every read and every preview takes `account` when more than one alias is configured, including `plan_mark_read` and
`plan_channel_invite`. A commit takes only the `planId` its preview answered: `mark_read`, `channel_invite`, `send`,
`reply` and `delete` refuse an `account`, because the grant names it. `status` takes none. The pass-through MCP tools take
none either: the alias is in the server name.

## Next

- [Configuration](../configuration.md) sets every option.
- [Capabilities](../capabilities.md) lists every method, source and event.
- [Troubleshooting](../guides/troubleshooting.md) answers a call that failed.
