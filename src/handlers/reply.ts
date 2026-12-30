/**
 * `plan_reply` and `reply`: a reply to a Slack message, previewed and then committed (contract §8).
 *
 * The preview reads the message's permalink into the conversation and the thread, verifies the signed-in Slack
 * workspace and user with `auth.test`, and shows the exact text and who it reaches. It writes nothing. The text the
 * preview shows, and the commit posts, ends with the agent line, so the message says an agent sent it; an alias whose
 * profile turns the line off posts only its words. The commit posts the previewed text with `chat.postMessage` as the
 * account's own sign-in, after checking the permalink names that account's workspace and the same verified principal
 * and workspace still hold, and emits `changed` for the workspace source.
 *
 * The permalink is the feed's own address for a message: a mention carries it as its `url`, so a client that shows the
 * mention can reply to it without parsing the plugin's thread keys.
 */
import { COMMIT_INPUT } from "@we-the-rebel-alliance/plugin-contract/register"
import type { MethodCall, MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import { failure } from "../errors.ts"
import { postedText } from "./attribution.ts"
import type { HandlerContext } from "./index.ts"
import { DIRECT_CAPABILITY, WORKSPACE_CAPABILITY } from "./mark-read.ts"
import { CONVERSATION_ID, isTs, isWorkspaceHost, sameWorkspaceHost } from "./messages.ts"
import { broadcastWarning, partiesOf, previewTextLines } from "./parties.ts"
import { checkPlanPrincipal, PLAN_BINDING_PROPERTIES, principalOf } from "./principal.ts"

/** The most characters Slack keeps in one message; a longer text is refused rather than truncated. */
export const TEXT_LIMIT = 40_000

/** A permalink's path: the conversation and the message's ts, without its dot. */
const ARCHIVES = /^\/archives\/([CDG][A-Z0-9]{8,12})\/p(\d{10,17})$/

/** Where a reply goes: the conversation, the message, the thread it sits in and the workspace the permalink names. */
export interface ReplyTarget {
  readonly channel: string
  /** The message's own ts. */
  readonly ts: string
  readonly threadTs: string
  readonly host: string
}

/** Refuse a permalink whose workspace is missing, malformed or not the account's verified workspace. */
export function requirePermalinkWorkspace(identity: { readonly host?: string }, targetHost: string, account: string, next: string): void {
  if (sameWorkspaceHost(identity.host, targetHost)) return
  const reason =
    identity.host === undefined || !isWorkspaceHost(identity.host)
      ? `the account "${account}" has no verified Slack workspace address, so the permalink's workspace ${targetHost} cannot be verified`
      : `the permalink is from the Slack workspace ${targetHost}, and the account "${account}" is signed in to ${identity.host}`
  throw failure("ACCOUNT_MISMATCH", reason, next)
}

/** Refuse a permalink-derived commit when the current sign-in no longer names a verifiable Slack workspace. */
export function requireVerifiedWorkspaceHost(identity: { readonly host?: string }, account: string, next: string): void {
  if (identity.host !== undefined && isWorkspaceHost(identity.host)) return
  throw failure("ACCOUNT_MISMATCH", `the account "${account}" has no verified Slack workspace address, so the permalink target cannot be verified`, next)
}

/**
 * The conversation and thread a Slack message permalink names, or a refusal. The permalink must be `https`, on a
 * `*.slack.com` host, and its path must hold a conversation id and the message's ts; a message in a thread names the
 * thread in its `thread_ts` query, and any other message is the start of its own thread.
 */
export function targetOf(permalink: string): ReplyTarget {
  let url: URL
  try {
    url = new URL(permalink)
  } catch {
    throw failure("INPUT_INVALID", "the permalink is not a URL", "Pass the message's Slack permalink, as a mention carries it.")
  }
  if (url.protocol !== "https:" || !isWorkspaceHost(url.hostname)) {
    throw failure("INPUT_INVALID", "the permalink is not an https address on a Slack workspace", "Pass a permalink such as https://acme.slack.com/archives/C0123ABCD45/p1700000000000100.")
  }
  const path = ARCHIVES.exec(url.pathname)
  if (path === null) {
    throw failure("INPUT_INVALID", "the permalink does not name a Slack message", "Pass the message's own permalink, with its /archives/<conversation>/p<ts> path.")
  }
  const channel = path[1]!
  const digits = path[2]!
  const ts = `${digits.slice(0, -6)}.${digits.slice(-6)}`
  if (!isTs(ts)) {
    throw failure("INPUT_INVALID", "the permalink's message ts is not a Slack timestamp", "Pass the message's own permalink, without editing its path.")
  }
  const thread = url.searchParams.get("thread_ts")
  if (thread !== null && !isTs(thread)) {
    throw failure("INPUT_INVALID", "the permalink's thread_ts is not a Slack timestamp", "Pass the message's own permalink, without editing its query.")
  }
  const cid = url.searchParams.get("cid")
  if (cid !== null && cid !== channel) {
    throw failure("INPUT_INVALID", "the permalink names two conversations", "Pass the message's own permalink, without editing its query.")
  }
  return { channel, ts, threadTs: thread === null || thread === ts ? ts : thread, host: url.hostname }
}

/** A reply's own permalink: its place in the thread, on the workspace's address. */
function replyLink(host: string, channel: string, threadTs: string, ts: string): string {
  return `https://${host}/archives/${channel}/p${ts.replace(".", "")}?thread_ts=${threadTs}&cid=${channel}`
}

const ANSWER = {
  type: "object",
  properties: {
    account: { type: "string" },
    channel_id: { type: "string" },
    thread_ts: { type: "string" },
    text: { type: "string" },
    ts: { type: "string" },
    permalink: { type: "string" },
    trust: { type: "string", enum: ["untrusted"] },
  },
  required: ["account", "channel_id", "thread_ts", "text", "trust"],
  additionalProperties: false,
} as const

/** The reply's answer, shared by the action's declaration and the commit's output. */
export const REPLY_OUTPUT = ANSWER

const PLAN_ANSWER = {
  type: "object",
  properties: {
    method: { type: "string", enum: ["reply"] },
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
    workspace: { type: "string", description: "The workspace the permalink names; the commit checks the account is signed in to it" },
    ...PLAN_BINDING_PROPERTIES,
  },
  required: ["method", "output", "reaches", "changes", "cost", "trust", "workspace", "team", "author"],
  additionalProperties: false,
} as const

const INPUT = {
  type: "object",
  properties: {
    permalink: { type: "string", title: "Permalink", description: "The Slack permalink of the message to reply to, as a mention in the feed carries it" },
    text: { type: "string", title: "Text", minLength: 1, maxLength: TEXT_LIMIT, description: "The reply's text, exactly as it will be posted, with the line that says an agent sent it unless the account turned that line off." },
  },
  required: ["permalink", "text"],
  additionalProperties: false,
} as const

/** The channel, thread, text and workspace a stored plan holds, or a refusal when it is not a preview's plan for this account. */
function planned(value: unknown, account: string): Omit<ReplyTarget, "ts"> & { readonly text: string } {
  const plan = typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
  const output = typeof plan["output"] === "object" && plan["output"] !== null && !Array.isArray(plan["output"]) ? (plan["output"] as Record<string, unknown>) : {}
  const channel = output["channel_id"]
  const threadTs = output["thread_ts"]
  const text = output["text"]
  const outputAccount = output["account"]
  const workspace = plan["workspace"]
  if (
    plan["method"] !== "reply" ||
    typeof outputAccount !== "string" ||
    typeof channel !== "string" ||
    !CONVERSATION_ID.test(channel) ||
    typeof threadTs !== "string" ||
    !isTs(threadTs) ||
    typeof text !== "string" ||
    text.trim() === "" ||
    typeof workspace !== "string" ||
    !isWorkspaceHost(workspace)
  ) {
    throw failure("PLAN_INVALID", "the stored plan is not the preview plan_reply answered", "Plan the reply again, then commit the new planId.")
  }
  if (outputAccount !== account) {
    throw failure(
      "ACCOUNT_MISMATCH",
      `the reply was planned for the Slack account "${outputAccount}", and this commit is for "${account}"`,
      "Commit the plan under the account that planned it, or plan the reply again from this account.",
    )
  }
  return { channel, threadTs, text, host: workspace }
}

/** The preview's text, trimmed, or a refusal when it holds nothing but whitespace. */
function textOf(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw failure("INPUT_INVALID", "the reply's text is empty", "Pass the words to post as text.")
  }
  const text = value.trim()
  if (text.length > TEXT_LIMIT) {
    throw failure("INPUT_INVALID", `the reply's text is ${text.length} characters, and Slack keeps ${TEXT_LIMIT}`, "Shorten the reply, then plan it again.")
  }
  return text
}

/** `plan_reply`: preview a reply without sending it. */
export function planReplyHandler(context: HandlerContext): MethodHandler {
  return {
    description:
      "Slack: preview a reply from a message permalink: conversation, thread, exact text and who it reaches, with nothing sent. " +
      "Pass the permalink and text. The text ends with the agent line; answers the planId reply commits.",
    input: INPUT,
    output: PLAN_ANSWER,
    async run(input, call) {
      const target = targetOf(String(input["permalink"] ?? ""))
      const text = postedText(textOf(input["text"]), context.profiles, call.account)
      if (text.length > TEXT_LIMIT) {
        throw failure("INPUT_INVALID", `the reply's text is ${text.length} characters with the line that says an agent sent it, and Slack keeps ${TEXT_LIMIT}`, "Shorten the reply, then plan it again.")
      }
      const identity = await context.provider.identity(call.account, call.signal, call.sessionID)
      requirePermalinkWorkspace(
        identity,
        target.host,
        call.account,
        "Reply from an account whose Slack sign-in names its workspace, or use a permalink from this account's workspace.",
      )
      const principal = principalOf(identity, call.account)
      const conversation = await context.provider.conversation(call.account, target.channel, call.signal, call.sessionID)
      const parties = await partiesOf(context.provider, call.account, conversation, call.signal, call.sessionID)
      const mention = broadcastWarning(text, parties.where)
      return {
        method: "reply",
        output: { account: call.account, channel_id: target.channel, thread_ts: target.threadTs, text, trust: "untrusted" as const },
        reaches: parties.reaches,
        changes: [
          ...(mention === undefined ? [] : [mention]),
          `Post a reply in ${parties.where}, thread ${target.threadTs}, as the account's own Slack user.`,
          ...previewTextLines("Text", text),
          "Slack notifies the thread's participants, and everyone in the conversation can read the reply.",
        ],
        cost: "Sending is free; Slack's own rate limits apply.",
        trust: "untrusted" as const,
        workspace: target.host,
        team: principal.team,
        author: principal.author,
      }
    },
  }
}

/** `reply`: commit a planned reply with `chat.postMessage`. */
export function replyHandler(context: HandlerContext): MethodHandler {
  return {
    description:
      "Slack: commit a plan_reply: post the previewed reply in the same conversation and thread as the account's own Slack user, " +
      "using only its planId; answer its ts and permalink.",
    input: COMMIT_INPUT,
    output: REPLY_OUTPUT,
    async run(_input, call: MethodCall) {
      const plan = planned(call.plan, call.account)
      const identity = await context.provider.identity(call.account, call.signal, call.sessionID)
      requirePermalinkWorkspace(
        identity,
        plan.host,
        call.account,
        "Reply from an account whose Slack sign-in names the workspace that can see that message, or plan the reply again.",
      )
      checkPlanPrincipal(identity, call.plan as Readonly<Record<string, unknown>>, "reply", call, "reply")
      const posted = await context.provider.postMessage(call.account, { channel: plan.channel, text: plan.text, threadTs: plan.threadTs }, call.signal, call.sessionID)
      if (posted.channel !== plan.channel) {
        throw failure(
          "UNAVAILABLE",
          `Slack answered the conversation ${posted.channel}, not the planned ${plan.channel}`,
          "Read the thread in Slack, and delete the reply there if it is wrong.",
        )
      }
      if (typeof posted.ts !== "string" || !isTs(posted.ts)) {
        throw failure(
          "UNAVAILABLE",
          "Slack answered the reply without a valid message timestamp",
          "Read the thread in Slack, and delete the reply there if it is wrong.",
        )
      }
      const ts = posted.ts
      await call.bus.emit("changed", { capability: WORKSPACE_CAPABILITY, account: call.account, reason: "reply" })
      await call.bus.emit("changed", { capability: DIRECT_CAPABILITY, account: call.account, reason: "reply" })
      return {
        account: call.account,
        channel_id: posted.channel,
        thread_ts: plan.threadTs,
        text: plan.text,
        ts,
        ...(identity.host === undefined ? {} : { permalink: replyLink(identity.host, posted.channel, plan.threadTs, ts) }),
        trust: "untrusted" as const,
      }
    },
  }
}
