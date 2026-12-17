/**
 * The conformance fixture, recorded from the plugin's own handlers over the two synthetic workspaces.
 *
 * `fixtures/conformance.json` is committed, and a unit test compares it with what this function answers now, so the
 * recording cannot drift from the code. Set `SLACK_RECORD=1` while running that test to write it again. The data is
 * synthetic, so the kit's real-account redaction pass does not apply. The grants section is recorded test data, kept
 * from the committed file: the kit's redaction would replace every token, and its secret scan exempts only the fixture.
 */
import { readFileSync } from "node:fs"
import { eventHash } from "@we-the-rebel-alliance/plugin-contract/events"
import { redactValue } from "@we-the-rebel-alliance/plugin-contract/kit"
import type { MethodCall } from "@we-the-rebel-alliance/plugin-contract/register"
import { DEFAULT_SCOPES, READ_SCOPES } from "../../src/defaults.ts"
import { scopeMissing } from "../../src/errors.ts"
import { packageName, manifest } from "../../src/manifest.ts"
import { policyOf, shortfallFor } from "../../src/scopes.ts"
import { callFor, handlersWith } from "./context.ts"
import { AS_OF, createFakeProvider } from "./fake.ts"

/** The committed recording this recorder keeps the grants from. */
const FIXTURE = new URL("../../fixtures/conformance.json", import.meta.url)

/** A `since` the recorded cases share: every synthetic message is after it, and it does not move with the clock. */
const SINCE = "2026-11-17T00:00:00Z"

const WORK_SCOPE = { channels: ["C0AAWORK01", "D0AAKAI001"] }
const PERSONAL_SCOPE = { channels: ["D0BBROWAN1"] }
const WORK_THREAD = "slack-thread:C0AAWORK01:1794996900.000100"
const PERSONAL_THREAD = "slack-thread:D0BBROWAN1:1794942300.000100"
/** The work account's first mention, and the reply the action records. */
const REPLY_TO = "https://acme.slack.com/archives/C0AAWORK01/p1795081200000500"
const REPLY_TEXT = "Thanks, I will look at the notes today."
/** The channel and person the invite records. */
const INVITE = { channel: "C0AAWORK01", users: ["U0AAKAI001"] }
/** The conversation and message the mark-read action records. */
const MARK_READ = { channel_id: "C0AAWORK01", ts: "1794996900.000100" }
/** The person the send action records a direct message to, and the words. */
const SEND_TO = "U0AAKAI001"
const SEND_TEXT = "The rollout plan is ready for your review."
/** The work account's own message, which the delete action records removing. */
const DELETE_PERMALINK = "https://acme.slack.com/archives/C0AAWORK01/p1794996900000100"

/** The fields of a preview §8 defines, as the fixture records them. */
function previewOf(answer: unknown): Record<string, unknown> {
  const preview = answer as Readonly<Record<string, unknown>>
  return Object.fromEntries(
    Object.entries({ output: preview["output"], reaches: preview["reaches"], changes: preview["changes"], cost: preview["cost"], trust: preview["trust"] }).filter(([, value]) => value !== undefined),
  )
}

/** A refusal's message, as the handler wrote it. */
async function refusalOf(work: () => Promise<unknown>): Promise<string> {
  try {
    await work()
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
  throw new Error("expected a refusal")
}

/**
 * Every recording the kit reads: the two accounts, both sources with their pages, probes, the detail, the suggest
 * read, status, the five actions' previews and commits, and the RPC confirmation of the plugin's writes.
 */
/** Redact the personal values a fixture carries, then re-hash the events whose actors changed. */
function redacted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redacted)
  if (value === null || typeof value !== "object") return value
  const out: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) {
    out[key] = key === "label" && typeof entry === "string" ? "<redacted:personal>" : redacted(entry)
  }
  const events = (value as { readonly events?: unknown }).events
  if (Array.isArray(events) && events.length > 0) {
    out["events"] = events.map((event) => {
      const { hash: _hash, ...rest } = event as Record<string, unknown>
      return { ...rest, hash: eventHash(rest as never) }
    })
  }
  return out
}

/** The grants the committed fixture records: a host key and its five cases, kept as they are when the file is written again. */
function heldGrants(): unknown {
  try {
    return (JSON.parse(readFileSync(FIXTURE, "utf8")) as { readonly grants?: unknown }).grants
  } catch {
    return undefined
  }
}

export async function recordFixture(): Promise<Record<string, unknown>> {
  const provider = createFakeProvider({ asOf: AS_OF })
  const table = handlersWith(provider)
  const handlers = table as Record<string, { run(input: Readonly<Record<string, unknown>>, call: MethodCall): Promise<unknown> }>
  const run = (method: string, input: Readonly<Record<string, unknown>>, account = "work", plan?: unknown) =>
    handlers[method]!.run(input, callFor(account, plan === undefined ? {} : { plan }))

  const workPage = await run("events_list", { source: "workspace", since: SINCE, scope: WORK_SCOPE })
  const workCursor = (workPage as { cursor: string }).cursor
  const personalPage = await run("events_list", { source: "workspace", since: SINCE, scope: PERSONAL_SCOPE }, "personal")
  const workMentions = await run("mentions_list", { source: "mentions", since: SINCE })
  const personalMentions = await run("mentions_list", { source: "mentions", since: SINCE }, "personal")
  const workDirect = await run("direct_list", { source: "direct", since: SINCE })
  const workDirectCursor = (workDirect as { cursor: string }).cursor
  const workDirectFollowUp = await run("direct_list", { source: "direct", since: SINCE, cursor: workDirectCursor })
  const personalDirect = await run("direct_list", { source: "direct", since: SINCE }, "personal")
  const replyPreview = (await run("plan_reply", { permalink: REPLY_TO, text: REPLY_TEXT })) as {
    readonly output: unknown
    readonly reaches: unknown
    readonly changes: unknown
    readonly cost: unknown
    readonly trust: unknown
  }
  const replyCommit = await run("reply", { planId: "plan_fixture_reply_1" }, "work", replyPreview)
  const sendPreview = await run("plan_send", { to: SEND_TO, text: SEND_TEXT })
  const sendCommit = await run("send", { planId: "plan_fixture_send_1" }, "work", sendPreview)
  const deletePreview = await run("plan_delete", { permalink: DELETE_PERMALINK })
  const deleteCommit = await run("delete", { planId: "plan_fixture_delete_1" }, "work", deletePreview)
  const markReadPreview = await run("plan_mark_read", MARK_READ)
  const markReadCommit = await run("mark_read", { planId: "plan_fixture_mark_read_1" }, "work", markReadPreview)
  const invitePreview = await run("plan_channel_invite", INVITE)
  const inviteCommit = await run("channel_invite", { planId: "plan_fixture_invite_1" }, "work", invitePreview)
  const revokePreview = await run("plan_revoke", {})
  const revokeCommit = await run("revoke", { planId: "plan_fixture_revoke_1" }, "work", revokePreview)
  // The personal sign-in holds only the read scopes, so its status shows what a Read and write sign-in would add.
  const statusTable = handlersWith(createFakeProvider({ asOf: AS_OF, scopes: { personal: READ_SCOPES } }))
  const status = await statusTable["status"]!.run({}, callFor("default"))
  // A write scope the Slack app does not offer: the refusal's shortfall tells a host the app's administrator adds it.
  const offered = DEFAULT_SCOPES.filter((scope) => scope !== "chat:write")
  const refusal = scopeMissing("work", "chat:write", shortfallFor("chat:write", policyOf({ access: "write" }, offered)))

  const fixture = {
    $comment:
      "Recorded from the plugin's own handlers over two synthetic Slack workspaces, work and personal: every person, channel and message is invented. The Web API and the MCP tools are answered by test/support/fake.ts, so nothing here touched Slack.",
    plugin: packageName,
    accounts: {
      real: false,
      aliases: ["work", "personal"],
      required: { method: "events_list", code: "ACCOUNT_REQUIRED" },
      unknown: { method: "events_list", account: "nobodyhere", code: "ACCOUNT_UNKNOWN" },
      cursors: [
        {
          method: "events_list",
          account: "work",
          other: "personal",
          code: "CURSOR_INVALID",
          refuses: await refusalOf(() => run("events_list", { source: "workspace", since: SINCE, scope: WORK_SCOPE, cursor: workCursor }, "personal")),
        },
        {
          method: "direct_list",
          account: "work",
          other: "personal",
          code: "CURSOR_INVALID",
          refuses: await refusalOf(() => run("direct_list", { source: "direct", since: SINCE, cursor: workDirectCursor }, "personal")),
        },
      ],
    },
    sources: {
      "slack.workspace": {
        cases: [
          { name: "both confirmed channels of the work account", input: { source: "workspace", since: SINCE, scope: WORK_SCOPE }, expect: "page", answer: workPage },
          { name: "the page after the work cursor", input: { source: "workspace", since: SINCE, scope: WORK_SCOPE, cursor: workCursor }, expect: "empty", answer: await run("events_list", { source: "workspace", since: SINCE, scope: WORK_SCOPE, cursor: workCursor }) },
          { name: "the personal account reads its own direct message", input: { source: "workspace", since: SINCE, scope: PERSONAL_SCOPE }, expect: "page", answer: personalPage },
          {
            name: "a channel the work account cannot read",
            input: { source: "workspace", since: SINCE, scope: { channels: ["C0ZZZZZZ99"] } },
            expect: { refuses: "INPUT_INVALID" },
            refuses: await refusalOf(() => run("events_list", { source: "workspace", since: SINCE, scope: { channels: ["C0ZZZZZZ99"] } })),
          },
        ],
        probe: { input: { source: "workspace", account: "work" }, answer: await run("probe", { source: "workspace" }) },
        details: [
          { id: "slack.workspace.thread", scope: WORK_SCOPE, event: { thread: WORK_THREAD }, answer: await run("thread_read", { scope: WORK_SCOPE, fields: { thread: WORK_THREAD } }) },
          {
            id: "slack.workspace.thread",
            scope: PERSONAL_SCOPE,
            event: { thread: PERSONAL_THREAD },
            expect: { refuses: "PERMISSION_DENIED" },
            refuses: await refusalOf(() => run("thread_read", { scope: WORK_SCOPE, fields: { thread: PERSONAL_THREAD } })),
          },
        ],
        suggest: { input: { source: "slack.workspace", account: "work" }, answer: await run("channels_list", { source: "workspace" }) },
      },
      "slack.mentions": {
        cases: [
          { name: "the work account's mentions", input: { source: "mentions", since: SINCE }, expect: "page", answer: workMentions },
          { name: "the personal account's mentions", input: { source: "mentions", since: SINCE }, expect: "page", answer: personalMentions },
        ],
        probe: { input: { source: "mentions", account: "work" }, answer: await run("probe", { source: "mentions" }) },
      },
      "slack.direct": {
        cases: [
          { name: "the work account's direct messages, group messages, mentions and own replies", input: { source: "direct", since: SINCE }, expect: "page", answer: workDirect },
          { name: "the page after the work direct cursor (45-second overlap window)", input: { source: "direct", since: SINCE, cursor: workDirectCursor }, expect: "page", answer: workDirectFollowUp },
          { name: "the personal account's direct messages and own reply", input: { source: "direct", since: SINCE }, expect: "page", answer: personalDirect },
        ],
        probe: { input: { source: "direct", account: "work" }, answer: await run("probe", { source: "direct" }) },
        details: [
          { id: "slack.direct.thread", event: { thread: WORK_THREAD }, answer: await run("direct_thread_read", { scope: {}, fields: { thread: WORK_THREAD } }) },
        ],
      },
    },
    events: {
      emitted: ["changed"],
      status,
    },
    refusals: [{ method: "reply", account: refusal.account, code: refusal.code, shortfall: refusal.shortfall }],
    actions: [
      {
        id: "slack.reply",
        preview: {
          answer: {
            output: replyPreview.output,
            reaches: replyPreview.reaches,
            changes: replyPreview.changes,
            cost: replyPreview.cost,
            trust: replyPreview.trust,
          },
        },
        commit: { answer: replyCommit },
      },
      { id: "slack.send", preview: { answer: previewOf(sendPreview) }, commit: { answer: sendCommit } },
      { id: "slack.delete", preview: { answer: previewOf(deletePreview) }, commit: { answer: deleteCommit } },
      { id: "slack.mark-read", preview: { answer: previewOf(markReadPreview) }, commit: { answer: markReadCommit } },
      { id: "slack.channel-invite", preview: { answer: previewOf(invitePreview) }, commit: { answer: inviteCommit } },
      { id: "slack.revoke", preview: { answer: previewOf(revokePreview) }, commit: { answer: revokeCommit } },
    ],
    rpc: {
      inputs: {
        plan_mark_read: MARK_READ,
        plan_reply: { permalink: REPLY_TO, text: REPLY_TEXT },
        plan_channel_invite: INVITE,
        plan_send: { to: SEND_TO, text: SEND_TEXT },
        plan_delete: { permalink: DELETE_PERMALINK },
        plan_revoke: {},
      },
      calls: [{ method: "mark_read", ask: "denied", expect: { code: "PERMISSION_DENIED" } }],
    },
    namespace: manifest.plugin.summary,
  }
  const recorded = redacted(redactValue(fixture)) as Record<string, unknown>
  // The grants are recorded test data: the kit's redaction would replace every token and case name, and its secret scan
  // exempts only the fixture. They are kept from the committed file and added after that pass.
  const grants = heldGrants()
  return grants === undefined ? recorded : { ...recorded, grants }
}
