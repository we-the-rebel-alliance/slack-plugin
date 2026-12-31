/**
 * Slack's Web API, for the calls Slack's MCP server has no tool for: `auth.test`, `conversations.mark`,
 * `conversations.invite`, `conversations.setTopic`, `conversations.archive`, `assistant.search.context`, the sends,
 * edits and scheduled deletes (`chat.postMessage`, `chat.update`, `chat.scheduleMessage`, `chat.deleteScheduledMessage`,
 * `files.completeUploadExternal`), the reactions (`reactions.add`, `reactions.remove`), the delete (`chat.delete`) and
 * the reads a send, a delete or a directory read resolves (`conversations.open`, `conversations.info`,
 * `conversations.replies`, `users.info`, `users.list`).
 *
 * The credential is the alias's own MCP sign-in: OpenCode stores it per server, and `ctx.integration.connection`
 * refreshes it near expiry and resolves it on demand. This module is the only place that reads the access token; it
 * puts it in one Authorization header and never returns, stores, logs or embeds it in an error. A failure names Slack's
 * error code, never the answer.
 */
import { createHash } from "node:crypto"
import { accountName } from "@we-the-rebel-alliance/plugin-contract/accounts"
import type { Shortfall } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { secretKinds } from "@we-the-rebel-alliance/plugin-contract/events"
import { stripTraceHeaders } from "@we-the-rebel-alliance/plugin-contract/telemetry"
import { DEFAULT_SCOPES, SCHEDULE_AHEAD_SECONDS } from "../defaults.ts"
import { failure, needsSignIn, rateLimited, scopeMissing } from "../errors.ts"
import { shortfallFor, type ScopePolicy } from "../scopes.ts"
import { SLACK_API_URL } from "./endpoints.ts"

/** The part of the plugin context a Web API call needs: the server list, the integrations and the connection store. */
export interface WebContext {
  readonly mcp: { list(): Promise<{ readonly data: readonly { readonly name: string; readonly integrationID?: string | undefined }[] }> }
  readonly integration: {
    /** Every integration OpenCode lists, with the credentials each holds. */
    readonly get?: (input: { readonly integrationID: string }) => Promise<unknown>
    readonly connection: {
      active(integrationID: string): Promise<unknown>
      resolve(connection: unknown): Promise<unknown>
    }
  }
}

/** One credential the alias's server holds, resolved without making it active. */
export interface StoredCredential {
  readonly id: string
  readonly token: string
  readonly active: boolean
  readonly metadata?: Readonly<Record<string, unknown>>
  /** A trusted revision of this credential's current value/generation. */
  readonly revision?: string
}

/** One resolved credential and the trusted revision of the value the host returned. */
export interface CredentialSnapshot {
  readonly id?: string
  readonly token: string
  readonly metadata?: Readonly<Record<string, unknown>>
  readonly revision?: string
}

/** The Web API methods the plugin calls. */
const SLACK_API_METHODS = [
  "auth.test",
  "conversations.history",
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
  "users.conversations",
  "users.info",
  "users.list",
  "files.info",
  "files.completeUploadExternal",
] as const
export type SlackApiMethod = (typeof SLACK_API_METHODS)[number]

/** The header `auth.test` answers with the scopes its sign-in holds. */
const OAUTH_SCOPES = "x-oauth-scopes"

/** One Web API answer: Slack's JSON body, and the scopes its `x-oauth-scopes` header lists when it sends one. */
export interface WebAnswer {
  readonly body: Readonly<Record<string, unknown>>
  /** What the sign-in holds, as Slack lists it; absent when the answer names no scopes. */
  readonly scopes?: readonly string[]
}

const TIMEOUT_MS = 10_000
/** Slack's error codes are lower snake case, such as `missing_scope` or `channel_not_found`. */
const SLACK_CODE = /^[a-z][a-z0-9_]{0,63}$/
/** The scope or scopes Slack's `missing_scope` names in `needed`, such as `im:write`. */
const NEEDED = /^[a-z][a-z0-9:._-]{0,63}(?:,[a-z][a-z0-9:._-]{0,63}){0,9}$/
/** One Slack user scope, such as `channels:read` or `search:read.public`. */
const SCOPE = /^[a-z][a-z0-9:._-]{0,63}$/
/** The policy a standalone Web call falls back to: the plugin's own defaults at Read and write. */
const DEFAULT_POLICY: ScopePolicy = { access: "write", offered: DEFAULT_SCOPES, ceiling: DEFAULT_SCOPES }

/** The shortfall for a `missing_scope` answer: the named scope's, or a generic one when Slack named none the plugin knows. */
function missingScope(needed: string, policy: ScopePolicy): Shortfall {
  const named = needed.split(",")[0]?.trim()
  if (named !== undefined && SCOPE.test(named)) return shortfallFor(named, policy)
  return { what: "Slack: use a capability this sign-in does not allow", fix: "sign_in", signIn: { access: "write" } }
}
/** Slack's `Retry-After` header on a 429: whole seconds. */
const RETRY_AFTER = /^\d{1,5}$/
/** Read-only Slack Web API methods that may politely retry bounded HTTP 429 / `ratelimited` responses. */
const READ_METHODS: ReadonlySet<SlackApiMethod> = new Set([
  "auth.test",
  "conversations.history",
  "conversations.replies",
  "conversations.info",
  "users.conversations",
  "users.info",
  "users.list",
  "files.info",
  "assistant.search.context",
])
const MAX_READ_RATE_LIMIT_RETRIES = 2
const MAX_RETRY_WAIT_MS = 5_000

/** Wait `ms` milliseconds while honoring an abort signal and releasing the timer cleanly. */
function defaultRetrySleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return signal?.aborted ? Promise.reject(new Error("aborted")) : Promise.resolve()
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("aborted"))
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      reject(new Error("aborted"))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    signal?.addEventListener("abort", onAbort, { once: true })
  })
}

/** The sign-ins Slack refuses, which a person fixes in `/mcps`. */
const AUTH_ERRORS = new Set(["invalid_auth", "not_authed", "token_revoked", "token_expired", "account_inactive", "invalid_token"])
/** The refusals that mean the input named something Slack cannot use. */
const INPUT_ERRORS = new Set([
  "channel_not_found",
  "not_in_channel",
  "is_archived",
  "message_not_found",
  "invalid_arguments",
  "invalid_arg_name",
  "invalid_array_arg",
  "invalid_charset",
  "invalid_form_data",
  "invalid_post_type",
  "missing_post_type",
  "invalid_ts",
  "thread_not_found",
  "user_not_found",
  "user_not_visible",
  "user_disabled",
  "users_not_found",
  "cannot_dm_bot",
  "file_not_found",
  "file_upload_not_found",
  "cant_invite_self",
  "already_in_channel",
  "edit_window_closed",
  "invalid_name",
  "invalid_name_specials",
  "too_many_emoji",
  "time_in_past",
  "time_too_far",
  "invalid_time",
  "too_many_attachments",
  "too_long",
  "already_archived",
  "invalid_scheduled_message_id",
])
/** The refusals that mean Slack does not let this user do it. */
const DENIED_ERRORS = new Set(["cant_delete_message", "cant_update_message", "cant_archive_general", "restricted_action", "not_allowed_token_type"])

/** What to check when Slack refuses something the call named, by the call that named it. */
function inputNext(method: SlackApiMethod, error: string): string {
  switch (method) {
    case "conversations.invite":
      return error === "already_in_channel" ? "Remove the people already in the channel from users, then invite the rest." : "Check the channel and user ids, then try again."
    case "reactions.add":
    case "reactions.remove":
      return error === "invalid_name" || error === "invalid_name_specials"
        ? "Pass the emoji's Slack name, without colons, such as thumbsup."
        : "Check the conversation, the message ts and the emoji name, then try again."
    case "chat.update":
      return error === "edit_window_closed"
        ? "Slack does not edit a message this old. Post a new message with slack.send instead."
        : "Check the conversation and the message ts, then try again."
    case "chat.scheduleMessage":
      return error === "time_in_past" || error === "invalid_time"
        ? "Pass a post_at time in the future, as a Unix time in seconds."
        : error === "time_too_far"
          ? "Pass a post_at time within Slack's 120-day limit, as a Unix time in seconds."
          : "Check the conversation and the post_at time, then try again."
    default:
      return "Check the ids and the timestamp, then try again."
  }
}

/**
 * What a Web API call accepts beyond `ok: true`. Slack refuses an invite when any person named cannot join, and the
 * invite of one person who is already a member has met its intent: `accept` names that one refusal as the call's answer.
 */
export interface WebCallOptions {
  readonly accept?: readonly string[]
  /** Keep `messages[].text` un-scrubbed while scrubbing every other field; used only for reads that run `screenEvents`. */
  readonly preserveMessageText?: boolean
  /** Optional sleep hook for deterministic retry testing on read-only 429 responses. */
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)

/** The scopes a `x-oauth-scopes` header lists, comma- or space-separated; absent when it lists none. */
function grantedScopes(header: string | null): readonly string[] | undefined {
  const scopes = (header ?? "")
    .split(/[,\s]+/)
    .map((scope) => scope.trim())
    .filter((scope) => scope !== "" && SCOPE.test(scope))
  return scopes.length === 0 ? undefined : scopes
}

/** A copy of Slack's answer with every string the contract's detector names a credential (raw or NUL-stripped) left out. */
function scrub(value: unknown, preserveText = false): unknown {
  if (typeof value === "string") {
    return preserveText || (secretKinds(value).length === 0 && secretKinds(value.replaceAll("\0", "")).length === 0) ? value : undefined
  }
  if (Array.isArray(value)) return value.map((item) => scrub(item, false)).filter((item) => item !== undefined)
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).flatMap(([key, item]) => {
        const kept = scrub(item, false)
        return kept === undefined ? [] : [[key, kept]]
      }),
    )
  }
  return value
}

/** Scrub every field in a Slack history/replies answer except each top-level `messages[].text` string for `screenEvents`. */
function scrubExceptMessageText(body: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(body).flatMap(([key, item]) => {
      if (key === "messages" && Array.isArray(item)) {
        const messages = item.map((entry) => {
          if (!isRecord(entry)) return scrub(entry, false)
          return Object.fromEntries(
            Object.entries(entry).flatMap(([field, fieldValue]) => {
              const kept = field === "text" && typeof fieldValue === "string" ? fieldValue : scrub(fieldValue, false)
              return kept === undefined ? [] : [[field, kept]]
            }),
          )
        })
        return [[key, messages]]
      }
      const kept = scrub(item, false)
      return kept === undefined ? [] : [[key, kept]]
    }),
  )
}

/** The integration that holds the alias's server sign-in: the server's own id, or its name when OpenCode lists none. */
async function integrationIDOf(ctx: WebContext, alias: string): Promise<string> {
  const name = accountName("slack", alias)
  try {
    const server = (await ctx.mcp.list()).data.find((entry) => entry.name === name)
    if (typeof server?.integrationID === "string" && server.integrationID !== "") return server.integrationID
  } catch {
    // The list is an optimisation: the integration id falls back to the server name.
  }
  return name
}

const REVISION_KEYS = ["revision", "credentialRevision", "credential_revision"] as const

/** A host-supplied revision field from a connection or resolved credential value, when present. */
function explicitRevision(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined
  for (const key of REVISION_KEYS) {
    const raw = value[key]
    if (typeof raw === "string" && raw.trim() !== "") return raw.trim()
    if (typeof raw === "number" && Number.isFinite(raw)) return String(raw)
  }
  return undefined
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex")
}

/**
 * The trusted revision of one resolved credential value. A host-supplied revision wins, and the opaque digest of the
 * resolved OAuth token/refresh fields keeps a changed value from reusing an earlier credential generation.
 */
function revisionOf(value: Readonly<Record<string, unknown>>, connection: unknown): string | undefined {
  const parts: string[] = []
  const connectionRevision = explicitRevision(connection)
  if (connectionRevision !== undefined) parts.push(`connection:${connectionRevision}`)
  const valueRevision = explicitRevision(value)
  if (valueRevision !== undefined) parts.push(`value:${valueRevision}`)
  const metadataRevision = explicitRevision(value["metadata"])
  if (metadataRevision !== undefined) parts.push(`metadata:${metadataRevision}`)
  if (typeof value["access"] === "string" && value["access"] !== "") parts.push(`access:${digest(value["access"])}`)
  if (typeof value["refresh"] === "string" && value["refresh"] !== "") parts.push(`refresh:${digest(value["refresh"])}`)
  return parts.length === 0 ? undefined : parts.join("|")
}

/** A resolved OAuth value, with only the token, metadata and revision the plugin uses. */
function resolved(value: unknown, connection?: unknown): { readonly token: string; readonly metadata?: Readonly<Record<string, unknown>>; readonly revision?: string } | undefined {
  if (!isRecord(value) || value["type"] !== "oauth" || typeof value["access"] !== "string" || value["access"] === "") return undefined
  const revision = revisionOf(value, connection)
  return {
    token: value["access"],
    ...(isRecord(value["metadata"]) ? { metadata: value["metadata"] } : {}),
    ...(revision === undefined ? {} : { revision }),
  }
}

/** True when the host marked this connection as needing sign-in again. */
function needsAuth(connection: unknown): boolean {
  return isRecord(connection) && isRecord(connection["status"]) && connection["status"]["status"] === "needs_auth"
}

/** A stable signature for a connection object; a changed id, revision or sign-in status is a different binding. */
function connectionSignature(connection: unknown): string {
  if (!isRecord(connection)) return "none"
  const status = isRecord(connection["status"]) && typeof connection["status"]["status"] === "string" ? connection["status"]["status"] : null
  return JSON.stringify([connection["type"], connection["id"], connection["name"], explicitRevision(connection) ?? null, status])
}

/**
 * The alias's active OAuth credential, including its trusted revision, or undefined when there is none the plugin may
 * use. The active connection is checked again after async resolution so a sign-in switch cannot answer as the old one.
 */
export async function currentCredential(ctx: WebContext, alias: string): Promise<CredentialSnapshot | undefined> {
  const integrationID = await integrationIDOf(ctx, alias)
  const active = await ctx.integration.connection.active(integrationID).catch(() => undefined)
  if (!isRecord(active) || active["type"] === "env" || needsAuth(active)) return undefined
  const before = connectionSignature(active)
  const value = resolved(await ctx.integration.connection.resolve(active).catch(() => undefined), active)
  const after = await ctx.integration.connection.active(integrationID).catch(() => undefined)
  if (connectionSignature(after) !== before) {
    if (!isRecord(after) || after["type"] === "env" || needsAuth(after)) {
      throw failure(
        "NEEDS_SIGN_IN",
        `the Slack credential for the account "${alias}" is no longer available after it was resolved`,
        "Read status and sign in again, then try again.",
      )
    }
    throw failure(
      "UNAVAILABLE",
      `the active Slack credential for the account "${alias}" changed while it was being resolved`,
      "Try again; if it keeps changing, read status and sign in again.",
    )
  }
  if (value === undefined) return undefined
  return {
    ...value,
    ...(typeof active["id"] === "string" && active["id"] !== "" ? { id: active["id"] } : {}),
  }
}

/** The alias's active OAuth credential, or undefined when there is none the plugin may use. */
export async function credential(ctx: WebContext, alias: string): Promise<{ readonly token: string; readonly metadata?: Readonly<Record<string, unknown>> } | undefined> {
  const found = await currentCredential(ctx, alias)
  if (found === undefined) return undefined
  return { token: found.token, ...(found.metadata === undefined ? {} : { metadata: found.metadata }) }
}

/**
 * Every OAuth credential the alias's server holds, with the active one marked and its trusted revision when the path
 * can establish one. Each is resolved on its own, so a credential that is not active is named and read without being
 * switched to. The active connection is rechecked after async resolution, so a change mid-flight refuses rather than
 * being returned as current.
 */
export async function credentials(ctx: WebContext, alias: string): Promise<readonly StoredCredential[]> {
  const integrationID = await integrationIDOf(ctx, alias)
  const active = await ctx.integration.connection.active(integrationID).catch(() => undefined)
  if (needsAuth(active)) throw needsSignIn(alias, accountName("slack", alias), "auth.test")
  const activeSignature = connectionSignature(active)
  const activeID = isRecord(active) && typeof active["id"] === "string" ? active["id"] : undefined
  const listed = ctx.integration.get === undefined ? undefined : await ctx.integration.get({ integrationID }).catch(() => undefined)
  const connections = isRecord(listed) && isRecord(listed["data"]) && Array.isArray(listed["data"]["connections"]) ? listed["data"]["connections"] : []
  const found: StoredCredential[] = []
  for (const connection of connections) {
    if (!isRecord(connection) || connection["type"] !== "credential" || typeof connection["id"] !== "string" || connection["id"] === "") continue
    const value = resolved(await ctx.integration.connection.resolve(connection).catch(() => undefined), connection)
    if (value === undefined) continue
    found.push({ id: connection["id"], active: connection["id"] === activeID, ...value })
  }
  let result = found
  if (found.length === 0) {
    if (!isRecord(active) || active["type"] === "env" || typeof active["id"] !== "string" || active["id"] === "") result = []
    else {
      const value = resolved(await ctx.integration.connection.resolve(active).catch(() => undefined), active)
      result = value === undefined ? [] : [{ id: active["id"], active: true, ...value }]
    }
  }
  const activeAfter = await ctx.integration.connection.active(integrationID).catch(() => undefined)
  if (connectionSignature(activeAfter) !== activeSignature) {
    if (isRecord(active) && active["type"] !== "env" && (!isRecord(activeAfter) || activeAfter["type"] === "env" || needsAuth(activeAfter))) {
      throw failure(
        "NEEDS_SIGN_IN",
        `the Slack sign-in for the account "${alias}" is no longer available after its credentials were resolved`,
        "Read status and sign in again, then try again.",
      )
    }
    throw failure(
      "UNAVAILABLE",
      `the active Slack credential for the account "${alias}" changed while its credentials were being resolved`,
      "Try again; if it keeps changing, read status and sign in again.",
    )
  }
  return result
}

/**
 * One request to Slack's Web API as the alias's own sign-in. The answer is Slack's JSON, scrubbed of token-shaped
 * strings, with the scopes its `x-oauth-scopes` header lists; a refusal is a contract code with one next step.
 */
export async function webCall(ctx: WebContext, alias: string, method: SlackApiMethod, params: Readonly<Record<string, string>>, signal?: AbortSignal, options: WebCallOptions = {}, policy: ScopePolicy = DEFAULT_POLICY): Promise<WebAnswer> {
  const found = await credential(ctx, alias)
  if (found === undefined) throw needsSignIn(alias, accountName("slack", alias), method)
  return webCallWithToken(alias, method, params, found.token, signal, options, policy)
}

/** Parse and scrub one Slack Web API JSON answer, throwing a contract refusal on any non-accepted error. */
export function parseSlackWebAnswer(
  alias: string,
  method: SlackApiMethod,
  body: unknown,
  scopesHeader: string | null,
  options: WebCallOptions = {},
  policy: ScopePolicy = DEFAULT_POLICY,
  waitSec?: number,
): WebAnswer {
  const server = accountName("slack", alias)
  if (!isRecord(body) || typeof body["ok"] !== "boolean") throw failure("UNAVAILABLE", `Slack's ${method} answered something that is not Slack's JSON`, "Try again; if it keeps failing, read the plugin's status.")
  const error = typeof body["error"] === "string" && SLACK_CODE.test(body["error"]) ? body["error"] : "unknown_error"
  // An accepted error is the call's answer: the caller asked for something that is already true.
  if (body["ok"] === true || options.accept?.includes(error) === true) {
    const rawMetaField = body["response_metadata"]
    if (rawMetaField !== undefined && rawMetaField !== null && !isRecord(rawMetaField)) {
      throw failure("UNAVAILABLE", `Slack's ${method} returned an unusable response_metadata field`, "Try again; if it keeps failing, read the plugin's status.")
    }
    const rawMeta = isRecord(rawMetaField) ? rawMetaField : undefined
    const rawCursor = rawMeta?.["next_cursor"]
    const rawTopCursor = body["next_cursor"]
    const rawPaginationInfo = body["pagination_info"]
    const scrubbed = options.preserveMessageText === true ? scrubExceptMessageText(body) : (scrub(body) as Record<string, unknown>)
    const scrubbedMeta = isRecord(scrubbed["response_metadata"]) ? scrubbed["response_metadata"] : undefined
    const cursorDropped =
      (rawCursor !== undefined && rawCursor !== null && typeof rawCursor !== "string") ||
      (rawTopCursor !== undefined && rawTopCursor !== null && typeof rawTopCursor !== "string") ||
      (rawPaginationInfo !== undefined && rawPaginationInfo !== null && typeof rawPaginationInfo !== "string") ||
      (typeof rawCursor === "string" && rawCursor.trim() !== "" && scrubbedMeta?.["next_cursor"] === undefined) ||
      (typeof rawTopCursor === "string" && rawTopCursor.trim() !== "" && scrubbed["next_cursor"] === undefined) ||
      (typeof rawPaginationInfo === "string" && rawPaginationInfo.trim() !== "" && scrubbed["pagination_info"] === undefined)
    if (cursorDropped) {
      throw failure("UNAVAILABLE", `Slack's ${method} returned an unusable pagination cursor`, "Try again; if it keeps failing, read the plugin's status.")
    }
    const scopes = grantedScopes(scopesHeader)
    return {
      body: scrubbed,
      ...(scopes === undefined ? {} : { scopes }),
    }
  }

  if (AUTH_ERRORS.has(error)) throw needsSignIn(alias, server, method)
  if (error === "missing_scope") {
    const needed = typeof body["needed"] === "string" && NEEDED.test(body["needed"]) ? body["needed"] : "the required scope"
    throw scopeMissing(alias, needed, missingScope(needed, policy))
  }
  if (error === "ratelimited") throw rateLimited(method, waitSec)
  if (DENIED_ERRORS.has(error)) throw failure("PERMISSION_DENIED", `Slack refused ${method} for this user (${error})`, "Do it in Slack itself, or ask a workspace admin.", { providerCode: error })
  if (INPUT_ERRORS.has(error)) throw failure("INPUT_INVALID", `Slack's ${method} refused the input (${error})`, inputNext(method, error))
  throw failure("UNAVAILABLE", `Slack's ${method} failed (${error})`, "Try again; if it keeps failing, read the plugin's status.")
}

/** Recheck a scheduled message's deadline at the wire, after credentials resolve and before each attempt. */
function checkScheduleDeadline(method: SlackApiMethod, params: Readonly<Record<string, string>>, nowMs: number = Date.now()): void {
  if (method !== "chat.scheduleMessage") return
  const raw = params["post_at"]
  const postAt = typeof raw === "string" && /^\d{1,12}$/.test(raw) ? Number(raw) : NaN
  if (!Number.isInteger(postAt) || postAt < 1) {
    throw failure("INPUT_INVALID", "post_at is not a Unix time in seconds", "Pass a whole number of seconds since the epoch, in the future.")
  }
  const now = Math.floor(nowMs / 1000)
  if (postAt <= now) {
    throw failure("INPUT_INVALID", "the planned post_at is no longer in the future", "Plan the message again with a time after now.")
  }
  const days = SCHEDULE_AHEAD_SECONDS / (24 * 60 * 60)
  if (postAt - now > SCHEDULE_AHEAD_SECONDS) {
    throw failure("INPUT_INVALID", `the planned post_at is more than ${days} days ahead`, `Plan the message again with a time within the next ${days} days.`)
  }
}

/** One Web API request with a credential already resolved: used for an account that is not the active one. */
export async function webCallWithToken(alias: string, method: SlackApiMethod, params: Readonly<Record<string, string>>, token: string, signal?: AbortSignal, options: WebCallOptions = {}, policy: ScopePolicy = DEFAULT_POLICY): Promise<WebAnswer> {
  const sleep = options.sleep ?? defaultRetrySleep
  const retryable = READ_METHODS.has(method)
  for (let attempt = 0; ; attempt++) {
    checkScheduleDeadline(method, params)
    const timeout = AbortSignal.timeout(TIMEOUT_MS)
    const stop = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
    let status: number
    let body: unknown
    let retryAfter: string | null = null
    let scopesHeader: string | null = null
    let responseBody: ReadableStream<Uint8Array> | null = null
    try {
      const headers = Object.fromEntries(
        stripTraceHeaders({
          authorization: `Bearer ${token}`,
          "content-type": "application/x-www-form-urlencoded",
        }).entries(),
      )
      const response = await fetch(`${SLACK_API_URL}${method}`, {
        method: "POST",
        headers,
        body: new URLSearchParams(params).toString(),
        redirect: "error",
        signal: stop,
      })
      status = response.status
      retryAfter = response.headers.get("retry-after")
      scopesHeader = response.headers.get(OAUTH_SCOPES)
      responseBody = status === 429 ? response.body : null
      body = status === 429 ? undefined : await response.json().catch(() => undefined)
    } catch {
      throw failure("UNAVAILABLE", `Slack's ${method} could not be reached`, "Check the network, then try again.")
    }
    const trimmedRetryAfter = retryAfter === null ? null : retryAfter.trim()
    const invalidRetryAfter = trimmedRetryAfter !== null && !RETRY_AFTER.test(trimmedRetryAfter)
    const waitSec = trimmedRetryAfter !== null && !invalidRetryAfter ? Number(trimmedRetryAfter) : undefined
    if (status === 429) {
      responseBody?.cancel().catch(() => {})
      const waitMs = (waitSec ?? attempt + 1) * 1000
      if (!invalidRetryAfter && retryable && attempt < MAX_READ_RATE_LIMIT_RETRIES && waitMs <= MAX_RETRY_WAIT_MS) {
        try {
          await sleep(waitMs, signal)
        } catch {
          throw failure("UNAVAILABLE", `Slack's ${method} could not be reached`, "Check the network, then try again.")
        }
        continue
      }
      throw rateLimited(method, waitSec)
    }
    if (isRecord(body) && body["ok"] === false && body["error"] === "ratelimited" && !invalidRetryAfter && retryable && attempt < MAX_READ_RATE_LIMIT_RETRIES) {
      const waitMs = (waitSec ?? attempt + 1) * 1000
      if (waitMs <= MAX_RETRY_WAIT_MS) {
        try {
          await sleep(waitMs, signal)
        } catch {
          throw failure("UNAVAILABLE", `Slack's ${method} could not be reached`, "Check the network, then try again.")
        }
        continue
      }
    }
    return parseSlackWebAnswer(alias, method, body, scopesHeader, options, policy, waitSec)
  }
}
