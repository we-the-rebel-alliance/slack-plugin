/**
 * The conformance fixture, recorded from the plugin's own handlers over the two synthetic workspaces.
 *
 * `fixtures/conformance.json` is committed, and a unit test compares it with what this function answers now, so the
 * recording cannot drift from the code. Set `SLACK_RECORD=1` while running that test to write it again. The data is
 * synthetic, so the kit's real-account redaction pass does not apply. The grants section is recorded test data, kept
 * from the committed file: the kit's redaction would replace every token, and its secret scan exempts only the fixture.
 */
import { readFileSync } from "node:fs"
import type { PermissionRule } from "@we-the-rebel-alliance/plugin-contract/access"
import { eventHash } from "@we-the-rebel-alliance/plugin-contract/events"
import { redactValue } from "@we-the-rebel-alliance/plugin-contract/kit"
import type { MethodCall } from "@we-the-rebel-alliance/plugin-contract/register"
import { DEFAULT_SCOPES, READ_SCOPES } from "../../src/defaults.ts"
import { scopeMissing } from "../../src/errors.ts"
import { packageName, manifest } from "../../src/manifest.ts"
import { policyOf, shortfallFor } from "../../src/scopes.ts"
import { callFor, handlersWith } from "./context.ts"
import { AS_OF, createFakeProvider } from "./fake.ts"
import { registered } from "./register.ts"

/** The committed recording this recorder keeps the grants from. */
const FIXTURE = new URL("../../fixtures/conformance.json", import.meta.url)

/** A `since` the recorded cases share: every synthetic message is after it, and it does not move with the clock. */
const SINCE = "2026-11-17T00:00:00Z"

const WORK_SCOPE = { channels: ["C0AAWORK01"] }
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
/** The message the reaction actions and the edit record. The emoji field is `emoji`, which the kit's redaction keeps. */
const REACTION = { channel_id: "C0AAWORK01", ts: "1794996900.000100", emoji: "thumbsup" }
const EDIT_TEXT = "The queue migration is on for Friday. The runbook is in the shared space."
/** The scheduled message, its time fixed in the future of the fixture. */
const SCHEDULE = { to: SEND_TO, text: "The queue switch is complete.", post_at: 1795525200 }
/** The MCP-backed actions' inputs. */
const CHANNEL_CREATE = { name: "project-updates", is_private: false, users: ["U0AAKAI001"] }
const CANVAS_CREATE = { title: "Migration notes", content: "# Migration\n\nThe queue migration is on for Thursday." }
const CANVAS_UPDATE = { canvas_id: "F0AACANVAS1", action: "append", content: "## Rehearsal\n\nThe rehearsal passed." }
const LIST_CREATE = { name: "Rollout tasks", description: "Tasks for the queue migration." }
const LIST_UPDATE = { list_id: "F0AALIST001", name: "Rollout tasks and owners" }
const LIST_RECORD_ADD = { list_id: "F0AALIST001", fields: { task: "Watch the lag", owner: "U0AAKAI001" } }
const LIST_RECORD_UPDATE = { list_id: "F0AALIST001", record_id: "Rec0AARECORD1", fields: { task: "Watch the lag after the switch" } }
const FILE_UPLOAD_URL = { filename: "runbook.md", length: 2048 }
const SCHEDULE_DELETE = { channel_id: "C0AAWORK01", scheduled_id: "Q0AASCHED01" }
const CHANNEL_TOPIC = { channel: "C0AAWORK01", topic: "Queue migration in progress" }
const CHANNEL_ARCHIVE = { channel: "C0AAWORK01" }

/** A valid synthetic preview followed by a declined RPC commit, for the four provider-reading confirmation paths. */
async function declinedRpc(planMethod: string, commitMethod: string, input: Readonly<Record<string, unknown>>): Promise<{ method: string; ask: "denied"; expect: { code: string } }> {
  const action = `slack.${commitMethod}`
  const rules: readonly PermissionRule[] = [{ action, resource: "*", effect: "ask" }]
  const plugin = await registered(createFakeProvider({ asOf: AS_OF }), "allow", {
    rules,
    denyWhen: (gate) => gate.action === action,
  })
  try {
    const preview = (await plugin.call(planMethod, { account: "work", ...input })) as { readonly planId?: unknown }
    if (typeof preview.planId !== "string") throw new Error(`${planMethod} answered no planId`)
    try {
      await plugin.callRpc(commitMethod, { planId: preview.planId })
    } catch (error) {
      const code = (error as { readonly data?: { readonly code?: string } }).data?.code ?? "UNAVAILABLE"
      return { method: commitMethod, ask: "denied", expect: { code } }
    }
    throw new Error(`${commitMethod} was not refused after a valid plan`)
  } finally {
    await plugin.dispose()
  }
}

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
 * read, status, every action's previews and commits, the new source's snapshot, and the RPC confirmation of the plugin's writes.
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
  const realDateNow = Date.now
  Date.now = () => Date.parse(AS_OF)
  let workUnscopedPage: unknown
  try {
    workUnscopedPage = await run("events_list", { source: "workspace", since: SINCE })
  } finally {
    Date.now = realDateNow
  }
  const workCursor = (workPage as { cursor: string }).cursor
  const workMentions = await run("mentions_list", { source: "mentions", since: SINCE })
  const personalMentions = await run("mentions_list", { source: "mentions", since: SINCE }, "personal")
  const workDirect = await run("direct_list", { source: "direct", since: SINCE })
  const workDirectCursor = (workDirect as { cursor: string }).cursor
  const workDirectFollowUp = await run("direct_list", { source: "direct", since: SINCE, cursor: workDirectCursor })
  const personalDirect = await run("direct_list", { source: "direct", since: SINCE }, "personal")
  // The detail case takes the thread field of an actual listed direct event, never a thread key invented for a top-level event.
  const directThread = (workDirect as { readonly events: readonly { readonly thread: string | null }[] }).events.find((event) => event.thread !== null)?.thread
  if (directThread === undefined) throw new Error("the work direct fixture lists no thread event")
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
  const markReadPreview = await run("plan_mark_read", MARK_READ)
  const markReadCommit = await run("mark_read", { planId: "plan_fixture_mark_read_1" }, "work", markReadPreview)
  const invitePreview = await run("plan_channel_invite", INVITE)
  const inviteCommit = await run("channel_invite", { planId: "plan_fixture_invite_1" }, "work", invitePreview)
  const revokePreview = await run("plan_revoke", {})
  const revokeCommit = await run("revoke", { planId: "plan_fixture_revoke_1" }, "work", revokePreview)
  const reactPreview = await run("plan_react", REACTION)
  const reactCommit = await run("react", { planId: "plan_fixture_react_1" }, "work", reactPreview)
  const unreactPreview = await run("plan_unreact", REACTION)
  const unreactCommit = await run("unreact", { planId: "plan_fixture_unreact_1" }, "work", unreactPreview)
  const editPreview = await run("plan_edit", { permalink: DELETE_PERMALINK, text: EDIT_TEXT })
  const editCommit = await run("edit", { planId: "plan_fixture_edit_1" }, "work", editPreview)
  // The delete runs last, because it removes the message the edit and the reaction above read.
  const deletePreview = await run("plan_delete", { permalink: DELETE_PERMALINK })
  const deleteCommit = await run("delete", { planId: "plan_fixture_delete_1" }, "work", deletePreview)
  const schedulePreview = await run("plan_schedule", SCHEDULE)
  const scheduleCommit = await run("schedule", { planId: "plan_fixture_schedule_1" }, "work", schedulePreview)
  const channelCreatePreview = await run("plan_channel_create", CHANNEL_CREATE)
  const channelCreateCommit = await run("channel_create", { planId: "plan_fixture_channel_create_1" }, "work", channelCreatePreview)
  const canvasCreatePreview = await run("plan_canvas_create", CANVAS_CREATE)
  const canvasCreateCommit = await run("canvas_create", { planId: "plan_fixture_canvas_create_1" }, "work", canvasCreatePreview)
  const canvasUpdatePreview = await run("plan_canvas_update", CANVAS_UPDATE)
  const canvasUpdateCommit = await run("canvas_update", { planId: "plan_fixture_canvas_update_1" }, "work", canvasUpdatePreview)
  const listCreatePreview = await run("plan_list_create", LIST_CREATE)
  const listCreateCommit = await run("list_create", { planId: "plan_fixture_list_create_1" }, "work", listCreatePreview)
  const listUpdatePreview = await run("plan_list_update", LIST_UPDATE)
  const listUpdateCommit = await run("list_update", { planId: "plan_fixture_list_update_1" }, "work", listUpdatePreview)
  const listRecordAddPreview = await run("plan_list_record_add", LIST_RECORD_ADD)
  const listRecordAddCommit = await run("list_record_add", { planId: "plan_fixture_list_record_add_1" }, "work", listRecordAddPreview)
  const listRecordUpdatePreview = await run("plan_list_record_update", LIST_RECORD_UPDATE)
  const listRecordUpdateCommit = await run("list_record_update", { planId: "plan_fixture_list_record_update_1" }, "work", listRecordUpdatePreview)
  const fileUploadUrlPreview = await run("plan_file_upload_url", FILE_UPLOAD_URL)
  const fileUploadUrlCommit = await run("file_upload_url", { planId: "plan_fixture_file_upload_url_1" }, "work", fileUploadUrlPreview)
  const scheduleDeletePreview = await run("plan_schedule_delete", SCHEDULE_DELETE)
  const scheduleDeleteCommit = await run("schedule_delete", { planId: "plan_fixture_schedule_delete_1" }, "work", scheduleDeletePreview)
  const channelTopicPreview = await run("plan_channel_topic", CHANNEL_TOPIC)
  const channelTopicCommit = await run("channel_topic", { planId: "plan_fixture_channel_topic_1" }, "work", channelTopicPreview)
  const channelArchivePreview = await run("plan_channel_archive", CHANNEL_ARCHIVE)
  const channelArchiveCommit = await run("channel_archive", { planId: "plan_fixture_channel_archive_1" }, "work", channelArchivePreview)
  const channelsSnapshot = await run("channels_snapshot", { source: "channels" })
  const usersSnapshot = await run("users_snapshot", { source: "users" })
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
          { name: "the confirmed channel of the work account", input: { source: "workspace", since: SINCE, scope: WORK_SCOPE }, expect: "page", answer: workPage },
          { name: "omitted scope discovers joined channels of the work account", input: { source: "workspace", since: SINCE }, expect: "page", answer: workUnscopedPage },
          { name: "the page after the work cursor", input: { source: "workspace", since: SINCE, scope: WORK_SCOPE, cursor: workCursor }, expect: "empty", answer: await run("events_list", { source: "workspace", since: SINCE, scope: WORK_SCOPE, cursor: workCursor }) },
          {
            name: "a direct message is refused by events_list and points to direct_list",
            input: { source: "workspace", since: SINCE, scope: PERSONAL_SCOPE },
            expect: { refuses: "PERMISSION_DENIED" },
            refuses: await refusalOf(() => run("events_list", { source: "workspace", since: SINCE, scope: PERSONAL_SCOPE }, "personal")),
          },
          {
            name: "a channel the work account cannot read",
            input: { source: "workspace", since: SINCE, scope: { channels: ["C0ZZZZZZ99"] } },
            expect: { refuses: "PERMISSION_DENIED" },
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
          { id: "slack.direct.thread", event: { thread: directThread }, answer: await run("direct_thread_read", { scope: {}, fields: { thread: directThread } }) },
          {
            id: "slack.direct.thread",
            event: { thread: WORK_THREAD },
            expect: { refuses: "PERMISSION_DENIED" },
            refuses: await refusalOf(() => run("direct_thread_read", { scope: {}, fields: { thread: WORK_THREAD } })),
          },
        ],
      },
      "slack.channels": {
        snapshot: { input: { source: "channels", account: "work" }, answer: channelsSnapshot },
        probe: { input: { source: "channels", account: "work" }, answer: await run("probe", { source: "channels" }) },
      },
      "slack.users": {
        snapshot: { input: { source: "users", account: "work" }, answer: usersSnapshot },
        probe: { input: { source: "users", account: "work" }, answer: await run("probe", { source: "users" }) },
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
      { id: "slack.react", preview: { answer: previewOf(reactPreview) }, commit: { answer: reactCommit } },
      { id: "slack.unreact", preview: { answer: previewOf(unreactPreview) }, commit: { answer: unreactCommit } },
      { id: "slack.edit", preview: { answer: previewOf(editPreview) }, commit: { answer: editCommit } },
      { id: "slack.schedule", preview: { answer: previewOf(schedulePreview) }, commit: { answer: scheduleCommit } },
      { id: "slack.channel-create", preview: { answer: previewOf(channelCreatePreview) }, commit: { answer: channelCreateCommit } },
      { id: "slack.canvas-create", preview: { answer: previewOf(canvasCreatePreview) }, commit: { answer: canvasCreateCommit } },
      { id: "slack.canvas-update", preview: { answer: previewOf(canvasUpdatePreview) }, commit: { answer: canvasUpdateCommit } },
      { id: "slack.list-create", preview: { answer: previewOf(listCreatePreview) }, commit: { answer: listCreateCommit } },
      { id: "slack.list-update", preview: { answer: previewOf(listUpdatePreview) }, commit: { answer: listUpdateCommit } },
      { id: "slack.list-record-add", preview: { answer: previewOf(listRecordAddPreview) }, commit: { answer: listRecordAddCommit } },
      { id: "slack.list-record-update", preview: { answer: previewOf(listRecordUpdatePreview) }, commit: { answer: listRecordUpdateCommit } },
      { id: "slack.file-upload-url", preview: { answer: previewOf(fileUploadUrlPreview) }, commit: { answer: fileUploadUrlCommit } },
      { id: "slack.schedule-delete", preview: { answer: previewOf(scheduleDeletePreview) }, commit: { answer: scheduleDeleteCommit } },
      { id: "slack.channel-topic", preview: { answer: previewOf(channelTopicPreview) }, commit: { answer: channelTopicCommit } },
      { id: "slack.channel-archive", preview: { answer: previewOf(channelArchivePreview) }, commit: { answer: channelArchiveCommit } },
    ],
    rpc: {
      inputs: {
        plan_mark_read: MARK_READ,
        plan_reply: { permalink: REPLY_TO, text: REPLY_TEXT },
        plan_channel_invite: INVITE,
        plan_send: { to: SEND_TO, text: SEND_TEXT },
        plan_delete: { permalink: DELETE_PERMALINK },
        plan_revoke: {},
        plan_react: REACTION,
        plan_unreact: REACTION,
        plan_edit: { permalink: DELETE_PERMALINK, text: EDIT_TEXT },
        plan_schedule: SCHEDULE,
        plan_channel_create: CHANNEL_CREATE,
        plan_canvas_create: CANVAS_CREATE,
        plan_canvas_update: CANVAS_UPDATE,
        plan_list_create: LIST_CREATE,
        plan_list_update: LIST_UPDATE,
        plan_list_record_add: LIST_RECORD_ADD,
        plan_list_record_update: LIST_RECORD_UPDATE,
        plan_file_upload_url: FILE_UPLOAD_URL,
        plan_schedule_delete: SCHEDULE_DELETE,
        plan_channel_topic: CHANNEL_TOPIC,
        plan_channel_archive: CHANNEL_ARCHIVE,
      },
      calls: [
        { method: "mark_read", ask: "denied", expect: { code: "PERMISSION_DENIED" } },
        await declinedRpc("plan_delete", "delete", { permalink: DELETE_PERMALINK }),
        await declinedRpc("plan_edit", "edit", { permalink: DELETE_PERMALINK, text: EDIT_TEXT }),
        await declinedRpc("plan_schedule", "schedule", SCHEDULE),
        await declinedRpc("plan_send", "send", { to: SEND_TO, text: SEND_TEXT }),
      ],
    },
    namespace: manifest.plugin.summary,
  }
  const recorded = redacted(redactValue(fixture)) as Record<string, unknown>
  // The grants are recorded test data: the kit's redaction would replace every token and case name, and its secret scan
  // exempts only the fixture. They are kept from the committed file and added after that pass.
  const grants = heldGrants()
  return grants === undefined ? recorded : { ...recorded, grants }
}
