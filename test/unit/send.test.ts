/**
 * The send action: a message reaches only the person or channel it was addressed to.
 *
 * The preview resolves the conversation from the person's user id at the time of the send and names who it reaches;
 * a direct message's own `D…` id is refused at every door, because an id remembered from earlier can belong to someone
 * else. The commit takes only the plan, so the conversation cannot change between the confirmation and the post.
 */
import assert from "node:assert/strict"
import { test } from "node:test"
import { AGENT_LINE } from "../../src/handlers/attribution.ts"
import { CHANGE_LINE_LIMIT, previewTextLines } from "../../src/handlers/parties.ts"
import { SEND_INPUT, SEND_OUTPUT } from "../../src/handlers/send.ts"
import { manifest } from "../../src/manifest.ts"
import { actPreview } from "../support/act.ts"
import { callFor, handlersWith, recordingBus, testAccountEvents } from "../support/context.ts"
import { createFakeProvider, REPLY_TS, type Posted } from "../support/fake.ts"
import { registered } from "../support/register.ts"

const KAI = "U0AAKAI001"
const LEE = "U0AALEE001"
const TEXT = "The plan is attached. Can you review it by Friday?"
/** What `send` posts: the person's words and the line that says an agent sent it. */
const POSTED_TEXT = `${TEXT}\n\n${AGENT_LINE}`

/** A preview's answer, as the handlers see it. */
interface Preview {
  readonly method: string
  readonly output: Record<string, unknown>
  readonly reaches: { readonly id: string; readonly label?: string }[]
  readonly changes: readonly string[]
  readonly trust: string
  readonly team: string
}

const plan = async (table: ReturnType<typeof handlersWith>, input: Readonly<Record<string, unknown>>, account = "work"): Promise<Preview> =>
  (await table["plan_send"]!.run(input, callFor(account))) as Preview

const commit = (table: ReturnType<typeof handlersWith>, preview: unknown, options: { readonly account?: string; readonly bus?: ReturnType<typeof recordingBus>["bus"] } = {}) =>
  table["send"]!.run({ planId: "plan_fixture_send_1" }, callFor(options.account ?? "work", { plan: preview, ...(options.bus === undefined ? {} : { bus: options.bus }) }))

test("the manifest declares slack.send, previewed by plan_send and committed by send, asking at every level", () => {
  const action = manifest.actions.find((entry) => entry.id === "slack.send")
  assert.ok(action !== undefined, "slack.send is declared")
  assert.deepEqual(action.effects, ["notify"])
  assert.equal(action.preview, "plan_send")
  assert.equal(action.commit, "send")
  assert.deepEqual(action.input["required"], ["to", "text"])
  assert.deepEqual(action.output, SEND_OUTPUT, "the action's output is the commit's own schema")
  const { account: _account, ...properties } = action.input["properties"] as Record<string, unknown>
  assert.deepEqual(properties, SEND_INPUT.properties, "the action takes what the preview takes, and the account")

  const preview = manifest.methods["plan_send"]
  assert.equal(preview?.class, "read", "a preview posts and opens nothing")
  assert.equal(preview?.plans, true)
  assert.deepEqual(preview?.operations, ["auth.test", "users.info", "conversations.info", "files.info"])

  const send = manifest.methods["send"]
  assert.equal(send?.class, "send", "a message reaches other people")
  assert.equal(send?.commits, "plan_send")
  assert.equal(send?.effect, "ask", "the commit asks at every access level")
  assert.deepEqual(send?.operations, ["auth.test", "conversations.open", "conversations.info", "chat.postMessage", "files.completeUploadExternal"])
})

test("plan_send with a user id resolves the person without opening a direct message, and reaches exactly that person", async () => {
  const fake = createFakeProvider()
  const preview = await plan(handlersWith(fake), { to: KAI, text: `  ${TEXT}  ` })
  assert.equal(preview.method, "send")
  assert.deepEqual(preview.output, { account: "work", to: KAI, text: POSTED_TEXT, trust: "untrusted" })
  assert.ok(preview.output["text"]!.toString().endsWith(AGENT_LINE), "the preview shows the line that says an agent sent it")
  assert.deepEqual(preview.reaches, [{ id: `slack:${KAI}`, label: "Kai Mensah (direct message)" }])
  assert.match(preview.changes[0]!, /the direct message with Kai Mensah/)
  assert.ok(preview.changes.some((line) => line.includes(TEXT)), "the preview changes include the message text")
  assert.equal(preview.trust, "untrusted")
  assert.equal(preview.team, "T0AAWORK01")
  assert.deepEqual(fake.opened, [], "the preview opens nothing")
  assert.deepEqual(fake.posts, [], "the preview posts nothing")
})

test("through the contract's act door, the preview keeps the action's output schema and names who it reaches", async () => {
  const outcome = await actPreview(createFakeProvider(), "slack.send", { account: "work", to: KAI, text: TEXT })
  assert.ok(outcome.ok && outcome.phase === "preview", outcome.ok ? "" : outcome.failure.message)
  assert.deepEqual(outcome.preview.reaches, [{ id: `slack:${KAI}`, label: "Kai Mensah (direct message)" }])
  assert.equal(outcome.preview.method, "send")
  assert.deepEqual(outcome.called, ["plan_send"], "the preview never calls the commit")
})

test("a message for one colleague is sent to that colleague's direct message, never another's", async () => {
  const fake = createFakeProvider()
  const table = handlersWith(fake)
  const forLee = await plan(table, { to: LEE, text: TEXT })
  assert.equal(forLee.output["channel_id"], undefined, "preview does not open the direct message")
  assert.deepEqual(forLee.reaches, [{ id: `slack:${LEE}`, label: "Lee Park (direct message)" }])
  const leeReceipt = (await commit(table, forLee)) as Record<string, unknown>
  assert.equal(leeReceipt["channel_id"], "D0AALEE001")
  const forKai = await plan(table, { to: KAI, text: TEXT })
  assert.equal(forKai.output["channel_id"], undefined, "preview does not open the direct message")
  const kaiReceipt = (await commit(table, forKai)) as Record<string, unknown>
  assert.equal(kaiReceipt["channel_id"], "D0AAKAI001")
  assert.deepEqual(fake.opened, [{ alias: "work", user: LEE }, { alias: "work", user: KAI }])
})

test("a direct message's D… id is refused at every door, and nothing is opened or posted", async () => {
  const fake = createFakeProvider()
  await assert.rejects(() => plan(handlersWith(fake), { to: "D0AAKAI001", text: TEXT }), /INPUT_INVALID: to names a direct message's own id/)

  const plugin = await registered(fake)
  try {
    await assert.rejects(() => plugin.call("plan_send", { account: "work", to: "D0AAKAI001", text: TEXT }), /INPUT_INVALID: plan_send's input breaks its schema: to/)
  } finally {
    await plugin.dispose()
  }

  // The contract's act door, which a host uses for a declared action, refuses the input against the action's schema
  // before it calls the plugin.
  const outcome = await actPreview(fake, "slack.send", { account: "work", to: "D0AAKAI001", text: TEXT })
  assert.equal(outcome.ok ? undefined : outcome.failure.code, "SCHEMA_VIOLATION")
  assert.deepEqual(outcome.called, [])
  assert.deepEqual(fake.opened, [])
  assert.deepEqual(fake.posts, [])
})

test("plan_send with a channel id names the channel and how many people it reaches", async () => {
  const table = handlersWith(createFakeProvider())
  const research = await plan(table, { to: "C0AAWORK01", text: TEXT })
  assert.equal(research.output["channel_id"], "C0AAWORK01")
  assert.deepEqual(research.reaches, [{ id: "slack:C0AAWORK01", label: "#research, 3 members" }])
  const launch = await plan(table, { to: "G0AAPLAN01", text: TEXT })
  assert.deepEqual(launch.reaches, [{ id: "slack:G0AAPLAN01", label: "#launch-plans (private), 4 members" }])
})

test("plan_send refuses an archived channel, a deactivated person, an unknown person and an empty text", async () => {
  const table = handlersWith(createFakeProvider())
  await assert.rejects(() => plan(table, { to: "C0AAOLD001", text: TEXT }), /INPUT_INVALID: the conversation C0AAOLD001 is archived/)
  await assert.rejects(() => plan(table, { to: "U0AAOLD001", text: TEXT }), /INPUT_INVALID: the Slack account U0AAOLD001 is deactivated/)
  await assert.rejects(() => plan(table, { to: "U0AANOBODY", text: TEXT }), /INPUT_INVALID: Slack's users\.info refused the input \(user_not_found\)/)
  await assert.rejects(() => plan(table, { to: KAI, text: "   " }), /INPUT_INVALID: the message's text is empty/)
  await assert.rejects(() => plan(table, { to: KAI, text: "x".repeat(40_001) }), /INPUT_INVALID: the message's text is 40001 characters/)
})

test("send refuses when Slack opens a conversation that is not the person's direct message", async () => {
  const fake = createFakeProvider()
  const table = handlersWith(fake)
  const preview = await plan(table, { to: LEE, text: TEXT })
  const wrong = handlersWith({ ...fake, openDirect: async () => ({ channel: "D0AAKAI001" }) })
  await assert.rejects(() => commit(wrong, preview), /UNAVAILABLE: Slack opened a conversation that is not the direct message with U0AALEE001/)
  const named = handlersWith({ ...fake, openDirect: async () => ({ channel: "D0AALEE001", user: KAI }) })
  await assert.rejects(() => commit(named, preview), /UNAVAILABLE:/)
  assert.deepEqual(fake.posts, [])
})

test("send posts exactly the planned text in the planned conversation, and nowhere else", async () => {
  const fake = createFakeProvider()
  const table = handlersWith(fake)
  const preview = await plan(table, { to: LEE, text: TEXT })
  const { bus, emitted } = recordingBus()
  const receipt = await commit(table, preview, { bus })
  assert.deepEqual(fake.posts, [{ alias: "work", channel: "D0AALEE001", text: POSTED_TEXT }] satisfies Posted[])
  assert.deepEqual(receipt, {
    account: "work",
    to: LEE,
    channel_id: "D0AALEE001",
    text: POSTED_TEXT,
    ts: REPLY_TS,
    permalink: `https://acme.slack.com/archives/D0AALEE001/p${REPLY_TS.replace(".", "")}`,
    trust: "untrusted",
  })
  assert.deepEqual(emitted, [
    { event: "changed", data: { capability: "slack.workspace", account: "work", reason: "send" } },
    { event: "changed", data: { capability: "slack.direct", account: "work", reason: "send" } },
  ])
})

test("send shares the planned files with the planned text, showing the real Slack filename", async () => {
  const fake = createFakeProvider()
  const table = handlersWith(fake)
  const files = [{ id: "F0AAPLAN01", title: "Launch plan" }]
  const preview = await plan(table, { to: KAI, text: TEXT, files })
  assert.deepEqual(preview.output["files"], files)
  assert.match(preview.changes[1]!, /Share the file with it: launch-plan\.pdf, titled "Launch plan" \(F0AAPLAN01\)/)
  const unnamed = await plan(table, { to: KAI, text: TEXT, files: [{ id: "F0AAFILE001" }] })
  assert.match(unnamed.changes[1]!, /Share the file with it: q4-budget\.pdf \(F0AAFILE001\)/)
  const unknown = await plan(table, { to: KAI, text: TEXT, files: [{ id: "F0AAUNKNOWN" }] })
  assert.match(unknown.changes[1]!, /Share the file with it: F0AAUNKNOWN \(real name unavailable\)/)
  await commit(table, preview)
  assert.deepEqual(fake.shares, [{ alias: "work", channel: "D0AAKAI001", text: POSTED_TEXT, files }])
  assert.deepEqual(fake.posts, [])
  await assert.rejects(() => plan(table, { to: KAI, text: TEXT, files: [{ id: "F0AAPLAN01" }, { id: "F0AAPLAN01" }] }), /INPUT_INVALID: the file F0AAPLAN01 is listed twice/)
})

test("plan_send announces broadcast and user-group mentions first and shows the start and end of long text with omitted count", async () => {
  const table = handlersWith(createFakeProvider())
  const endMarker = "EXAMPLE-END-MARKER"
  const long = `<!channel> <!here> <!everyone> <!subteam^S01234567|@eng> ${"a".repeat(700)}${endMarker}`
  const preview = await plan(table, { to: "C0AAWORK01", text: long })
  assert.equal(
    preview.changes[0],
    "Calls everyone in #research, 3 members (@channel), everyone active in #research, 3 members (@here), everyone in the workspace (@everyone) and the group @eng (S01234567).",
  )
  assert.ok(preview.changes.every((line) => line.length <= 500), "every changes line stays within 500 characters")
  const textLines = preview.changes.filter((line) => line.startsWith("Text "))
  assert.ok(textLines.length >= 2, "600 chars of truncated text split across start and end lines")
  const posted = `${long}\n\n${AGENT_LINE}`
  const expectedOmitted = posted.length - 600
  assert.match(textLines[0]!, new RegExp(`^Text \\(start, 300 of ${posted.length} chars; ${expectedOmitted} chars omitted; full text in output\\): <!channel>`))
  const endLine = textLines.find((line) => line.startsWith("Text (end, last 300 of "))
  assert.ok(endLine !== undefined, "end line is present")
  assert.ok(endLine.includes(endMarker), "end line includes the end marker")
  assert.ok(endLine.endsWith(AGENT_LINE), "end line includes the end of the posted text")
  assert.equal(preview.output["text"], posted, "full text is in output")
})

test("previewTextLines keeps start, end, omitted count and output note within CHANGE_LINE_LIMIT without splitting surrogate pairs", () => {
  const oneOmitted = previewTextLines("Text", "abcde", 4)
  assert.equal(oneOmitted.length, 2)
  assert.equal(oneOmitted[0], "Text (start, 2 of 5 chars; 1 char omitted; full text in output): ab")
  assert.equal(oneOmitted[1], "Text (end, last 2 of 5 chars): de")
  assert.ok(oneOmitted.every((line) => line.length <= CHANGE_LINE_LIMIT))

  const emojiText = `START-${"😀".repeat(20)}-END`
  const emojiLines = previewTextLines("Text", emojiText, 19)
  assert.ok(emojiLines.every((line) => line.length <= CHANGE_LINE_LIMIT))
  assert.ok(emojiLines[0]!.includes("START-"))
  assert.ok(emojiLines[0]!.includes("full text in output"))
  assert.ok(emojiLines[1]!.endsWith("-END"))
  assert.ok(!emojiLines.join("").match(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/), "no lone surrogate")

  const zeroShown = previewTextLines("Text", "example", 0)
  assert.deepEqual(zeroShown, ["Text (7 chars omitted; full text in output)."])
})

test("a profile that turns the agent line off posts only the person's words", async () => {
  const fake = createFakeProvider()
  const profiles = [
    { alias: "work", profile: { attribution: false } },
    { alias: "personal", profile: {} },
  ]
  const table = handlersWith(fake, [], testAccountEvents(), profiles)
  const preview = await plan(table, { to: LEE, text: TEXT })
  assert.equal(preview.output["text"], TEXT)
  await commit(table, preview)
  assert.deepEqual(fake.posts, [{ alias: "work", channel: "D0AALEE001", text: TEXT }] satisfies Posted[])
})

test("send refuses a message that only fits Slack's limit without the agent line", async () => {
  const table = handlersWith(createFakeProvider())
  await assert.rejects(() => plan(table, { to: KAI, text: "x".repeat(40_000 - AGENT_LINE.length + 1) }), /INPUT_INVALID: the message's text is 40003 characters with the line that says an agent sent it/)
})

test("send refuses a plan from another account or workspace, a tampered plan, and a plan plan_send did not answer, and posts nothing", async () => {
  const fake = createFakeProvider()
  const table = handlersWith(fake)
  const preview = await plan(table, { to: KAI, text: TEXT })
  await assert.rejects(() => commit(table, preview, { account: "personal" }), /ACCOUNT_MISMATCH: the message was planned for the Slack account "work", and this commit is for "personal"/)
  await assert.rejects(() => commit(table, { ...preview, output: { ...preview.output, account: "personal" } }), /ACCOUNT_MISMATCH: the message was planned for the Slack account "personal", and this commit is for "work"/)
  await assert.rejects(() => commit(table, { ...preview, team: "T0BBPERS01" }), /ACCOUNT_MISMATCH: the message was planned in the Slack workspace T0BBPERS01/)
  await assert.rejects(() => commit(table, { ...preview, author: "U0AAKAI001" }), /PERMISSION_DENIED: the account is now signed in as another Slack user/)
  await assert.rejects(() => table["send"]!.run({ planId: "plan_fixture_send_1" }, callFor("work")), /PLAN_INVALID:/)
  await assert.rejects(() => commit(table, { ...preview, method: "reply" }), /PLAN_INVALID:/)
  await assert.rejects(() => commit(table, { ...preview, output: { ...preview.output, channel_id: "C0AAWORK01" } }), /PLAN_INVALID:/, "a person's plan must hold a direct message")
  await assert.rejects(() => commit(table, { ...preview, output: { ...preview.output, to: "C0AAWORK01" } }), /PLAN_INVALID:/, "a channel's plan must hold that channel")
  assert.deepEqual(fake.posts, [])
})

test("through the register, send takes only the planId, posts once, and replays the first result", async () => {
  const fake = createFakeProvider()
  const plugin = await registered(fake)
  try {
    const preview = (await plugin.call("plan_send", { account: "work", to: KAI, text: TEXT })) as { readonly planId: string }
    await assert.rejects(() => plugin.call("send", { planId: preview.planId, to: LEE }), /PLAN_INVALID:/, "the commit cannot be pointed elsewhere")
    await assert.rejects(() => plugin.call("send", { planId: "plan_nobody_made" }), /PLAN_INVALID: there is no plan/)
    const receipt = (await plugin.call("send", { planId: preview.planId })) as Record<string, unknown>
    assert.equal(receipt["channel_id"], "D0AAKAI001")
    assert.deepEqual(await plugin.call("send", { planId: preview.planId }), receipt, "a plan that already completed answers its first result")
    assert.deepEqual(fake.posts, [{ alias: "work", channel: "D0AAKAI001", text: POSTED_TEXT }] satisfies Posted[], "the commit posts once")
    assert.deepEqual(
      plugin.asked.map((ask) => ask.action),
      ["slack.plan_send", "slack.send", "slack.send"],
      "the person is asked before the post, and the replay asks again and is answered from the record",
    )
  } finally {
    await plugin.dispose()
  }
})

test("through the register, a send the person rejects posts nothing", async () => {
  const fake = createFakeProvider()
  const plugin = await registered(fake, "deny")
  try {
    await assert.rejects(() => plugin.call("plan_send", { account: "work", to: KAI, text: TEXT }))
    assert.deepEqual(fake.posts, [])
  } finally {
    await plugin.dispose()
  }
})
