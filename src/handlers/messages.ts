/**
 * Slack's answers, read into the contract's events (contract §7).
 *
 * Slack's MCP tools answer in two shapes: structured JSON (`messages: [{ ts, user, text, … }]`, a channel list under
 * `channels`) and Markdown. The parser reads the JSON first and the labelled Markdown lines second. It reads only the
 * fields an event needs; a message's own formatting is never interpreted.
 */
import { EVENT_LIMITS, makeEvent, secretKinds, type SourceEvent } from "@we-the-rebel-alliance/plugin-contract/events"
import { failure } from "../errors.ts"
import type { ChannelOption, ChannelPage, SlackMessage } from "../provider/types.ts"

/** At most `max` characters, ending in `…` when cut, never splitting a surrogate pair. */
export function cut(value: string, max: number): string {
  if (value.length <= max) return value
  let end = max - 1
  const code = value.charCodeAt(end - 1)
  if (end > 0 && code >= 0xd800 && code <= 0xdbff) end--
  return `${value.slice(0, end)}…`
}

/** Slack's ts: whole seconds, a dot and microseconds. */
const TS = /^(\d{9,11})\.(\d{1,6})$/
const USER_ID = /\b([UWB][A-Z0-9]{6,})\b/
const EXACT_USER_ID = /^[UWB][A-Z0-9]{6,20}$/

/** Drop a non-body metadata string if it triggers the contract's secret detector (raw or with NUL bytes stripped). */
const cleanMeta = (value: string | undefined): string | undefined =>
  value !== undefined && secretKinds(value).length === 0 && secretKinds(value.replaceAll("\0", "")).length === 0 ? value : undefined

type Data = Readonly<Record<string, unknown>>

/** A Slack ts as microseconds since the epoch. */
export function micros(ts: string): bigint {
  const match = TS.exec(ts)
  const seconds = match?.[1]
  const fraction = match?.[2]
  if (seconds === undefined || fraction === undefined) throw new Error(`not a Slack ts: ${JSON.stringify(ts.slice(0, 20))}`)
  return BigInt(seconds) * 1_000_000n + BigInt(fraction.padEnd(6, "0"))
}

/** Microseconds as a Slack ts. */
export function tsOf(value: bigint): string {
  return `${value / 1_000_000n}.${String(value % 1_000_000n).padStart(6, "0")}`
}

/** Whether a value is a Slack timestamp. */
export const isTs = (value: unknown): value is string => typeof value === "string" && TS.test(value)

const isRecord = (value: unknown): value is Data => typeof value === "object" && value !== null && !Array.isArray(value)
const record = (value: unknown): Data => (isRecord(value) ? value : {})
const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value.trim() : undefined)
const plain = (value: string) => value.replace(/\*\*/g, "").replace(/^`|`$/g, "").trim()

/** The conversation kind a channel id names, for an event's labels. */
export const kindOfChannel = (channel: string): "channel" | "group" | "dm" => (/^C/.test(channel) ? "channel" : /^G/.test(channel) ? "group" : "dm")

/** A labelled line: `From: …`, `- **Message TS:** …`. */
const FIELD = /^\s*(?:[-*]\s+)?(?:\*\*)?([A-Za-z][A-Za-z _]{0,30}?)(?:\*\*)?\s*:(?:\*\*)?\s?(.*)$/
/** A line that only separates messages: `=== THREAD PARENT MESSAGE ===`, `--- Reply 2 of 5 ---`, a heading, a rule. */
const SEPARATOR = /^\s*(?:={3,}.*|-{3,}.*|#{1,6}\s.*|\*{3,}|_{3,})$/
/** A pagination line, which belongs to no message. */
const PAGINATION = /^\s*(?:[-*]\s+)?(?:(\*{1,2})(?:next[ _]?cursor|cursor|pagination(?:[ _]info)?|has[ _]more)(?:[:=]\1|\1[ \t]*[:=])|(?:next[ _]?cursor|cursor|pagination(?:[ _]info)?|has[ _]more)[ \t]*[:=])/i
const MARKDOWN_HAS_MORE = /has[ _]?more[^:=\n]*[:=]\s*(?:\*\*)?\s*["']?([^\s"'*]+)/i
const SINGLE_CURSOR_LINE = /^\*{0,2}["'`]?[^\s]+["'`]?\*{0,2}\.?$/

type Key = "author" | "ts" | "thread" | "replies" | "permalink" | "text" | "ignored" | "after"
const KEYS: Readonly<Record<string, Key>> = {
  from: "author",
  user: "author",
  author: "author",
  sender: "author",
  postedby: "author",
  messagets: "ts",
  ts: "ts",
  timestamp: "ts",
  threadts: "thread",
  parentts: "thread",
  threadparentts: "thread",
  replycount: "replies",
  replies: "replies",
  permalink: "permalink",
  link: "permalink",
  text: "text",
  message: "text",
  time: "ignored",
  date: "ignored",
  channel: "ignored",
  postedat: "ignored",
  type: "ignored",
  reactions: "after",
  files: "after",
  attachments: "after",
  contextbefore: "after",
  contextafter: "after",
}

/** What a labelled line holds, or undefined for any other line. */
function keyOf(line: string): Key | undefined {
  const field = FIELD.exec(line)
  return field === null ? undefined : KEYS[field[1]!.toLowerCase().replace(/[\s_]+/g, "")]
}

/** `[label](url)`, `<url>` or a bare URL, as the URL. */
const linkOf = (value: string) => /https:\/\/[^\s)>\]|]+/.exec(value)?.[0]

/** The author of `From: Ama Mensah (ID: U0123)`, `From: <@U0123>` or `From: U0123`. */
function authorOf(value: string): { user?: string; name?: string } {
  const user = USER_ID.exec(value)?.[1]
  const name = plain(value.replace(/<@[^>]*>/g, "").replace(/\s*\([^()]*\)\s*$/, "")).replace(/\s+/g, " ")
  return { ...(user === undefined ? {} : { user }), ...(name === "" || name === user ? {} : { name }) }
}

/** One message from a block of labelled lines, or undefined when the block has no ts (a heading, an empty block). */
function blockMessage(lines: readonly string[]): SlackMessage | undefined {
  let ts: string | undefined
  let who: { user?: string; name?: string } = {}
  let threadTs: string | undefined
  let replies: number | undefined
  let permalink: string | undefined
  let after = false
  const body: string[] = []
  for (const line of lines) {
    const field = FIELD.exec(line)
    const key = keyOf(line)
    if (field === null || key === undefined) {
      if (!after) body.push(line)
      continue
    }
    const value = plain(field[2] ?? "")
    if (key === "author" && who.user === undefined && who.name === undefined) who = authorOf(value)
    else if (key === "ts" && ts === undefined && isTs(value)) ts = value
    else if (key === "thread") {
      if (!isTs(value)) {
        throw failure("UNAVAILABLE", "Slack's message page included an entry with a malformed Thread TS", "Try again; if it keeps failing, read the plugin's status.")
      }
      threadTs = value
    } else if (key === "replies" && /^\d+$/.test(value)) replies = Number(value)
    else if (key === "permalink") permalink = linkOf(field[2] ?? "") ?? permalink
    else if (key === "text" && value !== "") body.push(field[2]!.trim())
    else if (key === "after") after = true
  }
  if (ts === undefined) return undefined
  // A Markdown permalink is not a workspace-verified identity until a handler has both the channel and the verified
  // workspace host; blockMessage keeps only an explicit Thread TS field.
  const thread = threadTs
  const safeName = cleanMeta(who.name)
  const safeUser = who.user !== undefined && EXACT_USER_ID.test(who.user) ? who.user : undefined
  const safePermalink = cleanMeta(permalink)
  return {
    ts,
    ...(safeUser === undefined ? {} : { user: safeUser }),
    ...(safeName === undefined ? {} : { name: safeName }),
    text: body.join("\n").trim(),
    ...(thread === undefined ? {} : { threadTs: thread }),
    ...(replies === undefined ? {} : { replies }),
    ...(safePermalink === undefined ? {} : { permalink: safePermalink }),
  }
}

/** The messages in Slack's Markdown text: blocks split at separator lines, and at a second author line. */
function textMessages(content: string): SlackMessage[] {
  const blocks: string[][] = [[]]
  const lines = content.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    if (PAGINATION.test(line)) {
      if (TRAILING_CURSOR_KEY.test(line) && isCursorContinuationLine(lines[i + 1])) i++
      continue
    }
    if (SEPARATOR.test(line)) {
      blocks.push([])
      continue
    }
    const current = blocks.at(-1)!
    // A second author, or an author after a ts, starts the next message.
    if (keyOf(line) === "author" && current.some((seen) => keyOf(seen) === "author" || keyOf(seen) === "ts")) blocks.push([line])
    else current.push(line)
  }
  return blocks.flatMap((block) => blockMessage(block) ?? [])
}

/** A message from Slack's Web API shape, `{ ts, user, text, thread_ts, reply_count, permalink }`. */
function objectMessage(item: unknown): SlackMessage | undefined {
  const data = record(item)
  const ts = text(data["ts"]) ?? text(data["message_ts"])
  if (ts === undefined || !isTs(ts)) return undefined
  const user = text(data["user"]) ?? text(data["user_id"]) ?? text(data["bot_id"])
  const profile = record(data["user_profile"])
  const name = cleanMeta(text(data["user_name"]) ?? text(data["username"]) ?? text(profile["real_name"]) ?? text(profile["display_name"]))
  const rawThreadTs = data["thread_ts"]
  let threadTs: string | undefined
  if (rawThreadTs !== undefined && rawThreadTs !== null) {
    const value = text(rawThreadTs)
    if (value === undefined || !isTs(value)) {
      throw failure("UNAVAILABLE", "Slack's message page included an entry with a malformed thread_ts", "Try again; if it keeps failing, read the plugin's status.")
    }
    threadTs = value
  }
  const replies = data["reply_count"]
  const permalink = cleanMeta(text(data["permalink"]))
  return {
    ts,
    ...(user !== undefined && EXACT_USER_ID.test(user) ? { user } : {}),
    ...(name === undefined ? {} : { name }),
    text: text(data["text"]) ?? "",
    ...(threadTs === undefined ? {} : { threadTs }),
    ...(typeof replies === "number" && Number.isInteger(replies) ? { replies } : {}),
    ...(permalink?.startsWith("https://") ? { permalink } : {}),
  }
}

const parsed = (value: unknown): unknown => {
  if (typeof value !== "string") return value
  try {
    return JSON.parse(value) as unknown
  } catch {
    return undefined
  }
}

/** Validate one pagination cursor: string, <= 4,096 chars, and free of secret patterns. */
export function validateCursor(value: unknown, where: string): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== "string") {
    throw failure("UNAVAILABLE", `Slack returned a non-string pagination cursor in its ${where}`, "Try again; if it keeps failing, read the plugin's status.")
  }
  const trimmed = value.trim()
  if (trimmed === "") return undefined
  if (trimmed.length > 4096 || trimmed.includes("\0") || secretKinds(trimmed).length > 0) {
    throw failure("UNAVAILABLE", `Slack returned an unusable pagination cursor in its ${where}`, "Try again; if it keeps failing, read the plugin's status.")
  }
  return trimmed
}

const CURSOR_SENTINEL = /^(?:null|none|false|true|empty|page)$/i
const CURSOR_KEY_SRC = String.raw`(?<![A-Za-z0-9_*-])(?:(\*{1,2})(?:next[ _]?cursor|cursor)(?:[:=]\1|\1[ \t]*[:=])|(?:next[ _]?cursor|cursor)[ \t]*[:=])`
const CURSOR_KEY = new RegExp(CURSOR_KEY_SRC + String.raw`[ \t]*(?:\r?\n[ \t]*)?`, "gi")
const CURSOR_KEY_TEST = new RegExp(CURSOR_KEY_SRC, "i")
const TRAILING_CURSOR_KEY = new RegExp(CURSOR_KEY_SRC + String.raw`[ \t]*$`, "i")
const UNQUOTED_CURSOR = /^[A-Za-z0-9+/_-]+={0,2}$/

function isCursorContinuationLine(raw: string | undefined): raw is string {
  const trimmed = raw?.trim() ?? ""
  return (
    trimmed !== "" &&
    !PAGINATION.test(trimmed) &&
    !SEPARATOR.test(trimmed) &&
    !FIELD.test(trimmed) &&
    SINGLE_CURSOR_LINE.test(trimmed)
  )
}

/** Screen a full pagination text line/field for secrets/length before extracting and validating every cursor token. */
export function extractCursorFromText(raw: string, where: string): string | undefined {
  validateCursor(raw, where)
  const found: string[] = []
  const bad = () => failure("UNAVAILABLE", `Slack returned an unusable pagination cursor in its ${where}`, "Try again; if it keeps failing, read the plugin's status.")
  for (const match of raw.matchAll(CURSOR_KEY)) {
    const start = (match.index ?? 0) + match[0].length
    const first = raw[start]
    if (first === undefined || /[\s,;)\]]/.test(first)) continue
    const leadStars = /^(\*{1,2})(?=["'`])/.exec(raw.slice(start))?.[1] ?? ""
    const qStart = start + leadStars.length
    const qFirst = raw[qStart]
    if (qFirst === `"` || qFirst === `'` || qFirst === "`") {
      const close = raw.indexOf(qFirst, qStart + 1)
      if (close < 0) throw bad()
      const inner = raw.slice(qStart + 1, close)
      const periodInsideStars = leadStars !== "" && raw[close + 1] === "." && raw.slice(close + 2, close + 2 + leadStars.length) === leadStars
      const starsAt = periodInsideStars ? close + 2 : close + 1
      if (leadStars !== "" && raw.slice(starsAt, starsAt + leadStars.length) !== leadStars) throw bad()
      const afterIdx = starsAt + leadStars.length
      const afterClose = raw[afterIdx]
      const afterPeriod = raw[afterIdx + 1]
      const validAfterClose =
        afterClose === undefined ||
        /[\s,;)\]]/.test(afterClose) ||
        (!periodInsideStars && afterClose === "." && (afterPeriod === undefined || /[\s,;)\]]/.test(afterPeriod)))
      if (/["'`\r\n]/.test(inner) || !validAfterClose) throw bad()
      const validated = validateCursor(inner, where)
      if (validated !== undefined && !CURSOR_SENTINEL.test(validated)) found.push(validated)
      continue
    }
    const token = /^[^\s,;)\]]+/.exec(raw.slice(start))?.[0] ?? ""
    const strippedPeriod = token.endsWith(".") ? token.slice(0, -1) : token
    const leadingStars = /^\*+/.exec(strippedPeriod)?.[0].length ?? 0
    const trailingStars = /\*+$/.exec(strippedPeriod)?.[0].length ?? 0
    if (leadingStars !== trailingStars) throw bad()
    const clean = leadingStars > 0 ? strippedPeriod.slice(leadingStars, strippedPeriod.length - trailingStars) : strippedPeriod
    if (clean === "" || !UNQUOTED_CURSOR.test(clean)) throw bad()
    const validated = validateCursor(clean, where)
    if (validated !== undefined && !CURSOR_SENTINEL.test(validated)) found.push(validated)
  }
  if (found.some((value) => value !== found[0])) {
    throw failure("UNAVAILABLE", `Slack returned contradictory pagination cursors in its ${where}`, "Try again; if it keeps failing, read the plugin's status.")
  }
  return found[0]
}

/** Validate `response_metadata` on a structured Slack payload: absent/null -> `{}`, non-record -> `UNAVAILABLE`. */
function metadataOf(data: Data, where: string): Data {
  const rawMeta = data["response_metadata"]
  if (rawMeta === undefined || rawMeta === null) return {}
  if (!isRecord(rawMeta)) {
    throw failure("UNAVAILABLE", `Slack returned an unusable response_metadata field in its ${where}`, "Try again; if it keeps failing, read the plugin's status.")
  }
  return rawMeta
}

/** Parse structured JSON from `answer.output` when it is an object (or JSON string object), falling back to JSON in `answer.text` only when `answer.output` is absent/non-JSON. */
function jsonRecordOf(answer: { readonly output?: unknown; readonly text: string }): unknown {
  const fromOutput = typeof answer.output === "string" ? parsed(answer.output) : answer.output
  if (fromOutput !== undefined && !isRecord(fromOutput)) {
    throw failure("UNAVAILABLE", "Slack returned a non-object structured answer", "Try again; if it keeps failing, read the plugin's status.")
  }
  if (isRecord(fromOutput)) return fromOutput
  const fromText = parsed(answer.text)
  if (fromText !== undefined && !isRecord(fromText)) {
    throw failure("UNAVAILABLE", "Slack returned a non-object structured answer", "Try again; if it keeps failing, read the plugin's status.")
  }
  return fromText
}

/** The `has_more` flag and next cursor Slack's Markdown pagination lines carry, with consistency checks. */
function markdownPagination(content: string): { readonly hasMore?: boolean; readonly cursor?: string } {
  let hasMore: boolean | undefined
  let cursor: string | undefined
  const lines = content.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    if (!PAGINATION.test(line)) continue
    if (/has[ _]?more/i.test(line)) {
      const value = MARKDOWN_HAS_MORE.exec(line)?.[1]?.toLowerCase()
      if (value !== "true" && value !== "false") {
        throw failure("UNAVAILABLE", "Slack's message page has a non-boolean has_more flag", "Try again; if it keeps failing, read the plugin's status.")
      }
      const parsed = value === "true"
      if (hasMore !== undefined && hasMore !== parsed) {
        throw failure("UNAVAILABLE", "Slack's message page has contradictory has_more flags", "Try again; if it keeps failing, read the plugin's status.")
      }
      hasMore = parsed
    }
    let cursorLine = line
    if (TRAILING_CURSOR_KEY.test(line) && isCursorContinuationLine(lines[i + 1])) {
      cursorLine = `${line}\n${lines[i + 1]!.trim()}`
      i++
    }
    const found = extractCursorFromText(cursorLine, "message page")
    if (found !== undefined) {
      if (cursor !== undefined && cursor !== found) {
        throw failure("UNAVAILABLE", "Slack's message page gave contradictory next cursors", "Try again; if it keeps failing, read the plugin's status.")
      }
      cursor = found
    }
  }
  return {
    ...(hasMore === undefined ? {} : { hasMore }),
    ...(cursor === undefined ? {} : { cursor }),
  }
}

/** One page of `slack_read_channel` or `slack_read_thread`: its messages, and the cursor of the next page, if any. */
export function channelPage(answer: { readonly output?: unknown; readonly text: string }): ChannelPage {
  const output = jsonRecordOf(answer)
  const data = record(output)
  const meta = metadataOf(data, "message page")
  const metaCursor = validateCursor(meta["next_cursor"], "message page")
  const dataCursor = validateCursor(data["next_cursor"], "message page")
  const paginationInfo = data["pagination_info"]
  const infoCursor =
    typeof paginationInfo === "string"
      ? extractCursorFromText(paginationInfo, "message page")
      : paginationInfo !== undefined && paginationInfo !== null
        ? validateCursor(paginationInfo, "message page")
        : undefined
  const cursors = [metaCursor, dataCursor, infoCursor].filter((value): value is string => value !== undefined)
  if (cursors.some((value) => value !== cursors[0])) {
    throw failure("UNAVAILABLE", "Slack's message page gave contradictory next cursors", "Try again; if it keeps failing, read the plugin's status.")
  }
  const structuredNext = cursors[0]
  const rawMessages = data["messages"]
  if (Array.isArray(rawMessages)) {
    const messages: SlackMessage[] = []
    for (const item of rawMessages) {
      const message = objectMessage(item)
      if (message === undefined) {
        throw failure(
          "UNAVAILABLE",
          "Slack's message page included an entry without a usable timestamp",
          "Try again; if it keeps failing, read the plugin's status.",
        )
      }
      messages.push(message)
    }
    return pageWithHasMore(data["has_more"], messages, structuredNext)
  }
  if (rawMessages !== undefined && typeof rawMessages !== "string") {
    throw failure("UNAVAILABLE", "Slack's message page has a malformed messages field", "Try again; if it keeps failing, read the plugin's status.")
  }
  const content = typeof rawMessages === "string" ? rawMessages : answer.text
  const markdown = markdownPagination(content)
  if (structuredNext !== undefined && markdown.cursor !== undefined && structuredNext !== markdown.cursor) {
    throw failure("UNAVAILABLE", "Slack's message page gave contradictory next cursors", "Try again; if it keeps failing, read the plugin's status.")
  }
  const structuredHasMore = data["has_more"]
  if (structuredHasMore !== undefined && typeof structuredHasMore !== "boolean") {
    throw failure("UNAVAILABLE", "Slack's message page has a non-boolean has_more flag", "Try again; if it keeps failing, read the plugin's status.")
  }
  if (typeof structuredHasMore === "boolean" && markdown.hasMore !== undefined && markdown.hasMore !== structuredHasMore) {
    throw failure("UNAVAILABLE", "Slack's message page has contradictory has_more flags", "Try again; if it keeps failing, read the plugin's status.")
  }
  const hasMore = typeof structuredHasMore === "boolean" ? structuredHasMore : markdown.hasMore
  const messages = textMessages(content)
  return pageWithHasMore(hasMore, messages, structuredNext ?? markdown.cursor)
}

/** Validate Slack's `has_more` flag against the usable cursor it came with; refuse incomplete or contradictory pages. */
function pageWithHasMore(raw: unknown, messages: SlackMessage[], next: string | undefined): ChannelPage {
  if (raw !== undefined && typeof raw !== "boolean") {
    throw failure("UNAVAILABLE", "Slack's message page has a non-boolean has_more flag", "Try again; if it keeps failing, read the plugin's status.")
  }
  if (raw === true && next === undefined) {
    throw failure("UNAVAILABLE", "Slack's message page says has_more but gave no usable next cursor", "Try again; if it keeps failing, read the plugin's status.")
  }
  if (raw === false && next !== undefined) {
    throw failure("UNAVAILABLE", "Slack's message page says has_more is false but also gave a next cursor", "Try again; if it keeps failing, read the plugin's status.")
  }
  if (raw === false) return { messages }
  return next === undefined ? { messages } : { messages, next }
}

/** A Slack workspace address: one workspace label, optional `enterprise`, ending in `.slack.com`. */
const WORKSPACE_HOST = /^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)\.(?:enterprise\.)?slack\.com$/i

/** The canonical workspace label of a Slack host, or undefined for a missing, malformed or arbitrary-suffix host. */
function workspaceHostOf(host: string): string | undefined {
  return WORKSPACE_HOST.exec(host)?.[1]?.toLowerCase()
}

/** True when a value is a Slack workspace host with a valid suffix, not an arbitrary subdomain. */
export function isWorkspaceHost(host: string): boolean {
  return workspaceHostOf(host) !== undefined
}

/**
 * True only when both values are valid Slack workspace hosts for the same workspace. A missing host never matches, and
 * an arbitrary suffix such as `acme.other.slack.com` is never treated as `acme.slack.com`.
 */
export function sameWorkspaceHost(left: string | undefined, right: string | undefined): boolean {
  if (left === undefined || right === undefined) return false
  const leftWorkspace = workspaceHostOf(left)
  const rightWorkspace = workspaceHostOf(right)
  return leftWorkspace !== undefined && rightWorkspace !== undefined && leftWorkspace === rightWorkspace
}

/** A Slack message permalink's path, as the channel and exact 16-digit message ts. */
function suppliedMessageLink(value: string, channel: string, ts: string, host: string | undefined): URL | undefined {
  if (host === undefined) return undefined
  const workspace = workspaceHostOf(host)
  if (workspace === undefined) return undefined
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return undefined
  }
  if (url.protocol !== "https:" || workspaceHostOf(url.hostname) !== workspace) return undefined
  const path = /^\/archives\/([CDG][A-Z0-9]{8,12})\/p(\d{10,17})$/.exec(url.pathname)
  if (path === null || path[1] !== channel) return undefined
  const want = tsOf(micros(ts)).replace(".", "")
  if (path[2] !== want) return undefined
  const cid = url.searchParams.get("cid")
  if (cid !== null && cid !== channel) return undefined
  const thread = url.searchParams.get("thread_ts")
  return thread === null || isTs(thread) ? url : undefined
}

/** The verified original link's thread identity, or undefined when the link itself fails workspace/channel/ts/query checks. */
export function verifiedLinkThread(permalink: string, channel: string, ts: string, host: string | undefined): { readonly threadTs?: string } | undefined {
  const url = suppliedMessageLink(permalink, channel, ts, host)
  if (url === undefined) return undefined
  const thread = url.searchParams.get("thread_ts")
  return thread === null ? {} : { threadTs: thread }
}

/**
 * The thread a Slack message permalink names in its `thread_ts` query, when the link itself names the same workspace,
 * conversation, message and conversation query. A link that names another workspace, message or conversation contributes
 * no thread identity.
 */
export function threadOfMessageLink(permalink: string, channel: string, ts: string, host: string | undefined): string | undefined {
  return verifiedLinkThread(permalink, channel, ts, host)?.threadTs
}

/**
 * A message's canonical Slack permalink: Slack's own when it names the same workspace, conversation and message (and
 * the same parent or reply identity), otherwise one built from the verified workspace address and ids. A link from
 * another workspace or one that points elsewhere is never returned to a viewer or used as a reply target.
 */
export function canonicalPermalink(channel: string, ts: string, threadTs: string | undefined, supplied: string | undefined, host: string | undefined): string | null {
  const url = supplied === undefined || !isTs(ts) ? undefined : suppliedMessageLink(supplied, channel, ts, host)
  if (url !== undefined && supplied !== undefined) {
    const reply = threadTs !== undefined && threadTs !== ts
    const thread = url.searchParams.get("thread_ts")
    const threadMatches = reply ? thread === threadTs : thread === null || thread === ts
    if (threadMatches) return supplied
  }
  if (host === undefined || !isWorkspaceHost(host) || !/^[CDG][A-Z0-9]{8,12}$/.test(channel) || !isTs(ts)) return null
  const reply = threadTs !== undefined && threadTs !== ts
  return `https://${host.toLowerCase()}/archives/${channel}/p${tsOf(micros(ts)).replace(".", "")}${reply ? `?thread_ts=${threadTs}&cid=${channel}` : ""}`
}

/** The message's permalink: Slack's own when it names this message, or one built from the verified workspace address. */
function permalinkOf(channel: string, message: SlackMessage, threadTs: string | undefined, host: string | undefined): string | null {
  return canonicalPermalink(channel, message.ts, threadTs, message.permalink, host)
}

/**
 * One event for one message of `channel`: `external_id` is the channel and the message ts, the thread is a stable
 * `slack-thread:<channel>:<ts>` key, and the labels name the conversation kind and the thread position. When `self` is
 * given, a message authored by that user carries `actors[0].self: true`.
 */
export function messageEvent(source: string, account: string, channel: string, message: SlackMessage, host?: string, self?: string): SourceEvent {
  // A Markdown reply may name its parent only through its permalink query. Derive that thread only from a link the
  // verified workspace, channel and message identity accepts; a foreign link never supplies a parent thread.
  const threadTs =
    message.threadTs ?? (message.permalink === undefined ? undefined : threadOfMessageLink(message.permalink, channel, message.ts, host))
  const parent = (message.replies ?? 0) > 0 ? message.ts : undefined
  const thread = threadTs ?? parent
  const reply = threadTs !== undefined && threadTs !== message.ts
  const first = message.text.split("\n").find((line) => line.trim() !== "")?.trim() ?? ""
  const isSelf = self !== undefined && message.user === self
  return makeEvent({
    source,
    account,
    external_id: `${channel}:${message.ts}`,
    kind: "message",
    occurred_at: Number(micros(message.ts) / 1000n),
    thread: thread === undefined ? null : `slack-thread:${channel}:${thread}`,
    actors:
      message.user === undefined
        ? []
        : [
            {
              role: "from",
              id: `slack:${message.user}`,
              ...(message.name === undefined ? {} : { name: cut(message.name, EVENT_LIMITS.actorName) }),
              ...(isSelf ? { self: true } : {}),
            },
          ],
    title: first === "" ? `Message in ${channel}` : cut(first, 120),
    text: message.text,
    url: permalinkOf(channel, message, threadTs, host),
    labels: [kindOfChannel(channel), `channel:${channel}`, ...(reply ? ["thread-reply"] : []), ...(parent !== undefined && !reply ? ["thread-parent"] : [])],
    ids: { channel_id: channel, ts: message.ts },
  })
}

/** A thread key as the sources write it: `slack-thread:<channel>:<ts>`. Direct page proof stays server-side. */
const THREAD_KEY = /^slack-thread:([CDG][A-Z0-9]{8,12}):(\d{9,11}\.\d{1,6})$/

/** The channel and ts a thread key names, or undefined for a key this source did not write. */
export function threadOf(key: unknown): { channel: string; ts: string } | undefined {
  const match = typeof key === "string" ? THREAD_KEY.exec(key) : null
  if (match === null) return undefined
  return { channel: match[1]!, ts: match[2]! }
}

/** A conversation id Slack's answers and the manifest's scope accept. */
export const CONVERSATION_ID = /^[CDG][A-Z0-9]{8,12}$/

/** Slack's Markdown channel list: a `### <name>` heading, then its own `- **ID:**` line. */
function channelLayout(content: string): { options: ChannelOption[]; next?: string } {
  const lines = content.split(/\r?\n/)
  const options: ChannelOption[] = []
  lines.forEach((line, index) => {
    const heading = /^###[ \t]+(.+?)\s*$/.exec(line)
    if (heading === null || (index > 0 && lines[index - 1]!.trim() !== "")) return
    const id = /^- \*\*ID:\*\*[ \t]*`?([CDG][A-Z0-9]{8,12})`?\s*$/.exec(lines[index + 1] ?? "")?.[1]
    const cleanedHeading = cleanMeta(heading[1]!)
    const name = cleanedHeading === undefined ? undefined : cleanedHeading.replace(/^#+/, "").trim().replace(/\s+/g, " ").slice(0, 120)
    if (id !== undefined) options.push({ id, ...(name === undefined || name === "" ? {} : { label: name }) })
  })
  let end = lines.length - 1
  while (end >= 0 && lines[end]!.trim() === "") end--
  let paginationLine: string | undefined
  if (end >= 0 && /^Pagination:/.test(lines[end]!) && lines[end - 1]?.trim() === "---") {
    paginationLine = lines[end]!.trimEnd()
  } else if (
    end >= 1 &&
    /^Pagination:/.test(lines[end - 1]!) &&
    lines[end - 2]?.trim() === "---" &&
    TRAILING_CURSOR_KEY.test(lines[end - 1]!) &&
    isCursorContinuationLine(lines[end])
  ) {
    paginationLine = `${lines[end - 1]!.trimEnd()}\n${lines[end]!.trim()}`
  }
  const next =
    paginationLine !== undefined
      ? (extractCursorFromText(paginationLine, "channel list") ??
        (!CURSOR_KEY_TEST.test(paginationLine) && !/cursor/i.test(paginationLine)
          ? (() => {
              const labelled = /\bnext(?:[ _]+page)?\s*:\s*"([A-Za-z0-9+/_-]+={0,2})"\.?\s*$/i.exec(paginationLine)?.[1]
              return labelled !== undefined && labelled.length >= 4 && !CURSOR_SENTINEL.test(labelled) ? validateCursor(labelled, "channel list") : undefined
            })()
          : undefined))
      : undefined
  return next === undefined ? { options } : { options, next }
}

/**
 * The conversations in one `slack_list_user_channels` answer, and its next page's cursor: Slack's JSON when it gives
 * it (`channels: [{ id, name }]`), else each line of its Markdown that holds a conversation id, labelled with the
 * `#name` or `Name:` the same line gives.
 */
export function channelOptions(answer: { readonly output?: unknown; readonly text: string }): { options: ChannelOption[]; next?: string } {
  const output = jsonRecordOf(answer)
  const data = record(output)
  const meta = metadataOf(data, "channel list")
  const label = (value: unknown) => {
    if (typeof value !== "string") return undefined
    const cleaned = cleanMeta(value)
    if (cleaned === undefined) return undefined
    const normalized = cleaned.trim().replace(/\s+/g, " ")
    return normalized === "" ? undefined : normalized.slice(0, 120)
  }
  const cursorOf = (value: unknown): string | undefined => validateCursor(value, "channel list")
  const metaNext = cursorOf(meta["next_cursor"])
  const dataNext = cursorOf(data["next_cursor"])
  const paginationInfo = data["pagination_info"]
  const infoNext =
    typeof paginationInfo === "string"
      ? extractCursorFromText(paginationInfo, "channel list")
      : paginationInfo !== undefined && paginationInfo !== null
        ? cursorOf(paginationInfo)
        : undefined
  const cursors = [metaNext, dataNext, infoNext].filter((value): value is string => value !== undefined)
  if (cursors.some((value) => value !== cursors[0])) {
    throw failure("UNAVAILABLE", "Slack returned contradictory pagination cursors in its channel list", "Try again; if it keeps failing, read the plugin's status.")
  }
  if (data["channels"] !== undefined && !Array.isArray(data["channels"])) {
    throw failure("UNAVAILABLE", "Slack returned an unusable channels field in its channel list", "Try again; if it keeps failing, read the plugin's status.")
  }
  if (Array.isArray(data["channels"])) {
    const options = data["channels"].flatMap((item): ChannelOption[] => {
      const entry = record(item)
      const id = typeof entry["id"] === "string" && CONVERSATION_ID.test(entry["id"]) ? entry["id"] : undefined
      const name = label(entry["name"])
      return id === undefined ? [] : [{ id, ...(name === undefined ? {} : { label: name }) }]
    })
    const next = cursors[0]
    return next === undefined ? { options } : { options, next }
  }
  const markdown = channelLayout(answer.text)
  const structuredNext = cursors[0]
  if (structuredNext !== undefined && markdown.next !== undefined && structuredNext !== markdown.next) {
    throw failure("UNAVAILABLE", "Slack returned contradictory pagination cursors in its channel list", "Try again; if it keeps failing, read the plugin's status.")
  }
  const next = structuredNext ?? markdown.next
  return next === undefined ? { options: markdown.options } : { options: markdown.options, next }
}
