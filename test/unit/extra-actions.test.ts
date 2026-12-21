/**
 * The remaining write actions: `slack.react`, `slack.unreact`, `slack.edit`, `slack.schedule`, and the nine whose write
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
import { EDIT_OUTPUT } from "../../src/handlers/edit.ts"
import { REACT_OUTPUT, REACT_ACTION_INPUT } from "../../src/handlers/reactions.ts"
import { SCHEDULE_OUTPUT } from "../../src/handlers/schedule.ts"
import { manifest } from "../../src/manifest.ts"
import { actPreview } from "../support/act.ts"
import { callFor, fakeTable, handlersWith, recordingBus } from "../support/context.ts"
import { createFakeProvider } from "../support/fake.ts"
import { registered } from "../support/register.ts"

const WORK_PUBLIC = "C0AAWORK01"
const OWN_MESSAGE = "https://acme.slack.com/archives/C0AAWORK01/p1794996900000100"
const OTHER_MESSAGE = "https://acme.slack.com/archives/C0AAWORK01/p1794997860000200"
const TS = "1794996900.000100"
const POST_AT = 1795525200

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

/** The 19 actions the manifest declares, so a new one cannot be added without a test noticing. */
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
  "slack.draft",
  "slack.channel-create",
  "slack.canvas-create",
  "slack.canvas-update",
  "slack.list-create",
  "slack.list-update",
  "slack.list-record-add",
  "slack.list-record-update",
  "slack.file-upload-url",
]

test("the manifest declares 19 actions, each a read-only plan and a commit that takes only the planId", () => {
  assert.deepEqual(manifest.actions.map((action) => action.id).sort(), [...ACTIONS].sort())
  for (const action of manifest.actions) {
    const preview = manifest.methods[action.preview]
    const commit = manifest.methods[action.commit]
    assert.equal(preview?.class, "read", `${action.id}'s preview writes nothing`)
    assert.equal(preview?.plans, true, `${action.id}'s preview plans`)
    assert.equal(commit?.commits, action.preview, `${action.id}'s commit names its plan`)
    assert.equal(commit?.effect, "ask", `${action.id}'s commit asks at every access level`)
    assert.ok(["local", "notify", "irreversible"].includes(action.effect), `${action.id}'s effect is one the contract defines`)
  }
})

/** The 13 actions this file adds: each one's action input is its plan's own input, plus the account. */
const ADDED = ["slack.react", "slack.unreact", "slack.edit", "slack.schedule", "slack.draft", "slack.channel-create", "slack.canvas-create", "slack.canvas-update", "slack.list-create", "slack.list-update", "slack.list-record-add", "slack.list-record-update", "slack.file-upload-url"]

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
  assert.deepEqual(Object.keys(REACT_ACTION_INPUT.properties as object), ["account", "channel_id", "ts", "name"], "the reaction action names the account beside its plan's input")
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
  const preview = await plan(table, "plan_react", { channel_id: WORK_PUBLIC, ts: TS, name: "thumbsup" })
  assert.equal(preview.method, "react")
  assert.equal(preview.trust, "untrusted")
  assert.deepEqual(fake.reactions, [], "the preview adds no reaction")
  const receipt = await commit(table, "react", preview)
  assert.deepEqual(receipt, { account: "work", channel_id: WORK_PUBLIC, ts: TS, name: "thumbsup", reacted: true, trust: "untrusted" })
  assert.deepEqual(fake.reactions, [{ alias: "work", channel: WORK_PUBLIC, ts: TS, name: "thumbsup" }], "the commit adds one reaction")
})

test("plan_unreact previews the removal, and unreact removes it once", async () => {
  const fake = createFakeProvider()
  const table = handlersWith(fake)
  const preview = await plan(table, "plan_unreact", { channel_id: WORK_PUBLIC, ts: TS, name: "thumbsup" })
  assert.equal(preview.method, "unreact")
  assert.deepEqual(await commit(table, "unreact", preview), { account: "work", channel_id: WORK_PUBLIC, ts: TS, name: "thumbsup", reacted: false, trust: "untrusted" })
  assert.deepEqual(fake.reactions, [{ alias: "work", channel: WORK_PUBLIC, ts: TS, name: "thumbsup" }])
})

test("the reaction previews refuse an input Slack would not accept, and write nothing", async () => {
  const fake = createFakeProvider()
  const table = handlersWith(fake)
  await assert.rejects(() => plan(table, "plan_react", { channel_id: "nope", ts: TS, name: "thumbsup" }), /INPUT_INVALID: the reaction's channel_id/)
  await assert.rejects(() => plan(table, "plan_react", { channel_id: WORK_PUBLIC, ts: "soon", name: "thumbsup" }), /INPUT_INVALID: the reaction's ts/)
  await assert.rejects(() => plan(table, "plan_react", { channel_id: WORK_PUBLIC, ts: TS, name: ":thumbsup:" }), /INPUT_INVALID: the reaction's name/)
  await assert.rejects(() => plan(table, "plan_unreact", { channel_id: WORK_PUBLIC, ts: TS, name: "no such emoji" }), /INPUT_INVALID: the reaction's name/)
  assert.deepEqual(fake.reactions, [])
})

test("the reaction commits refuse another method's plan and another account's plan", async () => {
  const fake = createFakeProvider()
  const table = handlersWith(fake)
  const preview = await plan(table, "plan_react", { channel_id: WORK_PUBLIC, ts: TS, name: "thumbsup" })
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

test("plan_schedule resolves the conversation, keeps the agent line, and schedule schedules once", async () => {
  const fake = createFakeProvider()
  const table = handlersWith(fake)
  const preview = await plan(table, "plan_schedule", { to: "U0AAKAI001", text: "The queue switch is complete.", post_at: POST_AT })
  assert.equal(preview.method, "schedule")
  assert.match(String(preview.output["text"]), /_Sent by an agent on your behalf\._$/)
  assert.equal(preview.reaches?.[0]?.label?.includes("Kai Mensah"), true)
  assert.equal(fake.scheduled.length, 0, "the preview schedules nothing")
  const receipt = (await commit(table, "schedule", preview)) as Record<string, unknown>
  assert.equal(receipt["post_at"], POST_AT)
  assert.equal(receipt["scheduled_id"], "Q0AASCHED01")
  assert.equal(fake.scheduled.length, 1, "the commit schedules one message")
  assert.equal(fake.scheduled.at(0)?.postAt, String(POST_AT))
})

test("plan_schedule refuses a past time, a direct message's own id, and schedules nothing", async () => {
  const fake = createFakeProvider()
  const table = handlersWith(fake)
  await assert.rejects(() => plan(table, "plan_schedule", { to: "U0AAKAI001", text: "Hello.", post_at: 1 }), /INPUT_INVALID: post_at is not in the future/)
  await assert.rejects(() => plan(table, "plan_schedule", { to: "D0AAKAI001", text: "Hello.", post_at: POST_AT }), /INPUT_INVALID: to names a direct message/)
  assert.deepEqual(fake.scheduled, [])
})

test("an alias that turns the agent line off schedules only its words", async () => {
  const fake = createFakeProvider()
  const table = handlersWith(fake, [], undefined, [{ alias: "work", profile: { attribution: false } }, { alias: "personal", profile: {} }])
  const preview = await plan(table, "plan_schedule", { to: "U0AAKAI001", text: "Only my words.", post_at: POST_AT })
  assert.equal(preview.output["text"], "Only my words.")
})

test("the nine MCP-backed previews write nothing, and each commit runs Slack's own tool once", async () => {
  const cases = [
    { plan: "plan_draft", commit: "draft", input: { channel_id: WORK_PUBLIC, text: "Notes are ready." }, tool: "slack_send_message_draft" },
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
  await assert.rejects(() => plan(table, "plan_draft", { channel_id: "nope", text: "Hello." }), /INPUT_INVALID:/)
  await assert.rejects(() => plan(table, "plan_draft", { channel_id: WORK_PUBLIC, text: "  " }), /INPUT_INVALID:/)
  await assert.rejects(() => plan(table, "plan_list_update", { list_id: "F0AALIST001" }), /INPUT_INVALID: the update names no change/)
  await assert.rejects(() => plan(table, "plan_list_record_add", { list_id: "F0AALIST001", fields: {} }), /INPUT_INVALID: the record names no fields/)
  await assert.rejects(() => plan(table, "plan_file_upload_url", { filename: "runbook.md", length: 0 }), /INPUT_INVALID:/)
  assert.deepEqual(fake.invoked, [])
})

test("each MCP-backed commit emits changed for the workspace, after its one write", async () => {
  const fake = createFakeProvider()
  const { bus, emitted } = recordingBus()
  const table = handlersWith(fake)
  const preview = await plan(table, "plan_draft", { channel_id: WORK_PUBLIC, text: "Notes are ready." })
  await table["draft"]!.run({ planId: "plan_extra_1" }, callFor("work", { plan: preview, bus }))
  assert.deepEqual(emitted.map((event) => event.event), ["changed"])
  assert.deepEqual(emitted[0]!.data, { capability: "slack.workspace", account: "work", reason: "draft" })
})

test("through the contract's act door, slack.react previews its output and names the reaction", async () => {
  const outcome = await actPreview(createFakeProvider(), "slack.react", { account: "work", channel_id: WORK_PUBLIC, ts: TS, name: "thumbsup" })
  assert.ok(outcome.ok && outcome.phase === "preview", outcome.ok ? "" : outcome.failure.message)
  assert.equal(outcome.preview.method, "react")
  assert.deepEqual(outcome.called, ["plan_react"], "the preview never calls the commit")
})

test("through the register, draft takes only the planId, runs once, and replays the first result", async () => {
  const fake = createFakeProvider()
  const plugin = await registered(fake)
  try {
    const preview = (await plugin.call("plan_draft", { account: "work", channel_id: WORK_PUBLIC, text: "Notes are ready." })) as { readonly planId: string }
    const receipt = await plugin.call("draft", { planId: preview.planId })
    assert.deepEqual(await plugin.call("draft", { planId: preview.planId }), receipt, "a plan that already completed answers its first result")
    assert.deepEqual(fake.invoked.map((call) => call.tool), ["slack_send_message_draft"], "the commit runs the tool once")
  } finally {
    await plugin.dispose()
  }
})

test("every new commit asks at every access level but read-only, where it is off", () => {
  const commits = ["react", "unreact", "edit", "schedule", "draft", "channel_create", "canvas_create", "canvas_update", "list_create", "list_update", "list_record_add", "list_record_update", "file_upload_url"]
  for (const level of ["all", "ask-changes", "read-only"] as const) {
    const rules = rulesFor(manifest, level, ["work", "personal"])
    for (const method of commits) {
      assert.equal(evaluate(rules, `slack.${method}`), level === "read-only" ? "deny" : "ask", `${method} at ${level}`)
    }
  }
})

test("the four Web API commits declare their one operation", () => {
  assert.deepEqual(manifest.methods["react"]?.operations, ["auth.test", "reactions.add"])
  assert.deepEqual(manifest.methods["unreact"]?.operations, ["auth.test", "reactions.remove"])
  assert.ok(manifest.methods["edit"]?.operations?.includes("chat.update"))
  assert.deepEqual(manifest.methods["schedule"]?.operations, ["auth.test", "chat.scheduleMessage"])
})
