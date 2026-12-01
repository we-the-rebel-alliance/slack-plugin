/**
 * `channel_invite`: invite named people to an existing Slack channel, with `conversations.invite`.
 *
 * Slack's MCP server creates a channel and invites the people named in the same call (`slack_create_conversation`), but
 * has no tool for a conversation that already exists. This method uses the alias's own Web API credential, as
 * `mark_read` does. It is a `share`, because the people it names gain access to the conversation, so it asks at
 * `ask-changes` and is off at `read-only`. After the write it nudges every app through the bus with `changed` for the
 * workspace capability; the nudge is best effort, because the write already happened and an app's next read is the
 * truth.
 */
import type { MethodCall, MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import { CHANNEL_ID } from "../defaults.ts"
import { failure } from "../errors.ts"
import type { HandlerContext } from "./index.ts"
import { WORKSPACE_CAPABILITY } from "./mark-read.ts"

/** A person's Slack id: `U…`, or an Enterprise Grid `W…`. */
const USER_ID = /^[UW][A-Z0-9]{2,20}$/
/** The most people Slack invites in one call. */
const MAX_USERS = 100

const INPUT = {
  type: "object",
  properties: {
    channel: { type: "string", pattern: CHANNEL_ID.source, description: "An existing public (C…) or private (G…) channel id" },
    users: {
      type: "array",
      minItems: 1,
      maxItems: MAX_USERS,
      items: { type: "string", pattern: USER_ID.source },
      description: "The people to invite, by user id (U… or W…)",
    },
  },
  required: ["channel", "users"],
  additionalProperties: false,
} as const

const OUTPUT = {
  type: "object",
  properties: {
    channel_id: { type: "string" },
    invited: { type: "array", items: { type: "string" } },
  },
  required: ["channel_id", "invited"],
  additionalProperties: false,
} as const

/** The channel_invite handler. */
export function channelInviteHandler(context: HandlerContext): MethodHandler {
  return {
    description:
      "Invite named people to an existing Slack channel as the account's own user. Needs channels:write for a public channel or groups:write for a private one.",
    input: INPUT,
    output: OUTPUT,
    async run(input, call: MethodCall) {
      const channel = input["channel"]
      if (typeof channel !== "string" || !CHANNEL_ID.test(channel) || !(channel.startsWith("C") || channel.startsWith("G"))) {
        throw failure("INPUT_INVALID", "channel_invite's channel is not a public or private channel id", "Pass a channel id such as C0123ABCD45 or G0123ABCD45.")
      }
      const users = input["users"]
      if (!Array.isArray(users) || users.length < 1 || users.length > MAX_USERS || !users.every((id) => typeof id === "string" && USER_ID.test(id))) {
        throw failure("INPUT_INVALID", "channel_invite's users are not one to 100 Slack user ids", "Pass one to 100 user ids such as U0123ABCD45.")
      }
      const invited = users as string[]
      await context.provider.invite(call.account, { channel, users: invited }, call.signal)
      await call.bus.emit("changed", { capability: WORKSPACE_CAPABILITY, account: call.account, reason: "invite" })
      return { channel_id: channel, invited }
    },
  }
}
