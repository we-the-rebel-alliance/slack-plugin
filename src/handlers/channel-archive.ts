/**
 * `plan_channel_archive` and `channel_archive`: archive one existing channel, previewed and then committed (contract
 * §8).
 *
 * The preview writes nothing: it verifies the signed-in workspace and Slack user with `auth.test`, describes the
 * conversation with `conversations.info`, and names what archiving changes. The commit takes only `{ planId }`,
 * requires the same verified workspace and principal, archives the channel with `conversations.archive`, and nudges the
 * workspace and channels capabilities. A public channel needs `channels:write`, a private one `groups:write`.
 */
import { COMMIT_INPUT } from "@we-the-rebel-alliance/plugin-contract/register"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import type { MethodCall, MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import { failure } from "../errors.ts"
import type { HandlerContext } from "./index.ts"
import { CHANNELS_CAPABILITY, WORKSPACE_CAPABILITY } from "./mark-read.ts"
import { cut } from "./messages.ts"
import { partiesOf } from "./parties.ts"
import { plannedFor, previewSchema } from "./preview.ts"
import { PLAN_BINDING_PROPERTIES, planBinding, verifyPlanPrincipal } from "./principal.ts"

/** An existing public (`C…`) or private (`G…`) channel. */
const CHANNEL = /^[CG][A-Z0-9]{8,12}$/

/** The input both the action and the preview take. */
export const CHANNEL_ARCHIVE_INPUT: JsonSchema = {
  type: "object",
  properties: {
    channel: { type: "string", title: "Channel", pattern: CHANNEL.source, description: "An existing public (C…) or private (G…) channel id" },
  },
  required: ["channel"],
  additionalProperties: false,
}

/** The channel_archive answer, shared by the action's declaration and the commit's output. */
export const CHANNEL_ARCHIVE_OUTPUT: JsonSchema = {
  type: "object",
  properties: {
    account: { type: "string" },
    channel_id: { type: "string" },
    archived: { type: "boolean" },
    trust: { type: "string", enum: ["untrusted"] },
  },
  required: ["account", "channel_id", "archived", "trust"],
  additionalProperties: false,
}

/** The channel an archive names, or a refusal. */
function channelOf(input: Readonly<Record<string, unknown>>): string {
  const channel = input["channel"]
  if (typeof channel !== "string" || !CHANNEL.test(channel)) {
    throw failure("INPUT_INVALID", "channel_archive's channel is not a public or private channel id", "Pass a channel id such as C0123ABCD45 or G0123ABCD45.")
  }
  return channel
}

/** `plan_channel_archive`: preview archiving a channel, without archiving it. */
export function planChannelArchiveHandler(context: HandlerContext): MethodHandler {
  return {
    description:
      "Slack: preview archiving an existing public or private channel, showing the channel and what archiving changes, with nothing archived. " +
      "Verifies workspace and user; answers the planId channel_archive commits.",
    input: CHANNEL_ARCHIVE_INPUT,
    output: previewSchema("channel_archive", CHANNEL_ARCHIVE_OUTPUT, { extra: PLAN_BINDING_PROPERTIES }),
    async run(input, call: MethodCall) {
      const channel = channelOf(input)
      const principal = await planBinding(context, call)
      const conversation = await context.provider.conversation(call.account, channel, call.signal, call.sessionID)
      if (conversation.kind === "im" || conversation.kind === "mpim") {
        throw failure("INPUT_INVALID", `${channel} is not a channel`, "Pass a public channel id (C…) or a private channel id (G…).")
      }
      if (conversation.archived) throw failure("INPUT_INVALID", `the channel ${channel} is already archived`, "Choose a channel that is not archived.")
      const parties = await partiesOf(context.provider, call.account, conversation, call.signal, call.sessionID)
      return {
        method: "channel_archive",
        output: { account: call.account, channel_id: channel, archived: true, trust: "untrusted" as const },
        changes: [
          cut(`Archive ${parties.where} as the account's own Slack user.`, 500),
          "An archived channel leaves the channel list for its members, and its history stays readable in Slack.",
        ],
        cost: "Archiving a channel is free; Slack's own rate limits apply.",
        trust: "untrusted" as const,
        team: principal.team,
        author: principal.author,
      }
    },
  }
}

/** `channel_archive`: commit a planned archive with `conversations.archive`. */
export function channelArchiveHandler(context: HandlerContext): MethodHandler {
  return {
    description:
      "Slack: commit a plan_channel_archive: archive its previewed channel as the account's own Slack user, " +
      "using only its planId; needs channels:write or groups:write.",
    input: COMMIT_INPUT,
    output: CHANNEL_ARCHIVE_OUTPUT,
    async run(_input, call: MethodCall) {
      const plan = plannedFor(call.plan, "channel_archive", call.account)
      const output = plan["output"] as Readonly<Record<string, unknown>>
      const channel = output["channel_id"]
      if (typeof channel !== "string" || !CHANNEL.test(channel)) {
        throw failure("PLAN_INVALID", "the stored plan is not the preview plan_channel_archive answered", "Plan the change again, then commit the new planId.")
      }
      await verifyPlanPrincipal(context, call, plan, "channel_archive", "channel archive")
      await context.provider.archiveChannel(call.account, { channel }, call.signal, call.sessionID)
      await call.bus.emit("changed", { capability: WORKSPACE_CAPABILITY, account: call.account, reason: "channel_archive" })
      await call.bus.emit("changed", { capability: CHANNELS_CAPABILITY, account: call.account, reason: "channel_archive" })
      return { account: call.account, channel_id: channel, archived: true, trust: "untrusted" as const }
    },
  }
}
