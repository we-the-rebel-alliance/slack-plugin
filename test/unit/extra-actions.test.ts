/**
 * The remaining write actions: `slack.react`, `slack.unreact`, `slack.edit`, `slack.schedule`, and the eight whose write
 * is one of Slack's own MCP tools.
 *
 * Every action here is previewed by a read that writes nothing and answers a planId, then committed by a method that
 * takes only that planId. The tests prove each declaration against its handler's schemas, each preview's confirm
 * fields, each commit's one write, a plan made for another account refused, the contract's act door, the register's
 * idempotent replay, and the access level that refuses every commit at `read-only`.
 */
import assert from "node:assert/strict"
import { test } from "node:test"
import { evaluate, rulesFor } from "@we-the-rebel-alliance/plugin-contract/access"
import { AGENT_LINE } from "../../src/handlers/attribution.ts"
import { EDIT_OUTPUT } from "../../src/handlers/edit.ts"
import { REACT_OUTPUT, REACT_ACTION_INPUT } from "../../src/handlers/reactions.ts"
import { SCHEDULE_OUTPUT } from "../../src/handlers/schedule.ts"
import { manifest } from "../../src/manifest.ts"
import type { SlackProvider } from "../../src/provider/types.ts"
import { actPreview } from "../support/act.ts"
import { callFor, fakeTable, handlersWith, recordingBus } from "../support/context.ts"
import { AS_OF, createFakeProvider } from "../support/fake.ts"
import { registered } from "../support/register.ts"

const WORK_PUBLIC = "C0AAWORK01"
const OWN_MESSAGE = "https://acme.slack.com/archives/C0AAWORK01/p1794996900000100"
const OTHER_MESSAGE = "https://acme.slack.com/archives/C0AAWORK01/p1794997860000200"
const TS = "1794996900.000100"
const POST_AT = 1795525200
const NOW = Math.floor(Date.parse(AS_OF) / 1000)
const DAY = 24 * 60 * 60

/** A preview's answer, as the handlers see it. */
interface Preview {
  readonly method: string
  readonly output: Record<string, unknown>
  readonly reaches?: { readonly id: string; readonly label?: string }[]
  readonly changes: readonly string[]
  readonly trust: string
}

const plan = async (table: ReturnType<typeof handlersWith>, method: string, input: Readonly<Record<string, unknown>>, account = "work"): Promise<Preview> =>
  (await table[method]!.run(input, callFor(account))) as Preview

const commit = (table: ReturnType<typeof handlersWith>, method: string, preview: unknown, account = "work") =>
  table[method]!.run({ planId: "plan_extra_1" }, callFor(account, preview === undefined ? {} : { plan: preview }))

/** The 21 actions the manifest declares, so a new one cannot be added without a test noticing. */
const ACTIONS = [
  "slack.reply",
  "slack.send",
  "slack.delete",
  "slack.mark-read",
  "slack.channel-invite",
  "slack.revoke",
  "slack.react",
  "slack.unreact",
  "slack.edit",
  "slack.schedule",
  "slack.channel-create",
  "slack.canvas-create",
  "slack.canvas-update",
  "slack.list-create",
  "slack.list-update",
  "slack.list-record-add",
  "slack.list-record-update",
  "slack.file-upload-url",
  "slack.schedule-delete",
  "slack.channel-topic",
  "slack.channel-archive",
]

test("the manifest declares 21 actions, each a read-only plan and a commit that takes only the planId", () => {
  assert.deepEqual(manifest.actions.map((action) => action.id).sort(), [...ACTIONS].sort())
  for (const action of manifest.actions) {
    const preview = manifest.methods[action.preview]
    const commit = manifest.methods[action.commit]
    assert.equal(preview?.class, "read", `${action.id}'s preview writes nothing`)
    assert.equal(preview?.plans, true, `${action.id}'s preview plans`)
    assert.equal(commit?.commits, action.preview, `${action.id}'s commit names its plan`)
    assert.equal(commit?.effect, undefined, `${action.id}'s commit follows the access setting and rules`)
    assert.ok(action.effects.length > 0, `${action.id} declares at least one effect`)
    for (const effect of action.effects) assert.ok(["local", "notify", "spend", "irreversible"].includes(effect), `${action.id}'s effect is one the contract defines`)
    if (action.effects.includes("local")) assert.deepEqual(action.effects, ["local"], `${action.id}: local is exclusive`)
    assert.equal(typeof action.title, "string")
    assert.equal(typeof action.description, "string")
    assert.equal(typeof action.reversible, "boolean")
    if (action.reversible) assert.ok(action.undo !== undefined, `${action.id} names its undo action`)
    else assert.equal(action.undo, undefined, `${action.id} only names undo when reversible`)
    assert.equal(action.effects.includes("irreversible") && action.reversible, false, `${action.id} cannot be reversible and irreversible`)
    assert.notEqual(action.preview, action.commit)
  }
})

/** The 12 actions this file adds: each one's action input is its plan's own input, plus the account. */
const ADDED = ["slack.react", "slack.unreact", "slack.edit", "slack.schedule", "slack.channel-create", "slack.canvas-create", "slack.canvas-update", "slack.list-create", "slack.list-update", "slack.list-record-add", "slack.list-record-update", "slack.file-upload-url", "slack.schedule-delete", "slack.channel-topic", "slack.channel-archive"]

test("each added action's declared input and output match its handler, with a title on every property", async () => {
  const table = fakeTable()
  for (const id of ADDED) {
    const action = manifest.actions.find((entry) => entry.id === id)!
    const handler = table[action.preview]!
    const declared = action.input["properties"] as Record<string, unknown>
    const { account: _account, ...properties } = declared
    assert.deepEqual(properties, handler.input["properties"], `${action.id}'s action input is its plan's input`)
    assert.deepEqual(action.output, table[action.commit]!.output, `${action.id}'s action output is its commit's output`)
    for (const [key, value] of Object.entries(declared)) {
      const property = value as Record<string, unknown>
      assert.equal(typeof property["title"], "string", `${action.id}'s ${key} has a title`)
    }
  }
  assert.deepEqual(Object.keys(REACT_ACTION_INPUT.properties as object), ["account", "channel_id", "ts", "emoji"], "the reaction action names the account beside its plan's input")
})

test("the reaction actions answer their own output schema", () => {
  assert.deepEqual(manifest.actions.find((a) => a.id === "slack.react")?.output, REACT_OUTPUT)
  assert.deepEqual(manifest.actions.find((a) => a.id === "slack.unreact")?.output, REACT_OUTPUT)
  assert.deepEqual(manifest.actions.find((a) => a.id === "slack.edit")?.output, EDIT_OUTPUT)
  assert.deepEqual(manifest.actions.find((a) => a.id === "slack.schedule")?.output, SCHEDULE_OUTPUT)
})

test("plan_react previews the reaction, writes nothing, and react adds it once", async () => {
  const fake = createFakeProvider()
  const table = handlersWith(fake)
  const preview = await plan(table, "plan_react", { channel_id: WORK_PUBLIC, ts: TS, emoji: "thumbsup" })
  assert.equal(preview.method, "react")
  assert.equal(preview.trust, "untrusted")
  assert.deepEqual(fake.reactions, [], "the preview adds no reaction")
  const receipt = await commit(table, "react", preview)
  assert.deepEqual(receipt, { account: "work", channel_id: WORK_PUBLIC, ts: TS, emoji: "thumbsup", reacted: true, trust: "untrusted" })
  assert.deepEqual(fake.reactions, [{ alias: "work", channel: WORK_PUBLIC, ts: TS, name: "thumbsup" }], "the commit adds one reaction")
})

test("plan_unreact previews the removal, and unreact removes it once", async () => {
  const fake = createFakeProvider()
  const table = handlersWith(fake)
  const preview = await plan(table, "plan_unreact", { channel_id: WORK_PUBLIC, ts: TS, emoji: "thumbsup" })
  assert.equal(preview.method, "unreact")
  assert.deepEqual(await commit(table, "unreact", preview), { account: "work", channel_id: WORK_PUBLIC, ts: TS, emoji: "thumbsup", reacted: false, trust: "untrusted" })
  assert.deepEqual(fake.reactions, [{ alias: "work", channel: WORK_PUBLIC, ts: TS, name: "thumbsup" }])
})

test("the reaction previews refuse an input Slack would not accept, and write nothing", async () => {
  const fake = createFakeProvider()
  const table = handlersWith(fake)
  await assert.rejects(() => plan(table, "plan_react", { channel_id: "nope", ts: TS, emoji: "thumbsup" }), /INPUT_INVALID: the reaction's channel_id/)
  await assert.rejects(() => plan(table, "plan_react", { channel_id: WORK_PUBLIC, ts: "soon", emoji: "thumbsup" }), /INPUT_INVALID: the reaction's ts/)
  await assert.rejects(() => plan(table, "plan_react", { channel_id: WORK_PUBLIC, ts: TS, emoji: ":thumbsup:" }), /INPUT_INVALID: the reaction's emoji/)
  await assert.rejects(() => plan(table, "plan_unreact", { channel_id: WORK_PUBLIC, ts: TS, emoji: "no such emoji" }), /INPUT_INVALID: the reaction's emoji/)
  assert.deepEqual(fake.reactions, [])
})

test("the reaction commits refuse another method's plan and another account's plan", async () => {
  const fake = createFakeProvider()
  const table = handlersWith(fake)
  const preview = await plan(table, "plan_react", { channel_id: WORK_PUBLIC, ts: TS, emoji: "thumbsup" })
  await assert.rejects(() => commit(table, "unreact", preview), /PLAN_INVALID:/)
  await assert.rejects(() => commit(table, "react", preview, "personal"), /ACCOUNT_MISMATCH:/)
  assert.deepEqual(fake.reactions, [], "a refused plan adds no reaction")
})

test("plan_edit reads the account's own message and shows the new text, and edit replaces it once", async () => {
  const fake = createFakeProvider()
  const table = handlersWith(fake)
  const preview = await plan(table, "plan_edit", { permalink: OWN_MESSAGE, text: "A shorter note." })
  assert.equal(preview.method, "edit")
  assert.equal(preview.output["ts"], TS)
  assert.deepEqual(fake.edits, [], "the preview edits nothing")
  const receipt = (await commit(table, "edit", preview)) as Record<string, unknown>
  assert.equal(receipt["text"], "A shorter note.")
  assert.equal(receipt["edited"], true)
  assert.deepEqual(fake.edits, [{ alias: "work", channel: WORK_PUBLIC, ts: TS, text: "A shorter note." }])
})

test("plan_edit refuses another person's message, and the edit changes nothing", async () => {
  const fake = createFakeProvider()
  const table = handlersWith(fake)
  await assert.rejects(() => plan(table, "plan_edit", { permalink: OTHER_MESSAGE, text: "Rewritten." }), /PERMISSION_DENIED:/)
  assert.deepEqual(fake.edits, [])
})

test("plan_edit preserves an existing agent line, and the commit uses the exact planned text", async () => {
  const base = createFakeProvider()
  const previous = `The queue migration is on for Thursday. The runbook is in the shared space.\n\n${AGENT_LINE}`
  const provider: SlackProvider = {
    ...base,
    message: async (alias, input, signal, sessionID) => {
      const found = await base.message(alias, input, signal, sessionID)
      return found !== undefined && alias === "work" && input.ts === TS ? { ...found, text: previous } : found
    },
  }
  const table = handlersWith(provider)
  const preview = await plan(table, "plan_edit", { permalink: OWN_MESSAGE, text: "The queue migration is on for Friday." })
  assert.equal(preview.output["previous"], previous)
  assert.equal(preview.output["text"], `The queue migration is on for Friday.\n\n${AGENT_LINE}`)
  const receipt = (await commit(table, "edit", preview)) as Record<string, unknown>
  assert.equal(receipt["previous"], previous)
  assert.equal(receipt["text"], `The queue migration is on for Friday.\n\n${AGENT_LINE}`)
  assert.deepEqual(base.edits, [{ alias: "work", channel: WORK_PUBLIC, ts: TS, text: `The queue migration is on for Friday.\n\n${AGENT_LINE}` }])
  // A tampered or stale plan cannot drop the agent line on the way to chat.update.
  await assert.rejects(
    () => commit(table, "edit", { ...preview, output: { ...preview.output, text: "The queue migration is on for Friday." } }),
    /PLAN_INVALID:/,
  )
  assert.deepEqual(base.edits.length, 1)
})

test("edit refuses a commit in another workspace with the same team and user, and fails closed for old plans without a workspace", async () => {
  const base = createFakeProvider()
  let host = "acme.slack.com"
  const table = handlersWith({
    ...base,
    identity: async (alias, signal, sessionID) => ({ ...(await base.identity(alias, signal, sessionID)), host }),
  })
  const preview = (await plan(table, "plan_edit", { permalink: OWN_MESSAGE, text: "A shorter note." })) as Preview & { readonly workspace?: string }
  assert.equal(preview.workspace, "acme.slack.com")
  host = "acme-home.slack.com"
  await assert.rejects(
    () => commit(table, "edit", preview),
    /ACCOUNT_MISMATCH: the permalink is from the Slack workspace acme\.slack\.com, and the account "work" is signed in to acme-home\.slack\.com/,
  )
  assert.deepEqual(base.edits, [], "a same-team, same-user commit on another workspace edits nothing")
  host = "acme.slack.com"
  const { workspace: _workspace, ...oldPlan } = preview
  await assert.rejects(
    () => commit(table, "edit", oldPlan),
    /PLAN_INVALID: the stored plan is not the preview plan_edit answered/,
    "a plan made before the workspace field existed fails closed",
  )
  assert.deepEqual(base.edits, [])
})

test("edit refuses a message whose text or author changed after plan_edit previewed it", async () => {
  const base = createFakeProvider()
  let text = "The queue migration is on for Thursday. The runbook is in the shared space."
  let author = "U0AAANA001"
  const provider: SlackProvider = {
    ...base,
    message: async (alias, input, signal, sessionID) => {
      const found = await base.message(alias, input, signal, sessionID)
      return found !== undefined && alias === "work" && input.ts === TS ? { ...found, user: author, text } : found
    },
  }
  const table = handlersWith(provider)
  const first = await plan(table, "plan_edit", { permalink: OWN_MESSAGE, text: "A shorter note." })
  text = "Someone else changed the message after the preview."
  await assert.rejects(
    () => commit(table, "edit", first),
    (error: unknown) => /PLAN_INVALID: the message .* changed since plan_edit previewed it/.test(String(error)),
  )
  assert.deepEqual(base.edits, [], "a changed message is refused before chat.update")
  const second = await plan(table, "plan_edit", { permalink: OWN_MESSAGE, text: "A shorter note." })
  author = "U0AAKAI001"
  await assert.rejects(() => commit(table, "edit", second), /PERMISSION_DENIED:/)
  assert.deepEqual(base.edits, [], "a changed author is refused before chat.update")
})

test("plan_schedule resolves the conversation, keeps the agent line, and schedule schedules once", async () => {
  const fake = createFakeProvider()
  const table = handlersWith(fake)
  const preview = await plan(table, "plan_schedule", { to: "U0AAKAI001", text: "The queue switch is complete.", post_at: POST_AT })
  assert.equal(preview.method, "schedule")
  assert.match(String(preview.output["text"]), /_Sent by an agent on your behalf\._$/)
  assert.equal(preview.reaches?.[0]?.label?.includes("Kai Mensah"), true)
  assert.equal(fake.scheduled.length, 0, "the preview schedules nothing")
  assert.equal(fake.opened.length, 0, "the preview opens nothing")
  assert.ok(preview.changes.some((line) => line.includes("The queue switch is complete.")), "the preview shows the text")
  assert.doesNotMatch(preview.changes.join("\n"), /It can be deleted later/, "does not promise an absent delete method")
  const receipt = (await commit(table, "schedule", preview)) as Record<string, unknown>
  assert.equal(receipt["post_at"], POST_AT)
  assert.equal(receipt["scheduled_id"], "Q0AASCHED01")
  assert.equal(fake.opened.length, 1, "the commit opens the direct message")
  assert.equal(fake.scheduled.length, 1, "the commit schedules one message")
  assert.equal(fake.scheduled.at(0)?.postAt, String(POST_AT))
})

test("plan_schedule warns on broadcast mentions before the schedule line", async () => {
  const table = handlersWith(createFakeProvider())
  const preview = await plan(table, "plan_schedule", { to: WORK_PUBLIC, text: "<!here> Maintenance starts soon.", post_at: POST_AT })
  assert.equal(preview.changes[0], "Calls everyone active in #research, 3 members (@here).")
})

test("plan_schedule refuses a past time, a direct message's own id, and schedules nothing", async () => {
  const fake = createFakeProvider()
  const table = handlersWith(fake)
  await assert.rejects(() => plan(table, "plan_schedule", { to: "U0AAKAI001", text: "Hello.", post_at: 1 }), /INPUT_INVALID: post_at is not in the future/)
  await assert.rejects(() => plan(table, "plan_schedule", { to: "D0AAKAI001", text: "Hello.", post_at: POST_AT }), /INPUT_INVALID: to names a direct message/)
  assert.deepEqual(fake.scheduled, [])
})

test("plan_schedule enforces Slack's 120-day limit at frozen boundaries without calling Slack", async () => {
  const fake = createFakeProvider({ asOf: AS_OF })
  const table = handlersWith(fake)
  const input = (post_at: number) => ({ to: WORK_PUBLIC, text: "Hello.", post_at })

  await assert.rejects(() => plan(table, "plan_schedule", input(NOW)), /INPUT_INVALID: post_at is not in the future/)
  const near = await plan(table, "plan_schedule", input(NOW + 60))
  assert.equal(near.output["post_at"], NOW + 60)
  const exact = await plan(table, "plan_schedule", input(NOW + 120 * DAY))
  assert.equal(exact.output["post_at"], NOW + 120 * DAY)

  for (const postAt of [NOW + 120 * DAY + 1, NOW + 180 * DAY, NOW + 366 * DAY]) {
    await assert.rejects(
      () => plan(table, "plan_schedule", input(postAt)),
      /INPUT_INVALID: post_at is more than 120 days ahead.*Next step: Pass a time within the next 120 days/,
    )
  }
  assert.deepEqual(fake.scheduled, [], "no rejected boundary schedules a message")
  assert.deepEqual(fake.opened, [], "no rejected boundary opens a conversation")
})

test("a schedule 180 days ahead fails planning through RPC with no pending approval and no write", async () => {
  const fake = createFakeProvider({ asOf: AS_OF })
  const plugin = await registered(fake)
  try {
    await assert.rejects(
      () => plugin.callRpc("plan_schedule", { account: "work", to: WORK_PUBLIC, text: "Hello.", post_at: NOW + 180 * DAY }),
      (error: unknown) => (error as { readonly data?: { readonly code?: string } }).data?.code === "INPUT_INVALID",
    )
    assert.equal(plugin.asked.some((ask) => ask.action === "slack.schedule"), false, "planning never asks for approval")
    assert.deepEqual(fake.scheduled, [], "planning schedules nothing")
    assert.deepEqual(fake.opened, [], "planning opens nothing")
  } finally {
    await plugin.dispose()
  }
})

test("schedule rechecks the planned time before commit and writes nothing when it has expired", async () => {
  const fake = createFakeProvider({ asOf: AS_OF })
  let now = NOW
  const table = handlersWith({ ...fake, asOf: () => new Date(now * 1000).toISOString() })
  const input = (post_at: number) => ({ to: WORK_PUBLIC, text: "Hello.", post_at })

  const expired = await plan(table, "plan_schedule", input(NOW + 60))
  now = NOW + 61
  await assert.rejects(() => commit(table, "schedule", expired), /INPUT_INVALID: the planned post_at is no longer in the future/)

  const tooFar = await plan(table, "plan_schedule", input(now + 120 * DAY))
  now -= 1
  await assert.rejects(() => commit(table, "schedule", tooFar), /INPUT_INVALID: the planned post_at is more than 120 days ahead/)

  assert.deepEqual(fake.scheduled, [], "an expired plan schedules nothing")
  assert.deepEqual(fake.opened, [], "an expired plan opens nothing")
})

test("schedule rechecks the plan time after the identity await before opening a direct message", async () => {
  const fake = createFakeProvider({ asOf: AS_OF })
  let now = NOW
  let advance = false
  const provider: SlackProvider = {
    ...fake,
    asOf: () => new Date(now * 1000).toISOString(),
    identity: async (alias, signal, sessionID) => {
      const result = await fake.identity(alias, signal, sessionID)
      if (advance) now = NOW + 2
      return result
    },
  }
  const table = handlersWith(provider)
  const preview = await plan(table, "plan_schedule", { to: "U0AAKAI001", text: "Hello.", post_at: NOW + 1 })
  assert.equal(preview.output["post_at"], NOW + 1)
  advance = true
  await assert.rejects(() => commit(table, "schedule", preview), /INPUT_INVALID: the planned post_at is no longer in the future/)
  assert.deepEqual(fake.scheduled, [], "a plan expired during identity is not dispatched")
  assert.deepEqual(fake.opened, [], "a direct-message plan expired during identity opens no conversation")
})

test("an already expired direct-message schedule opens no conversation before refusal", async () => {
  const fake = createFakeProvider({ asOf: AS_OF })
  let now = NOW
  const table = handlersWith({ ...fake, asOf: () => new Date(now * 1000).toISOString() })
  const preview = await plan(table, "plan_schedule", { to: "U0AAKAI001", text: "Hello.", post_at: NOW + 1 })
  now = NOW + 2
  await assert.rejects(() => commit(table, "schedule", preview), /INPUT_INVALID: the planned post_at is no longer in the future/)
  assert.deepEqual(fake.opened, [], "an already expired direct-message plan opens no conversation")
  assert.deepEqual(fake.scheduled, [], "an already expired direct-message plan schedules nothing")
})

test("schedule rechecks the plan time after a direct-message conversation await before dispatch", async () => {
  const fake = createFakeProvider({ asOf: AS_OF })
  let now = NOW
  const provider: SlackProvider = {
    ...fake,
    asOf: () => new Date(now * 1000).toISOString(),
    openDirect: async (alias, user, signal, sessionID) => {
      const result = await fake.openDirect(alias, user, signal, sessionID)
      now = NOW + 2
      return result
    },
  }
  const table = handlersWith(provider)
  const preview = await plan(table, "plan_schedule", { to: "U0AAKAI001", text: "Hello.", post_at: NOW + 1 })
  await assert.rejects(() => commit(table, "schedule", preview), /INPUT_INVALID: the planned post_at is no longer in the future/)
  assert.deepEqual(fake.scheduled, [], "a plan expired during the conversation await is not dispatched")
})

test("an alias that turns the agent line off schedules only its words", async () => {
  const fake = createFakeProvider()
  const table = handlersWith(fake, [], undefined, [{ alias: "work", profile: { attribution: false } }, { alias: "personal", profile: {} }])
  const preview = await plan(table, "plan_schedule", { to: "U0AAKAI001", text: "Only my words.", post_at: POST_AT })
  assert.equal(preview.output["text"], "Only my words.")
})

test("the eight MCP-backed previews write nothing, and each commit runs Slack's own tool once", async () => {
  const cases = [
    { plan: "plan_channel_create", commit: "channel_create", input: { name: "project-updates", users: ["U0AAKAI001"] }, tool: "slack_create_conversation" },
    { plan: "plan_canvas_create", commit: "canvas_create", input: { title: "Migration notes", content: "# Notes" }, tool: "slack_create_canvas" },
    { plan: "plan_canvas_update", commit: "canvas_update", input: { canvas_id: "F0AACANVAS1", content: "## More" }, tool: "slack_update_canvas" },
    { plan: "plan_list_create", commit: "list_create", input: { name: "Tasks", description: "The tasks." }, tool: "slack_create_list" },
    { plan: "plan_list_update", commit: "list_update", input: { list_id: "F0AALIST001", name: "Tasks and owners" }, tool: "slack_update_list" },
    { plan: "plan_list_record_add", commit: "list_record_add", input: { list_id: "F0AALIST001", fields: { task: "Watch the lag" } }, tool: "slack_add_list_record" },
    { plan: "plan_list_record_update", commit: "list_record_update", input: { list_id: "F0AALIST001", record_id: "Rec0AARECORD1", fields: { task: "Done" } }, tool: "slack_update_list_record" },
    { plan: "plan_file_upload_url", commit: "file_upload_url", input: { filename: "runbook.md", length: 2048 }, tool: "slack_get_file_upload_url" },
  ]
  for (const entry of cases) {
    const fake = createFakeProvider()
    const table = handlersWith(fake)
    const preview = await plan(table, entry.plan, entry.input)
    assert.equal(preview.method, entry.commit, `${entry.plan} names its commit`)
    assert.equal(preview.trust, "untrusted", `${entry.plan} marks its answer untrusted`)
    assert.equal(fake.invoked.length, 0, `${entry.plan} writes nothing`)
    const receipt = (await commit(table, entry.commit, preview)) as Record<string, unknown>
    assert.equal(receipt["done"], true, `${entry.commit} answers done`)
    assert.deepEqual(fake.invoked.map((call) => call.tool), [entry.tool], `${entry.commit} runs ${entry.tool} once`)
  }
})

test("the MCP-backed previews refuse an empty input, and write nothing", async () => {
  const fake = createFakeProvider()
  const table = handlersWith(fake)
  await assert.rejects(() => plan(table, "plan_canvas_update", { canvas_id: "nope", content: "# Notes" }), /INPUT_INVALID: the canvas_id is not a canvas id/)
  await assert.rejects(() => plan(table, "plan_canvas_update", { canvas_id: "F0AACANVAS1", action: "reverse", content: "# Notes" }), /INPUT_INVALID: the canvas update's action/)
  await assert.rejects(() => plan(table, "plan_canvas_create", { title: "Migration notes", content: "  " }), /INPUT_INVALID:/)
  await assert.rejects(() => plan(table, "plan_list_create", { name: "  " }), /INPUT_INVALID:/)
  await assert.rejects(() => plan(table, "plan_list_create", { name: "Tasks", columns: [] }), /INPUT_INVALID: the columns/)
  await assert.rejects(() => plan(table, "plan_list_update", { list_id: "F0AALIST001" }), /INPUT_INVALID: the update names no change/)
  await assert.rejects(() => plan(table, "plan_list_record_add", { list_id: "F0AALIST001", fields: {} }), /INPUT_INVALID: the record names no fields/)
  await assert.rejects(() => plan(table, "plan_file_upload_url", { filename: "runbook.md", length: 0 }), /INPUT_INVALID:/)
  assert.deepEqual(fake.invoked, [])
})

test("each MCP-backed commit emits changed for the workspace, after its one write", async () => {
  const fake = createFakeProvider()
  const { bus, emitted } = recordingBus()
  const table = handlersWith(fake)
  const preview = await plan(table, "plan_canvas_create", { title: "Migration notes", content: "# Notes" })
  await table["canvas_create"]!.run({ planId: "plan_extra_1" }, callFor("work", { plan: preview, bus }))
  assert.deepEqual(emitted.map((event) => event.event), ["changed"])
  assert.deepEqual(emitted[0]!.data, { capability: "slack.workspace", account: "work", reason: "canvas_create" })
})

test("through the contract's act door, slack.react previews its output and names the reaction", async () => {
  const outcome = await actPreview(createFakeProvider(), "slack.react", { account: "work", channel_id: WORK_PUBLIC, ts: TS, emoji: "thumbsup" })
  assert.ok(outcome.ok && outcome.phase === "preview", outcome.ok ? "" : outcome.failure.message)
  assert.equal(outcome.preview.method, "react")
  assert.deepEqual(outcome.called, ["plan_react"], "the preview never calls the commit")
})

test("through the register, canvas_create takes only the planId, runs once, and replays the first result", async () => {
  const fake = createFakeProvider()
  const plugin = await registered(fake)
  try {
    const preview = (await plugin.call("plan_canvas_create", { account: "work", title: "Migration notes", content: "# Notes" })) as { readonly planId: string }
    const receipt = await plugin.call("canvas_create", { planId: preview.planId })
    assert.deepEqual(await plugin.call("canvas_create", { planId: preview.planId }), receipt, "a plan that already completed answers its first result")
    assert.deepEqual(fake.invoked.map((call) => call.tool), ["slack_create_canvas"], "the commit runs the tool once")
  } finally {
    await plugin.dispose()
  }
})

test("every new commit asks at every access level but read-only, where it is off", () => {
  const commits = ["react", "unreact", "edit", "schedule", "channel_create", "canvas_create", "canvas_update", "list_create", "list_update", "list_record_add", "list_record_update", "file_upload_url", "schedule_delete", "channel_topic", "channel_archive"]
  for (const level of ["all", "ask-changes", "read-only"] as const) {
    const rules = rulesFor(manifest, level, ["work", "personal"])
    for (const method of commits) {
      assert.equal(evaluate(rules, `slack.${method}`), level === "all" ? "allow" : level === "ask-changes" ? "ask" : "deny", `${method} at ${level}`)
    }
  }
})

test("a channel creation names at most 20 people in reaches, and keeps every one in the plan", async () => {
  // Slack takes up to 1000 invitees, and the action takes up to 100: the confirm screen names 20 of them, and the
  // contract's plan store caps `reaches` there, so 21..100 must plan rather than answer PLAN_INVALID.
  const many = Array.from({ length: 30 }, (_, index) => `U0AAKAI${String(index).padStart(3, "0")}`)
  const fake = createFakeProvider()
  const table = handlersWith(fake)
  const preview = await plan(table, "plan_channel_create", { name: "project-updates", users: many })
  assert.equal(preview.reaches?.length, 20, "the confirm screen names at most 20 parties")
  assert.equal(preview.changes.length, 3, "the changes still say what the whole invite does")
  assert.ok(preview.changes.every((line) => line.length <= 500), "no changes line passes the contract's 500-character limit")
  assert.deepEqual(await commit(table, "channel_create", preview), {
    account: "work",
    output: "slack_create_conversation answered for work",
    done: true,
    trust: "untrusted",
  })
  const invited = fake.invoked[0]?.input["user_ids"] as readonly string[]
  assert.equal(invited.length, 30, "the commit invites every person the plan kept")
})

test("an invite that names the whole workspace plans, and its changes line is cut cleanly", async () => {
  const many = Array.from({ length: 100 }, (_, index) => `U0AAKAI${String(index).padStart(3, "0")}`)
  const table = handlersWith(createFakeProvider())
  const preview = await plan(table, "plan_channel_create", { name: "everyone", users: many })
  assert.equal(preview.reaches?.length, 20)
  for (const line of preview.changes) assert.ok(line.length <= 500, `${line.length} characters`)
  assert.match(String(preview.changes[1]), /^Invite 100 people to it: U0AAKAI000, /)
  assert.match(String(preview.changes[1]), /, and \d+ more\.$/)
})

test("canvas and list previews expose written content, field values, losses and extra vendor fields", async () => {
  const fake = createFakeProvider()
  const table = handlersWith(fake)

  const replace = await plan(table, "plan_canvas_update", { canvas_id: "F0AACANVAS1", action: "replace", content: "ALL OLD TEXT IS GONE" })
  assert.equal(replace.output["content"], "ALL OLD TEXT IS GONE")
  assert.match(replace.changes[0]!, /Migration notes.*F0AACANVAS1.*LOST/)
  assert.ok(replace.changes.some((line) => line.includes("ALL OLD TEXT IS GONE")))

  const sections = [{ operation: "replace", section_id: "temp:C:123", document_content: { type: "markdown", markdown: "Updated section." } }]
  const sectionPreview = await plan(table, "plan_canvas_update", { canvas_id: "F0AACANVAS1", sections, extra: { document_type: "canvas" } })
  assert.deepEqual(sectionPreview.output["sections"], sections)
  assert.deepEqual(sectionPreview.output["extra"], { document_type: "canvas" })
  assert.ok(sectionPreview.changes.some((line) => line.includes("Updated section.")))
  assert.ok(sectionPreview.changes.some((line) => line.includes('{"document_type":"canvas"}')))
  await commit(table, "canvas_update", sectionPreview)
  assert.deepEqual(fake.invoked.at(-1)?.input, { document_type: "canvas", canvas_id: "F0AACANVAS1", sections })

  const listUpdate = await plan(table, "plan_list_update", {
    list_id: "F0AALIST001",
    description: "New markdown description.",
    columns: [{ key: "status", name: "State", type: "select" }],
    extra: { mode: "merge" },
  })
  assert.equal(listUpdate.output["description"], "New markdown description.")
  assert.deepEqual(listUpdate.output["columns"], [{ key: "status", name: "State", type: "select" }])
  assert.ok(listUpdate.changes.some((line) => line.includes("LOST")))
  assert.ok(listUpdate.changes.some((line) => line.includes("New markdown description.")))
  assert.ok(listUpdate.changes.some((line) => line.includes("State")))
  assert.ok(listUpdate.changes.some((line) => line.includes('{"mode":"merge"}')))
  await commit(table, "list_update", listUpdate)
  assert.deepEqual(fake.invoked.at(-1)?.input, {
    mode: "merge",
    list_id: "F0AALIST001",
    description: "New markdown description.",
    columns_to_add: [{ key: "status", name: "State", type: "select" }],
  })

  const recordAdd = await plan(table, "plan_list_record_add", { list_id: "F0AALIST001", fields: { salary: 120000 } })
  assert.deepEqual(recordAdd.output["fields"], { salary: 120000 })
  assert.ok(recordAdd.changes.some((line) => line.includes("120000")))

  const recordUpdate = await plan(table, "plan_list_record_update", { list_id: "F0AALIST001", record_id: "Rec0AARECORD1", fields: { salary: 130000 } })
  assert.deepEqual(recordUpdate.output["fields"], { salary: 130000 })
  assert.ok(recordUpdate.changes.some((line) => line.includes("130000")))

  // Group direct message via optional name + extra vendor fields.
  const groupDm = await plan(table, "plan_channel_create", { users: ["U0AAKAI001", "U0AALEE001"], extra: { is_mpim: true } })
  assert.match(groupDm.changes[0]!, /group direct message/)
  assert.match(groupDm.changes[1]!, /Kai Mensah \(U0AAKAI001\), Lee Park \(U0AALEE001\)/)
  assert.ok(groupDm.changes.some((line) => line.includes('{"is_mpim":true}')))
  await commit(table, "channel_create", groupDm)
  assert.deepEqual(fake.invoked.at(-1)?.input, { is_mpim: true, user_ids: ["U0AAKAI001", "U0AALEE001"] })

  // Extra cannot override fields managed by the action itself.
  await assert.rejects(() => plan(table, "plan_canvas_update", { canvas_id: "F0AACANVAS1", extra: { canvas_id: "F0OTHER" } }), /INPUT_INVALID: extra must not set canvas_id/)
  await assert.rejects(() => plan(table, "plan_list_update", { list_id: "F0AALIST001", extra: { list_id: "F0OTHER" } }), /INPUT_INVALID: extra must not set list_id/)
  await assert.rejects(() => plan(table, "plan_channel_create", { name: "ok", extra: { channel_name: "other" } }), /INPUT_INVALID: extra must not set channel_name/)
})

test("through the register, a channel creation with more than 20 people plans and commits", async () => {
  const fake = createFakeProvider()
  const plugin = await registered(fake)
  try {
    // The plan keeps every person; only the confirm screen's reaches is cut, so no id needs to be known to the fake.
    const users = Array.from({ length: 25 }, (_, index) => `U0AAKAI${String(index).padStart(3, "0")}`)
    const preview = (await plugin.call("plan_channel_create", { account: "work", name: "project-updates", users })) as {
      readonly planId: string
      readonly reaches: readonly { readonly id: string }[]
    }
    assert.equal(preview.reaches.length, 20, "register's validatePlanAnswer accepts the cut reaches")
    const receipt = (await plugin.call("channel_create", { planId: preview.planId })) as { readonly done: boolean }
    assert.equal(receipt.done, true)
    assert.deepEqual(fake.invoked.map((call) => call.tool), ["slack_create_conversation"])
  } finally {
    await plugin.dispose()
  }
})

test("a commit re-validates the plan's ids, fields and size before it runs Slack's tool", async () => {
  // A stored plan is re-checked at the commit, so a tampered or stale plan cannot smuggle an id Slack would not take.
  const fake = createFakeProvider()
  const table = handlersWith(fake)
  const tampered = (preview: Preview, change: Readonly<Record<string, unknown>>) => ({ ...preview, output: preview.output, ...change })
  const canvas = await plan(table, "plan_canvas_update", { canvas_id: "F0AACANVAS1", content: "## More" })
  await assert.rejects(() => commit(table, "canvas_update", tampered(canvas, { canvas_id: "not an id" })), /PLAN_INVALID: .*canvas_id/)
  const listRecord = await plan(table, "plan_list_record_add", { list_id: "F0AALIST001", fields: { task: "Watch the lag" } })
  await assert.rejects(() => commit(table, "list_record_add", tampered(listRecord, { list_id: "x" })), /PLAN_INVALID: .*list_id/)
  await assert.rejects(() => commit(table, "list_record_add", tampered(listRecord, { fields: {} })), /PLAN_INVALID:/)
  const recordUpdate = await plan(table, "plan_list_record_update", { list_id: "F0AALIST001", record_id: "Rec0AARECORD1", fields: { task: "Done" } })
  await assert.rejects(() => commit(table, "list_record_update", tampered(recordUpdate, { record_id: "../../etc" })), /PLAN_INVALID: .*record_id/)
  const upload = await plan(table, "plan_file_upload_url", { filename: "runbook.md", length: 2048 })
  await assert.rejects(() => commit(table, "file_upload_url", tampered(upload, { length: 0 })), /PLAN_INVALID: .*length/)
  await assert.rejects(() => commit(table, "file_upload_url", tampered(upload, { length: 1.5 })), /PLAN_INVALID: .*length/)
  const channel = await plan(table, "plan_channel_create", { name: "project-updates", users: ["U0AAKAI001"] })
  await assert.rejects(() => commit(table, "channel_create", tampered(channel, { users: ["not a user"] })), /PLAN_INVALID: .*users/)
  assert.deepEqual(fake.invoked, [], "a refused plan runs no Slack tool")
})

test("an upload-address plan passes the size to Slack as content_length", async () => {
  const fake = createFakeProvider()
  const table = handlersWith(fake)
  const preview = await plan(table, "plan_file_upload_url", { filename: "runbook.md", length: 2048 })
  await commit(table, "file_upload_url", preview)
  assert.deepEqual(fake.invoked[0]?.input, { filename: "runbook.md", content_length: 2048 })
})

test("the list records and canvas updates pass Slack's own parameter names", async () => {
  const fake = createFakeProvider()
  const table = handlersWith(fake)
  await commit(table, "list_record_add", await plan(table, "plan_list_record_add", { list_id: "F0AALIST001", fields: { task: "Watch the lag" } }))
  await commit(table, "list_record_update", await plan(table, "plan_list_record_update", { list_id: "F0AALIST001", record_id: "Rec0AARECORD1", fields: { task: "Done" } }))
  await commit(table, "canvas_update", await plan(table, "plan_canvas_update", { canvas_id: "F0AACANVAS1", action: "prepend", content: "## More" }))
  await commit(table, "canvas_create", await plan(table, "plan_canvas_create", { title: "Migration notes", content: "# Notes" }))
  await commit(table, "list_create", await plan(table, "plan_list_create", { name: "Tasks", description: "The tasks." }))
  await commit(table, "list_update", await plan(table, "plan_list_update", { list_id: "F0AALIST001", name: "Tasks and owners" }))
  assert.deepEqual(fake.invoked.map((call) => call.input), [
    { list_id: "F0AALIST001", columns: { task: "Watch the lag" } },
    { list_id: "F0AALIST001", record_id: "Rec0AARECORD1", updated_columns: { task: "Done" } },
    { canvas_id: "F0AACANVAS1", action: "prepend", content: "## More" },
    { title: "Migration notes", content: "# Notes" },
    { name: "Tasks", description: "The tasks." },
    { list_id: "F0AALIST001", name: "Tasks and owners" },
  ])
})

test("plan_schedule_delete and schedule_delete delete a scheduled message once", async () => {
  const fake = createFakeProvider()
  const table = handlersWith(fake)
  const preview = await plan(table, "plan_schedule_delete", { channel_id: WORK_PUBLIC, scheduled_id: "Q0AASCHED01" })
  assert.equal(preview.method, "schedule_delete")
  assert.equal(preview.trust, "untrusted")
  assert.deepEqual(fake.deletedScheduled, [], "the preview deletes nothing")
  const receipt = await commit(table, "schedule_delete", preview)
  assert.deepEqual(receipt, { account: "work", channel_id: WORK_PUBLIC, scheduled_id: "Q0AASCHED01", deleted: true, trust: "untrusted" })
  assert.deepEqual(fake.deletedScheduled, [{ alias: "work", channel: WORK_PUBLIC, scheduledId: "Q0AASCHED01" }])
  await assert.rejects(() => plan(table, "plan_schedule_delete", { channel_id: "nope", scheduled_id: "Q0AASCHED01" }), /INPUT_INVALID:/)
  await assert.rejects(() => plan(table, "plan_schedule_delete", { channel_id: WORK_PUBLIC, scheduled_id: "" }), /INPUT_INVALID:/)
})

test("plan_channel_topic and channel_topic set a channel's topic once", async () => {
  const fake = createFakeProvider()
  const table = handlersWith(fake)
  const preview = await plan(table, "plan_channel_topic", { channel: WORK_PUBLIC, topic: "Queue migration in progress" })
  assert.equal(preview.method, "channel_topic")
  assert.equal(preview.trust, "untrusted")
  assert.deepEqual(fake.topics, [], "the preview sets no topic")
  const receipt = await commit(table, "channel_topic", preview)
  assert.deepEqual(receipt, { account: "work", channel_id: WORK_PUBLIC, topic: "Queue migration in progress", updated: true, trust: "untrusted" })
  assert.deepEqual(fake.topics, [{ alias: "work", channel: WORK_PUBLIC, topic: "Queue migration in progress" }])
  await assert.rejects(() => plan(table, "plan_channel_topic", { channel: "D0AAKAI001", topic: "Topic" }), /INPUT_INVALID:/)
  await assert.rejects(() => plan(table, "plan_channel_topic", { channel: WORK_PUBLIC, topic: "   " }), /INPUT_INVALID:/)
  await assert.rejects(() => plan(table, "plan_channel_topic", { channel: WORK_PUBLIC, topic: "x".repeat(251) }), /INPUT_INVALID:/)
})

test("plan_channel_archive and channel_archive archive a channel once", async () => {
  const fake = createFakeProvider()
  const table = handlersWith(fake)
  const preview = await plan(table, "plan_channel_archive", { channel: WORK_PUBLIC })
  assert.equal(preview.method, "channel_archive")
  assert.equal(preview.trust, "untrusted")
  assert.deepEqual(fake.archived, [], "the preview archives nothing")
  const receipt = await commit(table, "channel_archive", preview)
  assert.deepEqual(receipt, { account: "work", channel_id: WORK_PUBLIC, archived: true, trust: "untrusted" })
  assert.deepEqual(fake.archived, [{ alias: "work", channel: WORK_PUBLIC }])
  await assert.rejects(() => plan(table, "plan_channel_archive", { channel: "D0AAKAI001" }), /INPUT_INVALID:/)
})

test("users_snapshot answers one row per person with id, name and deactivated", async () => {
  const table = handlersWith(createFakeProvider())
  const answer = (await table["users_snapshot"]!.run({ source: "users" }, callFor("work"))) as {
    readonly account: string
    readonly trust: string
    readonly data: { readonly columns: readonly Record<string, unknown>[]; readonly rows: readonly Record<string, unknown>[]; readonly truncated: boolean }
  }
  assert.equal(answer.account, "work")
  assert.equal(answer.trust, "untrusted")
  assert.equal(answer.data.truncated, false)
  assert.deepEqual(answer.data.rows.find((row) => row["id"] === "U0AAKAI001"), { id: "U0AAKAI001", name: "Kai Mensah", deleted: false })
  assert.deepEqual(answer.data.rows.find((row) => row["id"] === "U0AAOLD001"), { id: "U0AAOLD001", name: "Sam Former", deleted: true })
  assert.equal(answer.data.rows.length, 5)
  await assert.rejects(() => table["users_snapshot"]!.run({ source: "workspace" }, callFor("work")), /SOURCE_UNKNOWN: users_snapshot reads the source "users"/)
})

test("users_snapshot labels a nameless person with their id and carries truncation", async () => {
  const provider = {
    ...createFakeProvider(),
    listUsers: async () => ({ users: [{ id: "U0AAKAI001", deleted: false }], truncated: true }),
  }
  const table = handlersWith(provider)
  const answer = (await table["users_snapshot"]!.run({}, callFor("work"))) as {
    readonly data: { readonly rows: readonly Record<string, unknown>[]; readonly truncated: boolean }
  }
  assert.deepEqual(answer.data.rows, [{ id: "U0AAKAI001", name: "U0AAKAI001", deleted: false }])
  assert.equal(answer.data.truncated, true)
})

test("channels_snapshot answers one row of id, kind and label per conversation", async () => {
  const fake = createFakeProvider()
  const table = handlersWith(fake)
  const answer = (await table["channels_snapshot"]!.run({ source: "channels" }, callFor("work"))) as {
    readonly account: string
    readonly data: { readonly columns: readonly { readonly key: string }[]; readonly rows: readonly Record<string, unknown>[]; readonly truncated: boolean }
    readonly trust: string
  }
  assert.equal(answer.account, "work")
  assert.equal(answer.trust, "untrusted")
  assert.deepEqual(answer.data.columns.map((column) => column.key), ["id", "kind", "label"])
  assert.equal(answer.data.truncated, false)
  assert.deepEqual(answer.data.rows, [
    { id: "C0AAWORK01", kind: "channel", label: "research" },
    { id: "G0AAWORK02", kind: "private channel", label: "leadership (private)" },
    { id: "D0AAKAI001", kind: "direct message", label: "Kai Mensah (direct message)" },
  ])
})

test("channels_snapshot refuses a source it does not read", async () => {
  const table = handlersWith(createFakeProvider())
  await assert.rejects(() => table["channels_snapshot"]!.run({ source: "workspace" }, callFor("work")), /SOURCE_UNKNOWN: channels_snapshot reads the source "channels"/)
})

test("channels_snapshot leaves out an id that is not a conversation, and labels a nameless one with its id", async () => {
  const provider = {
    ...createFakeProvider(),
    listChannels: async () => ({
      options: [
        { id: "C0AAWORK01", label: "research" },
        { id: "not-a-conversation" },
        { id: "G0AAWORK02" },
      ],
      truncated: false,
    }),
  } as SlackProvider
  const table = handlersWith(provider)
  const answer = (await table["channels_snapshot"]!.run({}, callFor("work"))) as { readonly data: { readonly rows: readonly Record<string, unknown>[] } }
  assert.deepEqual(answer.data.rows, [
    { id: "C0AAWORK01", kind: "channel", label: "research" },
    { id: "G0AAWORK02", kind: "private channel", label: "G0AAWORK02" },
  ], "an invalid id is filtered, and a nameless conversation falls back to its id")
})

test("channels_snapshot carries the truncation the channel list reports", async () => {
  const provider = { ...createFakeProvider(), listChannels: async () => ({ options: [{ id: "C0AAWORK01", label: "research" }], truncated: true }) } as SlackProvider
  const table = handlersWith(provider)
  const answer = (await table["channels_snapshot"]!.run({ source: "channels" }, callFor("work"))) as { readonly data: { readonly truncated: boolean } }
  assert.equal(answer.data.truncated, true)
})

test("the four Web API commits declare their operations", () => {
  assert.deepEqual(manifest.methods["react"]?.operations, ["auth.test", "reactions.add"])
  assert.deepEqual(manifest.methods["unreact"]?.operations, ["auth.test", "reactions.remove"])
  assert.ok(manifest.methods["edit"]?.operations?.includes("chat.update"))
  assert.deepEqual(manifest.methods["schedule"]?.operations, ["auth.test", "conversations.open", "conversations.info", "chat.scheduleMessage"])
})
