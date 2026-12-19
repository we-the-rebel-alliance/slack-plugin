/**
 * `plan_channel_invite` and `channel_invite`: invite named people to an existing Slack channel, previewed and then
 * committed (contract §8).
 *
 * Slack's MCP server creates a channel and invites the people named in the same call (`slack_create_conversation`), but
 * has no tool for a conversation that already exists. The preview writes nothing and calls Slack not at all; it shows
 * the channel and the people it will invite. The commit takes only `{ planId }` and invites them with
 * `conversations.invite` using the alias's own Web API credential, as `mark_read` does. It is a `share`, because the
 * people it names gain access to the conversation, so it asks at every access level and is off at `read-only`, as
 * `package.json` declares with `effect: ask`. After the write it nudges every app through the bus with `changed` for the
 * workspace capability; the nudge is best effort, because the write already happened and an app's next read is the
 * truth.
 */
import { COMMIT_INPUT } from "@we-the-rebel-alliance/plugin-contract/register"
import type { MethodCall, MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import { failure } from "../errors.ts"
import type { HandlerContext } from "./index.ts"
import { WORKSPACE_CAPABILITY } from "./mark-read.ts"

/** A person's Slack id: `U…`, or an Enterprise Grid `W…`. */
const USER_ID = /^[UW][A-Z0-9]{2,20}$/
/** An existing public (`C…`) or private (`G…`) channel. */
const INVITE_CHANNEL_ID = /^[CG][A-Z0-9]{8,12}$/
/** The most people Slack invites in one call. */
const MAX_USERS = 100

/** The input both the action and the preview take. */
export const CHANNEL_INVITE_INPUT = {
  type: "object",
  properties: {
    channel: { type: "string", title: "Channel", pattern: INVITE_CHANNEL_ID.source, description: "An existing public (C…) or private (G…) channel id" },
    users: {
      type: "array",
      title: "People",
      minItems: 1,
      maxItems: MAX_USERS,
      items: { type: "string", pattern: USER_ID.source },
      description: "The people to invite, by user id (U… or W…)",
    },
  },
  required: ["channel", "users"],
  additionalProperties: false,
} as const

const ANSWER = {
  type: "object",
  properties: {
    account: { type: "string" },
    channel_id: { type: "string" },
    invited: { type: "array", items: { type: "string" } },
    trust: { type: "string", enum: ["untrusted"] },
  },
  required: ["account", "channel_id", "invited", "trust"],
  additionalProperties: false,
} as const

/** The channel_invite answer, shared by the action's declaration, the preview's output and the commit's output. */
export const CHANNEL_INVITE_OUTPUT = ANSWER

const PLAN_ANSWER = {
  type: "object",
  properties: {
    method: { type: "string", enum: ["channel_invite"] },
    output: ANSWER,
    reaches: {
      type: "array",
      maxItems: 20,
      items: {
        type: "object",
        properties: { id: { type: "string", minLength: 1, maxLength: 320 }, label: { type: "string", maxLength: 200 } },
        required: ["id"],
        additionalProperties: false,
      },
    },
    changes: { type: "array", maxItems: 20, items: { type: "string", minLength: 1, maxLength: 500 } },
    cost: { type: "string" },
    trust: { type: "string", enum: ["untrusted"] },
  },
  required: ["method", "output", "reaches", "changes", "cost", "trust"],
  additionalProperties: false,
} as const

/** The channel and people an invite names, or a refusal. */
function inviteOf(input: Readonly<Record<string, unknown>>): { readonly channel: string; readonly users: readonly string[] } {
  const channel = input["channel"]
  if (typeof channel !== "string" || !INVITE_CHANNEL_ID.test(channel)) {
    throw failure("INPUT_INVALID", "channel_invite's channel is not a public or private channel id", "Pass a channel id such as C0123ABCD45 or G0123ABCD45.")
  }
  const users = input["users"]
  if (!Array.isArray(users) || users.length < 1 || users.length > MAX_USERS || !users.every((id) => typeof id === "string" && USER_ID.test(id))) {
    throw failure("INPUT_INVALID", "channel_invite's users are not one to 100 Slack user ids", "Pass one to 100 user ids such as U0123ABCD45.")
  }
  return { channel, users: users as string[] }
}

/** The plan a preview stored, or a refusal when it is not one `plan_channel_invite` answered. */
function planned(value: unknown): { readonly channel: string; readonly users: readonly string[] } {
  const plan = typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
  const output = typeof plan["output"] === "object" && plan["output"] !== null && !Array.isArray(plan["output"]) ? (plan["output"] as Record<string, unknown>) : {}
  const channel = output["channel_id"]
  const users = output["invited"]
  if (
    plan["method"] !== "channel_invite" ||
    typeof channel !== "string" ||
    !INVITE_CHANNEL_ID.test(channel) ||
    !Array.isArray(users) ||
    users.length < 1 ||
    users.length > MAX_USERS ||
    !users.every((id) => typeof id === "string" && USER_ID.test(id))
  ) {
    throw failure("PLAN_INVALID", "the stored plan is not the preview plan_channel_invite answered", "Plan the invite again, then commit the new planId.")
  }
  return { channel, users: users as string[] }
}

/** `plan_channel_invite`: preview inviting named people, without inviting anyone. */
export function planChannelInviteHandler(_context: HandlerContext): MethodHandler {
  return {
    description:
      "Preview inviting named people to an existing Slack channel: the channel and the people, with nobody invited. " +
      "Pass the channel id and one to 100 user ids. It answers the planId that channel_invite commits.",
    input: CHANNEL_INVITE_INPUT,
    output: PLAN_ANSWER,
    async run(input, call: MethodCall) {
      const { channel, users } = inviteOf(input)
      const people = users.join(", ")
      return {
        method: "channel_invite",
        output: { account: call.account, channel_id: channel, invited: users, trust: "untrusted" as const },
        reaches: [{ id: `slack:${channel}`, label: `the conversation ${channel}` }],
        changes: [
          `Invite ${users.length === 1 ? "one person" : `${users.length} people`} to the channel ${channel}: ${people}.`,
          "Everyone invited gains access to the conversation, and Slack notifies them.",
        ],
        cost: "Inviting is free; Slack's own rate limits apply.",
        trust: "untrusted" as const,
      }
    },
  }
}

/** `channel_invite`: commit a planned invite with `conversations.invite`. */
export function channelInviteHandler(context: HandlerContext): MethodHandler {
  return {
    description:
      "Commit a plan_channel_invite: invite the people it previewed to the same existing Slack channel, as the account's own user. " +
      "Needs channels:write for a public channel or groups:write for a private one. It takes only the planId plan_channel_invite answered.",
    input: COMMIT_INPUT,
    output: CHANNEL_INVITE_OUTPUT,
    async run(_input, call: MethodCall) {
      const plan = planned(call.plan)
      await context.provider.invite(call.account, { channel: plan.channel, users: plan.users }, call.signal, call.sessionID)
      await call.bus.emit("changed", { capability: WORKSPACE_CAPABILITY, account: call.account, reason: "invite" })
      return { account: call.account, channel_id: plan.channel, invited: plan.users, trust: "untrusted" as const }
    },
  }
}
