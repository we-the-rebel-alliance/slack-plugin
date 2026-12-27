/**
 * `plan_send` and `send`: a message to one person or one channel, previewed and then committed (contract §8).
 *
 * The preview resolves the conversation itself. A person is addressed by their user id: the preview opens (or finds)
 * the direct message with `conversations.open`, then reads it back with `conversations.info` and refuses unless its one
 * other member is that person. A channel is addressed by its id and described with `conversations.info`. A direct
 * message's own `D…` id is never accepted, because an id remembered from earlier can belong to someone else. The
 * preview answers who the message reaches, the exact text and the files, and posts nothing. The text it shows, and the
 * commit posts, ends with the agent line, so the message says an agent sent it; an alias whose profile turns the line
 * off posts only its words.
 *
 * The commit takes only `{ planId }`. It posts exactly the planned text, and shares exactly the planned files, in the
 * planned conversation, after checking the account is still signed in to the workspace the preview resolved it in. The
 * conversation cannot change between the person's confirmation and the post.
 */
import { COMMIT_INPUT } from "@we-the-rebel-alliance/plugin-contract/register"
import type { MethodCall, MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import { failure } from "../errors.ts"
import type { PendingFile } from "../provider/types.ts"
import { postedText } from "./attribution.ts"
import type { HandlerContext } from "./index.ts"
import { DIRECT_CAPABILITY, WORKSPACE_CAPABILITY } from "./mark-read.ts"
import { CONVERSATION_ID, cut, isTs } from "./messages.ts"
import { broadcastWarning, describeFile, partiesOf, personParty, previewTextLines, type Parties } from "./parties.ts"
import { checkPlanPrincipal } from "./principal.ts"
import { TEXT_LIMIT } from "./reply.ts"

/** Who a message is addressed to: a person (`U…`, `W…`) or a channel (`C…`, `G…`). Never a direct message's `D…`. */
const RECIPIENT = /^[CGUW][A-Z0-9]{8,12}$/
/** A person's user id. */
const PERSON = /^[UW][A-Z0-9]{8,12}$/
/** A file Slack holds, uploaded and not yet shared: `F…`. */
const FILE_ID = /^F[A-Z0-9]{8,12}$/
/** The most files one message shares. */
const FILE_LIMIT = 10
/** The longest title a shared file takes. */
const TITLE_LIMIT = 255
/** A workspace id, `T…`, or a grid organisation's `E…`. */
const TEAM_ID = /^[TE][A-Z0-9]{2,20}$/
/** A Slack user id, `U…` or `W…`. */
const USER_ID = /^[UW][A-Z0-9]{2,20}$/

const FILES = {
  type: "array",
  minItems: 1,
  maxItems: FILE_LIMIT,
  items: {
    type: "object",
    properties: {
      id: { type: "string", title: "File id", pattern: FILE_ID.source, description: "The file's id, F…, from an upload this account made and has not shared" },
      title: { type: "string", title: "File title", minLength: 1, maxLength: TITLE_LIMIT, description: "The title the file is shared under" },
    },
    required: ["id"],
    additionalProperties: false,
  },
} as const

const ANSWER = {
  type: "object",
  properties: {
    account: { type: "string" },
    to: { type: "string" },
    channel_id: { type: "string" },
    text: { type: "string" },
    files: FILES,
    ts: { type: "string" },
    permalink: { type: "string" },
    trust: { type: "string", enum: ["untrusted"] },
  },
  required: ["account", "to", "text", "trust"],
  additionalProperties: false,
} as const

/** The send's answer, shared by the action's declaration, the preview's output and the commit's output. */
export const SEND_OUTPUT = ANSWER

/** The input both the action and the preview take. */
export const SEND_INPUT = {
  type: "object",
  properties: {
    to: {
      type: "string",
      title: "Recipient",
      pattern: RECIPIENT.source,
      description:
        "Who the message is for: one person's user id (U…, W…), looked up now, or a channel id (C…, G…). A direct message's D… id is refused: address the person instead.",
    },
    text: { type: "string", title: "Text", minLength: 1, maxLength: TEXT_LIMIT, description: "The message's text, exactly as it will be posted, with the line that says an agent sent it unless the account turned that line off." },
    files: { ...FILES, title: "Files", description: "Files this account uploaded and has not shared, to share with the message" },
  },
  required: ["to", "text"],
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
    method: { type: "string", enum: ["send"] },
    output: ANSWER,
    reaches: { type: "array", minItems: 1, maxItems: 20, items: PARTY },
    changes: { type: "array", maxItems: 20, items: { type: "string", minLength: 1, maxLength: 500 } },
    cost: { type: "string" },
    trust: { type: "string", enum: ["untrusted"] },
    team: { type: "string", description: "The verified Slack workspace the conversation was resolved in; the commit checks the account is still signed in to it" },
    author: { type: "string", description: "The verified Slack user who planned the message; the commit checks the account is still signed in as that user" },
  },
  required: ["method", "output", "reaches", "changes", "cost", "trust", "team", "author"],
  additionalProperties: false,
} as const

/** What a stored plan holds: the recipient, optional resolved channel, the words, the files, the workspace and the Slack user. */
interface SendPlan {
  readonly to: string
  readonly channel?: string
  readonly text: string
  readonly files: readonly PendingFile[]
  readonly team: string
  readonly author: string
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)

/** The message's text, trimmed, or a refusal when it holds nothing but whitespace or more than Slack keeps. */
function textOf(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") throw failure("INPUT_INVALID", "the message's text is empty", "Pass the words to post as text.")
  const text = value.trim()
  if (text.length > TEXT_LIMIT) throw failure("INPUT_INVALID", `the message's text is ${text.length} characters, and Slack keeps ${TEXT_LIMIT}`, "Shorten the message, then plan it again.")
  return text
}

/** Who the message is addressed to, or a refusal that says how to address a person. */
function recipientOf(value: unknown): string {
  if (typeof value === "string" && /^D[A-Z0-9]{8,12}$/.test(value)) {
    throw failure(
      "INPUT_INVALID",
      "to names a direct message's own id, which can belong to someone other than the person meant",
      "Look the person up now with Slack's user search, then pass their user id (U…) as to.",
    )
  }
  if (typeof value !== "string" || !RECIPIENT.test(value)) {
    throw failure("INPUT_INVALID", "to is not a user id or a channel id", "Pass one person's user id (U…, W…) or a channel id (C…, G…).")
  }
  return value
}

/** The files to share, each once, or a refusal. Absent means none. */
function filesOf(value: unknown): readonly PendingFile[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length === 0 || value.length > FILE_LIMIT) {
    throw failure("INPUT_INVALID", `files is not a list of 1 to ${FILE_LIMIT} files`, "Pass each file's id, F…, or leave files out.")
  }
  const seen = new Set<string>()
  return value.map((item) => {
    const id = isRecord(item) ? item["id"] : undefined
    const title = isRecord(item) ? item["title"] : undefined
    if (typeof id !== "string" || !FILE_ID.test(id)) throw failure("INPUT_INVALID", "a file's id is not a Slack file id", "Pass the id, F…, that the upload answered.")
    if (seen.has(id)) throw failure("INPUT_INVALID", `the file ${id} is listed twice`, "List each file once.")
    seen.add(id)
    if (title !== undefined && (typeof title !== "string" || title.trim() === "" || title.length > TITLE_LIMIT)) {
      throw failure("INPUT_INVALID", `the file ${id}'s title is not 1 to ${TITLE_LIMIT} characters`, "Shorten the title, or leave it out.")
    }
    return typeof title === "string" ? { id, title: title.trim() } : { id }
  })
}

/** The plan a preview stored, or a refusal when it is not one `plan_send` answered for this account. */
function planned(value: unknown, account: string): SendPlan {
  const plan = isRecord(value) ? value : {}
  const output = isRecord(plan["output"]) ? plan["output"] : {}
  const to = output["to"]
  const channel = output["channel_id"]
  const text = output["text"]
  const outputAccount = output["account"]
  const team = plan["team"]
  const author = plan["author"]
  const refuse = () => failure("PLAN_INVALID", "the stored plan is not the preview plan_send answered", "Plan the message again, then commit the new planId.")
  if (
    plan["method"] !== "send" ||
    typeof outputAccount !== "string" ||
    typeof to !== "string" ||
    !RECIPIENT.test(to) ||
    (PERSON.test(to)
      ? channel !== undefined && (typeof channel !== "string" || !CONVERSATION_ID.test(channel) || !channel.startsWith("D"))
      : typeof channel !== "string" || !CONVERSATION_ID.test(channel) || channel !== to) ||
    typeof text !== "string" ||
    text.trim() === "" ||
    typeof team !== "string" ||
    !TEAM_ID.test(team) ||
    typeof author !== "string" ||
    !USER_ID.test(author)
  ) {
    throw refuse()
  }
  if (outputAccount !== account) {
    throw failure(
      "ACCOUNT_MISMATCH",
      `the message was planned for the Slack account "${outputAccount}", and this commit is for "${account}"`,
      "Commit the plan under the account that planned it, or plan the message again from this account.",
    )
  }
  let files: readonly PendingFile[]
  try {
    files = filesOf(output["files"])
  } catch {
    throw refuse()
  }
  return { to, ...(typeof channel === "string" ? { channel } : {}), text, files, team, author }
}

/** A top-level message's permalink, on the workspace's address. */
const messageLink = (host: string, channel: string, ts: string): string => `https://${host}/archives/${channel}/p${ts.replace(".", "")}`

/** `plan_send`: resolve the conversation and preview the message without sending it. */
export function planSendHandler(context: HandlerContext): MethodHandler {
  return {
    description:
      "Slack: preview a message to one person by user id (U…) or one channel id (C…): who it reaches, conversation, exact text and files, " +
      "with nothing sent. A D… id is refused. The text ends with the agent line; answers the planId send commits.",
    input: SEND_INPUT,
    output: PLAN_ANSWER,
    async run(input, call: MethodCall) {
      const to = recipientOf(input["to"])
      const text = postedText(textOf(input["text"]), context.profiles, call.account)
      if (text.length > TEXT_LIMIT) {
        throw failure("INPUT_INVALID", `the message's text is ${text.length} characters with the line that says an agent sent it, and Slack keeps ${TEXT_LIMIT}`, "Shorten the message, then plan it again.")
      }
      const files = filesOf(input["files"])
      const { provider } = context
      const identity = await provider.identity(call.account, call.signal, call.sessionID)
      let channel: string | undefined
      let parties: Parties
      if (PERSON.test(to)) {
        const person = await personParty(provider, call.account, to, call.signal, call.sessionID)
        if (person.deleted) throw failure("INPUT_INVALID", `the Slack account ${to} is deactivated`, "Ask who to write to instead.")
        // Do not call `conversations.open` in a read preview; the commit opens and verifies the direct message.
        parties = person
      } else {
        const found = await provider.conversation(call.account, to, call.signal, call.sessionID)
        if (found.kind === "im") throw failure("INPUT_INVALID", `${to} is a direct message`, "Pass the person's user id (U…) as to.")
        if (found.archived) throw failure("INPUT_INVALID", `the conversation ${to} is archived`, "Ask where to post instead.")
        channel = found.id
        parties = await partiesOf(provider, call.account, found, call.signal, call.sessionID)
      }
      const mention = broadcastWarning(text, parties.where)
      const fileDescriptions = files.length === 0 ? [] : await Promise.all(files.map((file) => describeFile(provider, call.account, file, call.signal, call.sessionID)))
      const changes = [
        ...(mention === undefined ? [] : [mention]),
        `Post the message in ${parties.where}, as the account's own Slack user.`,
        ...(fileDescriptions.length === 0 ? [] : [cut(`Share ${fileDescriptions.length === 1 ? "the file" : `${fileDescriptions.length} files`} with it: ${fileDescriptions.join(", ")}.`, 500)]),
        ...previewTextLines("Text", text),
        "Everyone it reaches is notified and can read it. slack.delete can remove it later, but someone may already have read it.",
      ]
      return {
        method: "send",
        output: { account: call.account, to, ...(channel === undefined ? {} : { channel_id: channel }), text, ...(files.length === 0 ? {} : { files }), trust: "untrusted" as const },
        reaches: parties.reaches,
        changes,
        cost: "Sending is free; Slack's own rate limits apply.",
        trust: "untrusted" as const,
        team: identity.teamId,
        author: identity.userId,
      }
    },
  }
}

/** `send`: commit a planned message with `chat.postMessage`, or `files.completeUploadExternal` when it shares files. */
export function sendHandler(context: HandlerContext): MethodHandler {
  return {
    description:
      "Slack: commit a plan_send: post its previewed message and files in the resolved conversation as the account's own Slack user, " +
      "using only its planId; answer ts and permalink.",
    input: COMMIT_INPUT,
    output: SEND_OUTPUT,
    async run(_input, call: MethodCall) {
      const plan = planned(call.plan, call.account)
      const identity = await context.provider.identity(call.account, call.signal, call.sessionID)
      checkPlanPrincipal(identity, call.plan as Readonly<Record<string, unknown>>, "send", call, "message")
      let channel = plan.channel
      if (PERSON.test(plan.to)) {
        const opened = await context.provider.openDirect(call.account, plan.to, call.signal, call.sessionID)
        const found = await context.provider.conversation(call.account, opened.channel, call.signal, call.sessionID)
        if ((opened.user !== undefined && opened.user !== plan.to) || found.kind !== "im" || found.user !== plan.to) {
          throw failure("UNAVAILABLE", `Slack opened a conversation that is not the direct message with ${plan.to}`, "Nothing was sent. Try again; if it keeps failing, read the plugin's status.")
        }
        if (channel !== undefined && found.id !== channel) {
          throw failure("UNAVAILABLE", `Slack opened ${found.id}, not the planned direct message ${channel}`, "Nothing was sent. Plan the message again.")
        }
        channel = found.id
      }
      if (channel === undefined) {
        throw failure("PLAN_INVALID", "the stored plan names no conversation to post to", "Plan the message again, then commit the new planId.")
      }
      const posted =
        plan.files.length === 0
          ? await context.provider.postMessage(call.account, { channel, text: plan.text }, call.signal, call.sessionID)
          : await context.provider.shareFiles(call.account, { channel, text: plan.text, files: plan.files }, call.signal, call.sessionID)
      if (posted.channel !== channel) {
        throw failure("UNAVAILABLE", `Slack answered the conversation ${posted.channel}, not the planned ${channel}`, "Read the conversation in Slack, and delete the message there if it is wrong.")
      }
      await call.bus.emit("changed", { capability: WORKSPACE_CAPABILITY, account: call.account, reason: "send" })
      await call.bus.emit("changed", { capability: DIRECT_CAPABILITY, account: call.account, reason: "send" })
      const ts = posted.ts !== undefined && isTs(posted.ts) ? posted.ts : undefined
      return {
        account: call.account,
        to: plan.to,
        channel_id: channel,
        text: plan.text,
        ...(plan.files.length === 0 ? {} : { files: plan.files }),
        ...(ts === undefined ? {} : { ts }),
        ...(ts === undefined || identity.host === undefined ? {} : { permalink: messageLink(identity.host, channel, ts) }),
        trust: "untrusted" as const,
      }
    },
  }
}
