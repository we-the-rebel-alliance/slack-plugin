/**
 * `plan_schedule` and `schedule`: post a message at a future time, previewed and then committed (contract §8).
 *
 * The preview resolves the conversation the way `plan_send` does (a person by their user id through
 * `conversations.open`, a channel by its id through `conversations.info`), shows who it reaches, the exact text and the
 * time, and schedules nothing. The text ends with the line that says an agent sent it, as a send's does, so the person
 * approving sees exactly what will be posted; an alias whose profile turns that line off schedules only its words.
 *
 * The commit takes only `{ planId }`: it schedules the previewed text with `chat.scheduleMessage` at the planned time,
 * in the planned conversation, after checking the account is still signed in to the workspace the preview resolved it
 * in. Slack posts the message at `post_at`, so this is `notify`.
 */
import { COMMIT_INPUT } from "@we-the-rebel-alliance/plugin-contract/register"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import type { MethodCall, MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import { SCHEDULE_AHEAD_SECONDS } from "../defaults.ts"
import { failure } from "../errors.ts"
import { postedText } from "./attribution.ts"
import type { HandlerContext } from "./index.ts"
import { DIRECT_CAPABILITY, WORKSPACE_CAPABILITY } from "./mark-read.ts"
import { CONVERSATION_ID, isTs } from "./messages.ts"
import { broadcastWarning, partiesOf, personParty, previewTextLines, type Parties } from "./parties.ts"
import { plannedFor, previewSchema } from "./preview.ts"
import { checkPlanPrincipal } from "./principal.ts"
import { TEXT_LIMIT } from "./reply.ts"

/** Who a message is addressed to: a person (`U…`, `W…`) or a channel (`C…`, `G…`). Never a direct message's `D…`. */
const RECIPIENT = /^[CGUW][A-Z0-9]{8,12}$/
/** A person's user id. */
const PERSON = /^[UW][A-Z0-9]{8,12}$/
/** A workspace id, `T…`, or a grid organisation's `E…`. */
const TEAM_ID = /^[TE][A-Z0-9]{2,20}$/
/** A Slack user id, `U…` or `W…`. */
const USER_ID = /^[UW][A-Z0-9]{2,20}$/
/** The most seconds ahead Slack schedules a message: 120 days. */
const AHEAD_LIMIT = SCHEDULE_AHEAD_SECONDS
const AHEAD_DAYS = AHEAD_LIMIT / (24 * 60 * 60)

const ANSWER: JsonSchema = {
  type: "object",
  properties: {
    account: { type: "string" },
    to: { type: "string" },
    channel_id: { type: "string" },
    text: { type: "string" },
    post_at: { type: "integer" },
    scheduled_id: { type: "string" },
    ts: { type: "string" },
    trust: { type: "string", enum: ["untrusted"] },
  },
  required: ["account", "to", "text", "post_at", "trust"],
  additionalProperties: false,
}

/** The schedule's answer, shared by the action's declaration and the commit's output. */
export const SCHEDULE_OUTPUT = ANSWER

/** The input both the action and the preview take. */
const SCHEDULE_INPUT: JsonSchema = {
  type: "object",
  properties: {
    to: {
      type: "string",
      title: "Recipient",
      pattern: RECIPIENT.source,
      description:
        "Who the message is for: one person's user id (U…, W…), looked up now, or a channel id (C…, G…). A direct message's D… id is refused: address the person instead.",
    },
    text: {
      type: "string",
      title: "Text",
      minLength: 1,
      maxLength: TEXT_LIMIT,
      description: "The message's text, exactly as it will be posted, with the line that says an agent sent it unless the account turned that line off.",
    },
    post_at: {
      type: "integer",
      title: "Post at",
      minimum: 1,
      description: "When Slack posts the message, as a Unix time in seconds, in the future and at most 120 days ahead.",
    },
  },
  required: ["to", "text", "post_at"],
  additionalProperties: false,
}

/** The preview's input. */
export const SCHEDULE_PLAN_INPUT = SCHEDULE_INPUT

const PLAN_ANSWER = previewSchema("schedule", ANSWER, {
  reaches: true,
  extra: {
    team: { type: "string", description: "The verified Slack workspace the conversation was resolved in; the commit checks the account is still signed in to it" },
    author: { type: "string", description: "The verified Slack user who planned the message; the commit checks the account is still signed in as that user" },
  },
})

/** What a stored plan holds: the recipient, optional resolved channel, the words, the time, the workspace and the Slack user. */
interface SchedulePlan {
  readonly to: string
  readonly channel?: string
  readonly text: string
  readonly postAt: number
  readonly team: string
  readonly author: string
}

/** The message's text, trimmed, or a refusal when it holds nothing or more than Slack keeps. */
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

/** When the message posts, as a Unix time in seconds, or a refusal when it is not a future time Slack accepts. */
function postAtOf(value: unknown, now: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw failure("INPUT_INVALID", "post_at is not a Unix time in seconds", "Pass a whole number of seconds since the epoch, in the future.")
  }
  if (value <= now) {
    throw failure("INPUT_INVALID", "post_at is not in the future", "Pass a time after now, as a Unix time in seconds.")
  }
  if (value - now > AHEAD_LIMIT) {
    throw failure("INPUT_INVALID", `post_at is more than ${AHEAD_DAYS} days ahead`, `Pass a time within the next ${AHEAD_DAYS} days, or use slack.send on the day.`)
  }
  return value
}

/** Recheck a stored plan's time at commit: it may have passed while waiting for approval. */
function plannedPostAtOf(postAt: number, now: number): number {
  if (postAt <= now) {
    throw failure("INPUT_INVALID", "the planned post_at is no longer in the future", "Plan the message again with a time after now.")
  }
  if (postAt - now > AHEAD_LIMIT) {
    throw failure("INPUT_INVALID", `the planned post_at is more than ${AHEAD_DAYS} days ahead`, `Plan the message again with a time within the next ${AHEAD_DAYS} days.`)
  }
  return postAt
}

/** The plan a stored value is, or a refusal naming the preview that should have answered it. */
function planned(value: unknown, account: string): SchedulePlan {
  const plan = plannedFor(value, "schedule", account)
  const output = plan["output"] as Readonly<Record<string, unknown>>
  const to = output["to"]
  const channel = output["channel_id"]
  const text = output["text"]
  const postAt = output["post_at"]
  const team = plan["team"]
  const author = plan["author"]
  if (
    typeof to !== "string" ||
    !RECIPIENT.test(to) ||
    (PERSON.test(to)
      ? channel !== undefined && (typeof channel !== "string" || !CONVERSATION_ID.test(channel) || !channel.startsWith("D"))
      : typeof channel !== "string" || !CONVERSATION_ID.test(channel) || channel !== to) ||
    typeof text !== "string" ||
    text.trim() === "" ||
    typeof postAt !== "number" ||
    !Number.isInteger(postAt) ||
    postAt < 1 ||
    typeof team !== "string" ||
    !TEAM_ID.test(team) ||
    typeof author !== "string" ||
    !USER_ID.test(author)
  ) {
    throw failure("PLAN_INVALID", "the stored plan is not the preview plan_schedule answered", "Plan the message again, then commit the new planId.")
  }
  return { to, ...(typeof channel === "string" ? { channel } : {}), text, postAt, team, author }
}

/** A time as one line, in the ISO 8601 form and in UTC, for the confirm screen. */
function atWords(postAt: number): string {
  return `${new Date(postAt * 1000).toISOString().replace(/\.\d{3}Z$/, "Z")} (UTC)`
}

/** `plan_schedule`: resolve the conversation and preview the scheduled message without scheduling it. */
export function planScheduleHandler(context: HandlerContext): MethodHandler {
  return {
    description:
      "Slack: preview a message for later to one person by user id (U…) or one channel id (C…), with text and post_at as a future " +
      "Unix time in seconds, up to 120 days ahead. A D… id is refused. The text ends with the agent line; nothing is scheduled. Answers the planId schedule commits.",
    input: SCHEDULE_PLAN_INPUT,
    output: PLAN_ANSWER,
    async run(input, call: MethodCall) {
      const to = recipientOf(input["to"])
      const text = postedText(textOf(input["text"]), context.profiles, call.account)
      if (text.length > TEXT_LIMIT) {
        throw failure("INPUT_INVALID", `the message's text is ${text.length} characters with the line that says an agent sent it, and Slack keeps ${TEXT_LIMIT}`, "Shorten the message, then plan it again.")
      }
      const postAt = postAtOf(input["post_at"], Math.floor(Date.parse(context.provider.asOf()) / 1000))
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
      return {
        method: "schedule",
        output: { account: call.account, to, ...(channel === undefined ? {} : { channel_id: channel }), text, post_at: postAt, trust: "untrusted" as const },
        reaches: parties.reaches,
        changes: [
          ...(mention === undefined ? [] : [mention]),
          `Schedule the message in ${parties.where} for ${atWords(postAt)}, as the account's own Slack user.`,
          ...previewTextLines("Text", text),
          "Slack posts it at that time, and everyone it reaches is notified. Delete the scheduled message in Slack before it posts; once posted, someone may already have read it.",
        ],
        cost: "Scheduling is free; Slack's own rate limits apply.",
        trust: "untrusted" as const,
        team: identity.teamId,
        author: identity.userId,
      }
    },
  }
}

/** `schedule`: commit a planned schedule with `chat.scheduleMessage`. */
export function scheduleHandler(context: HandlerContext): MethodHandler {
  return {
    description:
      "Slack: commit a plan_schedule: schedule its previewed message in the resolved conversation for the shown time as the account's own Slack user, " +
      "using only its planId; answer its id when Slack gives one.",
    input: COMMIT_INPUT,
    output: SCHEDULE_OUTPUT,
    async run(_input, call: MethodCall) {
      const plan = planned(call.plan, call.account)
      const identity = await context.provider.identity(call.account, call.signal, call.sessionID)
      checkPlanPrincipal(identity, call.plan as Readonly<Record<string, unknown>>, "schedule", call, "message")
      plannedPostAtOf(plan.postAt, Math.floor(Date.parse(context.provider.asOf()) / 1000))
      let channel = plan.channel
      if (PERSON.test(plan.to)) {
        const opened = await context.provider.openDirect(call.account, plan.to, call.signal, call.sessionID)
        const found = await context.provider.conversation(call.account, opened.channel, call.signal, call.sessionID)
        if ((opened.user !== undefined && opened.user !== plan.to) || found.kind !== "im" || found.user !== plan.to) {
          throw failure("UNAVAILABLE", `Slack opened a conversation that is not the direct message with ${plan.to}`, "Nothing was scheduled. Try again; if it keeps failing, read the plugin's status.")
        }
        if (channel !== undefined && found.id !== channel) {
          throw failure("UNAVAILABLE", `Slack opened ${found.id}, not the planned direct message ${channel}`, "Nothing was scheduled. Plan the message again.")
        }
        channel = found.id
      }
      if (channel === undefined) {
        throw failure("PLAN_INVALID", "the stored plan names no conversation to schedule in", "Plan the message again, then commit the new planId.")
      }
      plannedPostAtOf(plan.postAt, Math.floor(Date.parse(context.provider.asOf()) / 1000))
      const scheduled = await context.provider.scheduleMessage(
        call.account,
        { channel, text: plan.text, postAt: String(plan.postAt) },
        call.signal,
        call.sessionID,
      )
      if (scheduled.channel !== channel) {
        throw failure("UNAVAILABLE", `Slack answered the conversation ${scheduled.channel}, not the planned ${channel}`, "Read the conversation in Slack, and delete the scheduled message there if it is wrong.")
      }
      await call.bus.emit("changed", { capability: WORKSPACE_CAPABILITY, account: call.account, reason: "schedule" })
      await call.bus.emit("changed", { capability: DIRECT_CAPABILITY, account: call.account, reason: "schedule" })
      const ts = scheduled.ts !== undefined && isTs(scheduled.ts) ? scheduled.ts : undefined
      return {
        account: call.account,
        to: plan.to,
        channel_id: channel,
        text: plan.text,
        post_at: plan.postAt,
        ...(scheduled.scheduledID === undefined ? {} : { scheduled_id: scheduled.scheduledID }),
        ...(ts === undefined ? {} : { ts }),
        trust: "untrusted" as const,
      }
    },
  }
}
