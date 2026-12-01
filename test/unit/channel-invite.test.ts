/**
 * `channel_invite`: inviting named people to an existing channel, as a `share`.
 *
 * The tests drive the handler through the fake provider: the invite the fake saw, the nudge the bus recorded, a public
 * and a private channel, a person already in the conversation, every refusal, and the access level that refuses the
 * call before it reaches the provider.
 */
import assert from "node:assert/strict"
import { test } from "node:test"
import { evaluate, rulesFor } from "@we-the-rebel-alliance/plugin-contract/access"
import { manifest } from "../../src/manifest.ts"
import { callFor, fakeTable, handlersWith, recordingBus } from "../support/context.ts"
import { createFakeProvider } from "../support/fake.ts"

const WORK_PUBLIC = "C0AAWORK01"
const WORK_PRIVATE = "G0AAWORK02"
const ANA = "U0AAANA001"
const KAI = "U0AAKAI001"
const JORDAN = "U0AAJOR003"

/** One invite through the handler table, with the account and bus a test names. */
const invite = (table = fakeTable(), channel = WORK_PUBLIC, users: readonly string[] = [KAI], account = "work", bus?: ReturnType<typeof recordingBus>["bus"]) =>
  table["channel_invite"]!.run({ channel, users }, callFor(account, bus === undefined ? {} : { bus }))

test("the manifest declares channel_invite as a share that needs conversations.invite", () => {
  const method = manifest.methods["channel_invite"]
  assert.ok(method !== undefined, "channel_invite is declared")
  assert.equal(method.class, "share", "inviting people grants them access to the conversation")
  assert.equal(method.accounts, "optional")
  assert.deepEqual(method.operations, ["conversations.invite"])
})

test("channel_invite invites people to a public channel, then nudges the workspace capability", async () => {
  const provider = createFakeProvider()
  const { bus, emitted } = recordingBus()
  const answer = await invite(handlersWith(provider), WORK_PUBLIC, [KAI], "work", bus)
  assert.deepEqual(answer, { channel_id: WORK_PUBLIC, invited: [KAI] })
  assert.deepEqual(provider.invites, [{ alias: "work", channel: WORK_PUBLIC, users: [KAI] }])
  assert.deepEqual(emitted, [{ event: "changed", data: { capability: "slack.workspace", account: "work", reason: "invite" } }])
})

test("channel_invite invites people to a private channel", async () => {
  const provider = createFakeProvider()
  const answer = await invite(handlersWith(provider), WORK_PRIVATE, [KAI])
  assert.deepEqual(answer, { channel_id: WORK_PRIVATE, invited: [KAI] })
  assert.deepEqual(provider.invites, [{ alias: "work", channel: WORK_PRIVATE, users: [KAI] }])
})

test("channel_invite invites several people at once", async () => {
  const provider = createFakeProvider()
  const answer = await invite(handlersWith(provider), WORK_PRIVATE, [KAI, JORDAN])
  assert.deepEqual(answer, { channel_id: WORK_PRIVATE, invited: [KAI, JORDAN] })
  assert.deepEqual(provider.invites, [{ alias: "work", channel: WORK_PRIVATE, users: [KAI, JORDAN] }])
})

test("one person already in the channel is not an error", async () => {
  const provider = createFakeProvider()
  // Kai is in the research channel already; inviting him alone records the call and refuses nothing.
  const answer = await invite(handlersWith(provider), WORK_PUBLIC, [KAI])
  assert.deepEqual(answer, { channel_id: WORK_PUBLIC, invited: [KAI] })
  assert.deepEqual(provider.invites, [{ alias: "work", channel: WORK_PUBLIC, users: [KAI] }])
})

test("a list that names a person already in the channel is refused, and nobody is invited", async () => {
  const provider = createFakeProvider()
  const { bus, emitted } = recordingBus()
  // Kai is already in the research channel, so Slack refuses the whole list, and Jordan is not invited either.
  await assert.rejects(
    () => invite(handlersWith(provider), WORK_PUBLIC, [KAI, JORDAN], "work", bus),
    /INPUT_INVALID: Slack's conversations\.invite refused the input \(already_in_channel\)/,
  )
  assert.deepEqual(provider.invites, [])
  assert.deepEqual(emitted, [])
})

test("channel_invite refuses inviting yourself, and nudges nothing", async () => {
  const { bus, emitted } = recordingBus()
  const table = fakeTable()
  await assert.rejects(() => invite(table, WORK_PUBLIC, [ANA], "work", bus), /INPUT_INVALID: Slack's conversations\.invite refused the input \(cant_invite_self\)/)
  assert.deepEqual(emitted, [])
})

test("channel_invite refuses a refused invite and does not nudge", async () => {
  const { bus, emitted } = recordingBus()
  const table = handlersWith({
    ...createFakeProvider(),
    invite: async () => Promise.reject(new Error("INPUT_INVALID: Slack's conversations.invite refused the input (user_not_found). Next step: Check the channel and user ids, then try again.")),
  })
  await assert.rejects(() => invite(table, WORK_PUBLIC, [KAI], "work", bus), /INPUT_INVALID: Slack's conversations\.invite refused the input \(user_not_found\)/)
  assert.deepEqual(emitted, [])
})

test("channel_invite refuses a conversation or a person this account does not have, and nudges nothing", async () => {
  const { bus, emitted } = recordingBus()
  const table = fakeTable()
  await assert.rejects(() => invite(table, "C0ZZZZZZ99", [KAI], "work", bus), /INPUT_INVALID:/)
  await assert.rejects(() => invite(table, WORK_PUBLIC, ["U0ZZZZZZ99"], "work", bus), /INPUT_INVALID:/)
  assert.deepEqual(emitted, [])
})

test("channel_invite refuses a channel that is not a public or private channel id", async () => {
  const table = fakeTable()
  await assert.rejects(() => invite(table, "D0AAKAI001"), /INPUT_INVALID: channel_invite's channel is not a public or private channel id/)
  await assert.rejects(() => invite(table, "research"), /INPUT_INVALID: channel_invite's channel is not a public or private channel id/)
})

test("channel_invite refuses a user list outside one to one hundred people", async () => {
  const table = fakeTable()
  const many = Array.from({ length: 101 }, (_, index) => `U0AA${String(index).padStart(4, "0")}`)
  await assert.rejects(() => invite(table, WORK_PUBLIC, []), /INPUT_INVALID: channel_invite's users are not one to 100 Slack user ids/)
  await assert.rejects(() => invite(table, WORK_PUBLIC, many), /INPUT_INVALID: channel_invite's users are not one to 100 Slack user ids/)
  await assert.rejects(() => invite(table, WORK_PUBLIC, ["not-a-user"]), /INPUT_INVALID: channel_invite's users are not one to 100 Slack user ids/)
  await assert.rejects(() => invite(table, WORK_PUBLIC, ["C0AAWORK01"]), /INPUT_INVALID: channel_invite's users are not one to 100 Slack user ids/)
})

test("channel_invite asks at ask-changes, and read-only refuses it", () => {
  const rule = (level: "all" | "ask-changes" | "read-only") => evaluate(rulesFor(manifest, level, ["work", "personal"]), "slack.channel_invite")
  assert.equal(rule("all"), "allow")
  assert.equal(rule("ask-changes"), "ask", "a share asks before it runs")
  assert.equal(rule("read-only"), "deny", "read-only refuses every write")
})
