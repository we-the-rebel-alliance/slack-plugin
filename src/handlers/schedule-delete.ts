/**
 * `plan_schedule_delete` and `schedule_delete`: delete one scheduled message before Slack posts it, previewed and then
 * committed (contract §8).
 *
 * The preview writes nothing: it verifies the signed-in workspace and Slack user with `auth.test`, describes the
 * conversation with `conversations.info`, and shows the conversation and scheduled message id. The commit takes only
 * `{ planId }`, requires the same verified workspace and principal, deletes the scheduled message with
 * `chat.deleteScheduledMessage`, and nudges the workspace and direct capabilities. It needs `chat:write`.
 */
import { COMMIT_INPUT } from "@we-the-rebel-alliance/plugin-contract/register"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import type { MethodCall, MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import { failure } from "../errors.ts"
import type { HandlerContext } from "./index.ts"
import { DIRECT_CAPABILITY, WORKSPACE_CAPABILITY } from "./mark-read.ts"
import { CONVERSATION_ID, cut } from "./messages.ts"
import { partiesOf } from "./parties.ts"
import { plannedFor, previewSchema } from "./preview.ts"
import { PLAN_BINDING_PROPERTIES, planBinding, verifyPlanPrincipal } from "./principal.ts"

/** A Slack scheduled message id, such as Q0123ABCD45. */
const SCHEDULED_ID = /^[A-Za-z0-9_-]{1,64}$/

/** The input both the action and the preview take. */
export const SCHEDULE_DELETE_INPUT: JsonSchema = {
  type: "object",
  properties: {
    channel_id: { type: "string", title: "Conversation", pattern: CONVERSATION_ID.source, description: "The channel (C…, G…) or direct message (D…) the message was scheduled in" },
    scheduled_id: { type: "string", title: "Scheduled message", pattern: SCHEDULED_ID.source, description: "The scheduled message id that plan_schedule or schedule answered as scheduled_id" },
  },
  required: ["channel_id", "scheduled_id"],
  additionalProperties: false,
}

/** The schedule_delete answer, shared by the action's declaration and the commit's output. */
export const SCHEDULE_DELETE_OUTPUT: JsonSchema = {
  type: "object",
  properties: {
    account: { type: "string" },
    channel_id: { type: "string" },
    scheduled_id: { type: "string" },
    deleted: { type: "boolean" },
    trust: { type: "string", enum: ["untrusted"] },
  },
  required: ["account", "channel_id", "scheduled_id", "deleted", "trust"],
  additionalProperties: false,
}

/** The conversation and scheduled message a delete names, or a refusal. */
function targetOf(input: Readonly<Record<string, unknown>>): { readonly channel: string; readonly scheduled: string } {
  const channel = input["channel_id"]
  if (typeof channel !== "string" || !CONVERSATION_ID.test(channel)) {
    throw failure("INPUT_INVALID", "schedule_delete's channel_id is not a conversation id", "Pass a channel id such as C0123ABCD45 or a direct message id such as D0123ABCD45.")
  }
  const scheduled = input["scheduled_id"]
  if (typeof scheduled !== "string" || !SCHEDULED_ID.test(scheduled)) {
    throw failure("INPUT_INVALID", "schedule_delete's scheduled_id is not a Slack scheduled message id", "Pass the scheduled_id plan_schedule or schedule answered.")
  }
  return { channel, scheduled }
}

/** `plan_schedule_delete`: preview deleting a scheduled message, without deleting it. */
export function planScheduleDeleteHandler(context: HandlerContext): MethodHandler {
  return {
    description:
      "Slack: preview deleting one scheduled message before it posts, showing its conversation and scheduled id, with nothing deleted. " +
      "Verifies workspace and user; answers the planId schedule_delete commits.",
    input: SCHEDULE_DELETE_INPUT,
    output: previewSchema("schedule_delete", SCHEDULE_DELETE_OUTPUT, { extra: PLAN_BINDING_PROPERTIES }),
    async run(input, call: MethodCall) {
      const target = targetOf(input)
      const principal = await planBinding(context, call)
      const conversation = await context.provider.conversation(call.account, target.channel, call.signal, call.sessionID)
      const parties = await partiesOf(context.provider, call.account, conversation, call.signal, call.sessionID)
      return {
        method: "schedule_delete",
        output: { account: call.account, channel_id: target.channel, scheduled_id: target.scheduled, deleted: true, trust: "untrusted" as const },
        changes: [
          cut(`Delete the scheduled message ${target.scheduled} in ${parties.where}, as the account's own Slack user.`, 500),
          "Slack will not post it, and nobody is notified.",
        ],
        cost: "Deleting a scheduled message is free; Slack's own rate limits apply.",
        trust: "untrusted" as const,
        team: principal.team,
        author: principal.author,
      }
    },
  }
}

/** `schedule_delete`: commit a planned scheduled-message deletion with `chat.deleteScheduledMessage`. */
export function scheduleDeleteHandler(context: HandlerContext): MethodHandler {
  return {
    description:
      "Slack: commit a plan_schedule_delete: delete its previewed scheduled message before Slack posts it, as the account's own Slack user, " +
      "using only its planId; needs chat:write.",
    input: COMMIT_INPUT,
    output: SCHEDULE_DELETE_OUTPUT,
    async run(_input, call: MethodCall) {
      const plan = plannedFor(call.plan, "schedule_delete", call.account)
      const output = plan["output"] as Readonly<Record<string, unknown>>
      const channel = output["channel_id"]
      const scheduled = output["scheduled_id"]
      if (typeof channel !== "string" || !CONVERSATION_ID.test(channel) || typeof scheduled !== "string" || !SCHEDULED_ID.test(scheduled)) {
        throw failure("PLAN_INVALID", "the stored plan is not the preview plan_schedule_delete answered", "Plan the change again, then commit the new planId.")
      }
      await verifyPlanPrincipal(context, call, plan, "schedule_delete", "scheduled message")
      await context.provider.deleteScheduledMessage(call.account, { channel, scheduledMessageId: scheduled }, call.signal, call.sessionID)
      await call.bus.emit("changed", { capability: WORKSPACE_CAPABILITY, account: call.account, reason: "schedule_delete" })
      await call.bus.emit("changed", { capability: DIRECT_CAPABILITY, account: call.account, reason: "schedule_delete" })
      return { account: call.account, channel_id: channel, scheduled_id: scheduled, deleted: true, trust: "untrusted" as const }
    },
  }
}
