/**
 * The one handler table `register` wires through every door (contract §9).
 *
 * Every method is the plugin's own read or write. Slack's MCP tools stay the vendor's: the manifest declares them as
 * `mcp:<tool>` and this table has no entry for one, because their server owns them.
 */
import type { AccountProfile, AccountStatus, AccountTelemetry } from "@we-the-rebel-alliance/plugin-contract/accounts"
import type { Manifest } from "@we-the-rebel-alliance/plugin-contract/manifest"
import type { HandlerTable, MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import {
  READ_SCOPES,
  USERS_READ_SCOPES,
} from "../defaults.ts"
import type { SlackOptions } from "../options.ts"
import { withBrokerScopes } from "../provider/broker.ts"
import { withServiceRead } from "../provider/service-read.ts"
import type { SlackProvider } from "../provider/types.ts"
import { createConversationCache, type ConversationCache } from "./conversations.ts"
import { createDirectPageStore } from "./direct-pages.ts"
import { accountsHandler } from "./accounts.ts"
import { channelInviteHandler, planChannelInviteHandler } from "./channel-invite.ts"
import { channelsListHandler } from "./channels-list.ts"
import { channelsSnapshotHandler } from "./channels-snapshot.ts"
import { channelArchiveHandler, planChannelArchiveHandler } from "./channel-archive.ts"
import { channelTopicHandler, planChannelTopicHandler } from "./channel-topic.ts"
import { deleteHandler, planDeleteHandler } from "./delete.ts"
import { directListHandler } from "./direct-list.ts"
import { editHandler, planEditHandler } from "./edit.ts"
import { eventsListHandler } from "./events-list.ts"
import { markReadHandler, planMarkReadHandler } from "./mark-read.ts"
import { mentionsListHandler } from "./mentions-list.ts"
import { probeHandler } from "./probe.ts"
import { planReactHandler, planUnreactHandler, reactHandler, unreactHandler } from "./reactions.ts"
import { planReplyHandler, replyHandler } from "./reply.ts"
import { planRevokeHandler, revokeHandler } from "./revoke.ts"
import { planScheduleHandler, scheduleHandler } from "./schedule.ts"
import { planScheduleDeleteHandler, scheduleDeleteHandler } from "./schedule-delete.ts"
import { planSendHandler, sendHandler } from "./send.ts"
import { statusHandler } from "./status.ts"
import { directThreadReadHandler, threadReadHandler } from "./thread-read.ts"
import { usersSnapshotHandler } from "./users-snapshot.ts"
import {
  canvasCreateHandler,
  canvasUpdateHandler,
  channelCreateHandler,
  fileUploadUrlHandler,
  listCreateHandler,
  listRecordAddHandler,
  listRecordUpdateHandler,
  listUpdateHandler,
  planCanvasCreateHandler,
  planCanvasUpdateHandler,
  planChannelCreateHandler,
  planFileUploadUrlHandler,
  planListCreateHandler,
  planListRecordAddHandler,
  planListRecordUpdateHandler,
  planListUpdateHandler,
} from "./tools.ts"

/** What every handler knows: the manifest, the aliases, the options, the provider and what setup could not do. */
export interface HandlerContext {
  readonly manifest: Manifest
  readonly profiles: readonly AccountProfile[]
  readonly options: SlackOptions
  readonly provider: SlackProvider
  /** The installed package's version, for status. */
  readonly version: string
  /** The OpenCode release the plugin runs on, for status. */
  readonly hostVersion: string
  /** What registering the accounts, or reading the Slack app, could not do. Status reports each one. */
  readonly problems: readonly string[]
  /** The contract's account recorder, built once in setup: every status list goes to it, one event per changed alias. */
  readonly accountEvents: AccountTelemetry
  /** Optional hook to revoke one alias's session/broker state without affecting `slack-app` or other aliases. */
  readonly revokeAccount?: ((alias: string, signal?: AbortSignal) => Promise<void>) | undefined
  /** Optional hook returning the alias's MCP server connection status (`connected`, `pending`, `needs_auth`, etc.). */
  readonly serverStatus?: ((alias: string) => Promise<string | undefined>) | undefined
  /** Test-only clock for bounded direct page snapshot expiry; production uses the system clock. */
  readonly directNow?: (() => number) | undefined
  /** Shared session-scoped cache of conversation kinds from `conversations.info`, read by `classifyMcpCall`. */
  readonly conversations?: ConversationCache | undefined
  /** Optional listener invoked with computed account statuses so quiet skills activate/deactivate dynamically. */
  readonly onStatuses?: ((accounts: readonly AccountStatus[]) => void | Promise<void>) | undefined
}

const PROBE_SOURCES = new Set(["workspace", "mentions", "direct", "channels", "users"])

function background(handler: MethodHandler, scopesForInput: (input: Readonly<Record<string, unknown>>) => readonly string[] | undefined): MethodHandler {
  return {
    ...handler,
    run(input, call) {
      const scopes = scopesForInput(input)
      return scopes === undefined
        ? handler.run(input, call)
        : withServiceRead(() => withBrokerScopes(scopes, () => handler.run(input, call)))
    },
  }
}

/** Every handler, by the method name the manifest declares. */
export function createHandlers(context: HandlerContext): HandlerTable {
  const directPages = createDirectPageStore(context.directNow)
  const conversations = context.conversations ?? createConversationCache()
  const handlers = {
    status: statusHandler(context),
    accounts_list: accountsHandler(context),
    probe: probeHandler(context),
    events_list: eventsListHandler(context, conversations),
    thread_read: threadReadHandler(context, conversations),
    channels_list: channelsListHandler(context),
    mentions_list: mentionsListHandler(context),
    direct_list: directListHandler(context, directPages),
    direct_thread_read: directThreadReadHandler(context, directPages),
    plan_reply: planReplyHandler(context),
    reply: replyHandler(context),
    plan_send: planSendHandler(context),
    send: sendHandler(context),
    plan_delete: planDeleteHandler(context),
    delete: deleteHandler(context),
    plan_mark_read: planMarkReadHandler(context),
    mark_read: markReadHandler(context),
    plan_channel_invite: planChannelInviteHandler(context),
    channel_invite: channelInviteHandler(context),
    plan_revoke: planRevokeHandler(context),
    revoke: revokeHandler(context),
    plan_react: planReactHandler(context),
    react: reactHandler(context),
    plan_unreact: planUnreactHandler(context),
    unreact: unreactHandler(context),
    plan_edit: planEditHandler(context),
    edit: editHandler(context),
    plan_schedule: planScheduleHandler(context),
    schedule: scheduleHandler(context),
    plan_channel_create: planChannelCreateHandler(context),
    channel_create: channelCreateHandler(context),
    plan_canvas_create: planCanvasCreateHandler(context),
    canvas_create: canvasCreateHandler(context),
    plan_canvas_update: planCanvasUpdateHandler(context),
    canvas_update: canvasUpdateHandler(context),
    plan_list_create: planListCreateHandler(context),
    list_create: listCreateHandler(context),
    plan_list_update: planListUpdateHandler(context),
    list_update: listUpdateHandler(context),
    plan_list_record_add: planListRecordAddHandler(context),
    list_record_add: listRecordAddHandler(context),
    plan_list_record_update: planListRecordUpdateHandler(context),
    list_record_update: listRecordUpdateHandler(context),
    plan_file_upload_url: planFileUploadUrlHandler(context),
    file_upload_url: fileUploadUrlHandler(context),
    plan_schedule_delete: planScheduleDeleteHandler(context),
    schedule_delete: scheduleDeleteHandler(context),
    plan_channel_topic: planChannelTopicHandler(context),
    channel_topic: channelTopicHandler(context),
    plan_channel_archive: planChannelArchiveHandler(context),
    channel_archive: channelArchiveHandler(context),
    channels_snapshot: channelsSnapshotHandler(context),
    users_snapshot: usersSnapshotHandler(context),
  }
  return {
    ...handlers,
    probe: background(handlers.probe, (input) => {
      const source = typeof input["source"] === "string" ? input["source"] : "workspace"
      return PROBE_SOURCES.has(source) ? READ_SCOPES : undefined
    }),
    events_list: background(handlers.events_list, () => READ_SCOPES),
    thread_read: background(handlers.thread_read, () => READ_SCOPES),
    channels_list: background(handlers.channels_list, () => READ_SCOPES),
    mentions_list: background(handlers.mentions_list, () => READ_SCOPES),
    direct_list: background(handlers.direct_list, () => READ_SCOPES),
    direct_thread_read: background(handlers.direct_thread_read, () => READ_SCOPES),
    channels_snapshot: background(handlers.channels_snapshot, () => READ_SCOPES),
    users_snapshot: background(handlers.users_snapshot, () => USERS_READ_SCOPES),
  }
}
