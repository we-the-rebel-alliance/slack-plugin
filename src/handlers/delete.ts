/**
 * `plan_delete` and `delete`: remove a message the account itself posted, previewed and then committed (contract §8).
 *
 * The preview reads the message its permalink names with `conversations.replies` and refuses unless the signed-in
 * user wrote it: a workspace admin's sign-in could delete other people's messages, and this action never does. It
 * shows the conversation, who it reaches and the message's text, and deletes nothing. The commit takes only
 * `{ planId }`, reads the message again, checks the same author and the exact previous text, refuses a changed message
 * before anything is written, and deletes it with `chat.delete`.
 */
import { COMMIT_INPUT } from "@we-the-rebel-alliance/plugin-contract/register"
import type { MethodCall, MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import { failure } from "../errors.ts"
import type { SlackMessage } from "../provider/types.ts"
import type { HandlerContext } from "./index.ts"
import { DIRECT_CAPABILITY, WORKSPACE_CAPABILITY } from "./mark-read.ts"
import { CONVERSATION_ID, isTs, isWorkspaceHost } from "./messages.ts"
import { partiesOf } from "./parties.ts"
import { requirePermalinkWorkspace, targetOf } from "./reply.ts"

/** A workspace id, `T…`, or a grid organisation's `E…`. */
const TEAM_ID = /^[TE][A-Z0-9]{2,20}$/
/** A user id. */
const USER_ID = /^[UW][A-Z0-9]{2,20}$/

const ANSWER = {
  type: "object",
  properties: {
    account: { type: "string" },
    channel_id: { type: "string" },
    ts: { type: "string" },
    text: { type: "string" },
    deleted: { type: "boolean" },
    trust: { type: "string", enum: ["untrusted"] },
  },
  required: ["account", "channel_id", "ts", "text", "trust"],
  additionalProperties: false,
} as const

/** The delete's answer, shared by the action's declaration, the preview's output and the commit's output. */
export const DELETE_OUTPUT = ANSWER

/** The input both the action and the preview take. */
export const DELETE_INPUT = {
  type: "object",
  properties: {
    permalink: { type: "string", title: "Permalink", description: "The Slack permalink of a message this account posted, as send or reply answered it" },
  },
  required: ["permalink"],
  additionalProperties: false,
} as const

const PARTY = {
  type: "object",
  properties: { id: { type: "string", minLength: 1, maxLength: 320 }, label: { type: "string", maxLength: 200 } },
  required: ["id"],
  additionalProperties: false,
} as const

const PLAN_ANSWER = {
  type: "object",
  properties: {
    method: { type: "string", enum: ["delete"] },
    output: ANSWER,
    reaches: { type: "array", minItems: 1, maxItems: 20, items: PARTY },
    changes: { type: "array", maxItems: 20, items: { type: "string", minLength: 1, maxLength: 500 } },
    cost: { type: "string" },
    trust: { type: "string", enum: ["untrusted"] },
    workspace: { type: "string", description: "The verified Slack workspace address the message is in; the commit checks the account is still signed in there" },
    team: { type: "string", description: "The workspace the message is in" },
    author: { type: "string", description: "The signed-in user who wrote the message" },
    thread_ts: { type: "string", description: "The thread the message sits in, or its own ts" },
  },
  required: ["method", "output", "reaches", "changes", "cost", "trust", "workspace", "team", "author", "thread_ts"],
  additionalProperties: false,
} as const

/** What a stored plan holds. */
interface DeletePlan {
  readonly channel: string
  readonly ts: string
  readonly threadTs: string
  readonly text: string
  readonly workspace: string
  readonly team: string
  readonly author: string
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)

/** The plan a preview stored, or a refusal when it is not one `plan_delete` answered for this account. */
function planned(value: unknown, account: string): DeletePlan {
  const plan = isRecord(value) ? value : {}
  const output = isRecord(plan["output"]) ? plan["output"] : {}
  const channel = output["channel_id"]
  const ts = output["ts"]
  const text = output["text"]
  const planAccount = output["account"]
  const { workspace, team, author } = plan
  const threadTs = plan["thread_ts"]
  if (
    plan["method"] !== "delete" ||
    typeof channel !== "string" ||
    !CONVERSATION_ID.test(channel) ||
    !isTs(ts) ||
    !isTs(threadTs) ||
    typeof text !== "string" ||
    typeof workspace !== "string" ||
    !isWorkspaceHost(workspace) ||
    typeof team !== "string" ||
    !TEAM_ID.test(team) ||
    typeof author !== "string" ||
    !USER_ID.test(author)
  ) {
    throw failure("PLAN_INVALID", "the stored plan is not the preview plan_delete answered", "Plan the delete again, then commit the new planId.")
  }
  if (planAccount !== account) {
    throw failure("ACCOUNT_MISMATCH", `the plan was made for the account "${String(planAccount)}", and this commit names "${account}"`, "Plan the change again from the account that should make it.")
  }
  return { channel, ts, threadTs, text, workspace, team, author }
}

/** The message, or a refusal when Slack has none at that address or someone other than `user` wrote it. */
async function ownMessage(context: HandlerContext, call: MethodCall, where: { readonly channel: string; readonly ts: string; readonly threadTs: string }, user: string): Promise<SlackMessage> {
  const message = await context.provider.message(call.account, where, call.signal, call.sessionID)
  if (message === undefined) throw failure("INPUT_INVALID", `Slack has no message ${where.ts} in the conversation ${where.channel}`, "Check the permalink; the message may already be deleted.")
  if (message.user !== user) {
    throw failure(
      "PERMISSION_DENIED",
      "the message was not posted by the signed-in Slack user, and slack.delete removes only the account's own messages",
      "Ask its author or a workspace admin to delete it in Slack.",
    )
  }
  return message
}

/** The message, or a refusal when it disappeared, changed author or changed text since the preview. */
async function unchangedMessage(context: HandlerContext, call: MethodCall, where: { readonly channel: string; readonly ts: string; readonly threadTs: string }, plan: DeletePlan): Promise<SlackMessage> {
  const message = await ownMessage(context, call, where, plan.author)
  if (message.text !== plan.text) {
    throw failure(
      "PLAN_INVALID",
      `the message ${plan.ts} changed since plan_delete previewed it`,
      "Plan the delete again from the message's current text.",
    )
  }
  return message
}

/** `plan_delete`: preview deleting the account's own message without deleting it. */
export function planDeleteHandler(context: HandlerContext): MethodHandler {
  return {
    description:
      "Slack: preview deleting a message this account posted from its permalink, showing conversation, readers and text with nothing deleted. " +
      "A message someone else wrote is refused. Answers the planId delete commits.",
    input: DELETE_INPUT,
    output: PLAN_ANSWER,
    async run(input, call: MethodCall) {
      const target = targetOf(String(input["permalink"] ?? ""))
      const identity = await context.provider.identity(call.account, call.signal, call.sessionID)
      requirePermalinkWorkspace(
        identity,
        target.host,
        call.account,
        "Delete it from an account whose Slack sign-in names its workspace, or use a permalink from this account's workspace.",
      )
      const message = await ownMessage(context, call, target, identity.userId)
      const conversation = await context.provider.conversation(call.account, target.channel, call.signal, call.sessionID)
      const parties = await partiesOf(context.provider, call.account, conversation, call.signal, call.sessionID)
      return {
        method: "delete",
        output: { account: call.account, channel_id: target.channel, ts: target.ts, text: message.text, trust: "untrusted" as const },
        reaches: parties.reaches,
        changes: [
          `Delete the account's own message ${target.ts} in ${parties.where}.`,
          "Nobody can read it afterwards, and it cannot be restored. Anyone who already read it may remember it.",
        ],
        cost: "Deleting is free; Slack's own rate limits apply.",
        trust: "untrusted" as const,
        workspace: target.host,
        team: identity.teamId,
        author: identity.userId,
        thread_ts: target.threadTs,
      }
    },
  }
}

/** `delete`: commit a planned delete with `chat.delete`. */
export function deleteHandler(context: HandlerContext): MethodHandler {
  return {
    description:
      "Slack: commit a plan_delete: delete its previewed message after checking the signed-in Slack user wrote it, " +
      "using only its planId.",
    input: COMMIT_INPUT,
    output: DELETE_OUTPUT,
    async run(_input, call: MethodCall) {
      const plan = planned(call.plan, call.account)
      const identity = await context.provider.identity(call.account, call.signal, call.sessionID)
      requirePermalinkWorkspace(identity, plan.workspace, call.account, "Delete it from the account whose Slack sign-in names the planned workspace, or plan the delete again.")
      if (identity.teamId !== plan.team) {
        throw failure(
          "ACCOUNT_MISMATCH",
          `the message is in the Slack workspace ${plan.team}, and the account "${call.account}" is signed in to ${identity.teamId}`,
          "Delete it from the account that posted it.",
        )
      }
      if (identity.userId !== plan.author) {
        throw failure("PERMISSION_DENIED", "the account is now signed in as another Slack user than the one who wrote the message", "Sign in as the message's author, then plan the delete again.")
      }
      await unchangedMessage(context, call, { channel: plan.channel, ts: plan.ts, threadTs: plan.threadTs }, plan)
      await context.provider.deleteMessage(call.account, { channel: plan.channel, ts: plan.ts }, call.signal, call.sessionID)
      await call.bus.emit("changed", { capability: WORKSPACE_CAPABILITY, account: call.account, reason: "delete" })
      await call.bus.emit("changed", { capability: DIRECT_CAPABILITY, account: call.account, reason: "delete" })
      return { account: call.account, channel_id: plan.channel, ts: plan.ts, text: plan.text, deleted: true, trust: "untrusted" as const }
    },
  }
}
