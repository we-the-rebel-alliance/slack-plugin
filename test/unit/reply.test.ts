/**
 * The reply action: its declaration, the preview that shows exactly what will be posted, and the commit that posts it.
 *
 * The preview verifies the signed-in principal with `auth.test` and writes nothing. The commit posts through
 * `chat.postMessage` as the plan's account, after checking the permalink names that account's workspace and the same
 * verified workspace and user still hold.
 */
import assert from "node:assert/strict"
import { test } from "node:test"
import { AGENT_LINE } from "../../src/handlers/attribution.ts"
import { REPLY_OUTPUT } from "../../src/handlers/reply.ts"
import { manifest } from "../../src/manifest.ts"
import { actPreview } from "../support/act.ts"
import { callFor, fakeTable, handlersWith, recordingBus, testAccountEvents } from "../support/context.ts"
import { createFakeProvider, REPLY_TS, WORK, type Posted } from "../support/fake.ts"

const WORK_MENTION = "https://acme.slack.com/archives/C0AAWORK01/p1795081200000500"
const WORK_THREAD_REPLY = "https://acme.slack.com/archives/C0AAWORK01/p1795081300000600?thread_ts=1795081200.000500&cid=C0AAWORK01"
const REPLY_TEXT = "Thanks, I will look at the notes today."
/** What `reply` posts: the person's words and the line that says an agent sent it. */
const POSTED_TEXT = `${REPLY_TEXT}\n\n${AGENT_LINE}`

/** A preview's answer, as the handlers and the register see it. */
interface Preview {
  readonly method: string
  readonly output: Record<string, unknown>
  readonly reaches: { readonly id: string; readonly label?: string }[]
  readonly changes: readonly string[]
  readonly cost: unknown
  readonly trust: string
  readonly workspace: string
}

const previewOf = async (table = fakeTable(), permalink: string = WORK_MENTION, text: string = REPLY_TEXT, account = "work"): Promise<Preview> =>
  (await table["plan_reply"]!.run({ permalink, text }, callFor(account))) as Preview

const commitOf = (table: ReturnType<typeof handlersWith>, preview: unknown, options: { readonly account?: string; readonly bus?: ReturnType<typeof recordingBus>["bus"] } = {}) =>
  table["reply"]!.run({ planId: "plan_fixture_reply_1" }, callFor(options.account ?? "work", { plan: preview, ...(options.bus === undefined ? {} : { bus: options.bus }) }))

test("the manifest declares slack.reply, previewed by plan_reply and committed by reply", () => {
  const action = manifest.actions.find((entry) => entry.id === "slack.reply")
  assert.ok(action !== undefined, "slack.reply is declared")
  assert.deepEqual(action.effects, ["notify"])
  assert.equal(action.preview, "plan_reply")
  assert.equal(action.commit, "reply")
  assert.deepEqual(action.input["required"], ["permalink", "text"])
  assert.equal((action.input["properties"] as Record<string, unknown>)["text"] !== undefined, true, "the text is an input")
  assert.deepEqual(action.output, REPLY_OUTPUT, "the action's output is the commit's own schema")

  const preview = manifest.methods["plan_reply"]
  assert.equal(preview?.class, "read", "a preview writes nothing")
  assert.equal(preview?.plans, true)
  assert.equal(preview?.accounts, "optional")

  const commit = manifest.methods["reply"]
  assert.equal(commit?.class, "send", "a reply reaches other people")
  assert.equal(commit?.commits, "plan_reply")
  assert.equal(commit?.effect, undefined, "the commit follows the access setting and rules")
  assert.deepEqual(commit?.operations, ["auth.test", "chat.postMessage"])
})

test("plan_reply shows the conversation, the thread and the exact text, verifies the principal and writes nothing", async () => {
  const fake = createFakeProvider()
  let identities = 0
  const table = handlersWith({
    ...fake,
    identity: async (...args) => {
      identities += 1
      return fake.identity(...args)
    },
    postMessage: async () => Promise.reject(new Error("the preview posted a message")),
  })
  const preview = await previewOf(table, WORK_MENTION, "  Thanks, I will look at the notes today.  ")
  assert.equal(preview.method, "reply")
  assert.deepEqual(preview.output, {
    account: "work",
    channel_id: "C0AAWORK01",
    thread_ts: "1795081200.000500",
    text: POSTED_TEXT,
    trust: "untrusted",
  })
  assert.ok(preview.output["text"]!.toString().endsWith(AGENT_LINE), "the preview shows the line that says an agent sent it")
  assert.deepEqual(preview.reaches, [{ id: "slack:C0AAWORK01", label: "#research, 3 members" }])
  assert.match(preview.changes[0]!, /#research, 3 members/)
  assert.ok(preview.changes.some((line) => line.includes(REPLY_TEXT)), "the preview changes include the reply text")
  assert.equal(preview.trust, "untrusted")
  assert.equal(preview.workspace, "acme.slack.com")
  assert.equal(identities, 1, "the preview verifies the signed-in principal")
  assert.equal(fake.posts.length, 0, "the preview posts nothing")
})

test("plan_reply names the person in a direct message and warns on broadcast mentions", async () => {
  const table = fakeTable()
  const dm = await previewOf(table, "https://acme.slack.com/archives/D0AAKAI001/p1795065000000400", "Got it, thanks.")
  assert.deepEqual(dm.reaches, [{ id: "slack:U0AAKAI001", label: "Kai Mensah (direct message)" }])
  assert.match(dm.changes[0]!, /the direct message with Kai Mensah/)
  const mention = await previewOf(table, WORK_MENTION, "<!channel> Please check the runbook.")
  assert.equal(mention.changes[0], "Calls everyone in #research, 3 members (@channel).")
  assert.ok(mention.changes.some((line) => line.includes("Please check the runbook.")))
})

test("through the contract's act door, plan_reply's preview keeps the action's output schema", async () => {
  const outcome = await actPreview(createFakeProvider(), "slack.reply", { account: "work", permalink: WORK_MENTION, text: REPLY_TEXT })
  assert.ok(outcome.ok && outcome.phase === "preview", outcome.ok ? "" : outcome.failure.message)
  assert.deepEqual(outcome.preview.output, { account: "work", channel_id: "C0AAWORK01", thread_ts: "1795081200.000500", text: POSTED_TEXT, trust: "untrusted" })
})

test("plan_reply targets a thread reply's own thread", async () => {
  const preview = await previewOf(fakeTable(), WORK_THREAD_REPLY)
  assert.equal(preview.output["channel_id"], "C0AAWORK01")
  assert.equal(preview.output["thread_ts"], "1795081200.000500")
})

test("plan_reply refuses a permalink that is not a Slack message, and an empty text", async () => {
  const table = fakeTable()
  const refuses = (permalink: string, text = REPLY_TEXT) => table["plan_reply"]!.run({ permalink, text }, callFor("work"))
  await assert.rejects(() => refuses("not a url"), /INPUT_INVALID: the permalink is not a URL/)
  await assert.rejects(() => refuses("http://acme.slack.com/archives/C0AAWORK01/p1795081200000500"), /INPUT_INVALID: the permalink is not an https address/)
  await assert.rejects(() => refuses("https://acme.example.com/archives/C0AAWORK01/p1795081200000500"), /INPUT_INVALID: the permalink is not an https address/)
  await assert.rejects(() => refuses("https://acme.slack.com/channels/C0AAWORK01"), /INPUT_INVALID: the permalink does not name a Slack message/)
  await assert.rejects(() => refuses("https://acme.slack.com/archives/C0AAWORK01/p12"), /INPUT_INVALID: the permalink does not name a Slack message/)
  await assert.rejects(() => refuses("https://acme.slack.com/archives/C0AAWORK01/p1795081200000500?thread_ts=nope"), /INPUT_INVALID: the permalink's thread_ts/)
  await assert.rejects(() => refuses("https://acme.slack.com/archives/C0AAWORK01/p1795081200000500?thread_ts=1795081200.000500&cid=D0AAKAI001"), /INPUT_INVALID: the permalink names two conversations/)
  await assert.rejects(() => refuses(WORK_MENTION, "   "), /INPUT_INVALID: the reply's text is empty/)
  await assert.rejects(() => refuses(WORK_MENTION, "x".repeat(40_001)), /INPUT_INVALID: the reply's text is 40001 characters/)
})

test("plan_reply refuses a reply that only fits Slack's limit without the agent line", async () => {
  const table = fakeTable()
  const words = "x".repeat(40_000 - AGENT_LINE.length + 1)
  await assert.rejects(() => previewOf(table, WORK_MENTION, words), /INPUT_INVALID: the reply's text is 40003 characters with the line that says an agent sent it/)
})

test("a profile that turns the agent line off posts only the person's words", async () => {
  const fake = createFakeProvider()
  const profiles = [
    { alias: "work", profile: { attribution: false } },
    { alias: "personal", profile: {} },
  ]
  const table = handlersWith(fake, [], testAccountEvents(), profiles)
  const preview = await previewOf(table)
  assert.equal(preview.output["text"], REPLY_TEXT, "the preview shows exactly what will be posted")
  await commitOf(table, preview)
  assert.deepEqual(fake.posts, [{ alias: "work", channel: "C0AAWORK01", threadTs: "1795081200.000500", text: REPLY_TEXT }] satisfies Posted[])
  const personal = await previewOf(handlersWith(createFakeProvider(), [], testAccountEvents(), profiles), "https://ana-home.slack.com/archives/D0BBROWAN1/p1794942300000100", REPLY_TEXT, "personal")
  assert.equal(personal.output["text"], POSTED_TEXT, "another alias keeps the line")
})

test("reply posts the previewed words in the previewed conversation and thread, and answers the reply's ts and permalink", async () => {
  const fake = createFakeProvider()
  const table = handlersWith(fake)
  const preview = await previewOf(table)
  const { bus, emitted } = recordingBus()
  const receipt = (await commitOf(table, preview, { bus })) as Record<string, unknown>
  assert.deepEqual(fake.posts, [{ alias: "work", channel: "C0AAWORK01", threadTs: "1795081200.000500", text: POSTED_TEXT }] satisfies Posted[])
  assert.deepEqual(receipt, {
    account: "work",
    channel_id: "C0AAWORK01",
    thread_ts: "1795081200.000500",
    text: POSTED_TEXT,
    ts: REPLY_TS,
    permalink: `https://acme.slack.com/archives/C0AAWORK01/p${REPLY_TS.replace(".", "")}?thread_ts=1795081200.000500&cid=C0AAWORK01`,
    trust: "untrusted",
  })
  assert.deepEqual(emitted, [
    { event: "changed", data: { capability: "slack.workspace", account: "work", reason: "reply" } },
    { event: "changed", data: { capability: "slack.direct", account: "work", reason: "reply" } },
  ])
})

test("reply refuses a plan from another account or workspace, and a tampered plan, before it posts", async () => {
  const fake = createFakeProvider()
  const table = handlersWith(fake)
  const preview = await previewOf(table)
  await assert.rejects(() => commitOf(table, preview, { account: "personal" }), /ACCOUNT_MISMATCH: the reply was planned for the Slack account "work", and this commit is for "personal"/)
  await assert.rejects(
    () => commitOf(table, { ...preview, output: { ...preview.output, account: "personal" } }, { account: "personal" }),
    /ACCOUNT_MISMATCH: the permalink is from the Slack workspace acme\.slack\.com/,
  )
  await assert.rejects(() => commitOf(table, { ...preview, team: "T0BBPERS01" }), /ACCOUNT_MISMATCH: the reply was planned in the Slack workspace T0BBPERS01/)
  await assert.rejects(() => commitOf(table, { ...preview, author: "U0AAKAI001" }), /PERMISSION_DENIED: the account is now signed in as another Slack user/)
  assert.deepEqual(fake.posts, [])
})

test("plan_reply refuses a permalink from a similar-named workspace, and a tampered plan cannot cross both workspace checks", async () => {
  const fake = createFakeProvider()
  const provider = {
    ...fake,
    identity: async (alias: string, signal?: AbortSignal, sessionID?: string) => {
      const identity = await fake.identity(alias, signal, sessionID)
      return alias === "personal" ? { ...identity, host: "acme-home.slack.com" } : identity
    },
  }
  const table = handlersWith(provider)
  const personalLink = "https://acme-home.slack.com/archives/D0BBROWAN1/p1794942300000100"
  await assert.rejects(
    () => previewOf(table, personalLink, REPLY_TEXT, "work"),
    /ACCOUNT_MISMATCH: the permalink is from the Slack workspace acme-home\.slack\.com, and the account "work" is signed in to acme\.slack\.com/,
  )
  await assert.rejects(
    () => previewOf(table, WORK_MENTION, REPLY_TEXT, "personal"),
    /ACCOUNT_MISMATCH: the permalink is from the Slack workspace acme\.slack\.com, and the account "personal" is signed in to acme-home\.slack\.com/,
  )
  const personal = await previewOf(table, personalLink, REPLY_TEXT, "personal")
  assert.equal(personal.workspace, "acme-home.slack.com")
  const work = await previewOf(table, WORK_MENTION, REPLY_TEXT, "work")
  // Even if the stored account and workspace are edited to the personal alias and its similar host, the verified team
  // and user still refuse the plan.
  const tampered = { ...work, workspace: "acme-home.slack.com", output: { ...work.output, account: "personal" } }
  await assert.rejects(() => commitOf(table, tampered, { account: "personal" }), /ACCOUNT_MISMATCH: the reply was planned in the Slack workspace T0AAWORK01/)
  await assert.rejects(() => commitOf(table, work, { account: "personal" }), /ACCOUNT_MISMATCH: the reply was planned for the Slack account "work"/)
  assert.deepEqual(fake.posts, [])
})

test("reply refuses a success answer that names another conversation than the planned thread", async () => {
  const fake = createFakeProvider()
  const table = handlersWith({
    ...fake,
    postMessage: async (alias, input) => {
      fake.posts.push({ alias, channel: "G0AAWORK02", ...(input.threadTs === undefined ? {} : { threadTs: input.threadTs }), text: input.text })
      return { channel: "G0AAWORK02", ts: REPLY_TS }
    },
  })
  const preview = await previewOf(table)
  await assert.rejects(
    () => commitOf(table, preview),
    /UNAVAILABLE: Slack answered the conversation G0AAWORK02, not the planned C0AAWORK01/,
    "the reply reports an uncertain wrong-conversation answer instead of a successful receipt",
  )
})

test("reply refuses a missing workspace host at preview and revalidates the host at commit", async () => {
  const fake = createFakeProvider()
  let host: string | undefined
  const table = handlersWith({
    ...fake,
    identity: async (alias, signal, sessionID) => {
      const identity = await fake.identity(alias, signal, sessionID)
      if (host === undefined) {
        const { host: _host, ...withoutHost } = identity
        return withoutHost
      }
      return { ...identity, host }
    },
  })
  await assert.rejects(
    () => previewOf(table),
    /ACCOUNT_MISMATCH: the account "work" has no verified Slack workspace address, so the permalink's workspace acme\.slack\.com cannot be verified/,
  )
  assert.deepEqual(fake.posts, [], "no preview or post happens when no workspace host is verified")

  host = "acme.slack.com"
  const preview = await previewOf(table)
  host = undefined
  await assert.rejects(
    () => commitOf(table, preview),
    /ACCOUNT_MISMATCH: the account "work" has no verified Slack workspace address, so the permalink's workspace acme\.slack\.com cannot be verified/,
    "a commit refuses when the sign-in no longer names a workspace host",
  )
  host = "acme-home.slack.com"
  await assert.rejects(
    () => commitOf(table, preview),
    /ACCOUNT_MISMATCH: the permalink is from the Slack workspace acme\.slack\.com, and the account "work" is signed in to acme-home\.slack\.com/,
    "a commit revalidates the host after the preview",
  )
  host = "acme.other.slack.com"
  await assert.rejects(
    () => commitOf(table, preview),
    /ACCOUNT_MISMATCH: the account "work" has no verified Slack workspace address/,
    "an arbitrary Slack DNS suffix is not a validated workspace host",
  )
  assert.deepEqual(fake.posts, [], "no rejected preview or commit posted")
})

test("targetOf refuses arbitrary Slack DNS suffixes and accepts the enterprise form of the same workspace", async () => {
  await assert.rejects(
    () => previewOf(fakeTable(), "https://acme.other.slack.com/archives/C0AAWORK01/p1795081200000500"),
    /INPUT_INVALID: the permalink is not an https address on a Slack workspace/,
  )
  const table = handlersWith({
    ...createFakeProvider(),
    identity: async () => ({ ...WORK.identity, host: "acme.enterprise.slack.com" }),
  })
  const preview = await previewOf(table, WORK_MENTION)
  assert.equal(preview.workspace, "acme.slack.com")
})

test("reply refuses a provider answer without a valid message timestamp", async () => {
  for (const ts of ["not-a-ts", "", undefined]) {
    const fake = createFakeProvider()
    const table = handlersWith({
      ...fake,
      postMessage: async () => ({ channel: "C0AAWORK01", ts: ts as unknown as string }),
    })
    const preview = await previewOf(table)
    await assert.rejects(
      () => commitOf(table, preview),
      /UNAVAILABLE: Slack answered the reply without a valid message timestamp/,
      `invalid response ts ${String(ts)} is refused`,
    )
  }
})

test("reply refuses a plan that is not the preview plan_reply answered, and posts nothing", async () => {
  const fake = createFakeProvider()
  const table = handlersWith(fake)
  await assert.rejects(() => table["reply"]!.run({ planId: "plan_fixture_reply_1" }, callFor("work")), /PLAN_INVALID:/)
  await assert.rejects(() => commitOf(table, { method: "send", output: {}, workspace: "acme.slack.com" }), /PLAN_INVALID:/)
  await assert.rejects(() => commitOf(table, { method: "reply", output: { channel_id: "C0AAWORK01", thread_ts: "nope", text: REPLY_TEXT }, workspace: "acme.slack.com" }), /PLAN_INVALID:/)
  assert.deepEqual(fake.posts, [])
})

test("reply passes the provider's own refusal through", async () => {
  const fake = createFakeProvider()
  const table = handlersWith({
    ...fake,
    postMessage: async () => Promise.reject(new Error("UNAVAILABLE: Slack's chat.postMessage failed (restricted_action). Next step: Try again.")),
  })
  const preview = await previewOf(handlersWith(fake))
  await assert.rejects(() => commitOf(table, preview), /UNAVAILABLE:/)
})
