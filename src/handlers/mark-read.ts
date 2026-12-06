/**
 * `plan_mark_read` and `mark_read`: mark one Slack conversation read up to a message, previewed and then committed
 * (contract §8).
 *
 * The preview writes nothing and calls Slack not at all; it shows the conversation and the message it will mark read.
 * The commit takes only `{ planId }`, marks the planned conversation read with `conversations.mark`, and nudges every
 * app through the bus with `changed` for the workspace and direct capabilities (contract §10); the nudge is best
 * effort, because the write already happened and an app's next read is the truth.
 */
import { COMMIT_INPUT } from "@we-the-rebel-alliance/plugin-contract/register"
import type { MethodHandler, MethodCall } from "@we-the-rebel-alliance/plugin-contract/register"
import { failure } from "../errors.ts"
import type { HandlerContext } from "./index.ts"

/** The capabilities a write changes: the workspace and direct feeds a mark-read, reply, send or delete affects. */
export const WORKSPACE_CAPABILITY = "slack.workspace"
export const DIRECT_CAPABILITY = "slack.direct"

/** A channel (`C…`, `G…`) or direct message (`D…`). */
const CONVERSATION_ID = /^[CDG][A-Z0-9]{8,12}$/
/** Slack's ts: whole seconds, a dot and microseconds. */
const TS = /^\d{9,11}\.\d{6}$/

/** The input both the action and the preview take. */
export const MARK_READ_INPUT = {
  type: "object",
  properties: {
    channel_id: { type: "string", title: "Conversation", pattern: CONVERSATION_ID.source, description: "A channel (C…, G…) or direct message (D…)" },
    ts: { type: "string", title: "Message ts", pattern: TS.source, description: "The message ts to mark read up to" },
  },
  required: ["channel_id", "ts"],
  additionalProperties: false,
} as const

const ANSWER = {
  type: "object",
  properties: {
    account: { type: "string" },
    channel_id: { type: "string" },
    ts: { type: "string" },
    marked_read: { type: "boolean" },
    trust: { type: "string", enum: ["untrusted"] },
  },
  required: ["account", "channel_id", "ts", "marked_read", "trust"],
  additionalProperties: false,
} as const

/** The mark_read answer, shared by the action's declaration, the preview's output and the commit's output. */
export const MARK_READ_OUTPUT = ANSWER

const PLAN_ANSWER = {
  type: "object",
  properties: {
    method: { type: "string", enum: ["mark_read"] },
    output: ANSWER,
    changes: { type: "array", maxItems: 20, items: { type: "string", minLength: 1, maxLength: 500 } },
    cost: { type: "string" },
    trust: { type: "string", enum: ["untrusted"] },
  },
  required: ["method", "output", "changes", "cost", "trust"],
  additionalProperties: false,
} as const

/** The conversation and message a mark-read names, or a refusal. */
function targetOf(input: Readonly<Record<string, unknown>>): { readonly channel: string; readonly ts: string } {
  const channel = input["channel_id"]
  const ts = input["ts"]
  if (typeof channel !== "string" || !CONVERSATION_ID.test(channel)) {
    throw failure("INPUT_INVALID", "mark_read's channel_id is not a conversation id", "Pass a channel id such as C0123ABCD45 or a direct message id such as D0123ABCD45.")
  }
  if (typeof ts !== "string" || !TS.test(ts)) {
    throw failure("INPUT_INVALID", "mark_read's ts is not a Slack message ts", "Pass a ts such as 1700000000.000100.")
  }
  return { channel, ts }
}

/** The plan a preview stored, or a refusal when it is not one `plan_mark_read` answered. */
function planned(value: unknown): { readonly channel: string; readonly ts: string } {
  const plan = typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
  const output = typeof plan["output"] === "object" && plan["output"] !== null && !Array.isArray(plan["output"]) ? (plan["output"] as Record<string, unknown>) : {}
  const channel = output["channel_id"]
  const ts = output["ts"]
  if (plan["method"] !== "mark_read" || typeof channel !== "string" || !CONVERSATION_ID.test(channel) || typeof ts !== "string" || !TS.test(ts)) {
    throw failure("PLAN_INVALID", "the stored plan is not the preview plan_mark_read answered", "Plan the mark-read again, then commit the new planId.")
  }
  return { channel, ts }
}

/** `plan_mark_read`: preview marking a conversation read, without writing. */
export function planMarkReadHandler(_context: HandlerContext): MethodHandler {
  return {
    description:
      "Preview marking a Slack conversation read up to a message: the conversation and the ts, with nothing written. " +
      "It answers the planId that mark_read commits.",
    input: MARK_READ_INPUT,
    output: PLAN_ANSWER,
    async run(input, call: MethodCall) {
      const target = targetOf(input)
      return {
        method: "mark_read",
        output: { account: call.account, channel_id: target.channel, ts: target.ts, marked_read: true, trust: "untrusted" as const },
        changes: [`Mark the conversation ${target.channel} read up to the message ${target.ts}, as the account's own Slack user.`],
        cost: "Marking read is free; Slack's own rate limits apply.",
        trust: "untrusted" as const,
      }
    },
  }
}

/** `mark_read`: commit a planned mark-read with `conversations.mark`. */
export function markReadHandler(context: HandlerContext): MethodHandler {
  return {
    description:
      "Commit a plan_mark_read: mark the conversation it previewed read up to the same message ts, as the account's own Slack user. " +
      "It takes only the planId plan_mark_read answered.",
    input: COMMIT_INPUT,
    output: MARK_READ_OUTPUT,
    async run(_input, call: MethodCall) {
      const target = planned(call.plan)
      await context.provider.mark(call.account, { channel: target.channel, ts: target.ts }, call.signal)
      await call.bus.emit("changed", { capability: WORKSPACE_CAPABILITY, account: call.account, reason: "write" })
      await call.bus.emit("changed", { capability: DIRECT_CAPABILITY, account: call.account, reason: "write" })
      return { account: call.account, channel_id: target.channel, ts: target.ts, marked_read: true, trust: "untrusted" as const }
    },
  }
}
