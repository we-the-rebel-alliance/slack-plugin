/**
 * The two synthetic Slack workspaces the tests and the conformance fixture use: `work` and `personal`.
 *
 * Every person, channel and message is invented. The fake answers the provider's interface the way Slack does: a
 * channel and its thread pages newest first with a cursor, a channel list with a next-page cursor, a search page
 * newest first, `auth.test` per workspace, and an invite that knows who is already in a conversation. Nothing here
 * talks to the network.
 */
import { DEFAULT_SCOPES } from "../../src/defaults.ts"
import { failure, needsSignIn } from "../../src/errors.ts"
import { serverName } from "../../src/accounts.ts"
import type {
  ChannelListing,
  ChannelOption,
  ChannelPage,
  ChannelRead,
  PendingFile,
  SearchPage,
  SignedInAccount,
  SlackConversation,
  SlackFile,
  SlackIdentity,
  SlackMessage,
  SlackProvider,
  SlackUser,
  ThreadRead,
  ToolCall,
  UserListing,
} from "../../src/provider/types.ts"

/** The answer's time, fixed so a recorded fixture is deterministic. */
export const AS_OF = "2026-11-20T09:00:00.000Z"

/** One workspace's synthetic data. */
export interface FakeWorkspace {
  readonly identity: SlackIdentity
  readonly channels: readonly ChannelOption[]
  readonly messages: Readonly<Record<string, readonly SlackMessage[]>>
  /** `assistant.search.context` items for `<@self>` mentions, newest first. */
  readonly mentions: readonly Readonly<Record<string, unknown>>[]
  /** `assistant.search.context` items for `to:me` direct and group messages, newest first. */
  readonly directMessages?: readonly Readonly<Record<string, unknown>>[]
  /** `assistant.search.context` items for `from:me` own messages, newest first. */
  readonly ownReplies?: readonly Readonly<Record<string, unknown>>[]
  /** The people in each conversation, by id: who an invite finds there already. */
  readonly members: Readonly<Record<string, readonly string[]>>
  /** Every person `users.info` knows, by user id. */
  readonly people: Readonly<Record<string, SlackUser>>
  /** The direct message `conversations.open` answers for each person, by user id. */
  readonly directs: Readonly<Record<string, string>>
  /** Every conversation `conversations.info` describes, by id. */
  readonly conversations: Readonly<Record<string, SlackConversation>>
  /** Every file, canvas or list `files.info` describes, by id. */
  readonly files?: Readonly<Record<string, SlackFile>>
}

const message = (ts: string, user: string, name: string, text: string, extra: { readonly threadTs?: string; readonly replies?: number } = {}): SlackMessage => ({
  ts,
  user,
  name,
  text,
  ...(extra.threadTs === undefined ? {} : { threadTs: extra.threadTs }),
  ...(extra.replies === undefined ? {} : { replies: extra.replies }),
})

/** The `work` workspace: a research channel with a thread, a private channel, and a direct message. */
export const WORK: FakeWorkspace = {
  identity: { teamId: "T0AAWORK01", teamName: "Acme", userId: "U0AAANA001", userName: "Ana Silva", host: "acme.slack.com", scopes: DEFAULT_SCOPES, credentialRevision: "rev-work" },
  channels: [
    { id: "C0AAWORK01", label: "research" },
    { id: "G0AAWORK02", label: "leadership (private)" },
    { id: "D0AAKAI001", label: "Kai Mensah (direct message)" },
  ],
  messages: {
    C0AAWORK01: [
      message("1794996900.000100", "U0AAANA001", "Ana Silva", "The queue migration is on for Thursday. The runbook is in the shared space.", { replies: 1 }),
      message("1794997860.000200", "U0AAKAI001", "Kai Mensah", "Rehearsal passed. I will watch the lag after the switch.", { threadTs: "1794996900.000100" }),
      message("1795075200.000300", "U0AAKAI001", "Kai Mensah", "The lag stayed under a second after the switch."),
    ],
    D0AAKAI001: [
      message("1795065000.000400", "U0AAKAI001", "Kai Mensah", "No open incidents. Ping me if the queue backs up."),
      message("1795065120.000500", "U0AAANA001", "Ana Silva", "Thanks Kai, all clear on my side.", { threadTs: "1795065000.000400" }),
    ],
  },
  mentions: [
    {
      channel_id: "C0AAWORK01",
      message_ts: "1795081200.000500",
      author_user_id: "U0AAKAI001",
      author_name: "Kai Mensah",
      content: "Ana, the migration notes need your sign-off before Thursday.",
      permalink: "https://acme.slack.com/archives/C0AAWORK01/p1795081200000500",
    },
    {
      channel_id: "C0AAWORK01",
      message_ts: "1795081300.000600",
      author_user_id: "U0AAANA001",
      author_name: "Ana Silva",
      content: "Signed off. Thanks for the rehearsal.",
      permalink: "https://acme.slack.com/archives/C0AAWORK01/p1795081300000600",
    },
  ],
  members: {
    C0AAWORK01: ["U0AAANA001", "U0AAKAI001"],
    G0AAWORK02: ["U0AAANA001"],
    D0AAKAI001: ["U0AAANA001", "U0AAKAI001"],
  },
  directMessages: [
    {
      channel_id: "G0AAGRP001",
      channel_name: "mpdm-ana--kai--lee-1",
      is_mpim: true,
      message_ts: "1795081280.000100",
      author_user_id: "U0AALEE001",
      author_name: "Lee Park",
      content: "Can we confirm the rollout window for Thursday?",
      permalink: "https://acme.slack.com/archives/G0AAGRP001/p1795081280000100",
    },
    {
      channel_id: "D0AAKAI001",
      message_ts: "1795065000.000400",
      author_user_id: "U0AAKAI001",
      author_name: "Kai Mensah",
      content: "No open incidents. Ping me if the queue backs up.",
      permalink: "https://acme.slack.com/archives/D0AAKAI001/p1795065000000400",
    },
  ],
  ownReplies: [
    {
      channel_id: "D0AAKAI001",
      message_ts: "1795065120.000500",
      thread_ts: "1795065000.000400",
      author_user_id: "U0AAANA001",
      author_name: "Ana Silva",
      content: "Thanks Kai, all clear on my side.",
      permalink: "https://acme.slack.com/archives/D0AAKAI001/p1795065120000500?thread_ts=1795065000000400&cid=D0AAKAI001",
    },
    {
      channel_id: "C0AAWORK01",
      message_ts: "1795081300.000600",
      author_user_id: "U0AAANA001",
      author_name: "Ana Silva",
      content: "Signed off. Thanks for the rehearsal.",
      permalink: "https://acme.slack.com/archives/C0AAWORK01/p1795081300000600",
    },
  ],
  people: {
    U0AAANA001: { id: "U0AAANA001", name: "Ana Silva", deleted: false },
    U0AAKAI001: { id: "U0AAKAI001", name: "Kai Mensah", deleted: false },
    U0AAJOR003: { id: "U0AAJOR003", name: "Jordan Reyes", deleted: false },
    U0AALEE001: { id: "U0AALEE001", name: "Lee Park", deleted: false },
    U0AAOLD001: { id: "U0AAOLD001", name: "Sam Former", deleted: true },
  },
  directs: { U0AAANA001: "D0AAANA001", U0AAKAI001: "D0AAKAI001", U0AALEE001: "D0AALEE001" },
  conversations: {
    C0AAWORK01: { id: "C0AAWORK01", kind: "public", name: "research", members: 3, archived: false },
    G0AAWORK02: { id: "G0AAWORK02", kind: "private", name: "leadership", members: 1, archived: false },
    G0AAPLAN01: { id: "G0AAPLAN01", kind: "private", name: "launch-plans", members: 4, archived: false },
    G0AAGRP001: { id: "G0AAGRP001", kind: "mpim", name: "mpdm-ana--kai--lee-1", members: 3, archived: false },
    C0AAOLD001: { id: "C0AAOLD001", kind: "public", name: "old-project", members: 2, archived: true },
    D0AAANA001: { id: "D0AAANA001", kind: "im", user: "U0AAANA001", archived: false },
    D0AAKAI001: { id: "D0AAKAI001", kind: "im", user: "U0AAKAI001", archived: false },
    D0AALEE001: { id: "D0AALEE001", kind: "im", user: "U0AALEE001", archived: false },
  },
  files: {
    F0AAFILE001: { id: "F0AAFILE001", name: "q4-budget.pdf", title: "Q4 Budget" },
    F0AAPLAN01: { id: "F0AAPLAN01", name: "launch-plan.pdf", title: "Launch plan" },
    F0AACANVAS1: { id: "F0AACANVAS1", name: "migration-notes", title: "Migration notes" },
    F0AALIST001: { id: "F0AALIST001", name: "rollout-tasks", title: "Rollout tasks" },
  },
}

/** The `personal` workspace: one direct message, and one mention from its other side. */
const PERSONAL: FakeWorkspace = {
  identity: { teamId: "T0BBPERS01", teamName: "Home", userId: "U0BBANA002", userName: "Ana Silva (personal)", host: "ana-home.slack.com", scopes: DEFAULT_SCOPES, credentialRevision: "rev-personal" },
  channels: [{ id: "D0BBROWAN1", label: "Rowan Vale (direct message)" }],
  messages: {
    D0BBROWAN1: [message("1794942300.000100", "U0BBROWAN1", "Rowan Vale", "Are we still walking on Saturday?")],
  },
  mentions: [
    {
      channel_id: "D0BBROWAN1",
      message_ts: "1794942300.000100",
      author_user_id: "U0BBROWAN1",
      author_name: "Rowan Vale",
      content: "Ana, are we still walking on Saturday?",
      permalink: "https://ana-home.slack.com/archives/D0BBROWAN1/p1794942300000100",
    },
  ],
  members: { D0BBROWAN1: ["U0BBANA002", "U0BBROWAN1"] },
  directMessages: [
    {
      channel_id: "D0BBROWAN1",
      message_ts: "1794942300.000100",
      author_user_id: "U0BBROWAN1",
      author_name: "Rowan Vale",
      content: "Ana, are we still walking on Saturday?",
      permalink: "https://ana-home.slack.com/archives/D0BBROWAN1/p1794942300000100",
    },
  ],
  ownReplies: [
    {
      channel_id: "D0BBROWAN1",
      message_ts: "1794942600.000200",
      author_user_id: "U0BBANA002",
      author_name: "Ana Silva (personal)",
      content: "Yes, let us meet at ten by the park gate.",
      permalink: "https://ana-home.slack.com/archives/D0BBROWAN1/p1794942600000200",
    },
  ],
  people: {
    U0BBANA002: { id: "U0BBANA002", name: "Ana Silva (personal)", deleted: false },
    U0BBROWAN1: { id: "U0BBROWAN1", name: "Rowan Vale", deleted: false },
  },
  directs: { U0BBROWAN1: "D0BBROWAN1" },
  conversations: {
    D0BBROWAN1: { id: "D0BBROWAN1", kind: "im", user: "U0BBROWAN1", archived: false },
  },
}

/** The two workspaces, by alias. */
const WORKSPACES: Readonly<Record<string, FakeWorkspace>> = { work: WORK, personal: PERSONAL }

/** One mark_read call the fake saw. */
export interface MarkedRead {
  readonly alias: string
  readonly channel: string
  readonly ts: string
}

/** One message the fake posted: a reply carries its thread. */
export interface Posted {
  readonly alias: string
  readonly channel: string
  readonly threadTs?: string
  readonly text: string
}

/** One `conversations.invite` the fake saw. */
export interface Invite {
  readonly alias: string
  readonly channel: string
  readonly users: readonly string[]
}

/** One file share the fake made. */
export interface Shared {
  readonly alias: string
  readonly channel: string
  readonly text: string
  readonly files: readonly PendingFile[]
}

/** One message the fake deleted. */
export interface Deleted {
  readonly alias: string
  readonly channel: string
  readonly ts: string
}

/** One message the fake edited. */
export interface Edited {
  readonly alias: string
  readonly channel: string
  readonly ts: string
  readonly text: string
}

/** One message the fake scheduled. */
export interface Scheduled {
  readonly alias: string
  readonly channel: string
  readonly text: string
  readonly postAt: string
}

/** One reaction the fake added or removed. */
export interface Reaction {
  readonly alias: string
  readonly channel: string
  readonly ts: string
  readonly name: string
}

/** One channel topic the fake set. */
export interface TopicSet {
  readonly alias: string
  readonly channel: string
  readonly topic: string
}

/** One channel the fake archived. */
export interface Archived {
  readonly alias: string
  readonly channel: string
}

/** One scheduled message the fake deleted. */
export interface DeletedScheduled {
  readonly alias: string
  readonly channel: string
  readonly scheduledId: string
}

/** One of Slack's own MCP tools the fake ran. */
export interface Invoked {
  readonly alias: string
  readonly tool: string
  readonly input: Readonly<Record<string, unknown>>
}

/** The ts every fake reply answers: after every synthetic message, so a receipt is distinguishable. */
export const REPLY_TS = "1795085000.000700"

/** A fresh fake provider, with the calls it saw, the aliases whose sign-in it refuses, and any scopes a workspace holds. */
export function createFakeProvider(options: { readonly asOf?: string; readonly signedOut?: readonly string[]; readonly scopes?: Readonly<Record<string, readonly string[]>> } = {}): SlackProvider & {
  readonly marks: MarkedRead[]
  readonly posts: Posted[]
  readonly invites: Invite[]
  readonly shares: Shared[]
  readonly deletes: Deleted[]
  readonly edits: Edited[]
  readonly scheduled: Scheduled[]
  readonly reactions: Reaction[]
  readonly topics: TopicSet[]
  readonly archived: Archived[]
  readonly deletedScheduled: DeletedScheduled[]
  readonly invoked: Invoked[]
  readonly opened: { readonly alias: string; readonly user: string }[]
} {
  const marks: MarkedRead[] = []
  const posts: Posted[] = []
  const invites: Invite[] = []
  const shares: Shared[] = []
  const deletes: Deleted[] = []
  const edits: Edited[] = []
  const scheduled: Scheduled[] = []
  const reactions: Reaction[] = []
  const topics: TopicSet[] = []
  const archived: Archived[] = []
  const deletedScheduled: DeletedScheduled[] = []
  const invoked: Invoked[] = []
  const opened: { alias: string; user: string }[] = []
  const workspace = (alias: string): FakeWorkspace => {
    if (options.signedOut?.includes(alias)) throw needsSignIn(alias, serverName(alias), "this read")
    const found = WORKSPACES[alias]
    if (found === undefined) throw needsSignIn(alias, serverName(alias), "this read")
    return found
  }
  const page = <T>(items: readonly T[], cursor: string | undefined, limit: number): { items: readonly T[]; next?: string } => {
    const start = cursor === undefined ? 0 : Number(cursor)
    const offset = Number.isInteger(start) && start >= 0 ? start : 0
    const slice = items.slice(offset, offset + limit)
    const next = offset + slice.length < items.length ? String(offset + slice.length) : undefined
    return next === undefined ? { items: slice } : { items: slice, next }
  }
  const descending = (messages: readonly SlackMessage[]): SlackMessage[] => [...messages].sort((a, b) => (a.ts < b.ts ? 1 : -1))
  const find = (alias: string, channel: string): readonly SlackMessage[] => {
    const found = workspace(alias)
    if (!found.channels.some((option) => option.id === channel)) throw failure("INPUT_INVALID", `the account "${alias}" has no conversation ${channel}`, "Confirm a channel this account can read, then read again.")
    return found.messages[channel] ?? []
  }
  const described = (alias: string, channel: string): SlackConversation => {
    const found = workspace(alias).conversations[channel]
    if (found === undefined) throw failure("INPUT_INVALID", `Slack's conversations.info refused the input (channel_not_found)`, "Check the ids and the timestamp, then try again.")
    return found
  }
  const identity = (alias: string): SlackIdentity => {
    const found = workspace(alias).identity
    const scopes = options.scopes?.[alias]
    return scopes === undefined ? found : { ...found, scopes }
  }

  return {
    marks,
    posts,
    invites,
    shares,
    deletes,
    edits,
    scheduled,
    reactions,
    topics,
    archived,
    deletedScheduled,
    invoked,
    opened,
    asOf: () => options.asOf ?? AS_OF,

    async identity(alias) {
      return identity(alias)
    },

    async accounts(alias): Promise<readonly SignedInAccount[]> {
      const signedIn = identity(alias)
      return [
        {
          credentialID: `cred-${alias}`,
          ...(signedIn.credentialRevision === undefined ? {} : { credentialRevision: signedIn.credentialRevision }),
          active: true,
          identity: signedIn,
        },
      ]
    },

    async readChannel(alias, input: ChannelRead, _call: ToolCall): Promise<ChannelPage> {
      const after = input.oldest
      const before = input.latest
      const kept = descending(find(alias, input.channel_id)).filter((item) => (after === undefined || item.ts > after) && (before === undefined || item.ts < before))
      const result = page(kept, input.cursor, input.limit ?? 100)
      return { messages: result.items, ...(result.next === undefined ? {} : { next: result.next }) }
    },

    async readThread(alias, input: ThreadRead, _call: ToolCall): Promise<ChannelPage> {
      const thread = find(alias, input.channel_id).filter((item) => item.ts === input.message_ts || item.threadTs === input.message_ts).sort((a, b) => (a.ts < b.ts ? -1 : 1))
      const result = page(thread, input.cursor, input.limit ?? 100)
      return { messages: result.items, ...(result.next === undefined ? {} : { next: result.next }) }
    },

    async listChannels(alias): Promise<ChannelListing> {
      return { options: workspace(alias).channels, truncated: false }
    },

    async search(alias, input: Readonly<Record<string, string>>): Promise<SearchPage> {
      const found = workspace(alias)
      const query = input["query"] ?? ""
      const items = query === "to:me" ? (found.directMessages ?? []) : query === "from:me" ? (found.ownReplies ?? []) : found.mentions
      const after = input["after"] === undefined ? undefined : Number(input["after"])
      const before = input["before"] === undefined ? undefined : Number(input["before"])
      const filtered = items.filter((item) => {
        const ts = typeof item["message_ts"] === "string" ? Number(item["message_ts"]) : NaN
        if (after !== undefined && Number.isFinite(after) && (!Number.isFinite(ts) || ts < after)) return false
        if (before !== undefined && Number.isFinite(before) && (!Number.isFinite(ts) || ts > before)) return false
        return true
      })
      const asc = input["sort_dir"] === "asc"
      const sorted = [...filtered].sort((a, b) => {
        const left = String(a["message_ts"] ?? "")
        const right = String(b["message_ts"] ?? "")
        return left === right ? 0 : asc ? (left < right ? -1 : 1) : left < right ? 1 : -1
      })
      const limit = Number(input["limit"] ?? 20)
      const result = page(sorted, input["cursor"], Number.isInteger(limit) && limit > 0 ? limit : 20)
      return { messages: result.items, ...(result.next === undefined ? {} : { next: result.next }) }
    },

    async mark(alias, input: { readonly channel: string; readonly ts: string }) {
      find(alias, input.channel)
      marks.push({ alias, channel: input.channel, ts: input.ts })
    },

    async invite(alias, input: { readonly channel: string; readonly users: readonly string[] }) {
      const found = workspace(alias)
      const members = found.members[input.channel]
      if (members === undefined) {
        throw failure("INPUT_INVALID", `the account "${alias}" has no conversation ${input.channel}`, "Confirm a channel this account is in, then invite again.")
      }
      for (const user of input.users) {
        if (found.people[user] === undefined) throw failure("INPUT_INVALID", `the account "${alias}" has no person ${user}`, "Pass people in this Slack workspace, then invite again.")
        if (user === found.identity.userId) throw failure("INPUT_INVALID", "Slack's conversations.invite refused the input (cant_invite_self)", "Check the channel and user ids, then try again.")
      }
      // Slack refuses the whole invite when any named person cannot join, so nobody is invited. The provider accepts that
      // refusal only when the call names one person who is already a member; a longer list is refused as Slack refused it.
      const already = input.users.filter((user) => members.includes(user))
      if (already.length > 0 && input.users.length > 1) {
        throw failure("INPUT_INVALID", "Slack's conversations.invite refused the input (already_in_channel)", "Remove the people already in the channel from users, then invite the rest.")
      }
      invites.push({ alias, channel: input.channel, users: [...input.users] })
    },

    async postMessage(alias, input: { readonly channel: string; readonly text: string; readonly threadTs?: string }) {
      described(alias, input.channel)
      posts.push({ alias, channel: input.channel, ...(input.threadTs === undefined ? {} : { threadTs: input.threadTs }), text: input.text })
      return { channel: input.channel, ts: REPLY_TS }
    },

    async user(alias, id: string): Promise<SlackUser> {
      const found = workspace(alias).people[id]
      if (found === undefined) throw failure("INPUT_INVALID", "Slack's users.info refused the input (user_not_found)", "Check the ids and the timestamp, then try again.")
      return found
    },

    async listUsers(alias): Promise<UserListing> {
      return { users: Object.values(workspace(alias).people), truncated: false }
    },

    async setTopic(alias, input: { readonly channel: string; readonly topic: string }) {
      described(alias, input.channel)
      topics.push({ alias, channel: input.channel, topic: input.topic })
    },

    async archiveChannel(alias, input: { readonly channel: string }) {
      described(alias, input.channel)
      archived.push({ alias, channel: input.channel })
    },

    async deleteScheduledMessage(alias, input: { readonly channel: string; readonly scheduledMessageId: string }) {
      described(alias, input.channel)
      deletedScheduled.push({ alias, channel: input.channel, scheduledId: input.scheduledMessageId })
    },

    async conversation(alias, id: string): Promise<SlackConversation> {
      return described(alias, id)
    },

    async file(alias, id: string): Promise<SlackFile | undefined> {
      return workspace(alias).files?.[id]
    },

    async openDirect(alias, user: string) {
      const channel = workspace(alias).directs[user]
      if (channel === undefined) throw failure("INPUT_INVALID", "Slack's conversations.open refused the input (user_not_found)", "Check the ids and the timestamp, then try again.")
      opened.push({ alias, user })
      return { channel, user }
    },

    async message(alias, input: { readonly channel: string; readonly ts: string; readonly threadTs: string }): Promise<SlackMessage | undefined> {
      described(alias, input.channel)
      const gone = deletes.some((item) => item.alias === alias && item.channel === input.channel && item.ts === input.ts)
      return gone ? undefined : (workspace(alias).messages[input.channel] ?? []).find((item) => item.ts === input.ts)
    },

    async shareFiles(alias, input: { readonly channel: string; readonly text: string; readonly files: readonly PendingFile[] }) {
      described(alias, input.channel)
      shares.push({ alias, channel: input.channel, text: input.text, files: input.files })
      return { channel: input.channel, ts: REPLY_TS }
    },

    async deleteMessage(alias, input: { readonly channel: string; readonly ts: string }) {
      described(alias, input.channel)
      deletes.push({ alias, channel: input.channel, ts: input.ts })
    },

    async editMessage(alias, input: { readonly channel: string; readonly ts: string; readonly text: string }) {
      described(alias, input.channel)
      edits.push({ alias, channel: input.channel, ts: input.ts, text: input.text })
    },

    async scheduleMessage(alias, input: { readonly channel: string; readonly text: string; readonly postAt: string }) {
      described(alias, input.channel)
      scheduled.push({ alias, channel: input.channel, text: input.text, postAt: input.postAt })
      return { channel: input.channel, ts: REPLY_TS, scheduledID: "Q0AASCHED01" }
    },

    async react(alias, input: { readonly channel: string; readonly ts: string; readonly name: string }) {
      described(alias, input.channel)
      reactions.push({ alias, channel: input.channel, ts: input.ts, name: input.name })
    },

    async unreact(alias, input: { readonly channel: string; readonly ts: string; readonly name: string }) {
      described(alias, input.channel)
      reactions.push({ alias, channel: input.channel, ts: input.ts, name: input.name })
    },

    async invoke(alias, tool: string, input: Readonly<Record<string, unknown>>) {
      workspace(alias)
      invoked.push({ alias, tool, input })
      return { text: `${tool} answered for ${alias}` }
    },
  }
}
