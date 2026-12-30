/**
 * The mark-read action: `slack.mark-read` is previewed by `plan_mark_read` and committed by `mark_read`.
 *
 * The preview verifies the signed-in Slack workspace and user with `auth.test` and writes nothing; the commit takes
 * only the `planId` the preview answered, requires the same verified workspace and principal, and marks the plan's
 * conversation read. The tests prove the declaration, both refusals a plan can meet (an input that is not a
 * conversation id or a message ts, and a plan this action did not answer), and the contract's act door.
 */
import assert from "node:assert/strict"
import { test } from "node:test"
import { evaluate, rulesFor } from "@we-the-rebel-alliance/plugin-contract/access"
import { MARK_READ_INPUT, MARK_READ_OUTPUT } from "../../src/handlers/mark-read.ts"
import { manifest } from "../../src/manifest.ts"
import { actPreview } from "../support/act.ts"
import { callFor, handlersWith } from "../support/context.ts"
import { createFakeProvider } from "../support/fake.ts"
import { registered } from "../support/register.ts"

const CHANNEL = "C0AAWORK01"
const TS = "1794996900.000100"

/** A preview's answer, as the handlers see it. */
interface Preview {
  readonly method: string
  readonly output: Record<string, unknown>
  readonly changes: readonly string[]
  readonly trust: string
}

const plan = async (table: ReturnType<typeof handlersWith>, input: Readonly<Record<string, unknown>>, account = "work"): Promise<Preview> =>
  (await table["plan_mark_read"]!.run(input, callFor(account))) as Preview

const commit = (table: ReturnType<typeof handlersWith>, preview: unknown, account = "work") =>
  table["mark_read"]!.run({ planId: "plan_fixture_mark_read_1" }, callFor(account, preview === undefined ? {} : { plan: preview }))

test("the manifest declares slack.mark-read, previewed by plan_mark_read and committed by mark_read", () => {
  const action = manifest.actions.find((entry) => entry.id === "slack.mark-read")
  assert.ok(action !== undefined, "slack.mark-read is declared")
  assert.deepEqual(action.effects, ["local"], "marking read changes only the signed-in user's own state")
  assert.equal(action.preview, "plan_mark_read")
  assert.equal(action.commit, "mark_read")
  assert.deepEqual(action.output, MARK_READ_OUTPUT)
  const { account: _account, ...properties } = action.input["properties"] as Record<string, unknown>
  assert.deepEqual(properties, MARK_READ_INPUT.properties)

  const preview = manifest.methods["plan_mark_read"]
  assert.equal(preview?.class, "read", "a preview writes nothing")
  assert.equal(preview?.plans, true)
  const mark = manifest.methods["mark_read"]
  assert.equal(mark?.class, "write")
  assert.equal(mark?.commits, "plan_mark_read")
  assert.equal(mark?.effect, undefined, "the commit follows the access setting and rules")
  assert.deepEqual(mark?.operations, ["auth.test", "conversations.mark"])
})

test("plan_mark_read shows the conversation and the ts, verifies the principal and writes nothing", async () => {
  const fake = createFakeProvider()
  let identities = 0
  const table = handlersWith({
    ...fake,
    identity: async (...args) => {
      identities += 1
      return fake.identity(...args)
    },
  })
  const preview = await plan(table, { channel_id: CHANNEL, ts: TS })
  assert.equal(preview.method, "mark_read")
  assert.deepEqual(preview.output, { account: "work", channel_id: CHANNEL, ts: TS, marked_read: true, trust: "untrusted" })
  assert.match(preview.changes[0]!, /Mark the conversation C0AAWORK01 read up to the message 1794996900\.000100/)
  assert.equal(preview.trust, "untrusted")
  assert.equal(identities, 1, "the preview verifies the signed-in principal")
  assert.deepEqual(fake.marks, [], "the preview marks nothing")
})

test("plan_mark_read refuses a conversation id and a ts that Slack would not accept, and writes nothing", async () => {
  const fake = createFakeProvider()
  const table = handlersWith(fake)
  await assert.rejects(() => plan(table, { channel_id: "U0AAKAI001", ts: TS }), /INPUT_INVALID: mark_read's channel_id is not a conversation id/)
  await assert.rejects(() => plan(table, { channel_id: "research", ts: TS }), /INPUT_INVALID: mark_read's channel_id is not a conversation id/)
  await assert.rejects(() => plan(table, { channel_id: CHANNEL, ts: "1794996900" }), /INPUT_INVALID: mark_read's ts is not a Slack message ts/)
  await assert.rejects(() => plan(table, { channel_id: CHANNEL, ts: "soon" }), /INPUT_INVALID: mark_read's ts is not a Slack message ts/)
  assert.deepEqual(fake.marks, [])
})

test("mark_read refuses a plan plan_mark_read did not answer, and marks nothing", async () => {
  const fake = createFakeProvider()
  const table = handlersWith(fake)
  const preview = await plan(table, { channel_id: CHANNEL, ts: TS })
  await assert.rejects(() => commit(table, undefined), /PLAN_INVALID: the stored plan is not the preview plan_mark_read answered/)
  await assert.rejects(() => commit(table, { ...preview, method: "send" }), /PLAN_INVALID:/)
  await assert.rejects(() => commit(table, { ...preview, output: { ...preview.output, channel_id: "nope" } }), /PLAN_INVALID:/)
  await assert.rejects(() => commit(table, { ...preview, output: { ...preview.output, ts: "1794996900" } }), /PLAN_INVALID:/)
  await assert.rejects(() => commit(table, { ...preview, output: undefined }), /PLAN_INVALID:/)
  assert.deepEqual(fake.marks, [])
})

test("through the contract's act door, slack.mark-read previews its output and names the conversation", async () => {
  const outcome = await actPreview(createFakeProvider(), "slack.mark-read", { account: "work", channel_id: CHANNEL, ts: TS })
  assert.ok(outcome.ok && outcome.phase === "preview", outcome.ok ? "" : outcome.failure.message)
  assert.equal(outcome.preview.method, "mark_read")
  assert.deepEqual(outcome.preview.output, { account: "work", channel_id: CHANNEL, ts: TS, marked_read: true, trust: "untrusted" })
  assert.deepEqual(outcome.called, ["plan_mark_read"], "the preview never calls the commit")
})

test("through the register, mark_read takes only the planId, marks once, and replays the first result", async () => {
  const fake = createFakeProvider()
  const plugin = await registered(fake)
  try {
    const preview = (await plugin.call("plan_mark_read", { account: "work", channel_id: CHANNEL, ts: TS })) as { readonly planId: string }
    const receipt = await plugin.call("mark_read", { planId: preview.planId })
    assert.deepEqual(receipt, { account: "work", channel_id: CHANNEL, ts: TS, marked_read: true, trust: "untrusted" })
    assert.deepEqual(await plugin.call("mark_read", { planId: preview.planId }), receipt, "a plan that already completed answers its first result")
    await assert.rejects(() => plugin.call("mark_read", { planId: "plan_never_issued" }), /PLAN_INVALID:/)
    assert.deepEqual(fake.marks, [{ alias: "work", channel: CHANNEL, ts: TS }], "the commit marks once")
    assert.deepEqual(plugin.asked.map((ask) => ask.action), ["slack.plan_mark_read", "slack.mark_read", "slack.mark_read"], "the replay asks again and the register answers it from the record")
  } finally {
    await plugin.dispose()
  }
})

test("a person who rejects the ask marks nothing", async () => {
  const fake = createFakeProvider()
  const plugin = await registered(fake, "deny")
  try {
    await assert.rejects(() => plugin.call("plan_mark_read", { account: "work", channel_id: CHANNEL, ts: TS }), /PERMISSION_DENIED:/)
    assert.deepEqual(fake.marks, [], "nothing is marked when the person rejects the ask")
  } finally {
    await plugin.dispose()
  }
})

test("mark_read asks at every access level but read-only, where it is off", () => {
  const rule = (level: "all" | "ask-changes" | "read-only") => evaluate(rulesFor(manifest, level, ["work", "personal"]), "slack.mark_read")
  assert.equal(rule("all"), "allow", "a local write runs by default under all")
  assert.equal(rule("ask-changes"), "ask")
  assert.equal(rule("read-only"), "deny", "read-only refuses every write")
})
