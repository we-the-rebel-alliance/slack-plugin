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
import { CHANNEL_INVITE_INPUT, CHANNEL_INVITE_OUTPUT } from "../../src/handlers/channel-invite.ts"
import { manifest } from "../../src/manifest.ts"
import { actPreview } from "../support/act.ts"
import { callFor, fakeTable, handlersWith, recordingBus } from "../support/context.ts"
import { createFakeProvider } from "../support/fake.ts"
import { registered } from "../support/register.ts"

const WORK_PUBLIC = "C0AAWORK01"
const WORK_PRIVATE = "G0AAWORK02"
const ANA = "U0AAANA001"
const KAI = "U0AAKAI001"
const JORDAN = "U0AAJOR003"

/** A preview's answer, as the handlers see it. */
interface Preview {
  readonly method: string
  readonly output: Record<string, unknown>
  readonly reaches: { readonly id: string; readonly label?: string }[]
  readonly changes: readonly string[]
}

/** One invite preview through the handler table, with the account a test names. */
const plan = (table = fakeTable(), channel = WORK_PUBLIC, users: readonly string[] = [KAI], account = "work") =>
  table["plan_channel_invite"]!.run({ channel, users }, callFor(account)) as Promise<Preview>

/** One planned invite, committed through the handler table, with the account and bus a test names. */
const invite = async (table = fakeTable(), channel = WORK_PUBLIC, users: readonly string[] = [KAI], account = "work", bus?: ReturnType<typeof recordingBus>["bus"]) => {
  const preview = await plan(table, channel, users, account)
  return table["channel_invite"]!.run({ planId: "plan_fixture_invite_1" }, callFor(account, { plan: preview, ...(bus === undefined ? {} : { bus }) }))
}

test("the manifest declares slack.channel-invite, previewed by plan_channel_invite and committed by channel_invite", () => {
  const action = manifest.actions.find((entry) => entry.id === "slack.channel-invite")
  assert.ok(action !== undefined, "slack.channel-invite is declared")
  assert.deepEqual(action.effects, ["notify"])
  assert.equal(action.preview, "plan_channel_invite")
  assert.equal(action.commit, "channel_invite")
  assert.deepEqual(action.output, CHANNEL_INVITE_OUTPUT)
  const { account: _account, ...properties } = action.input["properties"] as Record<string, unknown>
  assert.deepEqual(properties, CHANNEL_INVITE_INPUT.properties)

  const preview = manifest.methods["plan_channel_invite"]
  assert.equal(preview?.class, "read", "a preview invites nobody")
  assert.equal(preview?.plans, true)
  const method = manifest.methods["channel_invite"]
  assert.ok(method !== undefined, "channel_invite is declared")
  assert.equal(method.class, "share", "inviting people grants them access to the conversation")
  assert.equal(method.accounts, "optional")
  assert.equal(method.commits, "plan_channel_invite")
  assert.equal(method.effect, undefined)
  assert.deepEqual(method.operations, ["auth.test", "conversations.invite"])
})

test("plan_channel_invite shows the channel and the people, and invites nobody", async () => {
  const provider = createFakeProvider()
  const preview = (await plan(handlersWith(provider), WORK_PUBLIC, [KAI, JORDAN])) as {
    readonly method: string
    readonly output: unknown
    readonly reaches: unknown
    readonly changes: readonly string[]
  }
  assert.equal(preview.method, "channel_invite")
  assert.deepEqual(preview.output, { account: "work", channel_id: WORK_PUBLIC, invited: [KAI, JORDAN], trust: "untrusted" })
  assert.deepEqual(preview.reaches, [{ id: `slack:${WORK_PUBLIC}`, label: "#research, 3 members" }])
  assert.match(preview.changes[0]!, /Invite 2 people to #research, 3 members: Kai Mensah \(U0AAKAI001\), Jordan Reyes \(U0AAJOR003\)\./)
  assert.deepEqual(provider.invites, [])
})

test("plan_channel_invite shows names on a private channel and summarizes long lists cleanly", async () => {
  const provider = createFakeProvider()
  const priv = await plan(handlersWith(provider), WORK_PRIVATE, [KAI])
  assert.deepEqual(priv.reaches, [{ id: `slack:${WORK_PRIVATE}`, label: "#leadership (private), 1 member" }])
  assert.match(priv.changes[0]!, /Invite one person to #leadership \(private\), 1 member: Kai Mensah \(U0AAKAI001\)\./)
  const many = Array.from({ length: 60 }, (_, index) => `U0AAKAI${String(index).padStart(3, "0")}`)
  const large = await plan(handlersWith(provider), WORK_PUBLIC, many)
  assert.ok(large.changes.every((line) => line.length <= 500), "no changes line exceeds 500 characters")
  assert.match(large.changes[0]!, /, and \d+ more\.$/)
})

test("channel_invite invites people to a public channel, then nudges the workspace capability", async () => {
  const provider = createFakeProvider()
  const { bus, emitted } = recordingBus()
  const answer = await invite(handlersWith(provider), WORK_PUBLIC, [KAI], "work", bus)
  assert.deepEqual(answer, { account: "work", channel_id: WORK_PUBLIC, invited: [KAI], trust: "untrusted" })
  assert.deepEqual(provider.invites, [{ alias: "work", channel: WORK_PUBLIC, users: [KAI] }])
  assert.deepEqual(emitted, [{ event: "changed", data: { capability: "slack.workspace", account: "work", reason: "invite" } }])
})

test("channel_invite invites people to a private channel", async () => {
  const provider = createFakeProvider()
  const answer = await invite(handlersWith(provider), WORK_PRIVATE, [KAI])
  assert.deepEqual(answer, { account: "work", channel_id: WORK_PRIVATE, invited: [KAI], trust: "untrusted" })
  assert.deepEqual(provider.invites, [{ alias: "work", channel: WORK_PRIVATE, users: [KAI] }])
})

test("channel_invite invites several people at once", async () => {
  const provider = createFakeProvider()
  const answer = await invite(handlersWith(provider), WORK_PRIVATE, [KAI, JORDAN])
  assert.deepEqual(answer, { account: "work", channel_id: WORK_PRIVATE, invited: [KAI, JORDAN], trust: "untrusted" })
  assert.deepEqual(provider.invites, [{ alias: "work", channel: WORK_PRIVATE, users: [KAI, JORDAN] }])
})

test("one person already in the channel is not an error", async () => {
  const provider = createFakeProvider()
  // Kai is in the research channel already; inviting him alone records the call and refuses nothing.
  const answer = await invite(handlersWith(provider), WORK_PUBLIC, [KAI])
  assert.deepEqual(answer, { account: "work", channel_id: WORK_PUBLIC, invited: [KAI], trust: "untrusted" })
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

test("channel_invite refuses a plan plan_channel_invite did not answer, and invites nobody", async () => {
  const fake = createFakeProvider()
  const table = handlersWith(fake)
  const preview = await plan(table)
  const commitWith = (plan: unknown) => table["channel_invite"]!.run({ planId: "plan_fixture_invite_1" }, callFor("work", plan === undefined ? {} : { plan }))
  await assert.rejects(() => commitWith(undefined), /PLAN_INVALID: the stored plan is not the preview plan_channel_invite answered/)
  await assert.rejects(() => commitWith({ ...preview, method: "channel_invite_typo" }), /PLAN_INVALID:/)
  await assert.rejects(() => commitWith({ ...preview, output: { ...preview.output, channel_id: "D0AAKAI001" } }), /PLAN_INVALID:/)
  await assert.rejects(() => commitWith({ ...preview, output: { ...preview.output, invited: [] } }), /PLAN_INVALID:/)
  await assert.rejects(() => commitWith({ ...preview, output: { ...preview.output, invited: ["not-a-user"] } }), /PLAN_INVALID:/)
  await assert.rejects(() => commitWith({ ...preview, output: undefined }), /PLAN_INVALID:/)
  assert.deepEqual(fake.invites, [])
})

test("through the contract's act door, slack.channel-invite previews the channel and the people", async () => {
  const outcome = await actPreview(createFakeProvider(), "slack.channel-invite", { account: "work", channel: WORK_PUBLIC, users: [KAI, JORDAN] })
  assert.ok(outcome.ok && outcome.phase === "preview", outcome.ok ? "" : outcome.failure.message)
  assert.equal(outcome.preview.method, "channel_invite")
  assert.deepEqual(outcome.preview.output, { account: "work", channel_id: WORK_PUBLIC, invited: [KAI, JORDAN], trust: "untrusted" })
  assert.deepEqual(outcome.preview.reaches, [{ id: `slack:${WORK_PUBLIC}`, label: "#research, 3 members" }])
  assert.deepEqual(outcome.called, ["plan_channel_invite"], "the preview never calls the commit")
})

test("through the register, channel_invite takes only the planId, invites exactly the planned people, and replays the first result", async () => {
  const fake = createFakeProvider()
  const plugin = await registered(fake)
  try {
    const preview = (await plugin.call("plan_channel_invite", { account: "work", channel: WORK_PUBLIC, users: [KAI] })) as { readonly planId: string }
    const receipt = await plugin.call("channel_invite", { planId: preview.planId })
    assert.deepEqual(receipt, { account: "work", channel_id: WORK_PUBLIC, invited: [KAI], trust: "untrusted" })
    assert.deepEqual(await plugin.call("channel_invite", { planId: preview.planId }), receipt, "a plan that already completed answers its first result")
    await assert.rejects(() => plugin.call("channel_invite", { planId: "plan_never_issued" }), /PLAN_INVALID:/)
    assert.deepEqual(fake.invites, [{ alias: "work", channel: WORK_PUBLIC, users: [KAI] }], "the commit invites once")
    assert.deepEqual(plugin.asked.map((ask) => ask.action), ["slack.plan_channel_invite", "slack.channel_invite", "slack.channel_invite"], "the replay asks again and the register answers it from the record")
  } finally {
    await plugin.dispose()
  }
})

test("channel_invite asks at every level but read-only, where it is off", () => {
  const rule = (level: "all" | "ask-changes" | "read-only") => evaluate(rulesFor(manifest, level, ["work", "personal"]), "slack.channel_invite")
  assert.equal(rule("all"), "allow", "a share runs by default under all")
  assert.equal(rule("ask-changes"), "ask")
  assert.equal(rule("read-only"), "deny", "read-only refuses every write")
})
