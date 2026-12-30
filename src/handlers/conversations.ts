/**
 * Session-scoped memory of Slack conversation kinds from `conversations.info`.
 *
 * `events_list` and `thread_read` read channels only; direct messages and group direct messages go through `direct_list`
 * and `direct_thread_read`. An id starting with `D` is refused at once; every other id is checked against Slack's
 * `is_im` and `is_mpim` flags in `conversations.info`, remembered for the session. Unknown kinds fail closed.
 */
import type { MethodCall } from "@we-the-rebel-alliance/plugin-contract/register"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import { failure } from "../errors.ts"
import type { ConversationKind, SlackConversation } from "../provider/types.ts"
import type { HandlerContext } from "./index.ts"

/** What `conversations.info` established for one conversation in a session. */
export type KnownConversationKind = ConversationKind | "unknown"

/** Session-scoped cache of conversation kinds. */
export interface ConversationCache {
  remember(alias: string, sessionID: string | undefined, conversation: SlackConversation): void
  lookup(alias: string, sessionID: string | undefined, id: string): KnownConversationKind | undefined
}

const sessionKey = (alias: string, sessionID: string | undefined, id: string): string => `${alias}\u0000${sessionID ?? ""}\u0000${id}`

/** Create a fresh conversation-kind cache. */
export function createConversationCache(): ConversationCache {
  const bySession = new Map<string, KnownConversationKind>()
  return {
    remember(alias, sessionID, conversation) {
      const kind: KnownConversationKind = conversation.kindUnknown === true ? "unknown" : conversation.kind
      bySession.set(sessionKey(alias, sessionID, conversation.id), kind)
    },
    lookup(alias, sessionID, id) {
      return bySession.get(sessionKey(alias, sessionID, id))
    },
  }
}

function directRefusal(method: "events_list" | "thread_read", id: string) {
  if (method === "events_list") {
    return failure(
      "PERMISSION_DENIED",
      `the conversation ${id} is a direct or group direct message, which events_list does not read`,
      "Read direct and group direct messages with direct_list.",
    )
  }
  return failure(
    "PERMISSION_DENIED",
    `the thread is in ${id}, which is a direct or group direct message, and thread_read does not read it`,
    "Read direct and group direct message threads with direct_thread_read.",
  )
}

function unknownKindRefusal(method: "events_list" | "thread_read", id: string) {
  const alternative = method === "events_list" ? "direct_list" : "direct_thread_read"
  return failure(
    "PERMISSION_DENIED",
    `could not confirm that ${id} is a channel and not a direct or group direct message`,
    `Read direct and group direct messages with ${alternative}, or ensure the account can read conversations.info.`,
  )
}

/**
 * Refuse a direct, group-direct or unverified conversation in `events_list` or `thread_read`. Ids beginning with `D`
 * are refused immediately without calling Slack. Every other id is checked with `conversations.info` and cached for
 * the session.
 */
export async function requireChannel(
  context: HandlerContext,
  cache: ConversationCache,
  call: Pick<MethodCall, "account" | "signal" | "sessionID">,
  id: string,
  method: "events_list" | "thread_read",
): Promise<void> {
  if (id.startsWith("D")) throw directRefusal(method, id)
  let kind = cache.lookup(call.account, call.sessionID, id)
  if (kind === undefined) {
    let conversation: SlackConversation
    try {
      conversation = await context.provider.conversation(call.account, id, call.signal, call.sessionID)
    } catch (error) {
      if (error instanceof SourceError && ["RATE_LIMITED", "UNAVAILABLE", "NEEDS_SIGN_IN", "SCOPE_MISSING"].includes(error.code)) throw error
      throw unknownKindRefusal(method, id)
    }
    cache.remember(call.account, call.sessionID, conversation)
    kind = conversation.kindUnknown === true ? "unknown" : conversation.kind
  }
  if (kind === "im" || kind === "mpim") throw directRefusal(method, id)
  if (kind === "unknown") throw unknownKindRefusal(method, id)
}
