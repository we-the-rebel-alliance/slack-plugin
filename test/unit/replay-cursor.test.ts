/**
 * Sweep #123 executable evidence: confirmation and replay across restart for every action, lost provider
 * responses, zero effects on decline or cancellation and in another workspace, and durable overlapping cursors
 * across fresh handler tables for events_list, mentions_list and direct_list.
 *
 * Every path runs through the contract's real register (or the real handler table) over synthetic downstream
 * workspaces; nothing talks to Slack.
 */
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { failure } from "../../src/errors.ts"
import { manifest } from "../../src/manifest.ts"
import { readOptions } from "../../src/options.ts"
import type { SlackProvider } from "../../src/provider/types.ts"
import { callFor, handlersWith } from "../support/context.ts"
import { AS_OF, createFakeProvider } from "../support/fake.ts"
import { registered } from "../support/register.ts"

const SINCE = "2026-11-17T00:00:00Z"
const KAI = "U0AAKAI001"
const WORK_MENTION = "https://acme.slack.com/archives/C0AAWORK01/p1795081200000500"

/** Preview inputs for every declared action, matching the synthetic fixture. */
const ACTION_INPUTS: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  plan_reply: { permalink: WORK_MENTION, text: "Thanks, I will look at the notes today." },
  plan_send: { to: KAI, text: "The rollout plan is ready for your review." },
  plan_delete: { permalink: "https://acme.slack.com/archives/C0AAWORK01/p1794996900000100" },
  plan_mark_read: { channel_id: "C0AAWORK01", ts: "1794996900.000100" },
  plan_channel_invite: { channel: "C0AAWORK01", users: [KAI] },
  plan_revoke: {},
  plan_react: { channel_id: "C0AAWORK01", ts: "1794996900.000100", emoji: "thumbsup" },
  plan_unreact: { channel_id: "C0AAWORK01", ts: "1794996900.000100", emoji: "thumbsup" },
  plan_edit: { permalink: "https://acme.slack.com/archives/C0AAWORK01/p1794996900000100", text: "The queue migration is on for Friday. The runbook is in the shared space." },
  plan_schedule: { to: KAI, text: "The queue switch is complete.", post_at: 1795525200 },
  plan_channel_create: { name: "project-updates", is_private: false, users: [KAI] },
  plan_canvas_create: { title: "Migration notes", content: "# Migration\n\nThe queue migration is on for Thursday." },
  plan_canvas_update: { canvas_id: "F0AACANVAS1", action: "append", content: "## Rehearsal\n\nThe rehearsal passed." },
  plan_list_create: { name: "Rollout tasks", description: "Tasks for the queue migration." },
  plan_list_update: { list_id: "F0AALIST001", name: "Rollout tasks and owners" },
  plan_list_record_add: { list_id: "F0AALIST001", fields: { task: "Watch the lag", owner: KAI } },
  plan_list_record_update: { list_id: "F0AALIST001", record_id: "Rec0AARECORD1", fields: { task: "Watch the lag after the switch" } },
  plan_file_upload_url: { filename: "runbook.md", length: 2048 },
  plan_schedule_delete: { channel_id: "C0AAWORK01", scheduled_id: "Q0AASCHED01" },
  plan_channel_topic: { channel: "C0AAWORK01", topic: "Queue migration in progress" },
  plan_channel_archive: { channel: "C0AAWORK01" },
}

type Fake = ReturnType<typeof createFakeProvider>
type RegisteredPlugin = Awaited<ReturnType<typeof registered>>

/** Count every write the synthetic provider observed; DM opens are counted separately. */
function writes(fake: Fake, revoked: readonly string[]): number {
  return (
    fake.marks.length +
    fake.posts.length +
    fake.invites.length +
    fake.shares.length +
    fake.deletes.length +
    fake.edits.length +
    fake.scheduled.length +
    fake.reactions.length +
    fake.topics.length +
    fake.archived.length +
    fake.deletedScheduled.length +
    fake.invoked.length +
    revoked.length
  )
}

/** DM opens are a distinct provider call from the message write; keep the two counts apart. */
function dmOpens(fake: Fake): number {
  return fake.opened.length
}

function failureCode(error: unknown): string | undefined {
  return (error as { readonly data?: { readonly code?: string } }).data?.code
}

test("all 21 actions deny decline and cancellation with zero effects, then approve and replay one effect across restart", async () => {
  const root = mkdtempSync(join(tmpdir(), "slack-replay-all-"))
  try {
    assert.equal(manifest.actions.length, 21)
    for (const [index, action] of manifest.actions.entries()) {
      const fake = createFakeProvider({ asOf: AS_OF })
      const revoked: string[] = []
      const directory = join(root, `action-${index}`)
      mkdirSync(directory, { recursive: true })
      const executionPath = join(directory, "execution.sqlite")
      const actionName = `slack.${action.commit}`
      let deny = false
      const options = {
        rules: [{ action: actionName, resource: "*", effect: "ask" as const }],
        denyWhen: (gate: { readonly action: string }) => deny && gate.action === actionName,
        executionPath,
        revokeAccount: async (alias: string) => {
          revoked.push(alias)
        },
      }
      const input = { account: "work", ...ACTION_INPUTS[action.preview]! }
      let first: RegisteredPlugin = await registered(fake, "allow", options)
      let firstResult: unknown
      try {
        const preview = (await first.call(action.preview, input)) as { readonly planId?: unknown; readonly method?: unknown }
        assert.equal(typeof preview.planId, "string", `${action.id} preview answers a planId`)
        assert.equal(preview.method, action.commit, `${action.id} preview names its commit`)
        assert.equal(writes(fake, revoked), 0, `${action.id} preview wrote nothing`)
        assert.equal(dmOpens(fake), 0, `${action.id} preview opened no direct message`)

        deny = true
        await assert.rejects(
          () => first.callRpc(action.commit, { planId: preview.planId }),
          (error: unknown) => failureCode(error) === "PERMISSION_DENIED",
          `${action.id} declined ask refuses`,
        )
        deny = false
        assert.equal(writes(fake, revoked), 0, `${action.id} decline left zero effects`)
        assert.equal(dmOpens(fake), 0, `${action.id} decline opened no direct message`)

        const cancelled = new AbortController()
        cancelled.abort()
        await assert.rejects(
          () => first.callRpc(action.commit, { planId: preview.planId }, {}, { signal: cancelled.signal }),
          (error: unknown) => failureCode(error) === "UNAVAILABLE",
          `${action.id} cancellation refuses`,
        )
        assert.equal(writes(fake, revoked), 0, `${action.id} cancellation left zero effects`)
        assert.equal(dmOpens(fake), 0, `${action.id} cancellation opened no direct message`)

        const expectedOpens = action.commit === "send" || action.commit === "schedule" ? 1 : 0
        firstResult = await first.callRpc(action.commit, { planId: preview.planId })
        assert.equal(writes(fake, revoked), 1, `${action.id} approved commit made exactly one write`)
        assert.equal(dmOpens(fake), expectedOpens, `${action.id} approved commit opened the expected number of direct messages`)
        const replay = await first.callRpc(action.commit, { planId: preview.planId })
        assert.deepEqual(replay, firstResult, `${action.id} same-process replay returns the first result`)
        assert.equal(writes(fake, revoked), 1, `${action.id} same-process replay made no new write`)
        assert.equal(dmOpens(fake), expectedOpens, `${action.id} same-process replay opened no new direct message`)

        await first.dispose()
        first = undefined as unknown as RegisteredPlugin
        const restarted = await registered(fake, "allow", options)
        try {
          const afterRestart = await restarted.callRpc(action.commit, { planId: preview.planId })
          assert.deepEqual(afterRestart, firstResult, `${action.id} restart replay returns the first result`)
          assert.equal(writes(fake, revoked), 1, `${action.id} restart replay made no new write`)
          assert.equal(dmOpens(fake), expectedOpens, `${action.id} restart replay opened no new direct message`)
        } finally {
          await restarted.dispose()
        }
      } finally {
        if (first !== undefined) await first.dispose()
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("send and reply lose a success response safely, replay once after restart, and write zero on decline, cancellation or the other workspace", async () => {
  const root = mkdtempSync(join(tmpdir(), "slack-replay-lost-"))
  try {
    for (const action of [
      { id: "send", plan: "plan_send", commit: "send", input: { account: "work", to: KAI, text: "The rollout plan is ready for your review." }, channel: "D0AAKAI001", thread: undefined },
      { id: "reply", plan: "plan_reply", commit: "reply", input: { account: "work", permalink: WORK_MENTION, text: "Thanks, I will look at the notes today." }, channel: "C0AAWORK01", thread: "1795081200.000500" },
    ] as const) {
      const directory = join(root, action.id)
      mkdirSync(directory, { recursive: true })
      const executionPath = join(directory, "execution.sqlite")
      const base = createFakeProvider({ asOf: AS_OF })
      let loseResponse = true
      const provider: SlackProvider = {
        ...base,
        postMessage: async (alias, input, signal, sessionID) => {
          const posted = await base.postMessage(alias, input, signal, sessionID)
          if (loseResponse) throw failure("UNAVAILABLE", "the response was lost after Slack accepted it", "Check Slack before retrying.")
          return posted
        },
      }
      const options = {
        rules: [{ action: `slack.${action.commit}`, resource: "*", effect: "ask" as const }],
        executionPath,
      }
      let plugin: RegisteredPlugin | undefined = await registered(provider, "allow", options)
      try {
        const preview = (await plugin.call(action.plan, action.input)) as { readonly planId: string }
        const cancelled = new AbortController()
        cancelled.abort()
        await assert.rejects(
          () => plugin!.callRpc(action.commit, { planId: preview.planId }, {}, { signal: cancelled.signal }),
          (error: unknown) => failureCode(error) === "UNAVAILABLE",
        )
        assert.equal(base.posts.length, 0, `${action.id} cancelled ask posted nothing`)
        assert.equal(base.opened.length, 0, `${action.id} cancelled ask opened no direct message`)

        let deny = true
        await plugin.dispose()
        plugin = await registered(provider, "allow", { ...options, denyWhen: (gate) => deny && gate.action === `slack.${action.commit}` })
        await assert.rejects(
          () => plugin!.callRpc(action.commit, { planId: preview.planId }),
          (error: unknown) => failureCode(error) === "PERMISSION_DENIED",
        )
        assert.equal(base.posts.length, 0, `${action.id} declined ask posted nothing`)
        assert.equal(base.opened.length, 0, `${action.id} declined ask opened no direct message`)
        deny = false

        // The provider applied the write but its success response was lost: the plan becomes uncertain and is never re-run.
        await assert.rejects(
          () => plugin!.callRpc(action.commit, { planId: preview.planId }),
          (error: unknown) => failureCode(error) === "UNAVAILABLE",
          `${action.id} reports a lost success response as UNAVAILABLE`,
        )
        assert.equal(base.posts.length, 1, `${action.id} applied exactly one write before the lost response`)
        assert.deepEqual(base.posts, [
          {
            alias: "work",
            channel: action.channel,
            ...(action.thread === undefined ? {} : { threadTs: action.thread }),
            text: `${String(action.input.text)}\n\n_Sent by an agent on your behalf._`,
          },
        ])
        assert.equal(base.posts.some((post) => post.alias === "personal"), false, `${action.id} wrote nothing in the other workspace`)
        assert.equal(base.opened.length, action.id === "send" ? 1 : 0, `${action.id} DM open count is tracked apart from the write`)
        await assert.rejects(
          () => plugin!.callRpc(action.commit, { planId: preview.planId }),
          (error: unknown) => failureCode(error) === "PLAN_USED",
          `${action.id} refuses to retry an uncertain plan`,
        )
        await plugin.dispose()
        plugin = await registered(provider, "allow", options)
        await assert.rejects(
          () => plugin!.callRpc(action.commit, { planId: preview.planId }),
          (error: unknown) => failureCode(error) === "PLAN_USED",
          `${action.id} still refuses the uncertain plan after restart`,
        )
        assert.equal(base.posts.length, 1, `${action.id} restart did not repeat the write`)
        assert.equal(base.opened.length, action.id === "send" ? 1 : 0, `${action.id} restart did not repeat the DM open`)

        // A fresh plan succeeds exactly once, replays its stored receipt after restart, and never writes in the other workspace.
        loseResponse = false
        const freshInput = { ...action.input }
        const fresh = (await plugin.call(action.plan, freshInput)) as { readonly planId: string }
        const receipt = await plugin.callRpc(action.commit, { planId: fresh.planId })
        assert.equal(base.posts.length, 2, `${action.id} fresh approved plan wrote once`)
        assert.equal(base.opened.length, action.id === "send" ? 2 : 0, `${action.id} fresh approved plan opened its DM once`)
        const workPosts = base.posts.filter((post) => post.alias === "work")
        assert.equal(workPosts.length, 2)
        assert.equal(workPosts[1]?.channel, action.channel)
        assert.equal(workPosts[1]?.threadTs, action.thread)
        assert.equal(receipt !== undefined, true)
        await plugin.dispose()
        plugin = await registered(provider, "allow", options)
        const replayed = await plugin.callRpc(action.commit, { planId: fresh.planId })
        assert.deepEqual(replayed, receipt, `${action.id} receipt survives restart`)
        assert.equal(base.posts.length, 2, `${action.id} restart replay wrote nothing`)
        assert.equal(base.opened.length, action.id === "send" ? 2 : 0, `${action.id} restart replay opened no direct message`)
        assert.equal(base.posts.some((post) => post.alias === "personal"), false, `${action.id} never wrote in the other workspace`)
      } finally {
        if (plugin !== undefined) await plugin.dispose()
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("events_list resumes an explicit scope across fresh tables, a same-ts tie and a new message without gaps", async () => {
  const t0 = "1795000000.000100"
  const t2 = "1795000002.000100"
  const t3 = "1795000003.000100"
  const cMessages = [
    { ts: t0, user: KAI, name: "Kai Mensah", text: "c one" },
    { ts: t2, user: KAI, name: "Kai Mensah", text: "c two" },
  ]
  const gMessages = [
    { ts: t0, user: KAI, name: "Kai Mensah", text: "g tie" },
    { ts: t2, user: KAI, name: "Kai Mensah", text: "g two" },
  ]
  const base = createFakeProvider({ asOf: AS_OF })
  const provider: SlackProvider = {
    ...base,
    readChannel: async (_alias, input) => {
      const pool = input.channel_id === "C0AAWORK01" ? cMessages : input.channel_id === "G0AAWORK02" ? gMessages : []
      const oldest = input.oldest === undefined ? 0 : Number(input.oldest)
      return { messages: pool.filter((message) => Number(message.ts) > oldest) }
    },
  }
  const read = (table: ReturnType<typeof handlersWith>, input: Readonly<Record<string, unknown>>) =>
    table["events_list"]!.run(
      { source: "workspace", since: SINCE, scope: { channels: ["C0AAWORK01", "G0AAWORK02"] }, limit: 1, ...input },
      callFor("work"),
    ) as Promise<{ readonly events: readonly { readonly external_id: string }[]; readonly cursor: string; readonly more: boolean }>

  const first = await read(handlersWith(provider), {})
  assert.deepEqual(first.events.map((event) => event.external_id), [`C0AAWORK01:${t0}`])
  assert.equal(first.more, true)

  cMessages.push({ ts: t3, user: KAI, name: "Kai Mensah", text: "c three" })
  const second = await read(handlersWith(provider), { cursor: first.cursor, limit: 3 })
  assert.deepEqual(second.events.map((event) => event.external_id), [`G0AAWORK02:${t0}`, `C0AAWORK01:${t2}`, `G0AAWORK02:${t2}`])
  assert.equal(second.more, true)

  const third = await read(handlersWith(provider), { cursor: second.cursor, limit: 3 })
  assert.deepEqual(third.events.map((event) => event.external_id), [`C0AAWORK01:${t3}`])
  assert.equal(third.more, false)
  const fourth = await read(handlersWith(provider), { cursor: third.cursor, limit: 3 })
  assert.deepEqual(fourth.events, [])
  assert.equal(fourth.more, false)
})

test("events_list auto-discovery compact cursor resumes across fresh tables and overlapping pages", async () => {
  const t0 = "1795000000.000100"
  const t2 = "1795000002.000100"
  const t4 = "1795000004.000100"
  const cMessages = [
    { ts: t0, user: KAI, name: "Kai Mensah", text: "c one" },
    { ts: t2, user: KAI, name: "Kai Mensah", text: "c two" },
  ]
  const gMessages = [
    { ts: t0, user: KAI, name: "Kai Mensah", text: "g one" },
    { ts: t2, user: KAI, name: "Kai Mensah", text: "g two" },
  ]
  const base = createFakeProvider({ asOf: AS_OF })
  const provider: SlackProvider = {
    ...base,
    listChannels: async () => ({ options: [{ id: "C0AAWORK01", label: "research" }, { id: "G0AAWORK02", label: "leadership" }], truncated: false }),
    readChannel: async (_alias, input) => {
      const pool = input.channel_id === "C0AAWORK01" ? cMessages : input.channel_id === "G0AAWORK02" ? gMessages : []
      const oldest = input.oldest === undefined ? 0 : Number(input.oldest)
      return { messages: pool.filter((message) => Number(message.ts) > oldest) }
    },
  }
  const options = readOptions({ accounts: { work: {}, personal: {} }, events: {} })
  const read = (table: ReturnType<typeof handlersWith>, input: Readonly<Record<string, unknown>>) =>
    table["events_list"]!.run({ source: "workspace", since: SINCE, ...input }, callFor("work")) as Promise<{
      readonly events: readonly { readonly external_id: string }[]
      readonly cursor: string
      readonly more: boolean
    }>

  const first = await read(handlersWith(provider, [], undefined, undefined, options), { limit: 2 })
  assert.deepEqual(first.events.map((event) => event.external_id), [`C0AAWORK01:${t0}`, `C0AAWORK01:${t2}`])
  assert.equal(first.more, true)

  gMessages.push({ ts: t4, user: KAI, name: "Kai Mensah", text: "g three" })
  const second = await read(handlersWith(provider, [], undefined, undefined, options), { cursor: first.cursor, limit: 3 })
  assert.deepEqual(second.events.map((event) => event.external_id), [`G0AAWORK02:${t0}`, `G0AAWORK02:${t2}`, `G0AAWORK02:${t4}`])
  const third = await read(handlersWith(provider, [], undefined, undefined, options), { cursor: second.cursor, limit: 3 })
  assert.deepEqual(third.events, [])
})

test("mentions_list resumes across fresh tables, overlapping search results, a same-ts tie and a new mention", async () => {
  const t0 = "1795000000.000100"
  const t10 = "1795000010.000100"
  const items: Record<string, unknown>[] = [
    { channel_id: "C0AAWORK01", message_ts: t0, author_user_id: KAI, author_name: "Kai Mensah", content: "first mention" },
    { channel_id: "G0AAWORK02", message_ts: t0, author_user_id: KAI, author_name: "Kai Mensah", content: "tie mention" },
  ]
  const base = createFakeProvider({ asOf: AS_OF })
  let changedUser = false
  const provider: SlackProvider = {
    ...base,
    identity: async (alias, signal, sessionID) => {
      const identity = await base.identity(alias, signal, sessionID)
      return changedUser ? { ...identity, userId: KAI } : identity
    },
    search: async (_alias, input) => {
      const after = Number(input["after"] ?? "0")
      const kept = items.filter((item) => Number(item["message_ts"]) >= after)
      return { messages: kept }
    },
  }
  const read = (table: ReturnType<typeof handlersWith>, input: Readonly<Record<string, unknown>>) =>
    table["mentions_list"]!.run({ source: "mentions", since: SINCE, limit: 1, ...input }, callFor("work")) as Promise<{
      readonly events: readonly { readonly external_id: string }[]
      readonly cursor: string
      readonly more: boolean
    }>

  const first = await read(handlersWith(provider), {})
  assert.deepEqual(first.events.map((event) => event.external_id), [`C0AAWORK01:${t0}`])
  assert.equal(first.more, true)

  items.push({ channel_id: "C0AAWORK01", message_ts: t10, author_user_id: KAI, author_name: "Kai Mensah", content: "new mention" })
  const second = await read(handlersWith(provider), { cursor: first.cursor, limit: 2 })
  assert.deepEqual(second.events.map((event) => event.external_id), [`G0AAWORK02:${t0}`, `C0AAWORK01:${t10}`])
  const third = await read(handlersWith(provider), { cursor: second.cursor, limit: 2 })
  assert.deepEqual(third.events, [])
  assert.equal(third.more, false)

  changedUser = true
  await assert.rejects(
    () => read(handlersWith(provider), { cursor: first.cursor, limit: 2 }),
    (error: unknown) => (error as { readonly code?: string }).code === "CURSOR_INVALID",
    "a swapped owner under the same alias refuses a prior cursor across a fresh table",
  )
})

test("direct_list resumes across fresh tables and a 45-second overlap catches a late-indexed message without moving backwards", async () => {
  const t0 = "1795081200.000100"
  const t90 = "1795081290.000100"
  const t120 = "1795081320.000100"
  const t200 = "1795081400.000100"
  let indexed: Record<string, unknown>[] = [
    { channel_id: "D0AAKAI001", message_ts: t0, author_user_id: KAI, author_name: "Kai Mensah", content: "m1 older message" },
    { channel_id: "D0AAKAI001", message_ts: t120, author_user_id: KAI, author_name: "Kai Mensah", content: "m3 newest at first page" },
  ]
  const base = createFakeProvider({ asOf: AS_OF })
  const provider: SlackProvider = {
    ...base,
    search: async (_alias, input) => {
      if (input["query"] !== "to:me") return { messages: [] }
      const after = Number(input["after"] ?? "0")
      const kept = indexed.filter((item) => Number(item["message_ts"]) >= after)
      return { messages: [...kept].sort((a, b) => (String(a["message_ts"]) < String(b["message_ts"]) ? -1 : 1)) }
    },
  }
  const read = (table: ReturnType<typeof handlersWith>, input: Readonly<Record<string, unknown>>) =>
    table["direct_list"]!.run({ source: "direct", since: SINCE, ...input }, callFor("work")) as Promise<{
      readonly events: readonly { readonly external_id: string; readonly hash: string; readonly thread: string | null }[]
      readonly cursor: string
      readonly more: boolean
    }>

  const first = await read(handlersWith(provider), { limit: 1 })
  assert.deepEqual(first.events.map((event) => event.external_id), [`D0AAKAI001:${t0}`])
  assert.equal(first.more, true)

  const second = await read(handlersWith(provider), { cursor: first.cursor, limit: 5 })
  assert.deepEqual(second.events.map((event) => event.external_id), [`D0AAKAI001:${t120}`])
  assert.equal(second.more, false)

  indexed = [...indexed, { channel_id: "D0AAKAI001", message_ts: t90, author_user_id: KAI, author_name: "Kai Mensah", content: "m2 late-indexed message" }]
  const third = await read(handlersWith(provider), { cursor: second.cursor, limit: 5 })
  assert.deepEqual(third.events.map((event) => event.external_id), [`D0AAKAI001:${t90}`, `D0AAKAI001:${t120}`])
  const earlier = second.events[0]!
  const repeated = third.events[1]!
  assert.equal(repeated.hash, earlier.hash, "the overlapping message keeps its hash across fresh tables")
  assert.equal(repeated.thread, earlier.thread, "the overlapping message keeps its stable thread key across fresh tables")

  indexed = [...indexed, { channel_id: "D0AAKAI001", message_ts: t200, author_user_id: KAI, author_name: "Kai Mensah", content: "m4 later message" }]
  const fourth = await read(handlersWith(provider), { cursor: third.cursor, limit: 5 })
  assert.deepEqual(fourth.events.map((event) => event.external_id), [`D0AAKAI001:${t90}`, `D0AAKAI001:${t120}`, `D0AAKAI001:${t200}`])
  const fifth = await read(handlersWith(provider), { cursor: fourth.cursor, limit: 5 })
  assert.deepEqual(fifth.events.map((event) => event.external_id), [`D0AAKAI001:${t200}`])
  assert.equal(fifth.more, false)
})
