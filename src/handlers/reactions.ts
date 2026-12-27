/**
 * `plan_react` and `react`, `plan_unreact` and `unreact`: one reaction on one message, previewed and then committed
 * (contract §8).
 *
 * A reaction is the account's own: `reactions.add` and `reactions.remove` act as the signed-in Slack user, and nobody
 * else's reaction is touched. The preview validates the conversation, the message ts and the emoji name, verifies the
 * signed-in workspace and Slack user with `auth.test`, and writes nothing: adding a reaction again, or removing one that
 * is not there, meets the intent, so the commit accepts Slack's `already_reacted` and `no_reaction` answers instead of
 * refusing them. The commit takes only `{ planId }`, checks the plan is this action's and the account's, requires the
 * same verified principal and workspace, and nudges every app with `changed` for the workspace and direct feeds.
 */
import { COMMIT_INPUT } from "@we-the-rebel-alliance/plugin-contract/register"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import type { MethodCall, MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import { failure } from "../errors.ts"
import type { HandlerContext } from "./index.ts"
import { DIRECT_CAPABILITY, WORKSPACE_CAPABILITY } from "./mark-read.ts"
import { CONVERSATION_ID, isTs } from "./messages.ts"
import { actionInput, plannedFor, previewSchema } from "./preview.ts"
import { PLAN_BINDING_PROPERTIES, planBinding, verifyPlanPrincipal } from "./principal.ts"

/**
 * A Slack emoji name, without its colons: `thumbsup`, `+1`, `heavy_check_mark`. The field is called `emoji` rather than
 * `name` on purpose: the kit's redaction treats a `name` key as personal data, which would record an emoji as
 * `<redacted:personal>` and leave the fixture unable to prove the plan's own replay.
 */
const EMOJI = /^[a-z0-9_+-]{1,100}$/

/** The input both the action and the preview take. */
const REACTION_INPUT: JsonSchema = {
  type: "object",
  properties: {
    channel_id: { type: "string", title: "Conversation", pattern: CONVERSATION_ID.source, description: "The channel (C…, G…) or direct message (D…) the message is in" },
    ts: { type: "string", title: "Message ts", pattern: "^\\d{9,11}\\.\\d{6}$", description: "The ts of the message to react to" },
    emoji: { type: "string", title: "Emoji", pattern: EMOJI.source, description: "The emoji's Slack name, without colons, such as thumbsup" },
  },
  required: ["channel_id", "ts", "emoji"],
  additionalProperties: false,
}

/** The answer both commits give: the reaction's address and whether it is now there. */
function reactionAnswer(): JsonSchema {
  return {
    type: "object",
    properties: {
      account: { type: "string" },
      channel_id: { type: "string" },
      ts: { type: "string" },
      emoji: { type: "string" },
      reacted: { type: "boolean" },
      trust: { type: "string", enum: ["untrusted"] },
    },
    required: ["account", "channel_id", "ts", "emoji", "reacted", "trust"],
    additionalProperties: false,
  }
}

/** The `react` answer, shared by the action's declaration and the commit's output. */
export const REACT_OUTPUT = reactionAnswer()
/** The `unreact` answer, shared by the action's declaration and the commit's output. */
export const UNREACT_OUTPUT = reactionAnswer()

/** The preview's input, and the action's, which adds the account selector. */
export const REACT_INPUT = REACTION_INPUT
export const REACT_ACTION_INPUT = actionInput(REACTION_INPUT)

/** The unreact preview's input: the same fields, worded for taking a reaction off. */
const UNREACT_INPUT: JsonSchema = {
  type: "object",
  properties: {
    channel_id: { type: "string", title: "Conversation", pattern: CONVERSATION_ID.source, description: "The channel (C…, G…) or direct message (D…) the message is in" },
    ts: { type: "string", title: "Message ts", pattern: "^\\d{9,11}\\.\\d{6}$", description: "The ts of the message to take the reaction off" },
    emoji: { type: "string", title: "Emoji", pattern: EMOJI.source, description: "The emoji's Slack name, without colons, such as thumbsup" },
  },
  required: ["channel_id", "ts", "emoji"],
  additionalProperties: false,
}

/** The conversation, message and emoji a reaction names, or a refusal. */
function reactionOf(input: Readonly<Record<string, unknown>>): { readonly channel: string; readonly ts: string; readonly emoji: string } {
  const channel = input["channel_id"]
  const ts = input["ts"]
  const emoji = input["emoji"]
  if (typeof channel !== "string" || !CONVERSATION_ID.test(channel)) {
    throw failure("INPUT_INVALID", "the reaction's channel_id is not a conversation id", "Pass a channel id such as C0123ABCD45 or a direct message id such as D0123ABCD45.")
  }
  if (typeof ts !== "string" || !isTs(ts)) {
    throw failure("INPUT_INVALID", "the reaction's ts is not a Slack message ts", "Pass a ts such as 1700000000.000100.")
  }
  if (typeof emoji !== "string" || !EMOJI.test(emoji)) {
    throw failure("INPUT_INVALID", "the reaction's emoji is not a Slack emoji name", "Pass the name without colons, such as thumbsup or +1.")
  }
  return { channel, ts, emoji }
}

/** The reaction a stored plan holds, or a refusal when it is not this action's plan for this account. */
function planned(value: unknown, method: "react" | "unreact", account: string): {
  readonly channel: string
  readonly ts: string
  readonly emoji: string
  readonly plan: Readonly<Record<string, unknown>>
} {
  const plan = plannedFor(value, method, account)
  const output = plan["output"] as Readonly<Record<string, unknown>>
  const channel = output["channel_id"]
  const ts = output["ts"]
  const emoji = output["emoji"]
  if (typeof channel !== "string" || !CONVERSATION_ID.test(channel) || typeof ts !== "string" || !isTs(ts) || typeof emoji !== "string" || !EMOJI.test(emoji)) {
    throw failure("PLAN_INVALID", `the stored plan is not the preview plan_${method} answered`, `Plan the reaction again, then commit the new planId.`)
  }
  return { channel, ts, emoji, plan }
}

/** `plan_react`: preview adding the account's reaction, without adding it. */
export function planReactHandler(context: HandlerContext): MethodHandler {
  return {
    description:
      "Slack: preview adding the account's own reaction to one message at channel_id and ts with a Slack emoji name, with nothing added. " +
      "Verifies workspace and user; answers the planId react commits.",
    input: REACT_INPUT,
    output: previewSchema("react", REACT_OUTPUT, { extra: PLAN_BINDING_PROPERTIES }),
    async run(input, call: MethodCall) {
      const target = reactionOf(input)
      const principal = await planBinding(context, call)
      return {
        method: "react",
        output: { account: call.account, channel_id: target.channel, ts: target.ts, emoji: target.emoji, reacted: true, trust: "untrusted" as const },
        changes: [`Add the reaction :${target.emoji}: to the message ${target.ts} in the conversation ${target.channel}, as the account's own Slack user.`],
        cost: "Reacting is free; Slack's own rate limits apply.",
        trust: "untrusted" as const,
        team: principal.team,
        author: principal.author,
      }
    },
  }
}

/** `react`: commit a planned reaction with `reactions.add`. */
export function reactHandler(context: HandlerContext): MethodHandler {
  return {
    description:
      "Slack: commit a plan_react: add its previewed reaction as the account's own Slack user, using only its planId; " +
      "an existing reaction is not an error.",
    input: COMMIT_INPUT,
    output: REACT_OUTPUT,
    async run(_input, call: MethodCall) {
      const target = planned(call.plan, "react", call.account)
      await verifyPlanPrincipal(context, call, target.plan, "react", "reaction")
      await context.provider.react(call.account, { channel: target.channel, ts: target.ts, name: target.emoji }, call.signal, call.sessionID)
      await call.bus.emit("changed", { capability: WORKSPACE_CAPABILITY, account: call.account, reason: "react" })
      await call.bus.emit("changed", { capability: DIRECT_CAPABILITY, account: call.account, reason: "react" })
      return { account: call.account, channel_id: target.channel, ts: target.ts, emoji: target.emoji, reacted: true, trust: "untrusted" as const }
    },
  }
}

/** `plan_unreact`: preview taking the account's reaction off a message, without removing it. */
export function planUnreactHandler(context: HandlerContext): MethodHandler {
  return {
    description:
      "Slack: preview removing the account's own reaction from one message at channel_id and ts with a Slack emoji name, with nothing removed. " +
      "Verifies workspace and user; answers the planId unreact commits.",
    input: UNREACT_INPUT,
    output: previewSchema("unreact", UNREACT_OUTPUT, { extra: PLAN_BINDING_PROPERTIES }),
    async run(input, call: MethodCall) {
      const target = reactionOf(input)
      const principal = await planBinding(context, call)
      return {
        method: "unreact",
        output: { account: call.account, channel_id: target.channel, ts: target.ts, emoji: target.emoji, reacted: false, trust: "untrusted" as const },
        changes: [`Take the reaction :${target.emoji}: off the message ${target.ts} in the conversation ${target.channel}, as the account's own Slack user.`],
        cost: "Removing a reaction is free; Slack's own rate limits apply.",
        trust: "untrusted" as const,
        team: principal.team,
        author: principal.author,
      }
    },
  }
}

/** `unreact`: commit a planned removal with `reactions.remove`. */
export function unreactHandler(context: HandlerContext): MethodHandler {
  return {
    description:
      "Slack: commit a plan_unreact: remove its previewed reaction as the account's own Slack user, using only its planId; " +
      "an absent reaction is not an error.",
    input: COMMIT_INPUT,
    output: UNREACT_OUTPUT,
    async run(_input, call: MethodCall) {
      const target = planned(call.plan, "unreact", call.account)
      await verifyPlanPrincipal(context, call, target.plan, "unreact", "reaction")
      await context.provider.unreact(call.account, { channel: target.channel, ts: target.ts, name: target.emoji }, call.signal, call.sessionID)
      await call.bus.emit("changed", { capability: WORKSPACE_CAPABILITY, account: call.account, reason: "unreact" })
      await call.bus.emit("changed", { capability: DIRECT_CAPABILITY, account: call.account, reason: "unreact" })
      return { account: call.account, channel_id: target.channel, ts: target.ts, emoji: target.emoji, reacted: false, trust: "untrusted" as const }
    },
  }
}
