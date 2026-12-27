/**
 * `plan_channel_invite` and `channel_invite`: invite named people to an existing Slack channel, previewed and then
 * committed (contract §8).
 *
 * Slack's MCP server creates a channel and invites the people named in the same call (`slack_create_conversation`), but
 * has no tool for a conversation that already exists. The preview writes nothing: it verifies the signed-in workspace
 * and Slack user with `auth.test` and shows the channel and the people it will invite. The commit takes only
 * `{ planId }`, requires the same verified workspace and principal, and invites them with `conversations.invite` using
 * the alias's own Web API credential, as `mark_read` does. It is a `share`, because the people it names gain access to
 * the conversation, so it asks at every access level and is off at `read-only`, as `package.json` declares with
 * `effect: ask`. After the write it nudges every app through the bus with `changed` for the workspace capability; the
 * nudge is best effort, because the write already happened and an app's next read is the truth.
 */
import { COMMIT_INPUT } from "@we-the-rebel-alliance/plugin-contract/register"
import type { MethodCall, MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import { failure } from "../errors.ts"
import type { HandlerContext } from "./index.ts"
import { WORKSPACE_CAPABILITY } from "./mark-read.ts"
import { formatPeopleLine, labelUsers, partiesOf } from "./parties.ts"
import { PLAN_BINDING_PROPERTIES, planBinding, verifyPlanPrincipal } from "./principal.ts"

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
    ...PLAN_BINDING_PROPERTIES,
  },
  required: ["method", "output", "reaches", "changes", "cost", "trust", "team", "author"],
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

/** The plan a preview stored, or a refusal when it is not one `plan_channel_invite` answered for this account. */
function planned(value: unknown, account: string): {
  readonly channel: string
  readonly users: readonly string[]
  readonly plan: Readonly<Record<string, unknown>>
} {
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
  if (output["account"] !== account) {
    throw failure("ACCOUNT_MISMATCH", `the plan was made for the account "${String(output["account"])}", and this commit names "${account}"`, "Plan the change again from the account that should make it.")
  }
  return { channel, users: users as string[], plan }
}

/** `plan_channel_invite`: preview inviting named people, without inviting anyone. */
export function planChannelInviteHandler(context: HandlerContext): MethodHandler {
  return {
    description:
      "Slack: preview inviting one to 100 user ids to an existing channel, showing the channel and people with nobody invited. " +
      "Verifies workspace and user; answers the planId channel_invite commits.",
    input: CHANNEL_INVITE_INPUT,
    output: PLAN_ANSWER,
    async run(input, call: MethodCall) {
      const { channel, users } = inviteOf(input)
      const principal = await planBinding(context, call)
      const conversation = await context.provider.conversation(call.account, channel, call.signal, call.sessionID)
      const parties = await partiesOf(context.provider, call.account, conversation, call.signal, call.sessionID)
      const labelled = await labelUsers(context.provider, call.account, users, call.signal, call.sessionID)
      const prefix = `Invite ${users.length === 1 ? "one person" : `${users.length} people`} to ${parties.where}: `
      return {
        method: "channel_invite",
        output: { account: call.account, channel_id: channel, invited: users, trust: "untrusted" as const },
        reaches: parties.reaches,
        changes: [
          formatPeopleLine(prefix, labelled),
          "Everyone invited gains access to the conversation, and Slack notifies them.",
        ],
        cost: "Inviting is free; Slack's own rate limits apply.",
        trust: "untrusted" as const,
        team: principal.team,
        author: principal.author,
      }
    },
  }
}

/** `channel_invite`: commit a planned invite with `conversations.invite`. */
export function channelInviteHandler(context: HandlerContext): MethodHandler {
  return {
    description:
      "Slack: commit a plan_channel_invite: invite its previewed people to the same channel as the account's own user, " +
      "using only its planId; needs channels:write or groups:write.",
    input: COMMIT_INPUT,
    output: CHANNEL_INVITE_OUTPUT,
    async run(_input, call: MethodCall) {
      const parsed = planned(call.plan, call.account)
      const plan = parsed.plan
      await verifyPlanPrincipal(context, call, plan, "channel_invite", "invite")
      await context.provider.invite(call.account, { channel: parsed.channel, users: parsed.users }, call.signal, call.sessionID)
      await call.bus.emit("changed", { capability: WORKSPACE_CAPABILITY, account: call.account, reason: "invite" })
      return { account: call.account, channel_id: parsed.channel, invited: parsed.users, trust: "untrusted" as const }
    },
  }
}
