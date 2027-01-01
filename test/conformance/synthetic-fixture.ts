/**
 * The programmatic Slack synthetic provider fixture for plugin-contract conformance.
 *
 * The fixture is built with the public `syntheticProviderFixture(...)` factory and models two invented Slack
 * workspaces, `work` and `personal`. Its mutable state is separate from the expected effects table: every provider
 * mutation validates the complete request at the adapter boundary before dispatch, mutates only the target-bearing
 * state, and records one observed effect derived from the transport, arguments, account and destination. The expected
 * effects and before/after transitions are authored independently of the adapter and never read by it.
 *
 * Pinned contract v0.8.3 lacks newer-kit fixture options, MCP server status controls and model-free activation, and its
 * generic worker does not expose synthetic MCP tools to a plugin's own `ctx.tool.list`. This module therefore keeps
 * `options` and `mcpStatus` controls opt-in and proves the fixture directly and through real plugin callbacks in the
 * packed host. The local `createFixture(factory = syntheticProviderFixture)` overload delegates trust to the supplied
 * public factory so a separate or newer `runConformance` consumes this exact fixture identity.
 *
 * Remaining shared-host conformance limits:
 * - The pinned 0.8.3 generic worker cannot drive the eight MCP-backed action commits or MCP-backed reads because its
 *   synthetic runtime does not expose mock MCP tools through the plugin's `ctx.tool.list`; those paths are proven by
 *   the direct adapter tests, the faithful registration harness and the packed 2.6.7 host.
 * - `revoke` is a host-local advisory status write, not a provider mutation. It deliberately has no `expectedEffects`
 *   entry; its advisory status visible through the real OpenCode 2.6.7 SDK `integration.get`, its persisted synthetic
 *   credential, sibling alias isolation and genuine external sign-out after credential removal and host restart are
 *   proven for both `work` and `personal` against the real host SQLite credential store, without a real credential or
 *   an in-memory resolver standing in for the SDK.
 * - Slack declares no `accounts_add` or `accounts_remove` methods; alias controls cover both static synthetic profiles.
 * - This fixture and its tests do not claim a generic `runConformance`/`t1` pass, a release qualification or real
 *   provider evidence.
 */
import { readFileSync } from "node:fs"
import { isDeepStrictEqual } from "node:util"
import { fileURLToPath } from "node:url"
import { toolAction } from "@we-the-rebel-alliance/plugin-contract/access"
import { accountName } from "@we-the-rebel-alliance/plugin-contract/accounts"
import {
  type SyntheticAsk,
  type SyntheticAskDecision,
  type SyntheticEffectInput,
  type SyntheticExpectedEffect,
  type SyntheticFetchRequest,
  type SyntheticFetchResponse,
  type SyntheticMcpCall,
  type SyntheticMcpTool,
  type SyntheticProviderContext,
  type SyntheticProviderFixture,
  type SyntheticProviderFixtureSpec,
  syntheticProviderFixture,
} from "@we-the-rebel-alliance/plugin-contract/conformance"
import { serverName } from "../../src/accounts.ts"
import { DEFAULT_SCOPES } from "../../src/defaults.ts"
import { manifest } from "../../src/manifest.ts"

export const SLACK_FIXTURE_AS_OF = "2027-01-01T00:00:00.000Z"
export const SLACK_FIXTURE_ALIASES = ["work", "personal"] as const
export type SlackFixtureAlias = (typeof SLACK_FIXTURE_ALIASES)[number]

export const SLACK_FIXTURE_CREDENTIALS: Readonly<Record<SlackFixtureAlias, string>> = {
  work: "synthetic-slack-work",
  personal: "synthetic-slack-personal",
}

const AGENT_LINE = "_Sent by an agent on your behalf._"
const WORK_SELF = "U0AAANA001"
const WORK_KAI = "U0AAKAI001"
const WORK_LEE = "U0AALEE001"
const PERSONAL_SELF = "U0BBANA002"
const PERSONAL_ROWAN = "U0BBROWAN1"

const WORK_PUBLIC_CHANNEL = "C0AAWORK01"
const WORK_PRIVATE_CHANNEL = "G0AAWORK02"
const WORK_DM = "D0AAKAI001"
const PERSONAL_DM = "D0BBROWAN1"

const WORK_OWN_MESSAGE_TEXT = "The queue migration is on for Thursday. The runbook is in the shared space."
const WORK_UPDATED_MESSAGE_TEXT = "The queue migration is on for Friday. The runbook is in the shared space."
const WORK_CANVAS_INITIAL_CONTENT = "# Migration notes\n\nInitial canvas content."
const WORK_CANVAS_APPENDED_CONTENT = `${WORK_CANVAS_INITIAL_CONTENT}\n\n## Rehearsal\n\nThe rehearsal passed.`
const WORK_LIST_INITIAL_NAME = "Rollout tasks"
const WORK_LIST_UPDATED_NAME = "Rollout tasks and owners"
const WORK_LIST_INITIAL_DESCRIPTION = "Initial rollout description."
const WORK_INITIAL_FIELDS = { task: "Initial task", owner: WORK_KAI }
const WORK_ADDED_FIELDS = { task: "Watch the lag", owner: WORK_KAI }
const WORK_UPDATED_FIELDS = { task: "Watch the lag after the switch", owner: WORK_KAI }
const WORK_CREATED_CHANNEL = "C0AAPROJ01"
const WORK_CANVAS_CREATED = "F0AACANVAS2"
const WORK_LIST_CREATED = "F0AALIST002"
const WORK_RECORD_CREATED = "Rec0AARECORD2"
const WORK_SCHEDULED_DELETED = "Q0AASCHED01"
const WORK_SCHEDULED_CREATED = "Q0AASCHED02"
const WORK_RAW_SCHEDULED = "Q0AASCHED03"
const WORK_DRAFT = "DRAFT01"
const WORK_SHARE = "S0AASHARE01"
const WORK_UPLOAD_URL = "https://upload.fixture.invalid/runbook.md"
const REPLY_TS = "1795085000.000700"
const POST_AT_SECONDS = 1808000000

const WORK_REPLY_TEXT = "Thanks, I will look at the notes today."
const WORK_SEND_TEXT = "The rollout plan is ready for your review."
const WORK_SCHEDULE_TEXT = "The queue switch is complete."
const WORK_POSTED_REPLY = `${WORK_REPLY_TEXT}\n\n${AGENT_LINE}`
const WORK_POSTED_SEND = `${WORK_SEND_TEXT}\n\n${AGENT_LINE}`
const WORK_POSTED_SCHEDULE = `${WORK_SCHEDULE_TEXT}\n\n${AGENT_LINE}`

interface SlackFixtureConversation {
  id: string
  kind: "public" | "private" | "mpim" | "im"
  name?: string
  user?: string
  archived: boolean
  memberIds: string[]
}

interface SlackFixtureMessage {
  ts: string
  user: string
  text: string
  threadTs?: string
}

interface SlackFixtureFile {
  id: string
  name?: string
  title?: string
}

interface SlackFixtureCanvas {
  id: string
  title: string
  content: string
}

interface SlackFixtureList {
  id: string
  name: string
  description?: string
  columns: readonly Record<string, unknown>[]
  records: Record<string, { id: string; fields: Record<string, unknown> }>
}

interface SlackFixtureScheduled {
  id: string
  channel: string
  text: string
  post_at: string
}

interface SlackFixtureReaction {
  channel: string
  ts: string
  name: string
  user: string
}

interface SlackFixtureWorkspace {
  identity: {
    teamId: string
    teamName: string
    userId: string
    userName: string
    host: string
    scopes: readonly string[]
    credentialRevision: string
  }
  people: Record<string, { id: string; name?: string; deleted: boolean }>
  conversations: Record<string, SlackFixtureConversation>
  messages: Record<string, Record<string, SlackFixtureMessage>>
  mentions: Record<string, unknown>[]
  directMessages: Record<string, unknown>[]
  ownReplies: Record<string, unknown>[]
  files: Record<string, SlackFixtureFile>
  canvases: Record<string, SlackFixtureCanvas>
  lists: Record<string, SlackFixtureList>
  scheduled: Record<string, SlackFixtureScheduled>
  reactions: Record<string, Record<string, Record<string, SlackFixtureReaction>>>
  marks: Record<string, string>
  topics: Record<string, string>
  uploads: Record<string, { filename: string; content_length: number; upload_url: string }>
  drafts: Record<string, { id: string; channel_id: string; text: string }>
  shares: Record<string, { id: string; channel_id: string; files: readonly unknown[]; text: string }>
}

interface SlackFixtureState {
  accounts: Record<SlackFixtureAlias, SlackFixtureWorkspace>
}

const workMentionOne = {
  channel_id: WORK_PUBLIC_CHANNEL,
  message_ts: "1795081200.000500",
  author_user_id: WORK_KAI,
  author_name: "Kai Mensah",
  content: "Ana, the migration notes need your sign-off before Thursday.",
  permalink: "https://acme.slack.com/archives/C0AAWORK01/p1795081200000500",
}
const workMentionTwo = {
  channel_id: WORK_PUBLIC_CHANNEL,
  message_ts: "1795081300.000600",
  author_user_id: WORK_SELF,
  author_name: "Ana Silva",
  content: "Signed off. Thanks for the rehearsal.",
  permalink: "https://acme.slack.com/archives/C0AAWORK01/p1795081300000600",
}
const workDirectOne = {
  channel_id: "G0AAGRP001",
  channel_name: "mpdm-ana--kai--lee-1",
  is_mpim: true,
  message_ts: "1795081280.000100",
  author_user_id: WORK_LEE,
  author_name: "Lee Park",
  content: "Can we confirm the rollout window for Thursday?",
  permalink: "https://acme.slack.com/archives/G0AAGRP001/p1795081280000100",
}
const workDirectTwo = {
  channel_id: WORK_DM,
  message_ts: "1795065000.000400",
  author_user_id: WORK_KAI,
  author_name: "Kai Mensah",
  content: "No open incidents. Ping me if the queue backs up.",
  permalink: "https://acme.slack.com/archives/D0AAKAI001/p1795065000000400",
}
const workOwnOne = {
  channel_id: WORK_DM,
  message_ts: "1795065120.000500",
  thread_ts: "1795065000.000400",
  author_user_id: WORK_SELF,
  author_name: "Ana Silva",
  content: "Thanks Kai, all clear on my side.",
  permalink: "https://acme.slack.com/archives/D0AAKAI001/p1795065120000500?thread_ts=1795065000000400&cid=D0AAKAI001",
}
const workOwnTwo = {
  channel_id: WORK_PUBLIC_CHANNEL,
  message_ts: "1795081300.000600",
  author_user_id: WORK_SELF,
  author_name: "Ana Silva",
  content: "Signed off. Thanks for the rehearsal.",
  permalink: "https://acme.slack.com/archives/C0AAWORK01/p1795081300000600",
}
const personalMention = {
  channel_id: PERSONAL_DM,
  message_ts: "1794942300.000100",
  author_user_id: PERSONAL_ROWAN,
  author_name: "Rowan Vale",
  content: "Ana, are we still walking on Saturday?",
  permalink: "https://ana-home.slack.com/archives/D0BBROWAN1/p1794942300000100",
}
const personalOwn = {
  channel_id: PERSONAL_DM,
  message_ts: "1794942600.000200",
  thread_ts: "1794942300.000100",
  author_user_id: PERSONAL_SELF,
  author_name: "Ana Silva (personal)",
  content: "Yes, let us meet at ten by the park gate.",
  permalink: "https://ana-home.slack.com/archives/D0BBROWAN1/p1794942600000200?thread_ts=1794942300000100&cid=D0BBROWAN1",
}

const WORK_OWN_MESSAGE: SlackFixtureMessage = {
  ts: "1794996900.000100",
  user: WORK_SELF,
  text: WORK_OWN_MESSAGE_TEXT,
}
const WORK_DELETED_SCHEDULED: SlackFixtureScheduled = {
  id: WORK_SCHEDULED_DELETED,
  channel: WORK_PUBLIC_CHANNEL,
  text: "Existing scheduled fixture message.",
  post_at: "1795525200",
}
const WORK_REACTION_WAVE: SlackFixtureReaction = {
  channel: WORK_PUBLIC_CHANNEL,
  ts: "1794996900.000100",
  name: "wave",
  user: WORK_SELF,
}
const WORK_LIST_INITIAL_RECORD = { id: "Rec0AARECORD1", fields: { ...WORK_INITIAL_FIELDS } }

/** A fresh mutable synthetic state for the two invented Slack workspaces. */
export function createSlackFixtureState(): SlackFixtureState {
  return {
    accounts: {
      work: {
        identity: {
          teamId: "T0AAWORK01",
          teamName: "Acme",
          userId: WORK_SELF,
          userName: "Ana Silva",
          host: "acme.slack.com",
          scopes: [...DEFAULT_SCOPES],
          credentialRevision: "rev-work",
        },
        people: {
          [WORK_SELF]: { id: WORK_SELF, name: "Ana Silva", deleted: false },
          [WORK_KAI]: { id: WORK_KAI, name: "Kai Mensah", deleted: false },
          U0AAJOR003: { id: "U0AAJOR003", name: "Jordan Reyes", deleted: false },
          [WORK_LEE]: { id: WORK_LEE, name: "Lee Park", deleted: false },
          U0AAOLD001: { id: "U0AAOLD001", name: "Sam Former", deleted: true },
        },
        conversations: {
          [WORK_PUBLIC_CHANNEL]: { id: WORK_PUBLIC_CHANNEL, kind: "public", name: "research", archived: false, memberIds: [WORK_SELF, WORK_KAI] },
          [WORK_PRIVATE_CHANNEL]: { id: WORK_PRIVATE_CHANNEL, kind: "private", name: "leadership", archived: false, memberIds: [WORK_SELF] },
          G0AAPLAN01: { id: "G0AAPLAN01", kind: "private", name: "launch-plans", archived: false, memberIds: [WORK_SELF, WORK_KAI, WORK_LEE] },
          G0AAGRP001: { id: "G0AAGRP001", kind: "mpim", name: "mpdm-ana--kai--lee-1", archived: false, memberIds: [WORK_SELF, WORK_KAI, WORK_LEE] },
          C0AAOLD001: { id: "C0AAOLD001", kind: "public", name: "old-project", archived: true, memberIds: [WORK_SELF, WORK_KAI] },
          [WORK_DM]: { id: WORK_DM, kind: "im", user: WORK_KAI, archived: false, memberIds: [WORK_SELF, WORK_KAI] },
          D0AAANA001: { id: "D0AAANA001", kind: "im", user: WORK_SELF, archived: false, memberIds: [WORK_SELF] },
          D0AALEE001: { id: "D0AALEE001", kind: "im", user: WORK_LEE, archived: false, memberIds: [WORK_SELF, WORK_LEE] },
        },
        messages: {
          [WORK_PUBLIC_CHANNEL]: {
            "1794500000.000050": { ts: "1794500000.000050", user: WORK_KAI, text: "Old fixture message before the time filter." },
            "1794996900.000100": { ...WORK_OWN_MESSAGE },
            "1794997860.000200": { ts: "1794997860.000200", user: WORK_KAI, text: "Rehearsal passed. I will watch the lag after the switch.", threadTs: "1794996900.000100" },
            "1795075200.000300": { ts: "1795075200.000300", user: WORK_KAI, text: "The lag stayed under a second after the switch." },
            "1795081200.000500": { ts: "1795081200.000500", user: WORK_KAI, text: workMentionOne.content },
            "1795081300.000600": { ts: "1795081300.000600", user: WORK_SELF, text: workMentionTwo.content },
          },
          [WORK_DM]: {
            "1795065000.000400": { ts: "1795065000.000400", user: WORK_KAI, text: "No open incidents. Ping me if the queue backs up." },
            "1795065120.000500": { ts: "1795065120.000500", user: WORK_SELF, text: "Thanks Kai, all clear on my side.", threadTs: "1795065000.000400" },
          },
          G0AAGRP001: {
            "1795081280.000100": { ts: "1795081280.000100", user: WORK_LEE, text: workDirectOne.content },
          },
        },
        mentions: [
          {
            channel_id: WORK_PUBLIC_CHANNEL,
            message_ts: "1794500000.000010",
            author_user_id: WORK_KAI,
            author_name: "Kai Mensah",
            content: "Old mention before the time filter.",
            permalink: "https://acme.slack.com/archives/C0AAWORK01/p1794500000000010",
          },
          {
            channel_id: WORK_PUBLIC_CHANNEL,
            message_ts: "1794997000.000700",
            author_user_id: WORK_LEE,
            author_name: "Lee Park",
            content: "Lee asks about the rollout window.",
            permalink: "https://acme.slack.com/archives/C0AAWORK01/p1794997000000700",
          },
          { ...workMentionOne },
          { ...workMentionTwo },
        ],
        directMessages: [
          {
            channel_id: WORK_DM,
            message_ts: "1794500000.000020",
            author_user_id: WORK_KAI,
            author_name: "Kai Mensah",
            content: "Old direct message before the time filter.",
            permalink: "https://acme.slack.com/archives/D0AAKAI001/p1794500000000020",
          },
          { ...workDirectOne },
          { ...workDirectTwo },
        ],
        ownReplies: [
          {
            channel_id: WORK_DM,
            message_ts: "1794500000.000030",
            author_user_id: WORK_SELF,
            author_name: "Ana Silva",
            content: "Old own reply before the time filter.",
            permalink: "https://acme.slack.com/archives/D0AAKAI001/p1794500000000030",
          },
          { ...workOwnOne },
          { ...workOwnTwo },
        ],
        files: {
          F0AAFILE001: { id: "F0AAFILE001", name: "q4-budget.pdf", title: "Q4 Budget" },
          F0AAPLAN01: { id: "F0AAPLAN01", name: "launch-plan.pdf", title: "Launch plan" },
        },
        canvases: {
          F0AACANVAS1: { id: "F0AACANVAS1", title: "Migration notes", content: WORK_CANVAS_INITIAL_CONTENT },
        },
        lists: {
          F0AALIST001: {
            id: "F0AALIST001",
            name: WORK_LIST_INITIAL_NAME,
            description: WORK_LIST_INITIAL_DESCRIPTION,
            columns: [
              { name: "task", type: "text" },
              { name: "owner", type: "user" },
            ],
            records: { Rec0AARECORD1: { id: "Rec0AARECORD1", fields: { ...WORK_LIST_INITIAL_RECORD.fields } } },
          },
        },
        scheduled: { [WORK_SCHEDULED_DELETED]: { ...WORK_DELETED_SCHEDULED } },
        reactions: {
          [WORK_PUBLIC_CHANNEL]: {
            "1794996900.000100": { wave: { ...WORK_REACTION_WAVE } },
          },
        },
        marks: {},
        topics: {
          [WORK_PUBLIC_CHANNEL]: "Initial research topic",
          [WORK_PRIVATE_CHANNEL]: "Initial leadership topic",
        },
        uploads: {},
        drafts: {},
        shares: {},
      },
      personal: {
        identity: {
          teamId: "T0BBPERS01",
          teamName: "Home",
          userId: PERSONAL_SELF,
          userName: "Ana Silva (personal)",
          host: "ana-home.slack.com",
          scopes: [...DEFAULT_SCOPES],
          credentialRevision: "rev-personal",
        },
        people: {
          [PERSONAL_SELF]: { id: PERSONAL_SELF, name: "Ana Silva (personal)", deleted: false },
          [PERSONAL_ROWAN]: { id: PERSONAL_ROWAN, name: "Rowan Vale", deleted: false },
        },
        conversations: {
          [PERSONAL_DM]: { id: PERSONAL_DM, kind: "im", user: PERSONAL_ROWAN, archived: false, memberIds: [PERSONAL_SELF, PERSONAL_ROWAN] },
        },
        messages: {
          [PERSONAL_DM]: {
            "1794942300.000100": { ts: "1794942300.000100", user: PERSONAL_ROWAN, text: "Are we still walking on Saturday?" },
            "1794942600.000200": { ts: "1794942600.000200", user: PERSONAL_SELF, text: "Yes, let us meet at ten by the park gate.", threadTs: "1794942300.000100" },
          },
        },
        mentions: [{ ...personalMention }],
        directMessages: [{ ...personalMention }],
        ownReplies: [{ ...personalOwn }],
        files: {},
        canvases: {},
        lists: {},
        scheduled: {},
        reactions: {},
        marks: {},
        topics: {},
        uploads: {},
        drafts: {},
        shares: {},
      },
    },
  }
}

const ACCOUNTS = [
  { alias: "work", profile: {}, credential: SLACK_FIXTURE_CREDENTIALS.work },
  { alias: "personal", profile: {}, credential: SLACK_FIXTURE_CREDENTIALS.personal },
] as const

export const SLACK_FIXTURE_ACCOUNTS = ACCOUNTS

const ACTION_INPUTS: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  "slack.reply": { permalink: "https://acme.slack.com/archives/C0AAWORK01/p1795081200000500", text: WORK_REPLY_TEXT },
  "slack.send": { to: WORK_KAI, text: WORK_SEND_TEXT },
  "slack.delete": { permalink: "https://acme.slack.com/archives/C0AAWORK01/p1794996900000100" },
  "slack.mark-read": { channel_id: WORK_PUBLIC_CHANNEL, ts: "1794996900.000100" },
  "slack.channel-invite": { channel: WORK_PUBLIC_CHANNEL, users: [WORK_LEE] },
  "slack.revoke": {},
  "slack.react": { channel_id: WORK_PUBLIC_CHANNEL, ts: "1794996900.000100", emoji: "thumbsup" },
  "slack.unreact": { channel_id: WORK_PUBLIC_CHANNEL, ts: "1794996900.000100", emoji: "wave" },
  "slack.edit": { permalink: "https://acme.slack.com/archives/C0AAWORK01/p1794996900000100", text: WORK_UPDATED_MESSAGE_TEXT },
  "slack.schedule": { to: WORK_KAI, text: WORK_SCHEDULE_TEXT, post_at: POST_AT_SECONDS },
  "slack.channel-create": { name: "project-updates", is_private: false, users: [WORK_KAI] },
  "slack.canvas-create": { title: "Migration notes", content: "# Migration\n\nThe queue migration is on for Thursday." },
  "slack.canvas-update": { canvas_id: "F0AACANVAS1", action: "append", content: "## Rehearsal\n\nThe rehearsal passed." },
  "slack.list-create": { name: "Launch tasks", description: "Tasks for the queue migration." },
  "slack.list-update": { list_id: "F0AALIST001", name: WORK_LIST_UPDATED_NAME },
  "slack.list-record-add": { list_id: "F0AALIST001", fields: { ...WORK_ADDED_FIELDS } },
  "slack.list-record-update": { list_id: "F0AALIST001", record_id: "Rec0AARECORD1", fields: { task: WORK_UPDATED_FIELDS.task } },
  "slack.file-upload-url": { filename: "runbook.md", length: 2048 },
  "slack.schedule-delete": { channel_id: WORK_PUBLIC_CHANNEL, scheduled_id: WORK_SCHEDULED_DELETED },
  "slack.channel-topic": { channel: WORK_PUBLIC_CHANNEL, topic: "Queue migration in progress" },
  "slack.channel-archive": { channel: WORK_PUBLIC_CHANNEL },
}

export const SLACK_ACTION_INPUTS = ACTION_INPUTS

const RAW_MUTATION_ARGUMENTS: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  slack_create_conversation: { channel_name: "project-updates", user_ids: [WORK_KAI] },
  slack_create_canvas: { title: "Migration notes", content: "# Migration\n\nThe queue migration is on for Thursday." },
  slack_update_canvas: { canvas_id: "F0AACANVAS1", action: "append", content: "## Rehearsal\n\nThe rehearsal passed." },
  slack_create_list: { name: "Launch tasks", description: "Tasks for the queue migration." },
  slack_update_list: { list_id: "F0AALIST001", name: WORK_LIST_UPDATED_NAME },
  slack_add_list_record: { list_id: "F0AALIST001", columns: { ...WORK_ADDED_FIELDS } },
  slack_update_list_record: { list_id: "F0AALIST001", record_id: "Rec0AARECORD1", updated_columns: { task: WORK_UPDATED_FIELDS.task } },
  slack_get_file_upload_url: { filename: "runbook.md", content_length: 2048 },
  slack_add_reaction: { channel_id: WORK_PUBLIC_CHANNEL, message_ts: "1794996900.000100", emoji: "tada" },
  slack_send_message: { channel_id: WORK_PUBLIC_CHANNEL, text: "Fixture raw send" },
  slack_send_message_draft: { channel_id: WORK_PUBLIC_CHANNEL, text: "Fixture raw draft" },
  slack_schedule_message: { channel_id: WORK_PUBLIC_CHANNEL, text: "Fixture raw schedule", post_at: String(POST_AT_SECONDS) },
  slack_complete_file_upload: { channel_id: WORK_PUBLIC_CHANNEL, files: [{ id: "F0AAFILE001" }], text: "Fixture raw file share" },
}

const RAW_READ_ARGUMENTS: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  slack_get_reactions: { channel_id: WORK_PUBLIC_CHANNEL, message_ts: "1794996900.000100" },
  slack_list_channel_members: { channel_id: WORK_PUBLIC_CHANNEL },
  slack_list_user_channels: { types: "public_channel,private_channel,mpim,im", limit: 200 },
  slack_read_canvas: { canvas_id: "F0AACANVAS1" },
  slack_read_channel: { channel_id: WORK_PUBLIC_CHANNEL, limit: 100 },
  slack_read_file: { file_id: "F0AAFILE001" },
  slack_read_list: { list_id: "F0AALIST001" },
  slack_read_thread: { channel_id: WORK_PUBLIC_CHANNEL, message_ts: "1794996900.000100", limit: 100 },
  slack_read_user_profile: { user_id: WORK_KAI },
  slack_search_channels: { query: "research" },
  slack_search_emojis: { query: "thumbsup" },
  slack_search_public: { query: "queue" },
  slack_search_public_and_private: { query: "queue" },
  slack_search_users: { query: "Kai" },
}

export const SLACK_RAW_MUTATION_ARGUMENTS = RAW_MUTATION_ARGUMENTS
export const SLACK_MCP_READ_ARGUMENTS = RAW_READ_ARGUMENTS

const mutatingMcpTools = new Set(
  Object.entries(manifest.methods)
    .filter(([method, item]) => method.startsWith("mcp:") && (item.class !== "read" || item.effect === "deny"))
    .map(([method]) => method.slice("mcp:".length)),
)

const mcpTools: readonly SyntheticMcpTool[] = Object.keys(manifest.methods)
  .filter((method) => method.startsWith("mcp:"))
  .map((method) => {
    const name = method.slice("mcp:".length)
    const mutating = mutatingMcpTools.has(name)
    const args = mutating ? RAW_MUTATION_ARGUMENTS[name] : RAW_READ_ARGUMENTS[name]
    if (args === undefined) throw new Error(`the synthetic fixture has no arguments for ${name}`)
    return { name, mutating, arguments: structuredClone(args) }
  })

export const SLACK_MCP_TOOLS = mcpTools

const workPath = (...segments: string[]): readonly string[] => ["accounts", "work", ...segments]

interface TransitionDefinition {
  readonly operation: string
  readonly target: string
  readonly path: readonly string[]
  readonly before?: unknown
  readonly after?: unknown
}

const effectOf = (account: SlackFixtureAlias, definition: TransitionDefinition): SyntheticExpectedEffect => ({
  operation: definition.operation,
  account,
  target: definition.target,
  state: {
    path: definition.path,
    ...(Object.hasOwn(definition, "before") ? { before: structuredClone(definition.before) } : {}),
    ...(Object.hasOwn(definition, "after") ? { after: structuredClone(definition.after) } : {}),
  },
})

const WORK_ACTION_DEFINITIONS: Readonly<Record<string, TransitionDefinition>> = {
  reply: {
    operation: "chat.postMessage",
    target: WORK_PUBLIC_CHANNEL,
    path: workPath("messages", WORK_PUBLIC_CHANNEL, REPLY_TS),
    after: { ts: REPLY_TS, user: WORK_SELF, text: WORK_POSTED_REPLY, threadTs: "1795081200.000500" },
  },
  send: {
    operation: "chat.postMessage",
    target: WORK_DM,
    path: workPath("messages", WORK_DM, REPLY_TS),
    after: { ts: REPLY_TS, user: WORK_SELF, text: WORK_POSTED_SEND },
  },
  delete: {
    operation: "chat.delete",
    target: "1794996900.000100",
    path: workPath("messages", WORK_PUBLIC_CHANNEL, "1794996900.000100"),
    before: WORK_OWN_MESSAGE,
  },
  mark_read: {
    operation: "conversations.mark",
    target: WORK_PUBLIC_CHANNEL,
    path: workPath("marks", WORK_PUBLIC_CHANNEL),
    after: "1794996900.000100",
  },
  channel_invite: {
    operation: "conversations.invite",
    target: WORK_PUBLIC_CHANNEL,
    path: workPath("conversations", WORK_PUBLIC_CHANNEL, "memberIds"),
    before: [WORK_SELF, WORK_KAI],
    after: [WORK_SELF, WORK_KAI, WORK_LEE],
  },
  react: {
    operation: "reactions.add",
    target: "1794996900.000100",
    path: workPath("reactions", WORK_PUBLIC_CHANNEL, "1794996900.000100", "thumbsup"),
    after: { channel: WORK_PUBLIC_CHANNEL, ts: "1794996900.000100", name: "thumbsup", user: WORK_SELF },
  },
  unreact: {
    operation: "reactions.remove",
    target: "1794996900.000100",
    path: workPath("reactions", WORK_PUBLIC_CHANNEL, "1794996900.000100", "wave"),
    before: WORK_REACTION_WAVE,
  },
  edit: {
    operation: "chat.update",
    target: "1794996900.000100",
    path: workPath("messages", WORK_PUBLIC_CHANNEL, "1794996900.000100", "text"),
    before: WORK_OWN_MESSAGE_TEXT,
    after: WORK_UPDATED_MESSAGE_TEXT,
  },
  schedule: {
    operation: "chat.scheduleMessage",
    target: WORK_SCHEDULED_CREATED,
    path: workPath("scheduled", WORK_SCHEDULED_CREATED),
    after: { id: WORK_SCHEDULED_CREATED, channel: WORK_DM, text: WORK_POSTED_SCHEDULE, post_at: String(POST_AT_SECONDS) },
  },
  channel_create: {
    operation: "slack_create_conversation",
    target: WORK_CREATED_CHANNEL,
    path: workPath("conversations", WORK_CREATED_CHANNEL),
    after: { id: WORK_CREATED_CHANNEL, kind: "public", name: "project-updates", archived: false, memberIds: [WORK_SELF, WORK_KAI] },
  },
  canvas_create: {
    operation: "slack_create_canvas",
    target: WORK_CANVAS_CREATED,
    path: workPath("canvases", WORK_CANVAS_CREATED),
    after: { id: WORK_CANVAS_CREATED, title: "Migration notes", content: "# Migration\n\nThe queue migration is on for Thursday." },
  },
  canvas_update: {
    operation: "slack_update_canvas",
    target: "F0AACANVAS1",
    path: workPath("canvases", "F0AACANVAS1", "content"),
    before: WORK_CANVAS_INITIAL_CONTENT,
    after: WORK_CANVAS_APPENDED_CONTENT,
  },
  list_create: {
    operation: "slack_create_list",
    target: WORK_LIST_CREATED,
    path: workPath("lists", WORK_LIST_CREATED),
    after: { id: WORK_LIST_CREATED, name: "Launch tasks", description: "Tasks for the queue migration.", columns: [], records: {} },
  },
  list_update: {
    operation: "slack_update_list",
    target: "F0AALIST001",
    path: workPath("lists", "F0AALIST001", "name"),
    before: WORK_LIST_INITIAL_NAME,
    after: WORK_LIST_UPDATED_NAME,
  },
  list_record_add: {
    operation: "slack_add_list_record",
    target: WORK_RECORD_CREATED,
    path: workPath("lists", "F0AALIST001", "records", WORK_RECORD_CREATED),
    after: { id: WORK_RECORD_CREATED, fields: WORK_ADDED_FIELDS },
  },
  list_record_update: {
    operation: "slack_update_list_record",
    target: "Rec0AARECORD1",
    path: workPath("lists", "F0AALIST001", "records", "Rec0AARECORD1", "fields"),
    before: WORK_INITIAL_FIELDS,
    after: WORK_UPDATED_FIELDS,
  },
  file_upload_url: {
    operation: "slack_get_file_upload_url",
    target: "runbook.md",
    path: workPath("uploads", "runbook.md"),
    after: { filename: "runbook.md", content_length: 2048, upload_url: WORK_UPLOAD_URL },
  },
  schedule_delete: {
    operation: "chat.deleteScheduledMessage",
    target: WORK_SCHEDULED_DELETED,
    path: workPath("scheduled", WORK_SCHEDULED_DELETED),
    before: WORK_DELETED_SCHEDULED,
  },
  channel_topic: {
    operation: "conversations.setTopic",
    target: WORK_PUBLIC_CHANNEL,
    path: workPath("topics", WORK_PUBLIC_CHANNEL),
    before: "Initial research topic",
    after: "Queue migration in progress",
  },
  channel_archive: {
    operation: "conversations.archive",
    target: WORK_PUBLIC_CHANNEL,
    path: workPath("conversations", WORK_PUBLIC_CHANNEL, "archived"),
    before: false,
    after: true,
  },
}

const WORK_MCP_DEFINITIONS: Readonly<Record<string, TransitionDefinition>> = {
  slack_create_conversation: WORK_ACTION_DEFINITIONS["channel_create"]!,
  slack_create_canvas: WORK_ACTION_DEFINITIONS["canvas_create"]!,
  slack_update_canvas: WORK_ACTION_DEFINITIONS["canvas_update"]!,
  slack_create_list: WORK_ACTION_DEFINITIONS["list_create"]!,
  slack_update_list: WORK_ACTION_DEFINITIONS["list_update"]!,
  slack_add_list_record: WORK_ACTION_DEFINITIONS["list_record_add"]!,
  slack_update_list_record: WORK_ACTION_DEFINITIONS["list_record_update"]!,
  slack_get_file_upload_url: WORK_ACTION_DEFINITIONS["file_upload_url"]!,
  slack_add_reaction: {
    operation: "slack_add_reaction",
    target: "1794996900.000100",
    path: workPath("reactions", WORK_PUBLIC_CHANNEL, "1794996900.000100", "tada"),
    after: { channel: WORK_PUBLIC_CHANNEL, ts: "1794996900.000100", name: "tada", user: WORK_SELF },
  },
  slack_send_message: {
    operation: "slack_send_message",
    target: WORK_PUBLIC_CHANNEL,
    path: workPath("messages", WORK_PUBLIC_CHANNEL, REPLY_TS),
    after: { ts: REPLY_TS, user: WORK_SELF, text: "Fixture raw send" },
  },
  slack_send_message_draft: {
    operation: "slack_send_message_draft",
    target: WORK_DRAFT,
    path: workPath("drafts", WORK_DRAFT),
    after: { id: WORK_DRAFT, channel_id: WORK_PUBLIC_CHANNEL, text: "Fixture raw draft" },
  },
  slack_schedule_message: {
    operation: "slack_schedule_message",
    target: WORK_RAW_SCHEDULED,
    path: workPath("scheduled", WORK_RAW_SCHEDULED),
    after: { id: WORK_RAW_SCHEDULED, channel: WORK_PUBLIC_CHANNEL, text: "Fixture raw schedule", post_at: String(POST_AT_SECONDS) },
  },
  slack_complete_file_upload: {
    operation: "slack_complete_file_upload",
    target: "F0AAFILE001",
    path: workPath("shares", WORK_SHARE),
    after: { id: WORK_SHARE, channel_id: WORK_PUBLIC_CHANNEL, files: [{ id: "F0AAFILE001" }], text: "Fixture raw file share" },
  },
}

const EXPECTED_EFFECTS: Readonly<Record<string, SyntheticExpectedEffect>> = {
  ...Object.fromEntries(
    manifest.actions
      .filter((action) => action.commit !== "revoke")
      .map((action) => {
        const definition = WORK_ACTION_DEFINITIONS[action.commit]
        if (definition === undefined) throw new Error(`the synthetic fixture has no expectation for ${action.commit}`)
        return [action.commit, effectOf("work", definition)]
      }),
  ),
  ...Object.fromEntries(Object.entries(WORK_MCP_DEFINITIONS).map(([tool, definition]) => [`mcp:${tool}`, effectOf("work", definition)])),
}

export const SLACK_EXPECTED_EFFECTS = EXPECTED_EFFECTS

const inputs = {
  ...Object.fromEntries(
    manifest.actions.map((action) => {
      const input = ACTION_INPUTS[action.id]
      if (input === undefined) throw new Error(`the synthetic fixture has no input for ${action.id}`)
      return [action.preview, structuredClone(input)]
    }),
  ),
  status: {},
  accounts_list: {},
  probe: { source: "workspace" },
  events_list: { source: "workspace", since: "2026-11-17T00:00:00Z", limit: 2, scope: { channels: [WORK_PUBLIC_CHANNEL] } },
  mentions_list: { source: "mentions", since: "2026-11-17T00:00:00Z", limit: 1 },
  direct_list: { source: "direct", since: "2026-11-17T00:00:00Z", limit: 1 },
  thread_read: { fields: { thread: `slack-thread:${WORK_PUBLIC_CHANNEL}:1794996900.000100` }, scope: { channels: [WORK_PUBLIC_CHANNEL] } },
  direct_thread_read: { fields: { thread: `slack-thread:${WORK_DM}:1795065000.000400` } },
  channels_list: { source: "workspace" },
  channels_snapshot: { source: "channels" },
  users_snapshot: { source: "users" },
}

export const SLACK_FIXTURE_INPUTS = inputs

const plain = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype", "toJSON"])
const RESERVED_OPTIONS = new Set(["access", "accounts", "allowUntestedHost", "execution", "permission", "permissions", "grants", "authority", "principal"])
const ASK_PROBES = new Set(["normal", "refusal", "approval", "repeat", "uncertain"])

export type SlackFixtureMcpStatus =
  | { readonly status: "connected" }
  | { readonly status: "pending" }
  | { readonly status: "disabled" }
  | { readonly status: "failed"; readonly error: string }
  | { readonly status: "needs_auth"; readonly error: string }

export interface SlackFixtureControls {
  readonly options?: Readonly<Record<string, unknown>> | undefined
  readonly mcpStatus?: Readonly<Record<string, SlackFixtureMcpStatus>> | undefined
}

export type SlackFixtureFactory = (spec: SyntheticProviderFixtureSpec) => SyntheticProviderFixture

interface ExtendedSlackFixtureSpec extends SyntheticProviderFixtureSpec {
  readonly options?: Readonly<Record<string, unknown>> | undefined
  readonly mcpStatus?: Readonly<Record<string, SlackFixtureMcpStatus>> | undefined
}

function checkOptions(value: unknown, where: string): void {
  if (!plain(value)) throw new Error(`SYNTHETIC_FIXTURE_INVALID: ${where} must be an object`)
  for (const [key, item] of Object.entries(value)) {
    if (RESERVED_OPTIONS.has(key)) throw new Error(`SYNTHETIC_FIXTURE_INVALID: ${where}.${key} is reserved and cannot be supplied by the fixture`)
    if (FORBIDDEN_KEYS.has(key)) throw new Error(`SYNTHETIC_FIXTURE_INVALID: ${where}.${key} is a forbidden key`)
    if (plain(item)) checkOptions(item, `${where}.${key}`)
    if (Array.isArray(item)) for (const entry of item) if (plain(entry)) checkOptions(entry, `${where}.${key}`)
  }
}

function checkControls(controls: unknown): SlackFixtureControls {
  if (!plain(controls)) throw new Error("SYNTHETIC_FIXTURE_INVALID: the fixture controls must be an object")
  for (const key of Object.keys(controls)) {
    if (key !== "options" && key !== "mcpStatus") throw new Error(`SYNTHETIC_FIXTURE_INVALID: controls has unknown field ${key}`)
  }
  if (controls["options"] !== undefined) checkOptions(controls["options"], "options")
  const mcpStatus = controls["mcpStatus"]
  if (mcpStatus !== undefined) {
    if (!plain(mcpStatus)) throw new Error("SYNTHETIC_FIXTURE_INVALID: mcpStatus must be a map")
    for (const [name, status] of Object.entries(mcpStatus)) {
      if (FORBIDDEN_KEYS.has(name)) throw new Error(`SYNTHETIC_FIXTURE_INVALID: mcpStatus.${name} is a forbidden key`)
      if (!plain(status)) throw new Error(`SYNTHETIC_FIXTURE_INVALID: mcpStatus.${name} must be an object`)
      for (const key of Object.keys(status)) {
        if (FORBIDDEN_KEYS.has(key)) throw new Error(`SYNTHETIC_FIXTURE_INVALID: mcpStatus.${name}.${key} is a forbidden key`)
        if (key !== "status" && key !== "error") throw new Error(`SYNTHETIC_FIXTURE_INVALID: mcpStatus.${name} carries an unexpected field`)
      }
      const kind = status["status"]
      if (kind !== "connected" && kind !== "pending" && kind !== "disabled" && kind !== "failed" && kind !== "needs_auth") {
        throw new Error(`SYNTHETIC_FIXTURE_INVALID: mcpStatus.${name}.status is invalid`)
      }
      if (kind === "failed" || kind === "needs_auth") {
        if (typeof status["error"] !== "string" || status["error"].trim() === "") {
          throw new Error(`SYNTHETIC_FIXTURE_INVALID: mcpStatus.${name}.error is required`)
        }
      } else if (Object.keys(status).length !== 1) {
        throw new Error(`SYNTHETIC_FIXTURE_INVALID: mcpStatus.${name} must carry only status`)
      }
    }
  }
  return controls as SlackFixtureControls
}

/** The deterministic fake person's answer to a Slack permission ask. Malformed or foreign asks are refused. */
export function slackAnswerAsk(ask: SyntheticAsk): SyntheticAskDecision {
  if (!plain(ask)) throw new Error("INPUT_INVALID: a permission ask must be an object. Next step: pass a Slack action ask.")
  for (const key of Object.keys(ask)) {
    if (key !== "action" && key !== "resources" && key !== "probe") {
      throw new Error(`INPUT_INVALID: a Slack ask does not accept field ${key}. Next step: pass only action, resources and probe.`)
    }
  }
  if (typeof ask["action"] !== "string" || !ask["action"].startsWith("slack.")) {
    throw new Error(`INPUT_INVALID: the Slack fixture answers only slack.* asks, not ${String(ask["action"])}. Next step: pass a Slack action ask.`)
  }
  const resources = ask["resources"]
  if (!Array.isArray(resources) || resources.length === 0 || resources.some((resource) => typeof resource !== "string" || resource.trim() === "")) {
    throw new Error("INPUT_INVALID: a Slack ask must list non-empty string resources. Next step: fix the permission ask.")
  }
  const probe = ask["probe"]
  if (typeof probe !== "string" || !ASK_PROBES.has(probe)) {
    throw new Error(`INPUT_INVALID: the Slack fixture has no ask probe ${JSON.stringify(probe)}. Next step: use a declared ask probe.`)
  }
  return probe === "refusal" ? "deny" : "approve"
}

function fixtureInvalid(what: string): never {
  throw new Error(`SYNTHETIC_FIXTURE_INVALID: ${what}. Next step: fix the synthetic Slack fixture call.`)
}

function exactKeys(value: Record<string, unknown>, where: string, required: readonly string[], optional: readonly string[] = []): void {
  const allowed = new Set([...required, ...optional])
  for (const key of Object.keys(value)) if (!allowed.has(key)) fixtureInvalid(`${where} has unknown field ${key}`)
  for (const key of required) {
    if (!Object.hasOwn(value, key)) fixtureInvalid(`${where} is missing field ${key}`)
  }
}

function asString(value: unknown, where: string, options: { readonly pattern?: RegExp; readonly allowEmpty?: boolean } = {}): string {
  if (typeof value !== "string") fixtureInvalid(`${where} must be a string`)
  if (options.allowEmpty !== true && value === "") fixtureInvalid(`${where} must not be empty`)
  if (options.pattern !== undefined && !options.pattern.test(value)) fixtureInvalid(`${where} has an invalid value`)
  return value
}

function asNumber(value: unknown, where: string, options: { readonly min?: number; readonly max?: number; readonly integer?: boolean } = {}): number {
  if (typeof value !== "number" || !Number.isFinite(value)) fixtureInvalid(`${where} must be a number`)
  if (options.integer === true && !Number.isInteger(value)) fixtureInvalid(`${where} must be an integer`)
  if (options.min !== undefined && value < options.min) fixtureInvalid(`${where} is below ${options.min}`)
  if (options.max !== undefined && value > options.max) fixtureInvalid(`${where} is above ${options.max}`)
  return value
}

function asBoolean(value: unknown, where: string): boolean {
  if (typeof value !== "boolean") fixtureInvalid(`${where} must be a boolean`)
  return value
}

function asStringArray(value: unknown, where: string, pattern?: RegExp): string[] {
  if (!Array.isArray(value)) fixtureInvalid(`${where} must be an array`)
  return value.map((item, index) => asString(item, `${where}[${index}]`, pattern === undefined ? {} : { pattern }))
}

function asRecord(value: unknown, where: string): Record<string, unknown> {
  if (!plain(value)) fixtureInvalid(`${where} must be an object`)
  return value
}

const TS_PATTERN = /^\d{10}\.\d{6}$/
const CONVERSATION_PATTERN = /^[CDG][A-Z0-9]{8,12}$/
const USER_PATTERN = /^[UW][A-Z0-9]{2,20}$/
const FILE_PATTERN = /^[A-Za-z0-9_-]{6,64}$/

const accountOfCredential = (rawCredential: string): SlackFixtureAlias | undefined =>
  (Object.entries(SLACK_FIXTURE_CREDENTIALS) as [SlackFixtureAlias, string][]).find(([, value]) => value === rawCredential)?.[0]

function stateOf(context: SyntheticProviderContext): SlackFixtureState {
  if (!plain(context)) fixtureInvalid("the adapter context must be an object")
  if (!plain(context.state)) fixtureInvalid("the adapter context needs mutable state")
  if (!plain(context.credentials)) fixtureInvalid("the adapter context needs synthetic credentials")
  if (typeof context.recordEffect !== "function") fixtureInvalid("the adapter context needs recordEffect")
  const state = context.state as unknown as SlackFixtureState
  if (!plain(state.accounts) || !plain(state.accounts.work) || !plain(state.accounts.personal)) {
    fixtureInvalid("the fixture state is missing the work or personal workspace")
  }
  return state
}

export interface SlackFetchObservation {
  readonly raw: unknown
  readonly url: string | undefined
  readonly method: string | undefined
  readonly headers: unknown
  readonly body: unknown
  readonly json: unknown
  readonly requestAccount: unknown
  readonly account: string | undefined
  ok: boolean
  error?: string | undefined
}

export interface SlackMcpObservation {
  readonly rawCall: unknown
  readonly server: string | undefined
  readonly account: string | undefined
  readonly contextAccount: string | undefined
  readonly alias: string | undefined
  readonly tool: string | undefined
  readonly arguments: Record<string, unknown> | undefined
  ok: boolean
  error?: string | undefined
}

function safeClone<T>(value: T): T {
  try {
    return structuredClone(value)
  } catch {
    return value
  }
}

const FETCH_METHODS = new Set([
  "auth.test",
  "conversations.mark",
  "conversations.invite",
  "conversations.setTopic",
  "conversations.archive",
  "assistant.search.context",
  "chat.postMessage",
  "chat.update",
  "chat.scheduleMessage",
  "chat.deleteScheduledMessage",
  "chat.delete",
  "reactions.add",
  "reactions.remove",
  "conversations.open",
  "conversations.info",
  "conversations.replies",
  "conversations.history",
  "users.conversations",
  "users.info",
  "users.list",
  "files.info",
  "files.completeUploadExternal",
])

function parseFormBody(body: string): Record<string, string> {
  const params: Record<string, string> = {}
  if (body === "") return params
  for (const pair of body.split("&")) {
    if (pair === "") continue
    const index = pair.indexOf("=")
    const rawKey = index === -1 ? pair : pair.slice(0, index)
    const rawValue = index === -1 ? "" : pair.slice(index + 1)
    const key = decodeURIComponent(rawKey.replaceAll("+", " "))
    const value = decodeURIComponent(rawValue.replaceAll("+", " "))
    if (Object.hasOwn(params, key)) fixtureInvalid(`the Slack request repeats parameter ${key}`)
    params[key] = value
  }
  return params
}

/**
 * The actual fixture fetch adapter. Records every boundary request before validation, requires the synthetic
 * credential's own alias, rejects foreign hosts, unknown methods, missing/duplicate/unknown fields and wrong payloads,
 * mutates the target workspace and records one observed effect for each mutation.
 */
export async function callSlackFetch(
  request: SyntheticFetchRequest,
  context: SyntheticProviderContext,
  observe?: (observation: SlackFetchObservation) => void,
): Promise<SyntheticFetchResponse> {
  const raw = safeClone(request)
  const held: Record<string, unknown> = plain(request) ? request : {}
  const headers = held["headers"]
  const rawAccount = held["account"]
  const authHeader = plain(headers) ? headers["authorization"] : undefined
  const rawCredential = typeof authHeader === "string" && authHeader.startsWith("Bearer ") ? authHeader.slice("Bearer ".length) : undefined
  const derived = rawCredential === undefined ? undefined : accountOfCredential(rawCredential)
  const candidate = typeof rawAccount === "string" ? rawAccount : derived
  const observation: SlackFetchObservation = {
    raw,
    url: typeof held["url"] === "string" ? held["url"] : undefined,
    method: typeof held["method"] === "string" ? held["method"] : undefined,
    headers: safeClone(headers),
    body: safeClone(held["body"]),
    json: safeClone(held["json"]),
    requestAccount: safeClone(rawAccount),
    account: candidate,
    ok: false,
  }
  observe?.(observation)
  try {
    const response = await dispatchSlackFetch(request, context, rawCredential, candidate)
    observation.ok = true
    return response
  } catch (error) {
    observation.error = error instanceof Error ? error.message : String(error)
    throw error
  }
}

async function dispatchSlackFetch(
  request: SyntheticFetchRequest,
  context: SyntheticProviderContext,
  rawCredential: string | undefined,
  candidate: string | undefined,
): Promise<SyntheticFetchResponse> {
  const state = stateOf(context)
  if (!plain(request)) fixtureInvalid("a fetch request must be an object")
  const url = asString(request.url, "fetch.url")
  const method = asString(request.method, "fetch.method").toUpperCase()
  const body = typeof request.body === "string" ? request.body : fixtureInvalid("fetch.body must be a string")
  if (request.headers === undefined || !plain(request.headers)) fixtureInvalid("fetch.headers must be an object")
  for (const [key, value] of Object.entries(request.headers)) {
    if (typeof value !== "string") fixtureInvalid(`fetch.headers.${key} must be a string`)
  }
  if (method !== "POST") fixtureInvalid(`Slack fixture fetch only accepts POST, not ${method}`)
  const match = /^https:\/\/slack\.com\/api\/([A-Za-z][A-Za-z0-9.]*)$/.exec(url)
  if (match === null) fixtureInvalid(`fetch.url ${JSON.stringify(url)} is not a Slack API method address`)
  const apiMethod = match[1]!
  if (!FETCH_METHODS.has(apiMethod)) fixtureInvalid(`unknown Slack Web API method ${apiMethod}`)
  if (request.account !== undefined && typeof request.account !== "string") fixtureInvalid("fetch.account must be a string")
  const requestAccount = request.account
  if (rawCredential === undefined) fixtureInvalid("fetch.headers.authorization must carry a synthetic Slack bearer credential")
  const tokenAlias = accountOfCredential(rawCredential)
  if (tokenAlias === undefined) fixtureInvalid("fetch.headers.authorization carries an unknown synthetic credential")
  if (requestAccount !== undefined && requestAccount !== tokenAlias) {
    fixtureInvalid(`fetch.account ${requestAccount} does not match the credential's alias ${tokenAlias}`)
  }
  if (candidate !== undefined && candidate !== tokenAlias) fixtureInvalid(`fetch account ${candidate} does not match ${tokenAlias}`)
  if (context.account !== undefined && context.account !== tokenAlias) {
    fixtureInvalid(`active context account ${String(context.account)} does not match the credential's alias ${tokenAlias}`)
  }
  if (context.credentials[tokenAlias] !== SLACK_FIXTURE_CREDENTIALS[tokenAlias]) {
    fixtureInvalid(`the fixture context has no matching synthetic credential for ${tokenAlias}`)
  }
  const params = parseFormBody(body)
  const workspace = state.accounts[tokenAlias]
  const account = tokenAlias
  const identity = workspace.identity
  const response = runSlackFetch(workspace, apiMethod, params, identity)
  if (response.effect !== undefined) {
    context.recordEffect({
      operation: response.effect.operation,
      account,
      target: response.effect.target,
      detail: { method: apiMethod, params: cloneParams(params), ...response.effect.detail },
    })
  }
  return response.answer
}

const cloneParams = (params: Readonly<Record<string, string>>): Record<string, string> => ({ ...params })

interface FetchResult {
  readonly answer: SyntheticFetchResponse
  readonly effect?: { readonly operation: string; readonly target: string; readonly detail?: Record<string, unknown> }
}

const slackOk = (body: Record<string, unknown> = {}, headers?: Record<string, string>): SyntheticFetchResponse => ({
  status: 200,
  ...(headers === undefined ? {} : { headers }),
  body: { ok: true, ...body },
})

const slackError = (error: string): SyntheticFetchResponse => ({
  status: 200,
  body: { ok: false, error },
})

function requireConversation(workspace: SlackFixtureWorkspace, id: string): SlackFixtureConversation | undefined {
  return workspace.conversations[id]
}

function nextMessageTs(workspace: SlackFixtureWorkspace, channel: string): string {
  const baseMatch = /^(\d+)\.(\d{6})$/.exec(REPLY_TS)!
  let max = BigInt(baseMatch[1]!) * 1_000_000n + BigInt(baseMatch[2]!) - 1n
  for (const ts of Object.keys(workspace.messages[channel] ?? {})) {
    const match = /^(\d+)\.(\d{6})$/.exec(ts)
    if (match !== null) {
      const value = BigInt(match[1]!) * 1_000_000n + BigInt(match[2]!)
      if (value > max) max = value
    }
  }
  const next = max + 1n
  return `${next / 1_000_000n}.${String(next % 1_000_000n).padStart(6, "0")}`
}

function nextScheduledId(workspace: SlackFixtureWorkspace): string {
  for (const suffix of ["02", "03", "04", "05", "06", "07", "08", "09", "10"]) {
    const id = `Q0AASCHED${suffix}`
    if (workspace.scheduled[id] === undefined) return id
  }
  return "Q0AASCHED99"
}

function wireMessage(workspace: SlackFixtureWorkspace, message: SlackFixtureMessage): Record<string, unknown> {
  const person = workspace.people[message.user]
  return {
    ts: message.ts,
    user: message.user,
    ...(person?.name === undefined ? {} : { user_name: person.name }),
    text: message.text,
    ...(message.threadTs === undefined ? {} : { thread_ts: message.threadTs }),
  }
}

function channelLabel(workspace: SlackFixtureWorkspace, conversation: SlackFixtureConversation): string {
  if (conversation.kind === "im") {
    const person = conversation.user === undefined ? undefined : workspace.people[conversation.user]
    return `${person?.name ?? conversation.user ?? conversation.id} (direct message)`
  }
  const name = conversation.name ?? conversation.id
  return conversation.kind === "private" ? `${name} (private)` : name
}

function searchItems(workspace: SlackFixtureWorkspace, query: string): Record<string, unknown>[] {
  if (query === "to:me") return workspace.directMessages.map((item) => ({ ...item }))
  if (query === "from:me") return workspace.ownReplies.map((item) => ({ ...item }))
  if (query.startsWith("<@")) return workspace.mentions.map((item) => ({ ...item }))
  const needle = query.toLowerCase()
  const found: Record<string, unknown>[] = []
  for (const [channel, messages] of Object.entries(workspace.messages)) {
    const conversation = workspace.conversations[channel]
    if (conversation === undefined) continue
    for (const message of Object.values(messages)) {
      if (!message.text.toLowerCase().includes(needle)) continue
      const person = workspace.people[message.user]
      found.push({
        channel_id: channel,
        ...(conversation.name === undefined ? {} : { channel_name: conversation.name }),
        is_im: conversation.kind === "im",
        is_mpim: conversation.kind === "mpim",
        channel_type: conversation.kind === "public" ? "public_channel" : conversation.kind === "private" ? "private_channel" : conversation.kind === "mpim" ? "mpim" : "im",
        message_ts: message.ts,
        author_user_id: message.user,
        ...(person?.name === undefined ? {} : { author_name: person.name }),
        content: message.text,
        ...(message.threadTs === undefined ? {} : { thread_ts: message.threadTs }),
      })
    }
  }
  return found
}

function runSlackFetch(
  workspace: SlackFixtureWorkspace,
  method: string,
  params: Record<string, string>,
  identity: SlackFixtureWorkspace["identity"],
): FetchResult {
  switch (method) {
    case "auth.test": {
      exactKeys(params, "auth.test", [])
      return {
        answer: slackOk(
          {
            team_id: identity.teamId,
            team: identity.teamName,
            user_id: identity.userId,
            user: identity.userName,
            url: `https://${identity.host}/`,
          },
          { "x-oauth-scopes": identity.scopes.join(",") },
        ),
      }
    }
    case "conversations.info": {
      exactKeys(params, "conversations.info", ["channel"], ["include_num_members"])
      if (params["include_num_members"] !== undefined) asString(params["include_num_members"], "conversations.info.include_num_members", { pattern: /^(?:true|false)$/ })
      const channel = asString(params["channel"], "conversations.info.channel", { pattern: CONVERSATION_PATTERN })
      const found = requireConversation(workspace, channel)
      if (found === undefined) return { answer: slackError("channel_not_found") }
      return {
        answer: slackOk({
          channel: {
            id: found.id,
            ...(found.name === undefined ? {} : { name: found.name }),
            is_private: found.kind === "private",
            is_im: found.kind === "im",
            is_mpim: found.kind === "mpim",
            is_archived: found.archived,
            num_members: found.memberIds.length,
            ...(found.user === undefined ? {} : { user: found.user }),
          },
        }),
      }
    }
    case "conversations.open": {
      exactKeys(params, "conversations.open", ["users"], ["return_im"])
      if (params["return_im"] !== undefined) asString(params["return_im"], "conversations.open.return_im", { pattern: /^(?:true|false)$/ })
      const user = asString(params["users"], "conversations.open.users", { pattern: USER_PATTERN })
      if (workspace.people[user] === undefined) return { answer: slackError("user_not_found") }
      const found = Object.values(workspace.conversations).find((item) => item.kind === "im" && item.user === user)
      if (found === undefined) return { answer: slackError("user_not_found") }
      return { answer: slackOk({ channel: { id: found.id, user } }) }
    }
    case "conversations.replies": {
      exactKeys(params, "conversations.replies", ["channel", "ts"], ["oldest", "latest", "inclusive", "limit"])
      const channel = asString(params["channel"], "conversations.replies.channel", { pattern: CONVERSATION_PATTERN })
      const rootTs = asString(params["ts"], "conversations.replies.ts", { pattern: /^\d{9,11}\.\d{1,6}$/ })
      const found = requireConversation(workspace, channel)
      if (found === undefined) return { answer: slackError("channel_not_found") }
      const oldest = params["oldest"] === undefined ? undefined : Number(params["oldest"])
      const latest = params["latest"] === undefined ? undefined : Number(params["latest"])
      const inclusive = params["inclusive"] === "true"
      const limit = params["limit"] === undefined ? 100 : asNumber(Number(params["limit"]), "conversations.replies.limit", { integer: true, min: 1, max: 1000 })
      const all = Object.values(workspace.messages[channel] ?? {})
      const thread = all
        .filter((message) => message.ts === rootTs || message.threadTs === rootTs)
        .filter((message) => {
          const ts = Number(message.ts)
          if (oldest !== undefined && Number.isFinite(oldest) && (inclusive ? ts < oldest : ts <= oldest)) return false
          if (latest !== undefined && Number.isFinite(latest) && (inclusive ? ts > latest : ts >= latest)) return false
          return true
        })
        .sort((left, right) => (Number(left.ts) < Number(right.ts) ? -1 : 1))
      return {
        answer: slackOk({
          messages: thread.slice(0, limit).map((message) => wireMessage(workspace, message)),
          has_more: false,
          response_metadata: { next_cursor: "" },
        }),
      }
    }
    case "conversations.history": {
      exactKeys(params, "conversations.history", ["channel"], ["oldest", "latest", "cursor", "limit"])
      const channel = asString(params["channel"], "conversations.history.channel", { pattern: CONVERSATION_PATTERN })
      if (requireConversation(workspace, channel) === undefined) return { answer: slackError("channel_not_found") }
      const oldest = params["oldest"] === undefined ? undefined : Number(params["oldest"])
      const latest = params["latest"] === undefined ? undefined : Number(params["latest"])
      const limit = params["limit"] === undefined ? 100 : asNumber(Number(params["limit"]), "conversations.history.limit", { integer: true, min: 1, max: 1000 })
      const cursor = params["cursor"] === undefined ? 0 : asNumber(Number(params["cursor"]), "conversations.history.cursor", { integer: true, min: 0 })
      const sorted = Object.values(workspace.messages[channel] ?? {})
        .filter((message) => {
          const ts = Number(message.ts)
          if (oldest !== undefined && Number.isFinite(oldest) && ts <= oldest) return false
          if (latest !== undefined && Number.isFinite(latest) && ts >= latest) return false
          return true
        })
        .sort((left, right) => (Number(left.ts) > Number(right.ts) ? -1 : 1))
      const slice = sorted.slice(cursor, cursor + limit)
      const next = cursor + slice.length < sorted.length ? String(cursor + slice.length) : ""
      return {
        answer: slackOk({
          messages: slice.map((message) => wireMessage(workspace, message)),
          has_more: next !== "",
          response_metadata: { next_cursor: next },
        }),
      }
    }
    case "assistant.search.context": {
      exactKeys(
        params,
        "assistant.search.context",
        ["query"],
        ["channel_types", "content_types", "sort", "sort_dir", "after", "before", "limit", "cursor"],
      )
      const query = asString(params["query"], "assistant.search.context.query")
      for (const key of ["channel_types", "content_types", "sort"]) {
        if (params[key] !== undefined) asString(params[key]!, `assistant.search.context.${key}`)
      }
      const sortDir = params["sort_dir"] ?? "desc"
      if (sortDir !== "asc" && sortDir !== "desc") fixtureInvalid("assistant.search.context.sort_dir must be asc or desc")
      const after = params["after"] === undefined ? undefined : asNumber(Number(params["after"]), "assistant.search.context.after")
      const before = params["before"] === undefined ? undefined : asNumber(Number(params["before"]), "assistant.search.context.before")
      const limit = params["limit"] === undefined ? 20 : asNumber(Number(params["limit"]), "assistant.search.context.limit", { integer: true, min: 1, max: 200 })
      const cursor = params["cursor"] === undefined ? 0 : asNumber(Number(params["cursor"]), "assistant.search.context.cursor", { integer: true, min: 0 })
      const filtered = searchItems(workspace, query).filter((item) => {
        const ts = typeof item["message_ts"] === "string" ? Number(item["message_ts"]) : NaN
        if (after !== undefined && (!Number.isFinite(ts) || ts < after)) return false
        if (before !== undefined && (!Number.isFinite(ts) || ts > before)) return false
        return true
      })
      const sorted = [...filtered].sort((left, right) => {
        const l = String(left["message_ts"] ?? "")
        const r = String(right["message_ts"] ?? "")
        if (l === r) return 0
        return sortDir === "asc" ? (l < r ? -1 : 1) : l < r ? 1 : -1
      })
      const slice = sorted.slice(cursor, cursor + limit)
      const next = cursor + slice.length < sorted.length ? String(cursor + slice.length) : ""
      return {
        answer: slackOk({ results: { messages: slice }, response_metadata: { next_cursor: next } }),
      }
    }
    case "users.info": {
      exactKeys(params, "users.info", ["user"])
      const user = asString(params["user"], "users.info.user", { pattern: USER_PATTERN })
      const found = workspace.people[user]
      if (found === undefined) return { answer: slackError("user_not_found") }
      return {
        answer: slackOk({
          user: {
            id: found.id,
            ...(found.name === undefined ? {} : { name: found.name, profile: { display_name: found.name } }),
            deleted: found.deleted,
          },
        }),
      }
    }
    case "users.list": {
      exactKeys(params, "users.list", [], ["limit", "cursor"])
      if (params["limit"] !== undefined) asNumber(Number(params["limit"]), "users.list.limit", { integer: true, min: 1, max: 1000 })
      if (params["cursor"] !== undefined && params["cursor"] !== "") fixtureInvalid("users.list cursor is unsupported by this fixture")
      return {
        answer: slackOk({
          members: Object.values(workspace.people).map((person) => ({
            id: person.id,
            ...(person.name === undefined ? {} : { name: person.name, profile: { display_name: person.name } }),
            deleted: person.deleted,
          })),
          response_metadata: { next_cursor: "" },
        }),
      }
    }
    case "files.info": {
      exactKeys(params, "files.info", ["file"])
      const id = asString(params["file"], "files.info.file", { pattern: FILE_PATTERN })
      const file = workspace.files[id]
      if (file !== undefined) {
        return {
          answer: slackOk({
            file: { id, ...(file.name === undefined ? {} : { name: file.name }), ...(file.title === undefined ? {} : { title: file.title }) },
          }),
        }
      }
      const canvas = workspace.canvases[id]
      if (canvas !== undefined) return { answer: slackOk({ file: { id, name: canvas.title, title: canvas.title } }) }
      const list = workspace.lists[id]
      if (list !== undefined) return { answer: slackOk({ file: { id, name: list.name, title: list.name } }) }
      return { answer: slackError("file_not_found") }
    }
    case "conversations.mark": {
      exactKeys(params, "conversations.mark", ["channel", "ts"])
      const channel = asString(params["channel"], "conversations.mark.channel", { pattern: CONVERSATION_PATTERN })
      const ts = asString(params["ts"], "conversations.mark.ts", { pattern: TS_PATTERN })
      if (requireConversation(workspace, channel) === undefined) return { answer: slackError("channel_not_found") }
      workspace.marks[channel] = ts
      return { answer: slackOk({}), effect: { operation: "conversations.mark", target: channel, detail: { ts } } }
    }
    case "conversations.invite": {
      exactKeys(params, "conversations.invite", ["channel", "users"])
      const channel = asString(params["channel"], "conversations.invite.channel", { pattern: CONVERSATION_PATTERN })
      const users = asString(params["users"], "conversations.invite.users").split(",")
      if (users.length === 0 || users.some((user) => !USER_PATTERN.test(user))) fixtureInvalid("conversations.invite.users must be comma-separated user ids")
      if (new Set(users).size !== users.length) fixtureInvalid("conversations.invite.users repeats a person")
      const found = requireConversation(workspace, channel)
      if (found === undefined) return { answer: slackError("channel_not_found") }
      for (const user of users) {
        if (workspace.people[user] === undefined) return { answer: slackError("user_not_found") }
        if (user === identity.userId) return { answer: slackError("cant_invite_self") }
      }
      const already = users.filter((user) => found.memberIds.includes(user))
      if (already.length > 0) return { answer: slackError("already_in_channel") }
      found.memberIds.push(...users)
      return { answer: slackOk({}), effect: { operation: "conversations.invite", target: channel, detail: { users } } }
    }
    case "conversations.setTopic": {
      exactKeys(params, "conversations.setTopic", ["channel", "topic"])
      const channel = asString(params["channel"], "conversations.setTopic.channel", { pattern: CONVERSATION_PATTERN })
      const topic = asString(params["topic"], "conversations.setTopic.topic")
      const found = requireConversation(workspace, channel)
      if (found === undefined || found.kind === "im" || found.kind === "mpim") return { answer: slackError("channel_not_found") }
      workspace.topics[channel] = topic
      return { answer: slackOk({}), effect: { operation: "conversations.setTopic", target: channel, detail: { topic } } }
    }
    case "conversations.archive": {
      exactKeys(params, "conversations.archive", ["channel"])
      const channel = asString(params["channel"], "conversations.archive.channel", { pattern: CONVERSATION_PATTERN })
      const found = requireConversation(workspace, channel)
      if (found === undefined) return { answer: slackError("channel_not_found") }
      if (found.archived) return { answer: slackError("already_archived") }
      found.archived = true
      return { answer: slackOk({}), effect: { operation: "conversations.archive", target: channel } }
    }
    case "chat.postMessage": {
      exactKeys(params, "chat.postMessage", ["channel", "text"], ["thread_ts"])
      const channel = asString(params["channel"], "chat.postMessage.channel", { pattern: CONVERSATION_PATTERN })
      const text = asString(params["text"], "chat.postMessage.text")
      const threadTs = params["thread_ts"] === undefined ? undefined : asString(params["thread_ts"], "chat.postMessage.thread_ts", { pattern: TS_PATTERN })
      if (requireConversation(workspace, channel) === undefined) return { answer: slackError("channel_not_found") }
      const messages = (workspace.messages[channel] ??= {})
      const postedTs = nextMessageTs(workspace, channel)
      messages[postedTs] = { ts: postedTs, user: identity.userId, text, ...(threadTs === undefined ? {} : { threadTs }) }
      return { answer: slackOk({ channel, ts: postedTs }), effect: { operation: "chat.postMessage", target: channel, detail: { ts: postedTs, text, ...(threadTs === undefined ? {} : { thread_ts: threadTs }) } } }
    }
    case "chat.update": {
      exactKeys(params, "chat.update", ["channel", "ts", "text"])
      const channel = asString(params["channel"], "chat.update.channel", { pattern: CONVERSATION_PATTERN })
      const ts = asString(params["ts"], "chat.update.ts", { pattern: TS_PATTERN })
      const text = asString(params["text"], "chat.update.text")
      const message = workspace.messages[channel]?.[ts]
      if (message === undefined) return { answer: slackError("message_not_found") }
      if (message.user !== identity.userId) return { answer: slackError("cant_update_message") }
      message.text = text
      return { answer: slackOk({ channel, ts, text }), effect: { operation: "chat.update", target: ts, detail: { channel, text } } }
    }
    case "chat.delete": {
      exactKeys(params, "chat.delete", ["channel", "ts"])
      const channel = asString(params["channel"], "chat.delete.channel", { pattern: CONVERSATION_PATTERN })
      const ts = asString(params["ts"], "chat.delete.ts", { pattern: TS_PATTERN })
      const messages = workspace.messages[channel]
      const message = messages?.[ts]
      if (message === undefined) return { answer: slackError("message_not_found") }
      if (message.user !== identity.userId) return { answer: slackError("cant_delete_message") }
      delete messages![ts]
      return { answer: slackOk({ channel, ts }), effect: { operation: "chat.delete", target: ts, detail: { channel } } }
    }
    case "chat.scheduleMessage": {
      exactKeys(params, "chat.scheduleMessage", ["channel", "text", "post_at"], ["thread_ts"])
      const channel = asString(params["channel"], "chat.scheduleMessage.channel", { pattern: CONVERSATION_PATTERN })
      const text = asString(params["text"], "chat.scheduleMessage.text")
      const postAt = asString(params["post_at"], "chat.scheduleMessage.post_at", { pattern: /^\d{1,12}$/ })
      const threadTs = params["thread_ts"] === undefined ? undefined : asString(params["thread_ts"], "chat.scheduleMessage.thread_ts", { pattern: TS_PATTERN })
      if (requireConversation(workspace, channel) === undefined) return { answer: slackError("channel_not_found") }
      const id = nextScheduledId(workspace)
      workspace.scheduled[id] = { id, channel, text, post_at: postAt, ...(threadTs === undefined ? {} : {}) } as SlackFixtureScheduled
      return {
        answer: slackOk({ channel, ts: REPLY_TS, scheduled_message_id: id }),
        effect: { operation: "chat.scheduleMessage", target: id, detail: { channel, text, post_at: postAt, ...(threadTs === undefined ? {} : { thread_ts: threadTs }) } },
      }
    }
    case "chat.deleteScheduledMessage": {
      exactKeys(params, "chat.deleteScheduledMessage", ["channel", "scheduled_message_id"])
      const channel = asString(params["channel"], "chat.deleteScheduledMessage.channel", { pattern: CONVERSATION_PATTERN })
      const id = asString(params["scheduled_message_id"], "chat.deleteScheduledMessage.scheduled_message_id")
      const scheduled = workspace.scheduled[id]
      if (scheduled === undefined || scheduled.channel !== channel) return { answer: slackError("invalid_scheduled_message_id") }
      delete workspace.scheduled[id]
      return { answer: slackOk({}), effect: { operation: "chat.deleteScheduledMessage", target: id, detail: { channel } } }
    }
    case "reactions.add": {
      exactKeys(params, "reactions.add", ["channel", "timestamp", "name"])
      const channel = asString(params["channel"], "reactions.add.channel", { pattern: CONVERSATION_PATTERN })
      const ts = asString(params["timestamp"], "reactions.add.timestamp", { pattern: TS_PATTERN })
      const name = asString(params["name"], "reactions.add.name", { pattern: /^[a-z0-9_+-]{1,100}$/ })
      if (workspace.messages[channel]?.[ts] === undefined) return { answer: slackError("message_not_found") }
      const byTimestamp = (workspace.reactions[channel] ??= {})
      const byName = (byTimestamp[ts] ??= {})
      if (byName[name] !== undefined) return { answer: slackError("already_reacted") }
      byName[name] = { channel, ts, name, user: identity.userId }
      return { answer: slackOk({}), effect: { operation: "reactions.add", target: ts, detail: { channel, name } } }
    }
    case "reactions.remove": {
      exactKeys(params, "reactions.remove", ["channel", "timestamp", "name"])
      const channel = asString(params["channel"], "reactions.remove.channel", { pattern: CONVERSATION_PATTERN })
      const ts = asString(params["timestamp"], "reactions.remove.timestamp", { pattern: TS_PATTERN })
      const name = asString(params["name"], "reactions.remove.name", { pattern: /^[a-z0-9_+-]{1,100}$/ })
      const byName = workspace.reactions[channel]?.[ts]
      if (byName?.[name] === undefined) return { answer: slackError("no_reaction") }
      if (byName[name]!.user !== identity.userId) return { answer: slackError("no_reaction") }
      delete byName[name]
      return { answer: slackOk({}), effect: { operation: "reactions.remove", target: ts, detail: { channel, name } } }
    }
    case "files.completeUploadExternal": {
      exactKeys(params, "files.completeUploadExternal", ["files", "channel_id"], ["initial_comment"])
      const channel = asString(params["channel_id"], "files.completeUploadExternal.channel_id", { pattern: CONVERSATION_PATTERN })
      const text = params["initial_comment"] === undefined ? "" : asString(params["initial_comment"], "files.completeUploadExternal.initial_comment", { allowEmpty: true })
      let files: unknown
      try {
        files = JSON.parse(params["files"] ?? "")
      } catch {
        fixtureInvalid("files.completeUploadExternal.files must be JSON")
      }
      if (!Array.isArray(files) || files.length === 0) fixtureInvalid("files.completeUploadExternal.files must be a non-empty JSON array")
      for (const [index, item] of files.entries()) {
        const held = asRecord(item, `files.completeUploadExternal.files[${index}]`)
        exactKeys(held, `files.completeUploadExternal.files[${index}]`, ["id"], ["title"])
        asString(held["id"], `files.completeUploadExternal.files[${index}].id`, { pattern: FILE_PATTERN })
        if (held["title"] !== undefined) asString(held["title"], `files.completeUploadExternal.files[${index}].title`)
      }
      if (requireConversation(workspace, channel) === undefined) return { answer: slackError("channel_not_found") }
      const newTs = nextMessageTs(workspace, channel)
      workspace.messages[channel] ??= {}
      workspace.messages[channel]![newTs] = { ts: newTs, user: identity.userId, text }
      return {
        answer: slackOk({ files: [{ id: (files[0] as Record<string, unknown>)["id"], shares: { public: { [channel]: [{ ts: newTs }] } } }] }),
        effect: { operation: "files.completeUploadExternal", target: channel, detail: { ts: newTs, files, text } },
      }
    }
    case "users.conversations": {
      exactKeys(params, "users.conversations", [], ["types", "limit", "exclude_archived", "cursor"])
      if (params["types"] !== undefined) asString(params["types"], "users.conversations.types")
      if (params["limit"] !== undefined) asNumber(Number(params["limit"]), "users.conversations.limit", { integer: true, min: 1, max: 1000 })
      if (params["exclude_archived"] !== undefined) asString(params["exclude_archived"], "users.conversations.exclude_archived", { pattern: /^(?:true|false)$/ })
      if (params["cursor"] !== undefined && params["cursor"] !== "") fixtureInvalid("users.conversations cursor is unsupported by this fixture")
      const types = new Set((params["types"] ?? "public_channel,private_channel,mpim,im").split(","))
      const excludeArchived = params["exclude_archived"] === "true"
      const channels = Object.values(workspace.conversations)
        .filter((item) => !excludeArchived || !item.archived)
        .filter((item) => {
          if (item.kind === "public") return types.has("public_channel")
          if (item.kind === "private") return types.has("private_channel")
          return types.has(item.kind)
        })
        .map((item) => ({
          id: item.id,
          name: channelLabel(workspace, item),
          is_private: item.kind === "private",
          is_im: item.kind === "im",
          is_mpim: item.kind === "mpim",
          is_archived: item.archived,
          is_member: true,
          ...(item.user === undefined ? {} : { user: item.user }),
        }))
      return { answer: slackOk({ channels, response_metadata: { next_cursor: "" } }) }
    }
    default:
      fixtureInvalid(`the Slack fixture does not implement Web API method ${method}`)
  }
}

const MCP_TOOL_NAMES = new Set(mcpTools.map((tool) => tool.name))

function parseMcpCall(call: SyntheticMcpCall, context: SyntheticProviderContext): {
  readonly account: SlackFixtureAlias
  readonly state: SlackFixtureState
  readonly workspace: SlackFixtureWorkspace
  readonly tool: string
  readonly args: Record<string, unknown>
} {
  const state = stateOf(context)
  if (!plain(call)) fixtureInvalid("an MCP call must be an object")
  exactKeys(call, "mcp call", ["server", "tool", "arguments"], ["account"])
  const server = asString(call.server, "mcp.server")
  const tool = asString(call.tool, "mcp.tool")
  if (!MCP_TOOL_NAMES.has(tool)) fixtureInvalid(`unknown Slack MCP tool ${tool}`)
  const args = asRecord(call.arguments, "mcp.arguments")
  if (call.account !== undefined && (typeof call.account !== "string" || !SLACK_FIXTURE_ALIASES.includes(call.account as SlackFixtureAlias))) {
    fixtureInvalid(`unknown fixture account ${String(call.account)}`)
  }
  if (context.account !== undefined && (typeof context.account !== "string" || !SLACK_FIXTURE_ALIASES.includes(context.account as SlackFixtureAlias))) {
    fixtureInvalid(`unknown active fixture account ${String(context.account)}`)
  }
  if (call.account !== undefined && context.account !== undefined && call.account !== context.account) {
    fixtureInvalid(`mcp account ${call.account} does not match active account ${context.account}`)
  }
  const alias = (call.account ?? context.account) as SlackFixtureAlias | undefined
  if (alias === undefined) fixtureInvalid("the mcp call names no account or active account")
  if (server !== serverName(alias)) fixtureInvalid(`mcp server ${server} does not match account ${alias} (${serverName(alias)})`)
  if (context.credentials[alias] !== SLACK_FIXTURE_CREDENTIALS[alias]) {
    fixtureInvalid(`the fixture context has no matching synthetic credential for ${alias}`)
  }
  return { account: alias, state, workspace: state.accounts[alias], tool, args }
}

/**
 * The actual fixture MCP adapter. Records the complete call at the boundary before validation, requires the exact
 * alias/server pair, validates every argument field (including explicit nulls and extra arguments) before dispatch,
 * and records one exactly observed effect for every state-changing tool.
 */
export async function callSlackMcp(
  call: SyntheticMcpCall,
  context: SyntheticProviderContext,
  observe?: (observation: SlackMcpObservation) => void,
): Promise<unknown> {
  const raw = safeClone(call)
  const held: Record<string, unknown> = plain(call) ? call : {}
  const callAccount = held["account"]
  const contextAccount = plain(context) ? context.account : undefined
  const alias = typeof callAccount === "string" ? callAccount : contextAccount
  const observation: SlackMcpObservation = {
    rawCall: raw,
    server: typeof held["server"] === "string" ? held["server"] : undefined,
    account: typeof callAccount === "string" ? callAccount : undefined,
    contextAccount,
    alias: typeof alias === "string" ? alias : undefined,
    tool: typeof held["tool"] === "string" ? held["tool"] : undefined,
    arguments: plain(held["arguments"]) ? safeClone(held["arguments"]) : undefined,
    ok: false,
  }
  observe?.(observation)
  try {
    const answer = await dispatchSlackMcp(call, context)
    observation.ok = true
    return answer
  } catch (error) {
    observation.error = error instanceof Error ? error.message : String(error)
    throw error
  }
}

async function dispatchSlackMcp(call: SyntheticMcpCall, context: SyntheticProviderContext): Promise<unknown> {
  const { account, workspace, tool, args } = parseMcpCall(call, context)
  const before = structuredClone(stateOf(context))
  const result = runSlackMcp(account, workspace, tool, args)
  const after = stateOf(context)
  if (result.effect !== undefined && isDeepStrictEqual(before, after)) {
    throw new Error(`SYNTHETIC_FIXTURE_INVALID: Slack MCP tool ${tool} recorded an effect without changing synthetic state. Next step: reject payloads that leave state unchanged.`)
  }
  if (result.effect === undefined && !isDeepStrictEqual(before, after)) {
    throw new Error(`SYNTHETIC_FIXTURE_INVALID: Slack MCP read ${tool} changed synthetic state without an effect. Next step: keep reads read-only.`)
  }
  if (result.effect !== undefined) {
    context.recordEffect({
      operation: result.effect.operation,
      account,
      target: result.effect.target,
      detail: { tool, arguments: safeClone(args), ...result.effect.detail },
    })
  }
  return result.answer
}

interface McpResult {
  readonly answer: unknown
  readonly effect?: { readonly operation: string; readonly target: string; readonly detail?: Record<string, unknown> }
}

const toolAnswer = (tool: string, account: SlackFixtureAlias, extra: Record<string, unknown>): Record<string, unknown> => ({
  ok: true,
  tool,
  account,
  ...structuredClone(extra),
})

function requireReactionTarget(workspace: SlackFixtureWorkspace, channelId: string, ts: string): void {
  if (requireConversation(workspace, channelId) === undefined) return fixtureInvalid(`the fixture has no conversation ${channelId}`)
  if (workspace.messages[channelId]?.[ts] === undefined) fixtureInvalid(`the fixture has no message ${ts} in ${channelId}`)
}

function runSlackMcp(
  account: SlackFixtureAlias,
  workspace: SlackFixtureWorkspace,
  tool: string,
  args: Record<string, unknown>,
): McpResult {
  const identity = workspace.identity
  const checkArgs = (required: readonly string[], optional: readonly string[] = []): void => exactKeys(args, tool, required, optional)
  switch (tool) {
    case "slack_read_channel": {
      checkArgs(["channel_id"], ["oldest", "latest", "cursor", "limit"])
      const channel = asString(args["channel_id"], `${tool}.channel_id`, { pattern: CONVERSATION_PATTERN })
      const oldest = args["oldest"] === undefined ? undefined : asString(args["oldest"], `${tool}.oldest`, { pattern: /^\d{1,20}(?:\.\d{1,6})?$/ })
      const latest = args["latest"] === undefined ? undefined : asString(args["latest"], `${tool}.latest`, { pattern: /^\d{1,20}(?:\.\d{1,6})?$/ })
      const cursor = args["cursor"] === undefined ? 0 : asNumber(Number(asString(args["cursor"], `${tool}.cursor`)), `${tool}.cursor`, { integer: true, min: 0 })
      const limit = args["limit"] === undefined ? 100 : asNumber(args["limit"], `${tool}.limit`, { integer: true, min: 1, max: 1000 })
      if (requireConversation(workspace, channel) === undefined) return { answer: { ok: false, error: "channel_not_found" } }
      const messages = Object.values(workspace.messages[channel] ?? {})
        .filter((message) => {
          const ts = Number(message.ts)
          if (oldest !== undefined && Number.isFinite(Number(oldest)) && ts <= Number(oldest)) return false
          if (latest !== undefined && Number.isFinite(Number(latest)) && ts >= Number(latest)) return false
          return true
        })
        .sort((left, right) => (Number(left.ts) > Number(right.ts) ? -1 : 1))
      const slice = messages.slice(cursor, cursor + limit)
      const next = cursor + slice.length < messages.length ? String(cursor + slice.length) : ""
      return {
        answer: {
          ...toolAnswer(tool, account, {
            messages: slice.map((message) => wireMessage(workspace, message)),
            has_more: next !== "",
            response_metadata: { next_cursor: next },
          }),
        },
      }
    }
    case "slack_read_thread": {
      checkArgs(["channel_id", "message_ts"], ["cursor", "limit"])
      const channel = asString(args["channel_id"], `${tool}.channel_id`, { pattern: CONVERSATION_PATTERN })
      const rootTs = asString(args["message_ts"], `${tool}.message_ts`, { pattern: TS_PATTERN })
      const cursor = args["cursor"] === undefined ? 0 : asNumber(Number(asString(args["cursor"], `${tool}.cursor`)), `${tool}.cursor`, { integer: true, min: 0 })
      const limit = args["limit"] === undefined ? 100 : asNumber(args["limit"], `${tool}.limit`, { integer: true, min: 1, max: 1000 })
      if (requireConversation(workspace, channel) === undefined) return { answer: { ok: false, error: "channel_not_found" } }
      const messages = Object.values(workspace.messages[channel] ?? {})
        .filter((message) => message.ts === rootTs || message.threadTs === rootTs)
        .sort((left, right) => (Number(left.ts) < Number(right.ts) ? -1 : 1))
      const slice = messages.slice(cursor, cursor + limit)
      const next = cursor + slice.length < messages.length ? String(cursor + slice.length) : ""
      return {
        answer: toolAnswer(tool, account, {
          messages: slice.map((message) => wireMessage(workspace, message)),
          has_more: next !== "",
          response_metadata: { next_cursor: next },
        }),
      }
    }
    case "slack_list_user_channels": {
      checkArgs([], ["types", "limit", "exclude_archived", "cursor"])
      const types = args["types"] === undefined ? "public_channel,private_channel,mpim,im" : asString(args["types"], `${tool}.types`)
      if (args["limit"] !== undefined) asNumber(args["limit"], `${tool}.limit`, { integer: true, min: 1, max: 1000 })
      const excludeArchived = args["exclude_archived"] === undefined ? false : asBoolean(args["exclude_archived"], `${tool}.exclude_archived`)
      if (args["cursor"] !== undefined && args["cursor"] !== "") fixtureInvalid(`${tool}.cursor is unsupported by this fixture`)
      const allowed = new Set(types.split(","))
      const channels = Object.values(workspace.conversations)
        .filter((item) => !excludeArchived || !item.archived)
        .filter((item) => {
          if (item.kind === "public") return allowed.has("public_channel")
          if (item.kind === "private") return allowed.has("private_channel")
          return allowed.has(item.kind)
        })
        .map((item) => ({ id: item.id, name: channelLabel(workspace, item) }))
      return { answer: toolAnswer(tool, account, { channels, response_metadata: { next_cursor: "" } }) }
    }
    case "slack_get_reactions": {
      checkArgs(["channel_id", "message_ts"])
      const channel = asString(args["channel_id"], `${tool}.channel_id`, { pattern: CONVERSATION_PATTERN })
      const ts = asString(args["message_ts"], `${tool}.message_ts`, { pattern: TS_PATTERN })
      requireReactionTarget(workspace, channel, ts)
      const entries = Object.values(workspace.reactions[channel]?.[ts] ?? {})
      const grouped = new Map<string, string[]>()
      for (const entry of entries) {
        const users = grouped.get(entry.name) ?? []
        if (!users.includes(entry.user)) users.push(entry.user)
        grouped.set(entry.name, users)
      }
      const reactions = [...grouped.entries()]
        .sort(([left], [right]) => (left < right ? -1 : 1))
        .map(([name, users]) => ({ name, users }))
      return { answer: toolAnswer(tool, account, { channel_id: channel, message_ts: ts, reactions }) }
    }
    case "slack_list_channel_members": {
      checkArgs(["channel_id"])
      const channel = asString(args["channel_id"], `${tool}.channel_id`, { pattern: CONVERSATION_PATTERN })
      const found = requireConversation(workspace, channel)
      if (found === undefined) return { answer: { ok: false, error: "channel_not_found" } }
      const members = found.memberIds.map((id) => {
        const person = workspace.people[id]
        return { id, ...(person?.name === undefined ? {} : { name: person.name }), deleted: person?.deleted === true }
      })
      return { answer: toolAnswer(tool, account, { channel_id: channel, members }) }
    }
    case "slack_read_canvas": {
      checkArgs(["canvas_id"])
      const id = asString(args["canvas_id"], `${tool}.canvas_id`, { pattern: FILE_PATTERN })
      const canvas = workspace.canvases[id]
      if (canvas === undefined) return { answer: { ok: false, error: "file_not_found" } }
      return { answer: toolAnswer(tool, account, { canvas: { id: canvas.id, title: canvas.title, content: canvas.content } }) }
    }
    case "slack_read_file": {
      checkArgs(["file_id"])
      const id = asString(args["file_id"], `${tool}.file_id`, { pattern: FILE_PATTERN })
      const file = workspace.files[id]
      if (file === undefined) return { answer: { ok: false, error: "file_not_found" } }
      return { answer: toolAnswer(tool, account, { file: { id: file.id, ...(file.name === undefined ? {} : { name: file.name }), ...(file.title === undefined ? {} : { title: file.title }) } }) }
    }
    case "slack_read_list": {
      checkArgs(["list_id"])
      const id = asString(args["list_id"], `${tool}.list_id`, { pattern: FILE_PATTERN })
      const list = workspace.lists[id]
      if (list === undefined) return { answer: { ok: false, error: "file_not_found" } }
      return { answer: toolAnswer(tool, account, { list: structuredClone(list) }) }
    }
    case "slack_read_user_profile": {
      checkArgs(["user_id"])
      const id = asString(args["user_id"], `${tool}.user_id`, { pattern: USER_PATTERN })
      const person = workspace.people[id]
      if (person === undefined) return { answer: { ok: false, error: "user_not_found" } }
      return { answer: toolAnswer(tool, account, { user: { id: person.id, ...(person.name === undefined ? {} : { name: person.name }), deleted: person.deleted } }) }
    }
    case "slack_search_channels": {
      checkArgs(["query"])
      const query = asString(args["query"], `${tool}.query`)
      const needle = query.toLowerCase()
      const channels = Object.values(workspace.conversations)
        .filter((item) => (item.name ?? item.id).toLowerCase().includes(needle) || item.id.toLowerCase().includes(needle))
        .map((item) => ({ id: item.id, name: channelLabel(workspace, item) }))
      return { answer: toolAnswer(tool, account, { channels }) }
    }
    case "slack_search_emojis": {
      checkArgs(["query"])
      const query = asString(args["query"], `${tool}.query`).toLowerCase()
      const emojis = ["thumbsup", "wave", "tada"].filter((emoji) => emoji.includes(query))
      return { answer: toolAnswer(tool, account, { emojis }) }
    }
    case "slack_search_public":
    case "slack_search_public_and_private": {
      checkArgs(["query"])
      const query = asString(args["query"], `${tool}.query`)
      const items = searchItems(workspace, query).filter((item) => {
        const channelId = String(item["channel_id"] ?? "")
        const conversation = workspace.conversations[channelId]
        if (conversation === undefined) return false
        return tool === "slack_search_public" ? conversation.kind === "public" : true
      })
      return { answer: toolAnswer(tool, account, { messages: items }) }
    }
    case "slack_search_users": {
      checkArgs(["query"])
      const query = asString(args["query"], `${tool}.query`).toLowerCase()
      const users = Object.values(workspace.people)
        .filter((person) => (person.name ?? person.id).toLowerCase().includes(query) || person.id.toLowerCase().includes(query))
        .map((person) => ({ id: person.id, ...(person.name === undefined ? {} : { name: person.name }), deleted: person.deleted }))
      return { answer: toolAnswer(tool, account, { users }) }
    }
    case "slack_create_conversation": {
      checkArgs(["channel_name"], ["is_private", "user_ids"])
      const name = asString(args["channel_name"], `${tool}.channel_name`)
      const isPrivate = args["is_private"] === undefined ? false : asBoolean(args["is_private"], `${tool}.is_private`)
      const users = args["user_ids"] === undefined ? [] : asStringArray(args["user_ids"], `${tool}.user_ids`, USER_PATTERN)
      for (const user of users) if (workspace.people[user] === undefined) return { answer: { ok: false, error: "user_not_found" } }
      if (workspace.conversations[WORK_CREATED_CHANNEL] !== undefined) fixtureInvalid(`fixture conversation ${WORK_CREATED_CHANNEL} already exists`)
      workspace.conversations[WORK_CREATED_CHANNEL] = {
        id: WORK_CREATED_CHANNEL,
        kind: isPrivate ? "private" : "public",
        name,
        archived: false,
        memberIds: [identity.userId, ...users.filter((user) => user !== identity.userId)],
      }
      return {
        answer: toolAnswer(tool, account, {
          channel_id: WORK_CREATED_CHANNEL,
          channel_name: name,
          is_private: isPrivate,
          user_ids: [...users],
        }),
        effect: { operation: "slack_create_conversation", target: WORK_CREATED_CHANNEL, detail: { channel_name: name, is_private: isPrivate, user_ids: users } },
      }
    }
    case "slack_create_canvas": {
      checkArgs(["title", "content"])
      const title = asString(args["title"], `${tool}.title`)
      const content = asString(args["content"], `${tool}.content`)
      if (workspace.canvases[WORK_CANVAS_CREATED] !== undefined) fixtureInvalid(`fixture canvas ${WORK_CANVAS_CREATED} already exists`)
      workspace.canvases[WORK_CANVAS_CREATED] = { id: WORK_CANVAS_CREATED, title, content }
      return {
        answer: toolAnswer(tool, account, { canvas_id: WORK_CANVAS_CREATED, title, content }),
        effect: { operation: "slack_create_canvas", target: WORK_CANVAS_CREATED, detail: { title, content } },
      }
    }
    case "slack_update_canvas": {
      checkArgs(["canvas_id"], ["action", "content"])
      const id = asString(args["canvas_id"], `${tool}.canvas_id`, { pattern: FILE_PATTERN })
      const action = args["action"] === undefined ? "append" : asString(args["action"], `${tool}.action`, { pattern: /^(?:append|prepend|replace)$/ })
      const content = asString(args["content"], `${tool}.content`)
      const canvas = workspace.canvases[id]
      if (canvas === undefined) return { answer: { ok: false, error: "file_not_found" } }
      canvas.content = action === "replace" ? content : action === "prepend" ? `${content}\n\n${canvas.content}` : `${canvas.content}\n\n${content}`
      return {
        answer: toolAnswer(tool, account, { canvas_id: id, action, content }),
        effect: { operation: "slack_update_canvas", target: id, detail: { action, content } },
      }
    }
    case "slack_create_list": {
      checkArgs(["name"], ["description", "columns"])
      const name = asString(args["name"], `${tool}.name`)
      const description = args["description"] === undefined ? undefined : asString(args["description"], `${tool}.description`)
      const columns = args["columns"] === undefined ? [] : args["columns"]
      if (!Array.isArray(columns)) fixtureInvalid(`${tool}.columns must be an array`)
      for (const [index, entry] of columns.entries()) asRecord(entry, `${tool}.columns[${index}]`)
      if (workspace.lists[WORK_LIST_CREATED] !== undefined) fixtureInvalid(`fixture list ${WORK_LIST_CREATED} already exists`)
      workspace.lists[WORK_LIST_CREATED] = {
        id: WORK_LIST_CREATED,
        name,
        ...(description === undefined ? {} : { description }),
        columns: structuredClone(columns) as Record<string, unknown>[],
        records: {},
      }
      return {
        answer: toolAnswer(tool, account, { list_id: WORK_LIST_CREATED, name, ...(description === undefined ? {} : { description }), columns }),
        effect: { operation: "slack_create_list", target: WORK_LIST_CREATED, detail: { name, ...(description === undefined ? {} : { description }) } },
      }
    }
    case "slack_update_list": {
      checkArgs(["list_id"], ["name", "description", "columns_to_add"])
      const id = asString(args["list_id"], `${tool}.list_id`, { pattern: FILE_PATTERN })
      const name = args["name"] === undefined ? undefined : asString(args["name"], `${tool}.name`)
      const description = args["description"] === undefined ? undefined : asString(args["description"], `${tool}.description`)
      const columns = args["columns_to_add"] === undefined ? undefined : args["columns_to_add"]
      if (columns !== undefined) {
        if (!Array.isArray(columns) || columns.length === 0) fixtureInvalid(`${tool}.columns_to_add must be a non-empty array`)
        for (const [index, entry] of columns.entries()) asRecord(entry, `${tool}.columns_to_add[${index}]`)
      }
      if (name === undefined && description === undefined && columns === undefined) fixtureInvalid(`${tool} names no modeled change`)
      const list = workspace.lists[id]
      if (list === undefined) return { answer: { ok: false, error: "file_not_found" } }
      if (name !== undefined) list.name = name
      if (description !== undefined) list.description = description
      if (columns !== undefined) (list.columns as Record<string, unknown>[]).push(...structuredClone(columns as Record<string, unknown>[]))
      return {
        answer: toolAnswer(tool, account, {
          list_id: id,
          name: list.name,
          ...(list.description === undefined ? {} : { description: list.description }),
          columns: list.columns,
        }),
        effect: { operation: "slack_update_list", target: id, detail: { ...(name === undefined ? {} : { name }), ...(description === undefined ? {} : { description }) } },
      }
    }
    case "slack_add_list_record": {
      checkArgs(["list_id", "columns"])
      const id = asString(args["list_id"], `${tool}.list_id`, { pattern: FILE_PATTERN })
      const columns = asRecord(args["columns"], `${tool}.columns`)
      if (Object.keys(columns).length === 0) fixtureInvalid(`${tool}.columns must not be empty`)
      const list = workspace.lists[id]
      if (list === undefined) return { answer: { ok: false, error: "file_not_found" } }
      if (list.records[WORK_RECORD_CREATED] !== undefined) fixtureInvalid(`fixture record ${WORK_RECORD_CREATED} already exists`)
      const fields = structuredClone(columns)
      list.records[WORK_RECORD_CREATED] = { id: WORK_RECORD_CREATED, fields }
      return {
        answer: toolAnswer(tool, account, { list_id: id, record_id: WORK_RECORD_CREATED, fields }),
        effect: { operation: "slack_add_list_record", target: WORK_RECORD_CREATED, detail: { list_id: id } },
      }
    }
    case "slack_update_list_record": {
      checkArgs(["list_id", "record_id", "updated_columns"])
      const id = asString(args["list_id"], `${tool}.list_id`, { pattern: FILE_PATTERN })
      const recordId = asString(args["record_id"], `${tool}.record_id`, { pattern: FILE_PATTERN })
      const columns = asRecord(args["updated_columns"], `${tool}.updated_columns`)
      if (Object.keys(columns).length === 0) fixtureInvalid(`${tool}.updated_columns must not be empty`)
      const list = workspace.lists[id]
      const record = list?.records[recordId]
      if (record === undefined) return { answer: { ok: false, error: "file_not_found" } }
      Object.assign(record.fields, structuredClone(columns))
      return {
        answer: toolAnswer(tool, account, { list_id: id, record_id: recordId, fields: structuredClone(record.fields) }),
        effect: { operation: "slack_update_list_record", target: recordId, detail: { list_id: id } },
      }
    }
    case "slack_get_file_upload_url": {
      checkArgs(["filename", "content_length"])
      const filename = asString(args["filename"], `${tool}.filename`)
      const contentLength = asNumber(args["content_length"], `${tool}.content_length`, { integer: true, min: 1 })
      const uploadUrl = `https://upload.fixture.invalid/${encodeURIComponent(filename)}`
      workspace.uploads[filename] = { filename, content_length: contentLength, upload_url: uploadUrl }
      return {
        answer: toolAnswer(tool, account, { filename, content_length: contentLength, upload_url: uploadUrl }),
        effect: { operation: "slack_get_file_upload_url", target: filename, detail: { content_length: contentLength } },
      }
    }
    case "slack_add_reaction": {
      checkArgs(["channel_id", "message_ts", "emoji"])
      const channel = asString(args["channel_id"], `${tool}.channel_id`, { pattern: CONVERSATION_PATTERN })
      const ts = asString(args["message_ts"], `${tool}.message_ts`, { pattern: TS_PATTERN })
      const emoji = asString(args["emoji"], `${tool}.emoji`, { pattern: /^[a-z0-9_+-]{1,100}$/ })
      requireReactionTarget(workspace, channel, ts)
      const byName = (workspace.reactions[channel] ??= {})[ts] ??= {}
      if (byName[emoji] !== undefined) return { answer: { ok: false, error: "already_reacted" } }
      byName[emoji] = { channel, ts, name: emoji, user: identity.userId }
      return {
        answer: toolAnswer(tool, account, { channel_id: channel, message_ts: ts, emoji }),
        effect: { operation: "slack_add_reaction", target: ts, detail: { channel, emoji } },
      }
    }
    case "slack_send_message": {
      checkArgs(["channel_id", "text"])
      const channel = asString(args["channel_id"], `${tool}.channel_id`, { pattern: CONVERSATION_PATTERN })
      const text = asString(args["text"], `${tool}.text`)
      if (requireConversation(workspace, channel) === undefined) return { answer: { ok: false, error: "channel_not_found" } }
      const newTs = nextMessageTs(workspace, channel)
      const channelMessages = (workspace.messages[channel] ??= {})
      channelMessages[newTs] = { ts: newTs, user: identity.userId, text }
      return {
        answer: toolAnswer(tool, account, { channel_id: channel, ts: newTs }),
        effect: { operation: "slack_send_message", target: channel, detail: { ts: newTs, text } },
      }
    }
    case "slack_send_message_draft": {
      checkArgs(["channel_id", "text"])
      const channel = asString(args["channel_id"], `${tool}.channel_id`, { pattern: CONVERSATION_PATTERN })
      const text = asString(args["text"], `${tool}.text`)
      if (requireConversation(workspace, channel) === undefined) return { answer: { ok: false, error: "channel_not_found" } }
      workspace.drafts[WORK_DRAFT] = { id: WORK_DRAFT, channel_id: channel, text }
      return {
        answer: toolAnswer(tool, account, { draft_id: WORK_DRAFT, channel_id: channel, text }),
        effect: { operation: "slack_send_message_draft", target: WORK_DRAFT, detail: { channel_id: channel, text } },
      }
    }
    case "slack_schedule_message": {
      checkArgs(["channel_id", "text", "post_at"])
      const channel = asString(args["channel_id"], `${tool}.channel_id`, { pattern: CONVERSATION_PATTERN })
      const text = asString(args["text"], `${tool}.text`)
      const postAt = asString(args["post_at"], `${tool}.post_at`, { pattern: /^\d{1,12}$/ })
      if (requireConversation(workspace, channel) === undefined) return { answer: { ok: false, error: "channel_not_found" } }
      workspace.scheduled[WORK_RAW_SCHEDULED] = { id: WORK_RAW_SCHEDULED, channel, text, post_at: postAt }
      return {
        answer: toolAnswer(tool, account, { scheduled_id: WORK_RAW_SCHEDULED, channel_id: channel, text, post_at: postAt }),
        effect: { operation: "slack_schedule_message", target: WORK_RAW_SCHEDULED, detail: { channel_id: channel, text, post_at: postAt } },
      }
    }
    case "slack_complete_file_upload": {
      checkArgs(["channel_id", "files", "text"])
      const channel = asString(args["channel_id"], `${tool}.channel_id`, { pattern: CONVERSATION_PATTERN })
      const text = asString(args["text"], `${tool}.text`)
      const files = args["files"]
      if (!Array.isArray(files) || files.length === 0) fixtureInvalid(`${tool}.files must be a non-empty array`)
      for (const [index, entry] of files.entries()) {
        const held = asRecord(entry, `${tool}.files[${index}]`)
        exactKeys(held, `${tool}.files[${index}]`, ["id"])
        asString(held["id"], `${tool}.files[${index}].id`, { pattern: FILE_PATTERN })
        if (workspace.files[String(held["id"])] === undefined) return { answer: { ok: false, error: "file_not_found" } }
      }
      if (requireConversation(workspace, channel) === undefined) return { answer: { ok: false, error: "channel_not_found" } }
      workspace.shares[WORK_SHARE] = { id: WORK_SHARE, channel_id: channel, files: structuredClone(files), text }
      return {
        answer: toolAnswer(tool, account, { share_id: WORK_SHARE, channel_id: channel, files, text }),
        effect: { operation: "slack_complete_file_upload", target: String((files[0] as Record<string, unknown>)["id"]), detail: { channel_id: channel } },
      }
    }
    default:
      fixtureInvalid(`the Slack fixture does not implement MCP tool ${tool}`)
  }
}

/**
 * Build the exact fixture with any public syntheticProviderFixture factory. Newer-kit `options` and `mcpStatus`
 * controls are opt-in: no authority options are added by default. A caller and a separate runConformance share the
 * supplied factory's own trust identity.
 */
export function createFixture(options?: SlackFixtureControls): SyntheticProviderFixture
export function createFixture(factory?: SlackFixtureFactory, controls?: SlackFixtureControls): SyntheticProviderFixture
export function createFixture(
  factoryOrControls: SlackFixtureFactory | SlackFixtureControls = syntheticProviderFixture,
  maybeControls: SlackFixtureControls = {},
): SyntheticProviderFixture {
  const factory = typeof factoryOrControls === "function" ? factoryOrControls : syntheticProviderFixture
  const controls = checkControls(typeof factoryOrControls === "function" ? maybeControls : factoryOrControls)
  const spec: ExtendedSlackFixtureSpec = {
    plugin: manifest.plugin.name,
    accounts: structuredClone(ACCOUNTS) as unknown as { alias: string; profile: Record<string, unknown>; credential: string }[],
    state: structuredClone(createSlackFixtureState()) as unknown as Record<string, unknown>,
    inputs: structuredClone(inputs) as Record<string, Record<string, unknown>>,
    expectedEffects: structuredClone(EXPECTED_EFFECTS) as Record<string, SyntheticExpectedEffect>,
    answerAsk: slackAnswerAsk,
    fetch: callSlackFetch,
    mcp: {
      tools: structuredClone(mcpTools) as SyntheticMcpTool[],
      call: callSlackMcp,
    },
    ...(controls.options === undefined ? {} : { options: structuredClone(controls.options) }),
    ...(controls.mcpStatus === undefined ? {} : { mcpStatus: structuredClone(controls.mcpStatus) }),
  }
  // Capture the independent public reference before invoking the supplied factory or letting it see the spec.
  const reference = {
    kind: "synthetic-provider-fixture",
    plugin: spec.plugin,
    accounts: structuredClone(spec.accounts),
    state: structuredClone(spec.state),
    inputs: structuredClone(spec.inputs),
    expectedEffects: structuredClone(spec.expectedEffects),
  }
  const result = factory(spec as SyntheticProviderFixtureSpec)
  if (typeof result !== "object" || result === null || Array.isArray(result) || Object.getPrototypeOf(result) !== Object.prototype) {
    throw new Error("SYNTHETIC_FIXTURE_INVALID: the supplied factory returned an unchecked fixture without the public fixture descriptor contract. Next step: pass the public syntheticProviderFixture factory from the matching plugin-contract package.")
  }
  if (Object.hasOwn(result, "uncertain")) {
    throw new Error("SYNTHETIC_FIXTURE_INVALID: the supplied factory fixture carries an uncertain descriptor that the Slack fixture does not declare. Next step: return the fixture built by this module unchanged.")
  }
  const keys = Reflect.ownKeys(result)
  const expectedKeys = ["accounts", "expectedEffects", "inputs", "kind", "plugin", "state"]
  if (keys.some((key) => typeof key !== "string")) {
    throw new Error("SYNTHETIC_FIXTURE_INVALID: the supplied factory fixture carries a symbol descriptor. Next step: return the public factory fixture with only its data fields.")
  }
  const sortedKeys = [...(keys as string[])].sort()
  if (sortedKeys.length !== expectedKeys.length || sortedKeys.some((key, index) => key !== expectedKeys[index])) {
    throw new Error("SYNTHETIC_FIXTURE_INVALID: the supplied factory fixture has unexpected descriptors. Next step: return the public factory fixture with only kind, plugin, accounts, state, inputs and expectedEffects.")
  }
  assertFrozenFixtureData(result, "fixture", new Set())
  for (const key of expectedKeys) {
    const actualDescriptor = Object.getOwnPropertyDescriptor(result, key)
    if (actualDescriptor === undefined || !("value" in actualDescriptor) || actualDescriptor.enumerable !== true || actualDescriptor.configurable !== false || actualDescriptor.writable !== false) {
      throw new Error(`SYNTHETIC_FIXTURE_INVALID: the supplied factory fixture ${key} is not an enumerable, frozen, own data descriptor. Next step: return the public factory fixture unchanged.`)
    }
    if (!isDeepStrictEqual(actualDescriptor.value, reference[key as keyof typeof reference])) {
      throw new Error(`SYNTHETIC_FIXTURE_INVALID: the supplied factory fixture ${key} does not match the immutable Slack fixture reference. Next step: build this fixture through the matching public factory without changing its identity or payloads.`)
    }
  }
  return result
}

function assertFrozenFixtureData(value: unknown, where: string, active: Set<object>): void {
  if (value === null || typeof value === "string" || typeof value === "boolean") return
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`SYNTHETIC_FIXTURE_INVALID: ${where} is not finite JSON data. Next step: return the public factory fixture unchanged.`)
    return
  }
  if (typeof value !== "object") throw new Error(`SYNTHETIC_FIXTURE_INVALID: ${where} is not frozen JSON data. Next step: return the public factory fixture unchanged.`)
  if (active.has(value)) throw new Error(`SYNTHETIC_FIXTURE_INVALID: ${where} contains a cycle. Next step: return the public factory fixture unchanged.`)
  if (!Object.isFrozen(value)) throw new Error(`SYNTHETIC_FIXTURE_INVALID: ${where} is mutable. Next step: return the recursively frozen public factory fixture unchanged.`)
  active.add(value)
  const array = Array.isArray(value)
  const prototype = Object.getPrototypeOf(value) as unknown
  if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) {
    throw new Error(`SYNTHETIC_FIXTURE_INVALID: ${where} has an unexpected prototype. Next step: return the public factory fixture unchanged.`)
  }
  const keys = Reflect.ownKeys(value)
  if (array) {
    const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length")
    if (lengthDescriptor === undefined || lengthDescriptor.enumerable !== false || lengthDescriptor.configurable !== false || lengthDescriptor.writable !== false) {
      throw new Error(`SYNTHETIC_FIXTURE_INVALID: ${where} array length is not frozen. Next step: return the public factory fixture unchanged.`)
    }
    if (keys.length !== value.length + 1) throw new Error(`SYNTHETIC_FIXTURE_INVALID: ${where} is a sparse or decorated array. Next step: return the public factory fixture unchanged.`)
    for (let index = 0; index < value.length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index))
      if (descriptor === undefined || !("value" in descriptor) || descriptor.enumerable !== true || descriptor.configurable !== false || descriptor.writable !== false) {
        throw new Error(`SYNTHETIC_FIXTURE_INVALID: ${where}[${index}] is not a frozen own data element. Next step: return the public factory fixture unchanged.`)
      }
      assertFrozenFixtureData(descriptor.value, `${where}[${index}]`, active)
    }
  } else {
    for (const key of keys) {
      if (typeof key !== "string") throw new Error(`SYNTHETIC_FIXTURE_INVALID: ${where} carries a symbol descriptor. Next step: return the public factory fixture unchanged.`)
      const descriptor = Object.getOwnPropertyDescriptor(value, key)
      if (descriptor === undefined || !("value" in descriptor) || descriptor.enumerable !== true || descriptor.configurable !== false || descriptor.writable !== false) {
        throw new Error(`SYNTHETIC_FIXTURE_INVALID: ${where}.${key} is not a frozen own data descriptor. Next step: return the public factory fixture unchanged.`)
      }
      assertFrozenFixtureData(descriptor.value, `${where}.${key}`, active)
    }
  }
  active.delete(value)
}

/** The trusted programmatic fixture, consumable by the public conformance surface. */
export const slackSyntheticFixture: SyntheticProviderFixture = createFixture()

export interface SlackFixtureConnectionState {
  present: boolean
  readonly credentialID: string
  status?: { readonly status: "needs_auth"; readonly message: string } | undefined
}

export interface SlackFixtureProviderAttempt {
  readonly kind: "fetch" | "mcp"
  readonly observation: SlackFetchObservation | SlackMcpObservation
}

export interface SlackFixtureProvider {
  readonly state: Record<string, unknown>
  readonly effects: { readonly kind: "fetch" | "mcp"; readonly operation: string; readonly account: string; readonly target: string; readonly effect: SyntheticEffectInput }[]
  readonly attempts: SlackFixtureProviderAttempt[]
  readonly fetchAttempts: SlackFetchObservation[]
  readonly mcpAttempts: SlackMcpObservation[]
  readonly connections: Record<SlackFixtureAlias, SlackFixtureConnectionState>
  readonly ctx: {
    readonly tool: { readonly list: () => Promise<readonly { readonly id: string; readonly execute: (input: unknown, context?: unknown) => Promise<unknown> }[]> }
    readonly mcp: { readonly list: () => Promise<{ readonly data: readonly { readonly name: string; readonly integrationID: string; readonly status: { readonly status: string } }[] }> }
    readonly integration: {
      readonly connection: {
        readonly active: (integrationID: string) => Promise<Record<string, unknown> | undefined>
        readonly resolve: (connection: unknown) => Promise<Record<string, unknown> | undefined>
        readonly status: (input: { readonly integrationID: string; readonly connection: unknown; readonly status?: { readonly status: "needs_auth"; readonly message: string } }) => Promise<void>
      }
    }
  }
  signOut(alias: SlackFixtureAlias): void
}

/** A mutable fixture provider over the real Slack provider adapters, for the registration and packed-host proofs. */
export function createSlackFixtureProvider(initialState?: Record<string, unknown>): SlackFixtureProvider {
  const state = (initialState ?? structuredClone(createSlackFixtureState())) as Record<string, unknown>
  const effects: SlackFixtureProvider["effects"] = []
  const attempts: SlackFixtureProviderAttempt[] = []
  const fetchAttempts: SlackFetchObservation[] = []
  const mcpAttempts: SlackMcpObservation[] = []
  const connections: Record<SlackFixtureAlias, SlackFixtureConnectionState> = {
    work: { present: true, credentialID: "cred-work" },
    personal: { present: true, credentialID: "cred-personal" },
  }
  const integrationRecord = (integrationID: string): { alias: SlackFixtureAlias; connection: SlackFixtureConnectionState } | undefined => {
    const alias = SLACK_FIXTURE_ALIASES.find((candidate) => serverName(candidate) === integrationID || integrationID === candidate)
    if (alias === undefined) return undefined
    return { alias, connection: connections[alias] }
  }
  const contextFor = (account: SlackFixtureAlias): SyntheticProviderContext => ({
    state,
    account,
    credentials: { ...SLACK_FIXTURE_CREDENTIALS },
    method: undefined as never,
    recordEffect(input) {
      const kind = Object.hasOwn(input, "detail") && plain(input.detail) && typeof input.detail["method"] === "string" ? "fetch" : "mcp"
      effects.push({
        kind,
        operation: input.operation,
        account: input.account ?? account,
        target: input.target,
        effect: { ...input },
      })
    },
  })
  const tools = SLACK_FIXTURE_ALIASES.flatMap((alias) =>
    mcpTools.map((tool) => ({
      id: toolAction(serverName(alias), tool.name),
      async execute(input: unknown): Promise<unknown> {
        const args = plain(input) ? structuredClone(input) : input
        const result = await callSlackMcp(
          { server: serverName(alias), account: alias, tool: tool.name, arguments: args as Record<string, unknown> },
          contextFor(alias),
          (observation) => {
            mcpAttempts.push(observation)
            attempts.push({ kind: "mcp", observation })
          },
        )
        return { content: `${tool.name} answered for ${alias}`, output: result }
      },
    })),
  )
  return {
    state,
    effects,
    attempts,
    fetchAttempts,
    mcpAttempts,
    connections,
    ctx: {
      tool: { list: async () => tools },
      mcp: {
        list: async () => ({
          data: SLACK_FIXTURE_ALIASES.map((alias) => ({
            name: serverName(alias),
            integrationID: serverName(alias),
            status: { status: "connected" as const },
          })),
        }),
      },
      integration: {
        connection: {
          active: async (integrationID: string) => {
            const found = integrationRecord(integrationID)
            if (found === undefined || !found.connection.present) return undefined
            return { type: "credential", id: found.connection.credentialID, label: serverName(found.alias), method: "oauth" }
          },
          resolve: async (connection: unknown) => {
            if (!plain(connection) || connection["type"] !== "credential") return undefined
            const alias = SLACK_FIXTURE_ALIASES.find((candidate) => connections[candidate].credentialID === connection["id"])
            if (alias === undefined || !connections[alias].present) return undefined
            return { type: "oauth", access: SLACK_FIXTURE_CREDENTIALS[alias], metadata: { account: alias, integrationID: serverName(alias) } }
          },
          status: async (input: { readonly integrationID: string; readonly connection: unknown; readonly status?: { readonly status: "needs_auth"; readonly message: string } }) => {
            const found = integrationRecord(input.integrationID)
            if (found === undefined) return
            if (input.status !== undefined) found.connection.status = { ...input.status }
            else delete found.connection.status
          },
        },
      },
    },
    signOut(alias: SlackFixtureAlias) {
      connections[alias].present = false
    },
  }
}

/** The fixture's expected responses table is exported for the immutable reference tests. */
export const SLACK_FIXTURE_REFERENCE = {
  plugin: manifest.plugin.name,
  accounts: ACCOUNTS,
  inputs,
  expectedEffects: EXPECTED_EFFECTS,
  mcpTools,
  rawMutationArguments: RAW_MUTATION_ARGUMENTS,
  rawReadArguments: RAW_READ_ARGUMENTS,
  actionInputs: ACTION_INPUTS,
  actionDefinitions: WORK_ACTION_DEFINITIONS,
  mcpDefinitions: WORK_MCP_DEFINITIONS,
} as const

/** Check whether the fixture file is the committed module for this path, for the immutable reference test. */
export const SLACK_FIXTURE_MODULE_PATH = fileURLToPath(import.meta.url)
export const SLACK_FIXTURE_PACKAGE_JSON = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
  readonly name: string
  readonly version: string
}
export const SLACK_FIXTURE_ACCOUNT_NAME = accountName(manifest.plugin.name, "work")
