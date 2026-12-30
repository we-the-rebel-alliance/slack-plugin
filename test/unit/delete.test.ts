/**
 * The delete action: the account removes a message it posted itself, and never anyone else's.
 *
 * A workspace admin's sign-in could delete other people's messages with `chat.delete`, so the preview and the commit
 * both read the message and refuse unless the signed-in user wrote it.
 */
import assert from "node:assert/strict"
import { test } from "node:test"
import { DELETE_INPUT, DELETE_OUTPUT } from "../../src/handlers/delete.ts"
import { manifest } from "../../src/manifest.ts"
import type { SlackProvider } from "../../src/provider/types.ts"
import { actPreview } from "../support/act.ts"
import { callFor, handlersWith, recordingBus } from "../support/context.ts"
import { createFakeProvider } from "../support/fake.ts"
import { registered } from "../support/register.ts"

/** Ana's own message in #research, the start of a thread. */
const OWN = "https://acme.slack.com/archives/C0AAWORK01/p1794996900000100"
/** Kai's message in #research. */
const KAIS = "https://acme.slack.com/archives/C0AAWORK01/p1795075200000300"
/** Kai's reply in Ana's thread. */
const KAIS_REPLY = "https://acme.slack.com/archives/C0AAWORK01/p1794997860000200?thread_ts=1794996900.000100&cid=C0AAWORK01"
const OWN_TEXT = "The queue migration is on for Thursday. The runbook is in the shared space."

interface Preview {
  readonly method: string
  readonly output: Record<string, unknown>
  readonly reaches: { readonly id: string; readonly label?: string }[]
  readonly changes: readonly string[]
  readonly author: string
}

const plan = async (table: ReturnType<typeof handlersWith>, permalink: string, account = "work"): Promise<Preview> =>
  (await table["plan_delete"]!.run({ permalink }, callFor(account))) as Preview

const commit = (table: ReturnType<typeof handlersWith>, preview: unknown, options: { readonly account?: string; readonly bus?: ReturnType<typeof recordingBus>["bus"] } = {}) =>
  table["delete"]!.run({ planId: "plan_fixture_delete_1" }, callFor(options.account ?? "work", { plan: preview, ...(options.bus === undefined ? {} : { bus: options.bus }) }))

test("the manifest declares slack.delete, previewed by plan_delete and committed by delete", () => {
  const action = manifest.actions.find((entry) => entry.id === "slack.delete")
  assert.ok(action !== undefined, "slack.delete is declared")
  assert.deepEqual(action.effects, ["irreversible"])
  assert.equal(action.preview, "plan_delete")
  assert.equal(action.commit, "delete")
  assert.deepEqual(action.output, DELETE_OUTPUT)
  const { account: _account, ...properties } = action.input["properties"] as Record<string, unknown>
  assert.deepEqual(properties, DELETE_INPUT.properties)

  assert.equal(manifest.methods["plan_delete"]?.class, "read")
  assert.equal(manifest.methods["plan_delete"]?.plans, true)
  const remove = manifest.methods["delete"]
  assert.equal(remove?.class, "delete")
  assert.equal(remove?.commits, "plan_delete")
  assert.equal(remove?.effect, undefined)
  assert.deepEqual(remove?.operations, ["auth.test", "conversations.replies", "chat.delete"])
})

test("plan_delete shows the account's own message, its conversation and who it reached, and deletes nothing", async () => {
  const fake = createFakeProvider()
  const preview = await plan(handlersWith(fake), OWN)
  assert.equal(preview.method, "delete")
  assert.deepEqual(preview.output, { account: "work", channel_id: "C0AAWORK01", ts: "1794996900.000100", text: OWN_TEXT, trust: "untrusted" })
  assert.deepEqual(preview.reaches, [{ id: "slack:C0AAWORK01", label: "#research, 3 members" }])
  assert.match(preview.changes[0]!, /Delete the account's own message 1794996900\.000100 in #research/)
  assert.equal(preview.author, "U0AAANA001")
  assert.deepEqual(fake.deletes, [])
})

test("plan_delete names the person a direct message reached", async () => {
  const fake = createFakeProvider()
  const table = handlersWith(fake)
  const sent = (await table["plan_send"]!.run({ to: "U0AAKAI001", text: "Wrong person, sorry." }, callFor("work"))) as Preview
  assert.equal(sent.output["channel_id"], undefined, "preview does not open the direct message")
  const committed = (await table["send"]!.run({ planId: "plan_fixture_send_1" }, callFor("work", { plan: sent }))) as Record<string, unknown>
  assert.equal(committed["channel_id"], "D0AAKAI001")
  const withKai = handlersWith({
    ...fake,
    message: async (_alias, input) => ({ ts: input.ts, user: "U0AAANA001", text: "Wrong person, sorry." }),
  })
  const preview = await plan(withKai, "https://acme.slack.com/archives/D0AAKAI001/p1795085000000700")
  assert.deepEqual(preview.reaches, [{ id: "slack:U0AAKAI001", label: "Kai Mensah (direct message)" }])
})

test("plan_delete and delete refuse a message someone else wrote", async () => {
  const fake = createFakeProvider()
  const table = handlersWith(fake)
  await assert.rejects(() => plan(table, KAIS), /PERMISSION_DENIED: the message was not posted by the signed-in Slack user/)
  await assert.rejects(() => plan(table, KAIS_REPLY), /PERMISSION_DENIED:/)
  // A plan that names another's message, however it was made, is refused at the commit too: the commit reads the
  // message again.
  const own = await plan(table, OWN)
  await assert.rejects(() => commit(table, { ...own, output: { ...own.output, ts: "1795075200.000300" } }), /PERMISSION_DENIED:/)
  assert.deepEqual(fake.deletes, [])
})

test("plan_delete and delete refuse a message whose text or author changed after the preview", async () => {
  const base = createFakeProvider()
  let text = OWN_TEXT
  let author = "U0AAANA001"
  const provider: SlackProvider = {
    ...base,
    message: async (alias, input, signal, sessionID) => {
      const found = await base.message(alias, input, signal, sessionID)
      return found !== undefined && alias === "work" && input.ts === "1794996900.000100" ? { ...found, user: author, text } : found
    },
  }
  const table = handlersWith(provider)
  const first = await plan(table, OWN)
  text = `${OWN_TEXT} Someone edited this after the preview.`
  await assert.rejects(
    () => commit(table, first),
    (error: unknown) => /PLAN_INVALID: the message .* changed since plan_delete previewed it/.test(String(error)),
  )
  assert.deepEqual(base.deletes, [], "a changed message is refused before chat.delete")
  const second = await plan(table, OWN)
  author = "U0AAKAI001"
  await assert.rejects(() => commit(table, second), /PERMISSION_DENIED:/)
  assert.deepEqual(base.deletes, [], "a changed author is refused before chat.delete")
})

test("delete refuses a commit in another workspace with the same team and user, and fails closed for old plans without a workspace", async () => {
  const base = createFakeProvider()
  let host = "acme.slack.com"
  const table = handlersWith({
    ...base,
    identity: async (alias, signal, sessionID) => ({ ...(await base.identity(alias, signal, sessionID)), host }),
  })
  const preview = await plan(table, OWN)
  assert.equal((preview as unknown as Record<string, unknown>)["workspace"], "acme.slack.com")
  host = "acme-home.slack.com"
  await assert.rejects(
    () => commit(table, preview),
    /ACCOUNT_MISMATCH: the permalink is from the Slack workspace acme\.slack\.com, and the account "work" is signed in to acme-home\.slack\.com/,
  )
  assert.deepEqual(base.deletes, [], "a same-team, same-user commit on another workspace deletes nothing")
  host = "acme.slack.com"
  const { workspace: _workspace, ...oldPlan } = preview as unknown as Record<string, unknown>
  await assert.rejects(
    () => commit(table, oldPlan),
    /PLAN_INVALID: the stored plan is not the preview plan_delete answered/,
    "a plan made before the workspace field existed fails closed",
  )
  assert.deepEqual(base.deletes, [])
})

test("delete removes the planned message and nothing else", async () => {
  const fake = createFakeProvider()
  const table = handlersWith(fake)
  const preview = await plan(table, OWN)
  const { bus, emitted } = recordingBus()
  const receipt = await commit(table, preview, { bus })
  assert.deepEqual(fake.deletes, [{ alias: "work", channel: "C0AAWORK01", ts: "1794996900.000100" }])
  assert.deepEqual(receipt, { account: "work", channel_id: "C0AAWORK01", ts: "1794996900.000100", text: OWN_TEXT, deleted: true, trust: "untrusted" })
  assert.deepEqual(emitted, [
    { event: "changed", data: { capability: "slack.workspace", account: "work", reason: "delete" } },
    { event: "changed", data: { capability: "slack.direct", account: "work", reason: "delete" } },
  ])
  await assert.rejects(() => commit(table, preview), /INPUT_INVALID: Slack has no message/, "a deleted message is gone")
})

test("delete refuses another workspace, another signed-in user and a plan plan_delete did not answer", async () => {
  const fake = createFakeProvider()
  const table = handlersWith(fake)
  await assert.rejects(() => plan(table, OWN, "personal"), /ACCOUNT_MISMATCH:/)
  const preview = await plan(table, OWN)
  await assert.rejects(() => commit(table, preview, { account: "personal" }), /ACCOUNT_MISMATCH:/)
  const other = handlersWith({ ...fake, identity: async () => ({ teamId: "T0AAWORK01", userId: "U0AAKAI001", host: "acme.slack.com" }) })
  await assert.rejects(() => commit(other, preview), /PERMISSION_DENIED: the account is now signed in as another Slack user/)
  await assert.rejects(() => table["delete"]!.run({ planId: "plan_fixture_delete_1" }, callFor("work")), /PLAN_INVALID:/)
  await assert.rejects(() => commit(table, { ...preview, method: "send" }), /PLAN_INVALID:/)
  assert.deepEqual(fake.deletes, [])
})

test("through the act door and the register, slack.delete previews, asks and deletes once, and replays the first result", async () => {
  const outcome = await actPreview(createFakeProvider(), "slack.delete", { account: "work", permalink: OWN })
  assert.ok(outcome.ok && outcome.phase === "preview", outcome.ok ? "" : outcome.failure.message)

  const fake = createFakeProvider()
  const plugin = await registered(fake)
  try {
    const preview = (await plugin.call("plan_delete", { account: "work", permalink: OWN })) as { readonly planId: string }
    const receipt = await plugin.call("delete", { planId: preview.planId })
    const replay = await plugin.call("delete", { planId: preview.planId })
    assert.deepEqual(replay, receipt, "a plan that already completed answers its first result")
    assert.deepEqual(fake.deletes, [{ alias: "work", channel: "C0AAWORK01", ts: "1794996900.000100" }], "the commit deletes once")
    assert.deepEqual(plugin.asked.map((ask) => ask.action), ["slack.plan_delete", "slack.delete", "slack.delete"], "the replay asks again and the register answers it from the record")
  } finally {
    await plugin.dispose()
  }
})
