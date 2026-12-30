/**
 * `plan_channel_topic` and `channel_topic`: set one existing channel's topic, previewed and then committed (contract
 * §8).
 *
 * The preview writes nothing: it verifies the signed-in workspace and Slack user with `auth.test`, checks the
 * conversation with `conversations.info`, and shows the channel and the exact topic. The commit takes only `{ planId }`,
 * requires the same verified workspace and principal, sets the topic with `conversations.setTopic`, and nudges the
 * workspace capability with `changed`. A public channel needs `channels:write`, a private one `groups:write`.
 */
import { COMMIT_INPUT } from "@we-the-rebel-alliance/plugin-contract/register"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import type { MethodCall, MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import { failure } from "../errors.ts"
import type { HandlerContext } from "./index.ts"
import { WORKSPACE_CAPABILITY } from "./mark-read.ts"
import { cut } from "./messages.ts"
import { partiesOf, previewTextLines } from "./parties.ts"
import { plannedFor, previewSchema } from "./preview.ts"
import { PLAN_BINDING_PROPERTIES, planBinding, verifyPlanPrincipal } from "./principal.ts"

/** An existing public (`C…`) or private (`G…`) channel. */
const CHANNEL = /^[CG][A-Z0-9]{8,12}$/
/** Slack keeps a channel topic to 250 characters. */
const TOPIC_LIMIT = 250

/** The input both the action and the preview take. */
export const CHANNEL_TOPIC_INPUT: JsonSchema = {
  type: "object",
  properties: {
    channel: { type: "string", title: "Channel", pattern: CHANNEL.source, description: "An existing public (C…) or private (G…) channel id" },
    topic: { type: "string", title: "Topic", minLength: 1, maxLength: TOPIC_LIMIT, description: "The channel's new topic" },
  },
  required: ["channel", "topic"],
  additionalProperties: false,
}

/** The channel_topic answer, shared by the action's declaration and the commit's output. */
export const CHANNEL_TOPIC_OUTPUT: JsonSchema = {
  type: "object",
  properties: {
    account: { type: "string" },
    channel_id: { type: "string" },
    topic: { type: "string" },
    updated: { type: "boolean" },
    trust: { type: "string", enum: ["untrusted"] },
  },
  required: ["account", "channel_id", "topic", "updated", "trust"],
  additionalProperties: false,
}

/** The channel and topic a call names, or a refusal. */
function topicOf(input: Readonly<Record<string, unknown>>): { readonly channel: string; readonly topic: string } {
  const channel = input["channel"]
  if (typeof channel !== "string" || !CHANNEL.test(channel)) {
    throw failure("INPUT_INVALID", "channel_topic's channel is not a public or private channel id", "Pass a channel id such as C0123ABCD45 or G0123ABCD45.")
  }
  const raw = input["topic"]
  if (typeof raw !== "string" || raw.trim() === "") {
    throw failure("INPUT_INVALID", "channel_topic's topic is empty", "Pass the channel's new topic as text.")
  }
  const topic = raw.trim()
  if (topic.length > TOPIC_LIMIT) {
    throw failure("INPUT_INVALID", `channel_topic's topic is ${topic.length} characters, and Slack keeps ${TOPIC_LIMIT}`, "Shorten the topic, then plan it again.")
  }
  return { channel, topic }
}

/** `plan_channel_topic`: preview setting a channel's topic, without changing it. */
export function planChannelTopicHandler(context: HandlerContext): MethodHandler {
  return {
    description:
      "Slack: preview setting an existing public or private channel's topic, showing the channel and exact topic, with nothing changed. " +
      "Verifies workspace and user; answers the planId channel_topic commits.",
    input: CHANNEL_TOPIC_INPUT,
    output: previewSchema("channel_topic", CHANNEL_TOPIC_OUTPUT, { extra: PLAN_BINDING_PROPERTIES }),
    async run(input, call: MethodCall) {
      const target = topicOf(input)
      const principal = await planBinding(context, call)
      const conversation = await context.provider.conversation(call.account, target.channel, call.signal, call.sessionID)
      if (conversation.kind === "im" || conversation.kind === "mpim") {
        throw failure("INPUT_INVALID", `${target.channel} is not a channel`, "Pass a public channel id (C…) or a private channel id (G…).")
      }
      if (conversation.archived) throw failure("INPUT_INVALID", `the channel ${target.channel} is archived`, "Choose a channel that is not archived.")
      const parties = await partiesOf(context.provider, call.account, conversation, call.signal, call.sessionID)
      return {
        method: "channel_topic",
        output: { account: call.account, channel_id: target.channel, topic: target.topic, updated: true, trust: "untrusted" as const },
        changes: [
          cut(`Set the topic of ${parties.where} as the account's own Slack user.`, 500),
          ...previewTextLines("Topic", target.topic),
          `Everyone in ${parties.where} sees the new topic.`,
        ],
        cost: "Setting a topic is free; Slack's own rate limits apply.",
        trust: "untrusted" as const,
        team: principal.team,
        author: principal.author,
      }
    },
  }
}

/** `channel_topic`: commit a planned topic change with `conversations.setTopic`. */
export function channelTopicHandler(context: HandlerContext): MethodHandler {
  return {
    description:
      "Slack: commit a plan_channel_topic: set its previewed channel topic as the account's own Slack user, " +
      "using only its planId; needs channels:write or groups:write.",
    input: COMMIT_INPUT,
    output: CHANNEL_TOPIC_OUTPUT,
    async run(_input, call: MethodCall) {
      const plan = plannedFor(call.plan, "channel_topic", call.account)
      const output = plan["output"] as Readonly<Record<string, unknown>>
      const channel = output["channel_id"]
      const topic = output["topic"]
      if (typeof channel !== "string" || !CHANNEL.test(channel) || typeof topic !== "string" || topic.trim() === "" || topic.length > TOPIC_LIMIT) {
        throw failure("PLAN_INVALID", "the stored plan is not the preview plan_channel_topic answered", "Plan the change again, then commit the new planId.")
      }
      await verifyPlanPrincipal(context, call, plan, "channel_topic", "channel topic")
      await context.provider.setTopic(call.account, { channel, topic }, call.signal, call.sessionID)
      await call.bus.emit("changed", { capability: WORKSPACE_CAPABILITY, account: call.account, reason: "channel_topic" })
      return { account: call.account, channel_id: channel, topic, updated: true, trust: "untrusted" as const }
    },
  }
}
