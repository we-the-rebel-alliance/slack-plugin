# Automations

A person or an app drives reads on its own schedule. The plugin keeps no cursor (only previews and results are kept in
the local execution file described in [Security](security.md)): the caller keeps the
cursor in its automation's state, passes it back, and re-reads what the bus says changed. This page gives one recipe per
source.

<!-- generated:automations -->
| Source | Method | Provider floor | Suggested | Signals |
|---|---|---|---|---|
| `slack.workspace` | `tools.slack.events_list` | none | 2 min | `bus` |
| `slack.mentions` | `tools.slack.mentions_list` | none | 5 min | none |
| `slack.direct` | `tools.slack.direct_list` | none | 2 min | `bus` |
<!-- /generated:automations -->

## The workspace feed

An OpenCode automation on a timer runs a Code Mode program with no model. It keeps the cursor in its own state, applies
the page, and advances the cursor once the page is accepted:

```js
// input.state is this automation's own: { cursor?: string }
const page = await tools.slack.events_list({
  account: "work",
  source: "workspace",
  scope: { channels: ["C0123ABCD45"] },
  ...(state.cursor === undefined ? {} : { cursor: state.cursor }),
})

// Apply page.events, then page.refused. A refused event is final; the cursor moves past it.
state.cursor = page.cursor

return { state }
```

Without a cursor the read starts 24 hours back. The suggested cadence is every 2 minutes; Slack's history is cheap and
the page lists only what is new after the cursor. `more: false` is not "done": the next run lists what arrived since.

## The mentions feed

The same program with `source: "mentions"` and no scope:

```js
const page = await tools.slack.mentions_list({
  account: "work",
  ...(state.cursor === undefined ? {} : { cursor: state.cursor }),
})
state.cursor = page.cursor
return { state }
```

The suggested cadence is every 5 minutes: the search reads the user's own mentions, and `mentions_list` is `effect: ask`,
so it asks freshly every time with `metadata.required: true` and no saved answer at every level.

## The direct feed

The same program with `tools.slack.direct_list` and no scope:

```js
const page = await tools.slack.direct_list({
  account: "work",
  ...(state.cursor === undefined ? {} : { cursor: state.cursor }),
})
// Deduplicate by event.external_id and event.hash: the cursor looks back 45 seconds for late-indexed messages.
state.cursor = page.cursor
return { state }
```

The suggested cadence is every 2 minutes, with `bus` nudges after local writes. `direct_list` is `effect: ask`, so it
asks freshly every time with `metadata.required: true` and no saved answer at every level.

## After a write

The `mark_read` commit emits `rpc.slack.changed` with `{ capability, account, reason: "write" }` for both
`slack.workspace` and `slack.direct`. The other actions' commits emit the same events: `reply` with reason `"reply"`,
`send` with `"send"`, `delete` with `"delete"`, `react` and `unreact` with `"react"` and `"unreact"`, `edit` with
`"edit"`, and `schedule` with `"schedule"`. `channel_invite`, `channel_create`, `canvas_create`,
`canvas_update`, `list_create`, `list_update`, `list_record_add`, `list_record_update` and `file_upload_url` emit
`changed` for `slack.workspace` with the method's own reason. An app that
receives one re-reads that source for that account through RPC; the event carries no content. A missed nudge costs a
re-read, never data.

## The conversation snapshot

`slack.channels` is a snapshot, not a feed: a consumer reads it on demand with `tools.slack.channels_snapshot` and gets
one table row per conversation the account can see, with no message read. It is the list a dashboard shows beside the
feeds, refreshed on the same `bus` nudge that tells it the workspace changed.

## App-driven reads

An app that binds a source reads it through the contract's `read` module with a grant, one consumer, one account and one
scope. It keeps the cursor in the same transaction as the events it accepts; a refused event is already past it. A page
with nothing new is empty. The plugin never sees the app's cursor store.
