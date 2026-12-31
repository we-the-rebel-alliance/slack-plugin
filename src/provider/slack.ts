/**
 * The real Slack provider: the alias's own MCP server for its reads, and its own credential for the Web API calls.
 * Every method takes the alias, so a call for `work` can only reach `slack-work`.
 */
import { createHash } from "node:crypto"
import type { Plugin } from "@opencode/plugin"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import { serverName } from "../accounts.ts"
import { MAX_DISCOVERED_CHANNELS } from "../defaults.ts"
import { failure, needsSignIn } from "../errors.ts"
import { channelOptions, channelPage, CONVERSATION_ID, extractCursorFromText, isTs, validateCursor } from "../handlers/messages.ts"
import type { McpActionAllowance } from "@we-the-rebel-alliance/plugin-contract/register"
import { callTool } from "./mcp.ts"
import { isServiceReadActive, type ServiceReadAccess } from "./service-read.ts"
import { credentials, currentCredential, webCall, webCallWithToken, type SlackApiMethod, type StoredCredential, type WebAnswer, type WebCallOptions } from "./web.ts"
import type { ScopePolicy } from "../scopes.ts"
import type {
  ChannelListing,
  ChannelOption,
  ChannelPage,
  ChannelRead,
  ConversationKind,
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
  UserListing,
  ToolAnswer,
  ToolCall,
} from "./types.ts"

const TEAM_ID = /^[TE][A-Z0-9]{2,20}$/
const USER_ID = /^[UW][A-Z0-9]{2,20}$/
const ENTERPRISE_ID = /^E[A-Z0-9]{2,20}$/
/** A name `auth.test` gives: one line, without control characters. */
const NAME = /^[^\u0000-\u001f\u007f]{1,200}$/
/** A workspace's address in `auth.test`'s `url`: `https://<name>.slack.com/` or an Enterprise Grid one. */
const WORKSPACE_URL = /^https:\/\/([a-z0-9][a-z0-9-]*\.(?:enterprise\.)?slack\.com)\/?$/i
const CHANNEL_TYPES = "public_channel,private_channel,mpim,im"
const WORKSPACE_CHANNEL_TYPES = "public_channel,private_channel"
/** The most pages one channel-list read follows, and the most options it answers (a suggest caps at 64). */
const LIST_PAGES = 5
const MAX_OPTIONS = 64
const DISCOVER_PAGES = 10
/** The most pages and people one `users.list` directory read follows and answers. */
const USER_LIST_PAGES = 5
const USER_LIST_PAGE = 200
const MAX_USERS = 500

/** Opaque digest of the current broker access token, matching `web.ts`'s `access:<sha256>` revision format. */
function brokerRevision(token: string): string {
  return `access:${createHash("sha256").update(token).digest("hex")}`
}

/** The most conversations.replies items one message lookup reads: the thread's parent and the message itself. */
const REPLIES_LIMIT = 10

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)
const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value.trim() : undefined)

/** The account and owner in an `auth.test` answer, with the scopes its sign-in holds, or a refusal when Slack named none. */
export function identityOf(body: Readonly<Record<string, unknown>>, alias: string, scopes?: readonly string[]): SlackIdentity {
  const teamId = body["team_id"]
  const userId = body["user_id"]
  if (typeof teamId !== "string" || !TEAM_ID.test(teamId) || typeof userId !== "string" || !USER_ID.test(userId)) {
    throw failure("UNAVAILABLE", `Slack's auth.test named no workspace and user for the account "${alias}"`, "Sign in again, then read status.")
  }
  const enterprise = body["enterprise_id"]
  const enterpriseId = typeof enterprise === "string" && ENTERPRISE_ID.test(enterprise) ? enterprise : undefined
  const teamName = typeof body["team"] === "string" && NAME.test(body["team"].trim()) ? body["team"].trim() : undefined
  const userName = typeof body["user"] === "string" && NAME.test(body["user"].trim()) ? body["user"].trim() : undefined
  const host = typeof body["url"] === "string" ? WORKSPACE_URL.exec(body["url"])?.[1]?.toLowerCase() : undefined
  return {
    teamId,
    userId,
    ...(teamName === undefined ? {} : { teamName }),
    ...(enterpriseId === undefined ? {} : { enterpriseId }),
    ...(userName === undefined ? {} : { userName }),
    ...(host === undefined ? {} : { host }),
    ...(scopes === undefined ? {} : { scopes }),
  }
}

/** A name Slack gives, on one line and at most 200 characters, or undefined. */
const nameOf = (value: unknown): string | undefined => (typeof value === "string" && NAME.test(value.trim()) ? value.trim() : undefined)

/** The person in a `users.info` answer, or a refusal when Slack named someone else or nobody. */
function userOf(body: Readonly<Record<string, unknown>>, id: string): SlackUser {
  const user = isRecord(body["user"]) ? body["user"] : {}
  if (user["id"] !== id) throw failure("UNAVAILABLE", `Slack's users.info did not answer for the user ${id}`, "Try again; if it keeps failing, read the plugin's status.")
  const profile = isRecord(user["profile"]) ? user["profile"] : {}
  const name = nameOf(profile["display_name"]) ?? nameOf(profile["real_name"]) ?? nameOf(user["real_name"]) ?? nameOf(user["name"])
  return { id, deleted: user["deleted"] === true, ...(name === undefined ? {} : { name }) }
}

/** One person in a `users.list` member entry, or undefined when the entry carries no usable user id. */
function listedUserOf(entry: unknown): SlackUser | undefined {
  if (!isRecord(entry)) return undefined
  const id = entry["id"]
  if (typeof id !== "string" || !USER_ID.test(id)) return undefined
  const profile = isRecord(entry["profile"]) ? entry["profile"] : {}
  const name = nameOf(profile["display_name"]) ?? nameOf(profile["real_name"]) ?? nameOf(entry["real_name"]) ?? nameOf(entry["name"])
  return { id, deleted: entry["deleted"] === true, ...(name === undefined ? {} : { name }) }
}

/** The conversation in a `conversations.info` answer, or a refusal when Slack described another one. */
function conversationOf(body: Readonly<Record<string, unknown>>, id: string): SlackConversation {
  const channel = isRecord(body["channel"]) ? body["channel"] : {}
  if (channel["id"] !== id) throw failure("UNAVAILABLE", `Slack's conversations.info did not answer for the conversation ${id}`, "Try again; if it keeps failing, read the plugin's status.")
  const isIm = channel["is_im"]
  const isMpim = channel["is_mpim"]
  const kindUnknown = isIm !== true && isMpim !== true && (isIm !== false || isMpim !== false)
  const kind: ConversationKind = isIm === true ? "im" : isMpim === true ? "mpim" : channel["is_private"] === true || channel["is_group"] === true ? "private" : "public"
  const name = nameOf(channel["name"])
  const members = channel["num_members"]
  const user = channel["user"]
  return {
    id,
    kind,
    ...(kindUnknown ? { kindUnknown: true as const } : {}),
    archived: channel["is_archived"] === true,
    ...(name === undefined ? {} : { name }),
    ...(typeof members === "number" && Number.isInteger(members) && members >= 0 ? { members } : {}),
    ...(typeof user === "string" && USER_ID.test(user) ? { user } : {}),
  }
}

/** A file's real name and title from a `files.info` answer, or undefined when Slack did not match the id. */
function fileOf(body: Readonly<Record<string, unknown>>, id: string): SlackFile | undefined {
  const file = isRecord(body["file"]) ? body["file"] : {}
  if (file["id"] !== id) return undefined
  const name = nameOf(file["name"])
  const title = nameOf(file["title"])
  return {
    id,
    ...(name === undefined ? {} : { name }),
    ...(title === undefined ? {} : { title }),
  }
}

/** The message with `ts` in a `conversations.replies` answer, or undefined when Slack listed none. */
function messageOf(body: Readonly<Record<string, unknown>>, ts: string): SlackMessage | undefined {
  const messages = Array.isArray(body["messages"]) ? body["messages"] : []
  const found = messages.find((item): item is Record<string, unknown> => isRecord(item) && item["ts"] === ts)
  if (found === undefined) return undefined
  const user = found["user"]
  const threadTs = found["thread_ts"]
  return {
    ts,
    text: typeof found["text"] === "string" ? found["text"] : "",
    ...(typeof user === "string" && USER_ID.test(user) ? { user } : {}),
    ...(typeof threadTs === "string" && isTs(threadTs) ? { threadTs } : {}),
  }
}

/** The ts of the message a file share made in `channel`, when Slack already gives it. */
function sharedTs(body: Readonly<Record<string, unknown>>, channel: string): string | undefined {
  const files = Array.isArray(body["files"]) ? body["files"] : []
  for (const file of files) {
    const shares = isRecord(file) && isRecord(file["shares"]) ? file["shares"] : {}
    for (const kind of ["public", "private"]) {
      const byChannel = isRecord(shares[kind]) ? shares[kind] : {}
      const list = Array.isArray(byChannel[channel]) ? byChannel[channel] : []
      const ts = isRecord(list[0]) ? list[0]["ts"] : undefined
      if (typeof ts === "string" && isTs(ts)) return ts
    }
  }
  return undefined
}

/** Optional host connector-token resolver for `mode: "broker"` aliases. */
export interface BrokerAccess {
  isBroker(alias: string): boolean
  resolve(
    alias: string,
    method: SlackApiMethod,
    signal?: AbortSignal,
    options?: { readonly forceRefresh?: boolean; readonly sessionID?: string },
  ): Promise<string>
  /** The broker's current cached/resolved token for this alias and session, when it can answer without a refresh. */
  current?(alias: string, sessionID?: string): string | undefined
  invalidate?(alias: string, sessionID?: string): void
}

function brokerSignInFailure(alias: string, method: SlackApiMethod): SourceError {
  return failure(
    "NEEDS_SIGN_IN",
    `${method} was refused by Slack for the broker account "${alias}"`,
    `Authorise Slack for the account "${alias}" in your workspace connector settings, then try again.`,
  )
}

/** A fresh provider over one plugin context, with each alias's scope policy for a refusal's shortfall. */
export function createSlackProvider(
  ctx: Pick<Plugin.Context, "tool" | "mcp" | "integration">,
  policyFor?: (alias: string) => ScopePolicy | undefined,
  broker?: BrokerAccess,
  mcpAllowance?: McpActionAllowance,
  onConversation?: (alias: string, sessionID: string | undefined, conversation: SlackConversation) => void,
  serviceRead?: ServiceReadAccess,
): SlackProvider {
  const server = (alias: string) => serverName(alias)
  const useServiceRead = (alias: string): boolean =>
    broker?.isBroker(alias) === true && isServiceReadActive() && serviceRead?.isAvailable() === true
  const callBrokerWithToken = async (
    alias: string,
    method: SlackApiMethod,
    params: Readonly<Record<string, string>>,
    signal?: AbortSignal,
    options?: WebCallOptions,
    sessionID?: string,
  ): Promise<{ readonly answer: WebAnswer; readonly token: string }> => {
    const resolveOptions = sessionID !== undefined && sessionID !== "" ? { sessionID } : undefined
    const value = await broker!.resolve(alias, method, signal, resolveOptions)
    try {
      const answer = await webCallWithToken(alias, method, params, value, signal, options, policyFor?.(alias))
      return { answer, token: value }
    } catch (error) {
      if (error instanceof SourceError && error.code === "NEEDS_SIGN_IN") {
        broker!.invalidate?.(alias, sessionID)
        const refreshed = await broker!.resolve(alias, method, signal, { ...(resolveOptions ?? {}), forceRefresh: true })
        try {
          const answer = await webCallWithToken(alias, method, params, refreshed, signal, options, policyFor?.(alias))
          return { answer, token: refreshed }
        } catch (retryError) {
          if (retryError instanceof SourceError && retryError.code === "NEEDS_SIGN_IN") {
            broker!.invalidate?.(alias, sessionID)
            throw brokerSignInFailure(alias, method)
          }
          throw retryError
        }
      }
      throw error
    }
  }
  const callBroker = async (
    alias: string,
    method: SlackApiMethod,
    params: Readonly<Record<string, string>>,
    signal?: AbortSignal,
    options?: WebCallOptions,
    sessionID?: string,
  ): Promise<WebAnswer> => (await callBrokerWithToken(alias, method, params, signal, options, sessionID)).answer
  const currentBrokerToken = async (alias: string, method: SlackApiMethod, signal?: AbortSignal, sessionID?: string): Promise<string | undefined> => {
    if (broker?.current !== undefined) return broker.current(alias, sessionID)
    const resolveOptions = sessionID !== undefined && sessionID !== "" ? { sessionID } : undefined
    return broker!.resolve(alias, method, signal, resolveOptions)
  }
  const recheckBrokerToken = async (alias: string, token: string, signal?: AbortSignal, sessionID?: string): Promise<void> => {
    const current = await currentBrokerToken(alias, "auth.test", signal, sessionID)
    if (current === undefined) {
      throw failure(
        "NEEDS_SIGN_IN",
        `the broker credential for the account "${alias}" is no longer available after auth.test`,
        `Authorize Slack for the account "${alias}" in your workspace connector settings, then try again.`,
      )
    }
    if (current !== token) {
      throw failure(
        "UNAVAILABLE",
        `the broker credential for the account "${alias}" changed while auth.test was running`,
        "Try again; if it keeps changing, read status and authorise Slack again.",
      )
    }
  }
  const web = async (
    alias: string,
    method: Parameters<typeof webCall>[2],
    params: Readonly<Record<string, string>>,
    signal?: AbortSignal,
    options?: WebCallOptions,
    sessionID?: string,
  ) => {
    if (useServiceRead(alias)) {
      return (await serviceRead!.call(alias, method, params, signal, options, sessionID, policyFor?.(alias))).answer
    }
    if (broker?.isBroker(alias) === true) {
      return callBroker(alias, method, params, signal, options, sessionID)
    }
    return webCall(ctx, alias, method, params, signal, options, policyFor?.(alias))
  }
  const filterChannelEntries = (entries: readonly unknown[], opts: { readonly excludeArchived: boolean; readonly excludeDirect: boolean }) =>
    opts.excludeDirect || opts.excludeArchived
      ? entries.filter((entry) => {
          if (!isRecord(entry)) return false
          if (opts.excludeArchived && entry["is_archived"] === true) return false
          if (opts.excludeDirect) {
            const id = typeof entry["id"] === "string" ? entry["id"] : ""
            if (id.startsWith("D")) return false
            if (entry["is_im"] === true || entry["is_mpim"] === true) return false
          }
          return true
        })
      : entries
  const listConversations = async (
    alias: string,
    call: ToolCall,
    opts: { readonly types: string; readonly maxPages: number; readonly maxItems: number; readonly excludeArchived: boolean; readonly excludeDirect: boolean },
  ): Promise<ChannelListing> => {
    const seen = new Map<string, ChannelOption>()
    const used = new Set<string>()
    let cursor: string | undefined
    // `truncated` says a page was left unread, and only that: the caps below are where this read stops.
    let truncated = false
    for (let page = 0; page < opts.maxPages; page++) {
      let answer: ToolAnswer
      if (broker?.isBroker(alias) === true) {
        const params: Record<string, string> = {
          types: opts.types,
          limit: "1000",
          ...(opts.excludeArchived ? { exclude_archived: "true" } : {}),
          ...(cursor === undefined ? {} : { cursor }),
        }
        const { body } = await web(alias, "users.conversations", params, call.signal, undefined, call.sessionID)
        if (!Array.isArray(body["channels"])) {
          throw failure("UNAVAILABLE", `Slack's users.conversations returned no channels list for the account "${alias}"`, "Try again; if it keeps failing, read the plugin's status.")
        }
        answer = { output: { ...body, channels: filterChannelEntries(body["channels"], opts) }, text: "" }
      } else {
        const toolInput = {
          types: opts.types,
          limit: 200,
          ...(opts.excludeArchived ? { exclude_archived: true } : {}),
          ...(cursor === undefined ? {} : { cursor }),
        }
        answer = await callTool(ctx, alias, server(alias), "slack_list_user_channels", toolInput, call, mcpAllowance)
        const parseJson = (raw: string): unknown => {
          try {
            return JSON.parse(raw) as unknown
          } catch {
            return undefined
          }
        }
        const fromOutput = typeof answer.output === "string" ? parseJson(answer.output) : answer.output
        if (fromOutput !== undefined && !isRecord(fromOutput)) {
          throw failure("UNAVAILABLE", `Slack's slack_list_user_channels returned no channels list for the account "${alias}"`, "Try again; if it keeps failing, read the plugin's status.")
        }
        const fromText = isRecord(fromOutput) ? undefined : parseJson(answer.text)
        if (fromText !== undefined && !isRecord(fromText)) {
          throw failure("UNAVAILABLE", `Slack's slack_list_user_channels returned no channels list for the account "${alias}"`, "Try again; if it keeps failing, read the plugin's status.")
        }
        const rawCandidate = isRecord(fromOutput) ? fromOutput : fromText
        if (isRecord(rawCandidate)) {
          if (!Array.isArray(rawCandidate["channels"])) {
            throw failure("UNAVAILABLE", `Slack's slack_list_user_channels returned no channels list for the account "${alias}"`, "Try again; if it keeps failing, read the plugin's status.")
          }
          answer = { output: { ...rawCandidate, channels: filterChannelEntries(rawCandidate["channels"], opts) }, text: "" }
        }
      }
      const listed = channelOptions(answer)
      for (const option of listed.options) {
        if (opts.excludeDirect && option.id.startsWith("D")) continue
        if (seen.has(option.id)) continue
        if (seen.size >= opts.maxItems) {
          truncated = true
          break
        }
        seen.set(option.id, option)
      }
      if (truncated || listed.next === undefined) break
      if (used.has(listed.next) || page === opts.maxPages - 1) {
        truncated = true
        break
      }
      cursor = listed.next
      used.add(cursor)
    }
    return { options: [...seen.values()], truncated }
  }
  return {
    asOf: () => new Date(Date.now()).toISOString(),

    async identity(alias, signal, sessionID) {
      if (useServiceRead(alias)) {
        const result = await serviceRead!.call(alias, "auth.test", {}, signal, undefined, sessionID, policyFor?.(alias))
        const identity = identityOf(result.answer.body, alias, result.answer.scopes)
        return result.credentialRevision === undefined ? identity : { ...identity, credentialRevision: result.credentialRevision }
      }
      if (broker?.isBroker(alias) === true) {
        const result = await callBrokerWithToken(alias, "auth.test", {}, signal, undefined, sessionID)
        await recheckBrokerToken(alias, result.token, signal, sessionID)
        const identity = identityOf(result.answer.body, alias, result.answer.scopes)
        return { ...identity, credentialRevision: brokerRevision(result.token) }
      }
      const before = await currentCredential(ctx, alias)
      if (before === undefined) throw needsSignIn(alias, server(alias), "auth.test")
      const answer = await webCallWithToken(alias, "auth.test", {}, before.token, signal, {}, policyFor?.(alias))
      const after = await currentCredential(ctx, alias)
      if (after === undefined) throw needsSignIn(alias, server(alias), "auth.test")
      if (after.id !== before.id || after.revision !== before.revision || after.token !== before.token) {
        throw failure(
          "UNAVAILABLE",
          `the Slack credential for the account "${alias}" changed while auth.test was running`,
          "Try again; if it keeps changing, read status and sign in again.",
        )
      }
      const identity = identityOf(answer.body, alias, answer.scopes)
      return before.revision === undefined ? identity : { ...identity, credentialRevision: before.revision }
    },

    async accounts(alias, signal, sessionID): Promise<readonly SignedInAccount[]> {
      if (useServiceRead(alias)) {
        const result = await serviceRead!.call(alias, "auth.test", {}, signal, undefined, sessionID, policyFor?.(alias))
        const identity = identityOf(result.answer.body, alias, result.answer.scopes)
        const revision = result.credentialRevision
        return [{
          credentialID: result.credentialID ?? `broker:${alias}`,
          ...(revision === undefined ? {} : { credentialRevision: revision }),
          active: true,
          identity: revision === undefined ? identity : { ...identity, credentialRevision: revision },
        }]
      }
      if (broker?.isBroker(alias) === true) {
        const result = await callBrokerWithToken(alias, "auth.test", {}, signal, undefined, sessionID)
        await recheckBrokerToken(alias, result.token, signal, sessionID)
        const revision = brokerRevision(result.token)
        const identity = identityOf(result.answer.body, alias, result.answer.scopes)
        return [{ credentialID: `broker:${alias}`, credentialRevision: revision, active: true, identity: { ...identity, credentialRevision: revision } }]
      }
      const storedCredentials = await credentials(ctx, alias)
      const found: SignedInAccount[] = []
      for (const stored of storedCredentials) {
        const answer = await webCallWithToken(alias, "auth.test", {}, stored.token, signal, {}, policyFor?.(alias))
        const identity = identityOf(answer.body, alias, answer.scopes)
        found.push({
          credentialID: stored.id,
          ...(stored.revision === undefined ? {} : { credentialRevision: stored.revision }),
          active: stored.active,
          identity: stored.revision === undefined ? identity : { ...identity, credentialRevision: stored.revision },
        })
      }
      const after = await credentials(ctx, alias)
      const snapshot = (list: readonly StoredCredential[]) =>
        [...list].sort((left, right) => left.id.localeCompare(right.id)).map((entry) => [entry.id, entry.active, entry.revision ?? null, entry.token])
      const same = (left: readonly StoredCredential[], right: readonly StoredCredential[]) => JSON.stringify(snapshot(left)) === JSON.stringify(snapshot(right))
      if (!same(storedCredentials, after)) {
        if (after.every((entry) => !entry.active)) throw needsSignIn(alias, server(alias), "auth.test")
        throw failure(
          "UNAVAILABLE",
          `the Slack credentials for the account "${alias}" changed while auth.test was running`,
          "Try again; if it keeps changing, read status and sign in again.",
        )
      }
      return found
    },

    async readChannel(alias, input: ChannelRead, call: ToolCall): Promise<ChannelPage> {
      if (broker?.isBroker(alias) === true) {
        const limit = input.limit !== undefined && Number.isFinite(input.limit) ? Math.min(1000, Math.max(1, Math.trunc(input.limit))) : 1000
        const params: Record<string, string> = {
          channel: input.channel_id,
          limit: String(limit),
          ...(input.oldest === undefined ? {} : { oldest: input.oldest }),
          ...(input.latest === undefined ? {} : { latest: input.latest }),
          ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
        }
        // Scrub all metadata fields while keeping `messages[].text` intact so handlers' `screenEvents` refuses secret-bearing messages.
        const { body } = await web(alias, "conversations.history", params, call.signal, { preserveMessageText: true }, call.sessionID)
        return channelPage({ output: body, text: "" })
      }
      const answer = await callTool(ctx, alias, server(alias), "slack_read_channel", { ...input, limit: input.limit ?? 100 }, call, mcpAllowance)
      return channelPage(answer)
    },

    async readThread(alias, input: ThreadRead, call: ToolCall): Promise<ChannelPage> {
      if (broker?.isBroker(alias) === true) {
        const limit = input.limit !== undefined && Number.isFinite(input.limit) ? Math.min(1000, Math.max(1, Math.trunc(input.limit))) : 1000
        const params: Record<string, string> = {
          channel: input.channel_id,
          ts: input.message_ts,
          limit: String(limit),
          ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
        }
        // Scrub all metadata fields while keeping `messages[].text` intact so handlers' `screenEvents` applies whole-thread refusal.
        const { body } = await web(alias, "conversations.replies", params, call.signal, { preserveMessageText: true }, call.sessionID)
        return channelPage({ output: body, text: "" })
      }
      const answer = await callTool(ctx, alias, server(alias), "slack_read_thread", { ...input, limit: input.limit ?? 100 }, call, mcpAllowance)
      return channelPage(answer)
    },

    async listChannels(alias, call: ToolCall): Promise<ChannelListing> {
      return listConversations(alias, call, {
        types: CHANNEL_TYPES,
        maxPages: LIST_PAGES,
        maxItems: MAX_OPTIONS,
        excludeArchived: false,
        excludeDirect: false,
      })
    },

    async listAllChannels(alias, call: ToolCall, options?: { readonly types?: string; readonly excludeArchived?: boolean; readonly excludeDirect?: boolean }): Promise<ChannelListing> {
      return listConversations(alias, call, {
        types: options?.types ?? WORKSPACE_CHANNEL_TYPES,
        maxPages: DISCOVER_PAGES,
        maxItems: MAX_DISCOVERED_CHANNELS,
        excludeArchived: options?.excludeArchived === true,
        excludeDirect: options?.excludeDirect === true,
      })
    },

    async search(alias, input: Readonly<Record<string, string>>, signal?: AbortSignal, sessionID?: string): Promise<SearchPage> {
      const { body } = await web(alias, "assistant.search.context", input, signal, undefined, sessionID)
      const results = isRecord(body["results"]) ? body["results"] : {}
      const messages = Array.isArray(results["messages"]) ? results["messages"] : []
      const rawMeta = body["response_metadata"]
      if (rawMeta !== undefined && rawMeta !== null && !isRecord(rawMeta)) {
        throw failure("UNAVAILABLE", "Slack returned an unusable response_metadata field in its search page", "Try again; if it keeps failing, read the plugin's status.")
      }
      const metadata = isRecord(rawMeta) ? rawMeta : {}
      const metaNext = validateCursor(metadata["next_cursor"], "search page")
      const topNext = validateCursor(body["next_cursor"], "search page")
      const paginationInfo = body["pagination_info"]
      const infoNext =
        typeof paginationInfo === "string"
          ? extractCursorFromText(paginationInfo, "search page")
          : paginationInfo !== undefined && paginationInfo !== null
            ? validateCursor(paginationInfo, "search page")
            : undefined
      const cursors = [metaNext, topNext, infoNext].filter((value): value is string => value !== undefined)
      if (cursors.some((value) => value !== cursors[0])) {
        throw failure("UNAVAILABLE", "Slack returned contradictory pagination cursors in its search page", "Try again; if it keeps failing, read the plugin's status.")
      }
      const next = cursors[0]
      const pageLimitReached = body["page_limit_reached"] === true
      return {
        messages,
        ...(next === undefined ? {} : { next }),
        ...(pageLimitReached ? { pageLimitReached: true } : {}),
      }
    },

    async mark(alias, input: { readonly channel: string; readonly ts: string }, signal?: AbortSignal, sessionID?: string): Promise<void> {
      await web(alias, "conversations.mark", { channel: input.channel, ts: input.ts }, signal, undefined, sessionID)
    },

    async invite(alias, input: { readonly channel: string; readonly users: readonly string[] }, signal?: AbortSignal, sessionID?: string): Promise<void> {
      // Slack refuses the whole invite when any named person cannot join. When the call names one person who is
      // already a member, that refusal is the answer its intent asked for; a longer list stays all or nothing, so its
      // refusal reaches the caller and nobody is reported as invited.
      const accept = input.users.length === 1 ? { accept: ["already_in_channel"] } : {}
      await web(alias, "conversations.invite", { channel: input.channel, users: input.users.join(",") }, signal, accept, sessionID)
    },

    async postMessage(alias, input: { readonly channel: string; readonly text: string; readonly threadTs?: string }, signal?: AbortSignal, sessionID?: string): Promise<{ readonly channel: string; readonly ts: string }> {
      const params = { channel: input.channel, text: input.text, ...(input.threadTs === undefined ? {} : { thread_ts: input.threadTs }) }
      const { body } = await web(alias, "chat.postMessage", params, signal, undefined, sessionID)
      const channel = text(body["channel"])
      const ts = text(body["ts"])
      if (channel === undefined || !CONVERSATION_ID.test(channel) || ts === undefined || !isTs(ts)) {
        throw failure("UNAVAILABLE", `Slack's chat.postMessage answered no channel and ts for the account "${alias}"`, "Try again; if it keeps failing, read the plugin's status.")
      }
      return { channel, ts }
    },

    async user(alias, id: string, signal?: AbortSignal, sessionID?: string): Promise<SlackUser> {
      return userOf((await web(alias, "users.info", { user: id }, signal, undefined, sessionID)).body, id)
    },

    async listUsers(alias, signal, sessionID): Promise<UserListing> {
      const seen = new Map<string, SlackUser>()
      const used = new Set<string>()
      let cursor: string | undefined
      let truncated = false
      for (let page = 0; page < USER_LIST_PAGES; page++) {
        const params: Record<string, string> = {
          limit: String(USER_LIST_PAGE),
          ...(cursor === undefined ? {} : { cursor }),
        }
        const { body } = await web(alias, "users.list", params, signal, undefined, sessionID)
        if (!Array.isArray(body["members"])) {
          throw failure("UNAVAILABLE", `Slack's users.list returned no members list for the account "${alias}"`, "Try again; if it keeps failing, read the plugin's status.")
        }
        for (const entry of body["members"]) {
          const person = listedUserOf(entry)
          if (person === undefined || seen.has(person.id)) continue
          if (seen.size >= MAX_USERS) {
            truncated = true
            break
          }
          seen.set(person.id, person)
        }
        if (truncated) break
        const rawMeta = isRecord(body["response_metadata"]) ? body["response_metadata"] : {}
        const next = text(rawMeta["next_cursor"]) ?? text(body["next_cursor"])
        if (next === undefined) break
        if (used.has(next) || page === USER_LIST_PAGES - 1) {
          truncated = true
          break
        }
        cursor = next
        used.add(cursor)
      }
      return { users: [...seen.values()], truncated }
    },

    async setTopic(alias, input: { readonly channel: string; readonly topic: string }, signal?: AbortSignal, sessionID?: string): Promise<void> {
      await web(alias, "conversations.setTopic", { channel: input.channel, topic: input.topic }, signal, undefined, sessionID)
    },

    async archiveChannel(alias, input: { readonly channel: string }, signal?: AbortSignal, sessionID?: string): Promise<void> {
      await web(alias, "conversations.archive", { channel: input.channel }, signal, { accept: ["already_archived"] }, sessionID)
    },

    async deleteScheduledMessage(alias, input: { readonly channel: string; readonly scheduledMessageId: string }, signal?: AbortSignal, sessionID?: string): Promise<void> {
      await web(alias, "chat.deleteScheduledMessage", { channel: input.channel, scheduled_message_id: input.scheduledMessageId }, signal, undefined, sessionID)
    },

    async conversation(alias, id: string, signal?: AbortSignal, sessionID?: string): Promise<SlackConversation> {
      const found = conversationOf((await web(alias, "conversations.info", { channel: id, include_num_members: "true" }, signal, undefined, sessionID)).body, id)
      onConversation?.(alias, sessionID, found)
      return found
    },

    async file(alias, id: string, signal?: AbortSignal, sessionID?: string): Promise<SlackFile | undefined> {
      try {
        return fileOf((await web(alias, "files.info", { file: id }, signal, undefined, sessionID)).body, id)
      } catch {
        // `files:read` is not in the default scopes; a preview still runs and marks the real name unavailable.
        return undefined
      }
    },

    async openDirect(alias, user: string, signal?: AbortSignal, sessionID?: string): Promise<{ readonly channel: string; readonly user?: string }> {
      const { body } = await web(alias, "conversations.open", { users: user, return_im: "true" }, signal, undefined, sessionID)
      const channel = isRecord(body["channel"]) ? body["channel"] : {}
      const id = channel["id"]
      if (typeof id !== "string" || !CONVERSATION_ID.test(id)) {
        throw failure("UNAVAILABLE", `Slack's conversations.open answered no conversation for the account "${alias}"`, "Try again; if it keeps failing, read the plugin's status.")
      }
      const member = channel["user"]
      return { channel: id, ...(typeof member === "string" && USER_ID.test(member) ? { user: member } : {}) }
    },

    async message(alias, input: { readonly channel: string; readonly ts: string; readonly threadTs: string }, signal?: AbortSignal, sessionID?: string): Promise<SlackMessage | undefined> {
      const params = { channel: input.channel, ts: input.threadTs, oldest: input.ts, latest: input.ts, inclusive: "true", limit: String(REPLIES_LIMIT) }
      return messageOf((await web(alias, "conversations.replies", params, signal, undefined, sessionID)).body, input.ts)
    },

    async shareFiles(alias, input: { readonly channel: string; readonly text: string; readonly files: readonly PendingFile[] }, signal?: AbortSignal, sessionID?: string): Promise<{ readonly channel: string; readonly ts?: string }> {
      const files = JSON.stringify(input.files.map((file) => (file.title === undefined ? { id: file.id } : { id: file.id, title: file.title })))
      const { body } = await web(alias, "files.completeUploadExternal", { files, channel_id: input.channel, initial_comment: input.text }, signal, undefined, sessionID)
      const ts = sharedTs(body, input.channel)
      return ts === undefined ? { channel: input.channel } : { channel: input.channel, ts }
    },

    async deleteMessage(alias, input: { readonly channel: string; readonly ts: string }, signal?: AbortSignal, sessionID?: string): Promise<void> {
      await web(alias, "chat.delete", { channel: input.channel, ts: input.ts }, signal, undefined, sessionID)
    },

    async editMessage(alias, input: { readonly channel: string; readonly ts: string; readonly text: string }, signal?: AbortSignal, sessionID?: string): Promise<void> {
      await web(alias, "chat.update", { channel: input.channel, ts: input.ts, text: input.text }, signal, undefined, sessionID)
    },

    async scheduleMessage(
      alias,
      input: { readonly channel: string; readonly text: string; readonly postAt: string; readonly threadTs?: string },
      signal?: AbortSignal,
      sessionID?: string,
    ): Promise<{ readonly channel: string; readonly ts?: string; readonly scheduledID?: string }> {
      const params = {
        channel: input.channel,
        text: input.text,
        post_at: input.postAt,
        ...(input.threadTs === undefined ? {} : { thread_ts: input.threadTs }),
      }
      const { body } = await web(alias, "chat.scheduleMessage", params, signal, undefined, sessionID)
      const channel = text(body["channel"])
      const ts = text(body["ts"])
      const scheduledID = text(body["scheduled_message_id"])
      return {
        channel: channel !== undefined && CONVERSATION_ID.test(channel) ? channel : input.channel,
        ...(ts === undefined || !isTs(ts) ? {} : { ts }),
        ...(scheduledID === undefined ? {} : { scheduledID }),
      }
    },

    async react(alias, input: { readonly channel: string; readonly ts: string; readonly name: string }, signal?: AbortSignal, sessionID?: string): Promise<void> {
      // The same reaction from the same user is already there: Slack's `already_reacted` is the intent met.
      await web(alias, "reactions.add", { channel: input.channel, timestamp: input.ts, name: input.name }, signal, { accept: ["already_reacted"] }, sessionID)
    },

    async unreact(alias, input: { readonly channel: string; readonly ts: string; readonly name: string }, signal?: AbortSignal, sessionID?: string): Promise<void> {
      // A reaction the person already took off is not there: `no_reaction` is the intent met.
      await web(alias, "reactions.remove", { channel: input.channel, timestamp: input.ts, name: input.name }, signal, { accept: ["no_reaction"] }, sessionID)
    },

    async invoke(alias, tool: string, input: Readonly<Record<string, unknown>>, call: ToolCall): Promise<ToolAnswer> {
      return callTool(ctx, alias, server(alias), tool, input, call, mcpAllowance)
    },
  }
}
