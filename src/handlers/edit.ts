/**
 * `plan_edit` and `edit`: replace the text of the account's own message, previewed and then committed (contract §8).
 *
 * The preview reads the message with `conversations.replies` and refuses it unless the signed-in user wrote it, so a
 * workspace admin's sign-in never edits another person's words. It shows the conversation, the message, the proposed
 * text and who can read it, and writes nothing. The commit takes only `{ planId }`, reads the message again, checks the
 * same author and the exact previous text, and replaces its text with `chat.update`. A message that changed since the
 * preview is refused before anything is written. Slack marks the message as edited, so this is `notify`: the people who
 * can read the conversation see the changed words.
 *
 * An edit keeps an existing agent line: the message already carries the line its first send or reply gave it, and the
 * previewed replacement text keeps that line. An edit never adds the line to a message that did not carry it.
 */
import { COMMIT_INPUT } from "@we-the-rebel-alliance/plugin-contract/register"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import type { MethodCall, MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import { failure } from "../errors.ts"
import type { SlackMessage } from "../provider/types.ts"
import { editedText, hasAgentLine } from "./attribution.ts"
import type { HandlerContext } from "./index.ts"
import { DIRECT_CAPABILITY, WORKSPACE_CAPABILITY } from "./mark-read.ts"
import { CONVERSATION_ID, isTs, isWorkspaceHost } from "./messages.ts"
import { broadcastWarning, partiesOf, previewTextLines } from "./parties.ts"
import { plannedFor, previewSchema } from "./preview.ts"
import { TEXT_LIMIT, requirePermalinkWorkspace, targetOf } from "./reply.ts"

/** A workspace id, `T…`, or a grid organisation's `E…`. */
const TEAM_ID = /^[TE][A-Z0-9]{2,20}$/
/** A user id. */
const USER_ID = /^[UW][A-Z0-9]{2,20}$/

const ANSWER: JsonSchema = {
  type: "object",
  properties: {
    account: { type: "string" },
    channel_id: { type: "string" },
    ts: { type: "string" },
    text: { type: "string" },
    previous: { type: "string" },
    edited: { type: "boolean" },
    permalink: { type: "string" },
    trust: { type: "string", enum: ["untrusted"] },
  },
  required: ["account", "channel_id", "ts", "text", "edited", "trust"],
  additionalProperties: false,
}

/** The edit's answer, shared by the action's declaration and the commit's output. */
export const EDIT_OUTPUT = ANSWER

/** The input both the action and the preview take. */
const EDIT_INPUT: JsonSchema = {
  type: "object",
  properties: {
    permalink: { type: "string", title: "Permalink", description: "The Slack permalink of a message this account posted, as send or reply answered it" },
    text: { type: "string", title: "Text", minLength: 1, maxLength: TEXT_LIMIT, description: "The message's new text, exactly as it will replace the old one" },
  },
  required: ["permalink", "text"],
  additionalProperties: false,
}

/** The preview's input. */
export const EDIT_PLAN_INPUT = EDIT_INPUT

const PLAN_ANSWER = previewSchema("edit", ANSWER, {
  reaches: true,
  extra: {
    workspace: { type: "string", description: "The verified Slack workspace address the message is in; the commit checks the account is still signed in there" },
    team: { type: "string", description: "The workspace the message is in; the commit checks the account is signed in to it" },
    author: { type: "string", description: "The signed-in user who wrote the message" },
    thread_ts: { type: "string", description: "The thread the message sits in, or its own ts" },
    previous: { type: "string", description: "The message's current text, which the edit replaces" },
  },
})

/** The new text, trimmed, or a refusal when it holds nothing or more than Slack keeps. */
function textOf(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") throw failure("INPUT_INVALID", "the message's new text is empty", "Pass the words that replace the old text as text.")
  const text = value.trim()
  if (text.length > TEXT_LIMIT) throw failure("INPUT_INVALID", `the message's new text is ${text.length} characters, and Slack keeps ${TEXT_LIMIT}`, "Shorten the text, then plan the edit again.")
  return text
}

/** What a stored plan holds. */
interface EditPlan {
  readonly channel: string
  readonly ts: string
  readonly threadTs: string
  readonly text: string
  readonly previous: string
  readonly workspace: string
  readonly team: string
  readonly author: string
}

/** The plan a preview stored, or a refusal when it is not one `plan_edit` answered for this account. */
function planned(value: unknown, account: string): EditPlan {
  const plan = plannedFor(value, "edit", account)
  const output = plan["output"] as Readonly<Record<string, unknown>>
  const channel = output["channel_id"]
  const ts = output["ts"]
  const text = output["text"]
  const previous = plan["previous"]
  const workspace = plan["workspace"]
  const team = plan["team"]
  const author = plan["author"]
  const threadTs = plan["thread_ts"]
  if (
    typeof channel !== "string" ||
    !CONVERSATION_ID.test(channel) ||
    typeof ts !== "string" ||
    !isTs(ts) ||
    typeof text !== "string" ||
    text.trim() === "" ||
    typeof previous !== "string" ||
    (hasAgentLine(previous) && !hasAgentLine(text)) ||
    typeof workspace !== "string" ||
    !isWorkspaceHost(workspace) ||
    typeof team !== "string" ||
    !TEAM_ID.test(team) ||
    typeof author !== "string" ||
    !USER_ID.test(author) ||
    typeof threadTs !== "string" ||
    !isTs(threadTs)
  ) {
    throw failure("PLAN_INVALID", "the stored plan is not the preview plan_edit answered", "Plan the edit again, then commit the new planId.")
  }
  return { channel, ts, text, previous, workspace, team, author, threadTs }
}

/** The message, or a refusal when Slack has none at that address or someone other than `user` wrote it. */
async function ownMessage(context: HandlerContext, call: MethodCall, where: { readonly channel: string; readonly ts: string; readonly threadTs: string }, user: string): Promise<SlackMessage> {
  const message = await context.provider.message(call.account, where, call.signal, call.sessionID)
  if (message === undefined) throw failure("INPUT_INVALID", `Slack has no message ${where.ts} in the conversation ${where.channel}`, "Check the permalink; the message may already be deleted.")
  if (message.user !== user) {
    throw failure(
      "PERMISSION_DENIED",
      "the message was not posted by the signed-in Slack user, and slack.edit changes only the account's own messages",
      "Ask its author to edit it in Slack.",
    )
  }
  return message
}

/** The message, or a refusal when it disappeared, changed author or changed text since the preview. */
async function unchangedMessage(context: HandlerContext, call: MethodCall, where: { readonly channel: string; readonly ts: string; readonly threadTs: string }, plan: EditPlan): Promise<SlackMessage> {
  const message = await ownMessage(context, call, where, plan.author)
  if (message.text !== plan.previous) {
    throw failure(
      "PLAN_INVALID",
      `the message ${plan.ts} changed since plan_edit previewed it`,
      "Plan the edit again from the message's current text.",
    )
  }
  return message
}

/** `plan_edit`: preview replacing the account's own message text without editing it. */
export function planEditHandler(context: HandlerContext): MethodHandler {
  return {
    description:
      "Slack: preview replacing this account's own message text from its permalink, showing conversation, readers, current and new text " +
      "with nothing changed. Another person's message is refused. Answers the planId edit commits.",
    input: EDIT_PLAN_INPUT,
    output: PLAN_ANSWER,
    async run(input, call: MethodCall) {
      const target = targetOf(String(input["permalink"] ?? ""))
      const words = textOf(input["text"])
      const identity = await context.provider.identity(call.account, call.signal, call.sessionID)
      requirePermalinkWorkspace(
        identity,
        target.host,
        call.account,
        "Edit it from an account whose Slack sign-in names its workspace, or use a permalink from this account's workspace.",
      )
      const message = await ownMessage(context, call, target, identity.userId)
      const text = editedText(message.text, words)
      if (text.length > TEXT_LIMIT) {
        throw failure("INPUT_INVALID", `the message's new text is ${text.length} characters with the line that says an agent sent it, and Slack keeps ${TEXT_LIMIT}`, "Shorten the text, then plan the edit again.")
      }
      const conversation = await context.provider.conversation(call.account, target.channel, call.signal, call.sessionID)
      const parties = await partiesOf(context.provider, call.account, conversation, call.signal, call.sessionID)
      const mention = broadcastWarning(text, parties.where)
      return {
        method: "edit",
        output: { account: call.account, channel_id: target.channel, ts: target.ts, text, previous: message.text, edited: true, trust: "untrusted" as const },
        reaches: parties.reaches,
        changes: [
          ...(mention === undefined ? [] : [mention]),
          `Replace the text of the account's own message ${target.ts} in ${parties.where}.`,
          ...previewTextLines("New text", text),
          "Slack marks the message as edited, and everyone who can read the conversation sees the new words.",
        ],
        cost: "Editing is free; Slack's own rate limits apply.",
        trust: "untrusted" as const,
        workspace: target.host,
        team: identity.teamId,
        author: identity.userId,
        thread_ts: target.threadTs,
        previous: message.text,
      }
    },
  }
}

/** `edit`: commit a planned edit with `chat.update`. */
export function editHandler(context: HandlerContext): MethodHandler {
  return {
    description:
      "Slack: commit a plan_edit: replace its previewed message text after checking the signed-in Slack user wrote it, " +
      "using only its planId.",
    input: COMMIT_INPUT,
    output: EDIT_OUTPUT,
    async run(_input, call: MethodCall) {
      const plan = planned(call.plan, call.account)
      const identity = await context.provider.identity(call.account, call.signal, call.sessionID)
      requirePermalinkWorkspace(identity, plan.workspace, call.account, "Edit it from the account whose Slack sign-in names the planned workspace, or plan the edit again.")
      if (identity.teamId !== plan.team) {
        throw failure(
          "ACCOUNT_MISMATCH",
          `the message is in the Slack workspace ${plan.team}, and the account "${call.account}" is signed in to ${identity.teamId}`,
          "Edit it from the account that posted it.",
        )
      }
      if (identity.userId !== plan.author) {
        throw failure("PERMISSION_DENIED", "the account is now signed in as another Slack user than the one who wrote the message", "Sign in as the message's author, then plan the edit again.")
      }
      await unchangedMessage(context, call, { channel: plan.channel, ts: plan.ts, threadTs: plan.threadTs }, plan)
      await context.provider.editMessage(call.account, { channel: plan.channel, ts: plan.ts, text: plan.text }, call.signal, call.sessionID)
      await call.bus.emit("changed", { capability: WORKSPACE_CAPABILITY, account: call.account, reason: "edit" })
      await call.bus.emit("changed", { capability: DIRECT_CAPABILITY, account: call.account, reason: "edit" })
      const link = identity.host === undefined ? {} : { permalink: `https://${identity.host}/archives/${plan.channel}/p${plan.ts.replace(".", "")}?thread_ts=${plan.threadTs}&cid=${plan.channel}` }
      return { account: call.account, channel_id: plan.channel, ts: plan.ts, text: plan.text, previous: plan.previous, edited: true, ...link, trust: "untrusted" as const }
    },
  }
}
