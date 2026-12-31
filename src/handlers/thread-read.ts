/**
 * Thread detail reads: `thread_read` for `slack.workspace.thread`, and `direct_thread_read` for `slack.direct.thread`.
 *
 * Each takes the listed event's own `thread` field (contract §7: a detail takes only the fields it declares, never the
 * event's prose) and answers a page of that thread's messages, oldest first, marking the signed-in user's own messages
 * with `actors[].self: true`.
 */
import { encodeBoundCursor } from "@we-the-rebel-alliance/plugin-contract/cursor"
import { PAGE_SCHEMA, eventsListResult, screenEvents, secretKinds, type PageExtras } from "@we-the-rebel-alliance/plugin-contract/events"
import { findSource, maxBytesOf } from "@we-the-rebel-alliance/plugin-contract/manifest"
import type { MethodCall, MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import { failure } from "../errors.ts"
import type { SlackMessage, ToolCall } from "../provider/types.ts"
import { currentBinding, requireSameBinding } from "./binding.ts"
import { createConversationCache, requireChannel, type ConversationCache } from "./conversations.ts"
import { DIRECT_SOURCE, directThreadAuthorised } from "./direct-list.ts"
import type { DirectBinding, DirectPageSnapshot, DirectPageStore } from "./direct-pages.ts"
import type { HandlerContext } from "./index.ts"
import { bindingOf, canonicalScopeOf, channelsToRead, PLUGIN_PACKAGE, scopeChannels, WORKSPACE_SOURCE } from "./events-list.ts"
import { messageEvent, micros, threadOf, verifiedLinkThread } from "./messages.ts"

/** The most pages one thread read takes, and the messages per page. */
const THREAD_PAGES = 3
const THREAD_PAGE_SIZE = 100

const THREAD_FIELD = {
  type: "object",
  properties: { thread: { type: "string", description: "The listed event's own thread field" } },
  required: ["thread"],
  additionalProperties: false,
} as const

const WORKSPACE_INPUT = {
  type: "object",
  properties: {
    scope: {
      type: "object",
      properties: { channels: { type: "array", items: { type: "string" } } },
      additionalProperties: false,
    },
    fields: THREAD_FIELD,
  },
  required: ["fields"],
  additionalProperties: false,
} as const

const DIRECT_INPUT = {
  type: "object",
  properties: {
    scope: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    fields: THREAD_FIELD,
  },
  required: ["fields"],
  additionalProperties: false,
} as const

/**
 * Require the direct thread to match one live selected-page snapshot exactly in both directions. Every returned
 * message must be authorised, and every authorised message on that selected page must be present: a partial or
 * empty thread is refused rather than delivered.
 */
function requireExactDirectMembership(
  snapshots: readonly ReadonlySet<string>[],
  channel: string,
  found: ReadonlyMap<string, SlackMessage>,
): void {
  const foundIds = new Set<string>()
  for (const ts of found.keys()) foundIds.add(`${channel}:${ts}`)
  const exact = snapshots.find((snapshot) => snapshot.size === foundIds.size && [...foundIds].every((id) => snapshot.has(id)))
  if (exact !== undefined) return
  const union = new Set<string>()
  for (const snapshot of snapshots) for (const id of snapshot) union.add(id)
  const extra = [...foundIds].find((id) => !union.has(id))
  if (extra !== undefined) {
    throw failure(
      "PERMISSION_DENIED",
      `the direct thread contains ${extra}, which is not an authorised direct event on the exact selected direct_list page`,
      "Read direct_list again and pass a listed direct event's own thread field, or read the messages with direct_list.",
    )
  }
  const candidates = [...snapshots].sort((a, b) => b.size - a.size)
  const superset = candidates.find((snapshot) => [...foundIds].every((id) => snapshot.has(id)))
  const missing = superset === undefined ? undefined : [...superset].find((id) => !foundIds.has(id))
  if (missing !== undefined) {
    throw failure(
      "PERMISSION_DENIED",
      `the direct thread is missing ${missing}, which is an authorised direct event on the exact selected direct_list page, so no partial direct thread is returned`,
      "Read direct_list again and pass a listed direct event's own thread field, or read the messages with direct_list.",
    )
  }
  throw failure(
    "PERMISSION_DENIED",
    "the direct thread does not exactly match any live selected direct_list page snapshot for this thread",
    "Read direct_list again and pass a listed direct event's own thread field.",
  )
}

/** Shared detail reader for `thread_read` (`workspace`) and `direct_thread_read` (`direct`). */
async function readThreadDetail(
  context: HandlerContext,
  methodName: "thread_read" | "direct_thread_read",
  sourceName: typeof WORKSPACE_SOURCE | typeof DIRECT_SOURCE,
  input: Readonly<Record<string, unknown>>,
  call: MethodCall,
  pages?: DirectPageStore,
  conversations?: ConversationCache,
) {
  const fields = typeof input["fields"] === "object" && input["fields"] !== null ? (input["fields"] as Record<string, unknown>) : {}
  const thread = threadOf(fields["thread"])
  if (thread === undefined) {
    throw failure("INPUT_INVALID", `${methodName}'s fields.thread is not a thread key this source wrote`, "Pass the listed event's own thread field, such as slack-thread:C0123ABCD45:1700000000.000100.")
  }
  if (sourceName === WORKSPACE_SOURCE) {
    let scope: ReturnType<typeof canonicalScopeOf>
    if (input["scope"] !== undefined) {
      const rawScope = input["scope"]
      if (typeof rawScope !== "object" || rawScope === null || Array.isArray(rawScope)) {
        throw failure("INPUT_INVALID", "thread_read's scope is not an object", 'Pass a scope such as { "channels": ["C0123ABCD45"] }, or omit it.')
      }
      const record = rawScope as Record<string, unknown>
      const unknown = Object.keys(record).find((key) => key !== "channels")
      if (unknown !== undefined) {
        throw failure("INPUT_INVALID", `thread_read's scope names ${unknown}, which this source does not declare`, 'Pass only "channels" in the scope.')
      }
      const channels = record["channels"]
      if (channels !== undefined && (!Array.isArray(channels) || !channels.every((id) => typeof id === "string"))) {
        throw failure("INPUT_INVALID", "thread_read's scope.channels is not a list of channel ids", 'Pass a list such as { "channels": ["C0123ABCD45"] }.')
      }
      scope = canonicalScopeOf(record as Record<string, string | string[]>)
    }
    // Missing or empty scope inherits the configured events.channels, never every channel the account can read. A
    // non-empty scope is narrowed to that option when set; a missing or empty scope with no option cannot expand.
    if (thread.channel.startsWith("D")) {
      await requireChannel(context, conversations ?? createConversationCache(), call, thread.channel, "thread_read")
    }
    const allowed = channelsToRead(context.options.channels, scopeChannels(scope))
    if (!allowed.includes(thread.channel)) {
      throw failure("PERMISSION_DENIED", `the thread is in ${thread.channel}, which neither the configured events.channels nor the grant's scope confirms`, "Confirm that channel for this source, or read only threads of the confirmed channels.")
    }
    await requireChannel(context, conversations ?? createConversationCache(), call, thread.channel, "thread_read")
  } else if (input["scope"] !== undefined) {
    const rawScope = input["scope"]
    if (typeof rawScope !== "object" || rawScope === null || Array.isArray(rawScope) || Object.keys(rawScope).length > 0) {
      throw failure("INPUT_INVALID", "direct_thread_read takes no scope", "Omit scope or pass an empty object.")
    }
  }
  const directRefusal = () =>
    failure(
      "PERMISSION_DENIED",
      `the thread ${thread.channel}:${thread.ts} is not the thread of an authorised direct event on the exact direct_list page its key names`,
      "Read direct_list again and pass a listed direct event's own thread field.",
    )
  const threadKey = `slack-thread:${thread.channel}:${thread.ts}`
  const requireSnapshots = (binding: DirectBinding): readonly DirectPageSnapshot[] => {
    if (pages === undefined) {
      throw failure(
        "UNAVAILABLE",
        "the direct page proof store is unavailable for this read",
        "Read the plugin's status and try again; do not read a direct thread without a live stored page snapshot.",
      )
    }
    const snapshots = directThreadAuthorised(pages, binding, thread)
    if (snapshots === undefined || snapshots.length === 0) throw directRefusal()
    return snapshots
  }
  const liveSnapshots = (pins: readonly DirectPageSnapshot[], binding: DirectBinding): readonly ReadonlySet<string>[] => {
    if (pages === undefined) {
      throw failure(
        "UNAVAILABLE",
        "the direct page proof store is unavailable for this read",
        "Read the plugin's status and try again; do not read a direct thread without a live stored page snapshot.",
      )
    }
    const live = pins.filter((pin) => pages.stillLive(pin, threadKey, binding))
    if (live.length === 0) throw directRefusal()
    return live.map((pin) => pin.members)
  }

  const identity = await context.provider.identity(call.account, call.signal, call.sessionID)
  const initialBinding = sourceName === DIRECT_SOURCE ? await currentBinding(context, call, identity) : undefined
  // Pin the selected-page snapshot(s) that authorise this read at entry. New snapshots created while the async
  // thread read is outstanding can never authorise a different membership for this call.
  const directPins = initialBinding === undefined ? undefined : requireSnapshots(initialBinding)

  const found = new Map<string, SlackMessage>()
  let next: string | undefined
  let more = false
  for (let page = 0; page < THREAD_PAGES; page++) {
    const answer = await context.provider.readThread(call.account, { channel_id: thread.channel, message_ts: thread.ts, limit: THREAD_PAGE_SIZE, ...(next === undefined ? {} : { cursor: next }) }, call as ToolCall)
    for (const message of answer.messages) {
      // Select only exact members of the requested thread and bind reply channel, thread and time. Reconcile every
      // piece of original evidence before assignment: a message before the root; an explicit Thread TS that names
      // another thread; an unverified original permalink; a permalink that names another parent; or a non-root reply
      // without any verified parent linkage, including a top-level permalink with no thread identity, is not part of
      // this detail.
      if (micros(message.ts) < micros(thread.ts)) continue
      const root = message.ts === thread.ts
      if (message.threadTs !== undefined && message.threadTs !== thread.ts) continue
      let linkThread: string | undefined
      let hasVerifiedPermalink = false
      if (message.permalink !== undefined) {
        const original = verifiedLinkThread(message.permalink, thread.channel, message.ts, identity.host)
        if (original === undefined) continue
        hasVerifiedPermalink = true
        if (original.threadTs !== undefined && original.threadTs !== thread.ts) continue
        if (!root && original.threadTs !== thread.ts) continue
        linkThread = original.threadTs
      }
      const hasExplicitLinkage = message.threadTs === thread.ts
      const hasPermalinkLinkage = hasVerifiedPermalink && linkThread === thread.ts
      if (!root && !hasExplicitLinkage && !hasPermalinkLinkage) continue
      found.set(message.ts, { ...message, threadTs: message.threadTs ?? thread.ts })
    }
    next = answer.next
    more = next !== undefined
    if (!more) break
  }
  if (more) {
    // A detail page is whole or refused: never answer an incomplete final thread with a cursor that cannot resume it.
    const listMethod = sourceName === DIRECT_SOURCE ? "direct_list" : "events_list"
    throw failure(
      "TOO_LARGE",
      `the thread has more messages than one detail read takes (${THREAD_PAGES} pages), and a cursor remains`,
      `Read the messages with ${listMethod}, or read the thread in a client that takes a larger thread.`,
    )
  }

  // Re-read the verified identity and current credential generation after async provider work, immediately before
  // delivery. A same-user reauthorisation, session change, revocation, expired snapshot or evicted snapshot refuses.
  const afterIdentity = await context.provider.identity(call.account, call.signal, call.sessionID)
  let directBinding: DirectBinding | undefined
  if (sourceName === DIRECT_SOURCE) {
    directBinding = requireSameBinding(initialBinding!, await currentBinding(context, call, afterIdentity), "thread read")
    requireExactDirectMembership(liveSnapshots(directPins!, directBinding), thread.channel, found)
  } else if (afterIdentity.teamId !== identity.teamId || afterIdentity.userId !== identity.userId) {
    throw failure(
      "PERMISSION_DENIED",
      "the Slack sign-in changed during the thread read",
      "Read status and try again; the earlier sign-in is not used after a user or workspace change.",
    )
  }

  const rawMessages = [...found.values()].sort((a, b) => (micros(a.ts) < micros(b.ts) ? -1 : 1))
  const rawHasSecret = rawMessages.some(
    (message) => secretKinds(message.text).length > 0 || secretKinds(message.text.replaceAll("\0", "")).length > 0,
  )
  const events = rawMessages.map((message) => messageEvent(sourceName, call.account, thread.channel, message, afterIdentity.host, afterIdentity.userId))
  const screened = screenEvents(events)
  if (rawHasSecret || screened.refused.length > 0) {
    // A detail page is whole or refused: a secret in any message refuses the whole thread, never a partial answer.
    const listMethod = sourceName === DIRECT_SOURCE ? "direct_list" : "events_list"
    throw failure(
      "PERMISSION_DENIED",
      `the thread contains a message holding a secret, so no part of the thread is returned`,
      `Read the messages with ${listMethod}, or read the thread in a client where Slack shows it.`,
    )
  }
  const threadScope = sourceName === WORKSPACE_SOURCE ? { channels: [thread.channel] } : undefined
  const cursor = encodeBoundCursor(bindingOf(`${sourceName}.thread`, call.account, threadScope), { t: thread.ts })
  const extras: PageExtras = {
    plugin: PLUGIN_PACKAGE,
    asOf: context.provider.asOf(),
    ...(threadScope === undefined ? {} : { scope: threadScope }),
  }
  const page = eventsListResult({ source: sourceName, account: call.account, owner: { id: `slack:${afterIdentity.userId}`, label: afterIdentity.userName ?? afterIdentity.userId } }, screened.events, cursor, more, extras)
  // A detail read is not trimmed: a page over the source's limit is refused, so the thread is whole or not at all.
  const sourceId = `slack.${sourceName}`
  const source = findSource(context.manifest, sourceId)
  const maxBytes = source === undefined ? 65536 : maxBytesOf(source)
  const bytes = Buffer.byteLength(JSON.stringify(page), "utf8")
  if (bytes > maxBytes) {
    const listMethod = sourceName === DIRECT_SOURCE ? "direct_list" : "events_list"
    throw failure("TOO_LARGE", `the thread's detail page is ${bytes} bytes, over the ${maxBytes}-byte limit of ${sourceId}`, `Read the messages with ${listMethod}, or read the thread in a client that takes a larger thread.`)
  }
  // Final live-snapshot check on the pinned originals immediately before delivery; no async operation follows.
  if (sourceName === DIRECT_SOURCE) {
    requireExactDirectMembership(liveSnapshots(directPins!, directBinding!), thread.channel, found)
  }
  return page
}

/** The thread_read handler (`slack.workspace.thread`). */
export function threadReadHandler(context: HandlerContext, conversations: ConversationCache = createConversationCache()): MethodHandler {
  return {
    description: "Slack: read a listed workspace channel event's thread from its own thread field, oldest first. Refuses DMs and group DMs (use direct_thread_read).",
    input: WORKSPACE_INPUT,
    output: PAGE_SCHEMA,
    run: (input, call) => readThreadDetail(context, "thread_read", WORKSPACE_SOURCE, input, call, undefined, conversations),
  }
}

/** The direct_thread_read handler (`slack.direct.thread`). */
export function directThreadReadHandler(context: HandlerContext, pages: DirectPageStore): MethodHandler {
  return {
    description: "Slack: read a listed direct event's thread from its own thread key, using the pinned direct_list snapshot and only that thread's authorised messages.",
    input: DIRECT_INPUT,
    output: PAGE_SCHEMA,
    run: (input, call) => readThreadDetail(context, "direct_thread_read", DIRECT_SOURCE, input, call, pages),
  }
}
