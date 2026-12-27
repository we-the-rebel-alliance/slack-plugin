/**
 * The preview-then-commit actions whose write is one of Slack's own MCP tools (contract §8).
 *
 * Each action here has a plan that validates and shows the change (including the content, field values, columns,
 * sections and any extra vendor fields, plus what is replaced or lost), and a commit that takes only `{ planId }` and
 * runs the alias's own Slack tool through the provider. The tool is Slack's: it holds the credential and the behaviour,
 * and the plugin is the one confirmation in front of it. A plan belongs to the method that made it and to the account
 * that confirmed it, so a commit never runs one account's change under another's. After the write the commit emits
 * `changed` for the workspace feed, because a client that shows the workspace re-reads it.
 *
 * Parameter names follow Slack's tools: `slack_create_canvas` takes `{ title, content }`, `slack_update_canvas` takes
 * `canvas_id` with `action` and `content` (and/or `sections`), `slack_create_list` takes `name` and optionally
 * `description` and `columns`, `slack_update_list` takes `list_id` and optionally `name`, `description` and `columns`,
 * `slack_add_list_record` takes `columns`, `slack_update_list_record` takes `updated_columns`, and
 * `slack_get_file_upload_url` takes `content_length`. Where Slack's tool may accept extra vendor fields (for example
 * canvas sections, list column updates or group direct messages), the action accepts an optional `extra` object and
 * shows it word by word in the preview.
 */
import { COMMIT_INPUT } from "@we-the-rebel-alliance/plugin-contract/register"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import type { MethodCall, MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import { failure } from "../errors.ts"
import type { HandlerContext } from "./index.ts"
import { CHANNELS_CAPABILITY, WORKSPACE_CAPABILITY } from "./mark-read.ts"
import { cut } from "./messages.ts"
import { describeDocument, formatPeopleLine, labelUsers, previewExtraLines, previewJsonLines, previewTextLines } from "./parties.ts"
import { plannedFor, previewSchema } from "./preview.ts"
import { PLAN_BINDING_PROPERTIES, planBinding, verifyPlanPrincipal } from "./principal.ts"

/** A Slack canvas or list id: a file id `F…`, or a short alphanumeric identifier. */
const DOCUMENT_ID = /^[A-Za-z0-9_-]{6,64}$/
/** A person's Slack id. */
const USER_ID = /^[UW][A-Z0-9]{2,20}$/
/** The most people Slack invites when a channel is created. */
const MAX_USERS = 100
/** The most parties the contract's plan store keeps in `reaches`; a longer list is cut to this, never refused. */
const MAX_REACH = 20
/** The most characters a plan's `changes` line may carry (the contract's own limit). */
const MAX_CHANGE = 500
/** The single-edit types `slack_update_canvas` accepts beside its `sections` form. */
const CANVAS_ACTIONS = ["append", "prepend", "replace"] as const

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)

/** A one-line value an input names, or a refusal naming the field. */
function lineOf(input: Readonly<Record<string, unknown>>, key: string): string {
  const value = input[key]
  if (typeof value !== "string" || value.trim() === "") throw failure("INPUT_INVALID", `the ${key} is empty`, `Pass the ${key} the preview shows.`)
  return value.trim()
}

/** A one-line value an input names that must also match `pattern`, or a refusal naming the field and its shape. */
function idOf(input: Readonly<Record<string, unknown>>, key: string, pattern: RegExp, what: string, next: string): string {
  const value = input[key]
  const line = typeof value === "string" ? value.trim() : ""
  if (line === "" || !pattern.test(line)) throw failure("INPUT_INVALID", `the ${key} is not ${what}`, next)
  return line
}

/** Optional extra vendor fields passed through unchanged; refuses collisions with mapped top-level fields. */
function extraOf(input: Readonly<Record<string, unknown>>, reserved: readonly string[], tool: string): Readonly<Record<string, unknown>> | undefined {
  const value = input["extra"]
  if (value === undefined) return undefined
  if (!isRecord(value) || Object.keys(value).length === 0) {
    throw failure("INPUT_INVALID", "extra is not a non-empty object of vendor fields", `Pass additional fields for ${tool} as a non-empty object, or leave extra out.`)
  }
  const conflict = Object.keys(value).find((key) => reserved.includes(key))
  if (conflict !== undefined) {
    throw failure("INPUT_INVALID", `extra must not set ${conflict}, which this action manages directly`, `Pass ${conflict} as the action's own field, or remove it from extra.`)
  }
  return value
}

/** Optional non-empty list of objects (used for canvas sections and list column updates). */
function objectListOf(input: Readonly<Record<string, unknown>>, key: string): readonly Readonly<Record<string, unknown>>[] | undefined {
  const value = input[key]
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length === 0 || !value.every((entry) => isRecord(entry) && Object.keys(entry).length > 0)) {
    throw failure("INPUT_INVALID", `the ${key} are not a non-empty list of objects`, `Pass each entry in ${key} as an object, or leave ${key} out.`)
  }
  return value as readonly Readonly<Record<string, unknown>>[]
}

/** Build an MCP-backed action's output schema with optional preview detail fields. */
function toolAnswer(extra: Readonly<Record<string, JsonSchema>> = {}): JsonSchema {
  return {
    type: "object",
    properties: {
      account: { type: "string" },
      output: { type: "string" },
      result: {},
      done: { type: "boolean" },
      trust: { type: "string", enum: ["untrusted"] },
      ...extra,
    },
    required: ["account", "output", "done", "trust"],
    additionalProperties: false,
  }
}

const TOOL_ANSWER: JsonSchema = toolAnswer()

export const CHANNEL_CREATE_OUTPUT: JsonSchema = toolAnswer({
  name: { type: "string" },
  is_private: { type: "boolean" },
  users: { type: "array", items: { type: "string" } },
  extra: { type: "object", additionalProperties: true },
})

export const CANVAS_CREATE_OUTPUT: JsonSchema = toolAnswer({
  title: { type: "string" },
  content: { type: "string" },
})

export const CANVAS_UPDATE_OUTPUT: JsonSchema = toolAnswer({
  canvas_id: { type: "string" },
  action: { type: "string" },
  content: { type: "string" },
  sections: { type: "array", items: { type: "object", additionalProperties: true } },
  extra: { type: "object", additionalProperties: true },
})

export const LIST_CREATE_OUTPUT: JsonSchema = toolAnswer({
  name: { type: "string" },
  description: { type: "string" },
  columns: { type: "array", items: { type: "object", additionalProperties: true } },
})

export const LIST_UPDATE_OUTPUT: JsonSchema = toolAnswer({
  list_id: { type: "string" },
  name: { type: "string" },
  description: { type: "string" },
  columns: { type: "array", items: { type: "object", additionalProperties: true } },
  extra: { type: "object", additionalProperties: true },
})

export const LIST_RECORD_ADD_OUTPUT: JsonSchema = toolAnswer({
  list_id: { type: "string" },
  fields: { type: "object", additionalProperties: true },
})

export const LIST_RECORD_UPDATE_OUTPUT: JsonSchema = toolAnswer({
  list_id: { type: "string" },
  record_id: { type: "string" },
  fields: { type: "object", additionalProperties: true },
})

/** The preview fields each MCP-backed plan answers: its method, its output, its changes, its cost, its trust and its bound principal. */
const planAnswer = (method: string, output: JsonSchema, options: { reaches?: boolean } = {}): JsonSchema =>
  previewSchema(method, output, { ...(options.reaches === true ? { reaches: true } : {}), extra: PLAN_BINDING_PROPERTIES })

/** The plan a stored value is, or a refusal naming this action's preview. */
function planned(value: unknown, method: string, account: string): Readonly<Record<string, unknown>> {
  return plannedFor(value, method, account)
}

/** A string inside a plan, or a refusal. */
const planValue = (plan: Readonly<Record<string, unknown>>, key: string, method: string): string => {
  const value = plan[key]
  if (typeof value !== "string" || value.trim() === "") throw failure("PLAN_INVALID", `the stored plan is not the preview plan_${method} answered`, "Plan the change again, then commit the new planId.")
  return value
}

/** A string inside a plan that must also match `pattern`, or a refusal naming the field. */
const planIdent = (plan: Readonly<Record<string, unknown>>, key: string, method: string, pattern: RegExp, what: string): string => {
  const value = plan[key]
  if (typeof value !== "string" || !pattern.test(value)) throw failure("PLAN_INVALID", `the stored plan is not the preview plan_${method} answered: the ${key} is not ${what}`, "Plan the change again, then commit the new planId.")
  return value
}

/** A plan's people, each a Slack user id, or a refusal. */
const planPeople = (plan: Readonly<Record<string, unknown>>, method: string): readonly string[] => {
  const users = plan["users"]
  if (!Array.isArray(users) || !users.every((id): id is string => typeof id === "string" && USER_ID.test(id))) {
    throw failure("PLAN_INVALID", `the stored plan is not the preview plan_${method} answered: the users are not Slack user ids`, "Plan the change again, then commit the new planId.")
  }
  return users
}

/** An optional string inside a plan, or a refusal when it is present but not one. */
const planOptional = (plan: Readonly<Record<string, unknown>>, key: string, method: string): string | undefined => {
  const value = plan[key]
  if (value === undefined) return undefined
  if (typeof value !== "string" || value.trim() === "") throw failure("PLAN_INVALID", `the stored plan is not the preview plan_${method} answered: the ${key} is empty`, "Plan the change again, then commit the new planId.")
  return value.trim()
}

/** A plain object inside a plan, or a refusal. */
const planRecord = (plan: Readonly<Record<string, unknown>>, key: string, method: string): Readonly<Record<string, unknown>> => {
  const value = plan[key]
  if (!isRecord(value) || Object.keys(value).length === 0) throw failure("PLAN_INVALID", `the stored plan is not the preview plan_${method} answered`, "Plan the change again, then commit the new planId.")
  return value
}

/** An optional plain object inside a plan, or a refusal when present with another shape. */
const planOptionalRecord = (plan: Readonly<Record<string, unknown>>, key: string, method: string): Readonly<Record<string, unknown>> | undefined => {
  const value = plan[key]
  if (value === undefined) return undefined
  if (!isRecord(value) || Object.keys(value).length === 0) {
    throw failure("PLAN_INVALID", `the stored plan is not the preview plan_${method} answered: ${key} is not a non-empty object`, "Plan the change again, then commit the new planId.")
  }
  return value
}

/** An optional list of objects inside a plan, or a refusal when present with another shape. */
const planOptionalObjectList = (plan: Readonly<Record<string, unknown>>, key: string, method: string): readonly Readonly<Record<string, unknown>>[] | undefined => {
  const value = plan[key]
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length === 0 || !value.every((entry) => isRecord(entry) && Object.keys(entry).length > 0)) {
    throw failure("PLAN_INVALID", `the stored plan is not the preview plan_${method} answered: ${key} is not a non-empty list of objects`, "Plan the change again, then commit the new planId.")
  }
  return value as readonly Readonly<Record<string, unknown>>[]
}

/** A whole number of bytes inside a plan, or a refusal. */
const planLength = (plan: Readonly<Record<string, unknown>>, method: string): number => {
  const value = plan["length"]
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) throw failure("PLAN_INVALID", `the stored plan is not the preview plan_${method} answered: the length is not a positive whole number of bytes`, "Plan the change again, then commit the new planId.")
  return value
}

/** Run one of the alias's Slack tools for a stored plan, and answer what it said. */
async function commitTool(
  context: HandlerContext,
  call: MethodCall,
  method: string,
  tool: string,
  vendorInput: Readonly<Record<string, unknown>>,
  input: Readonly<Record<string, unknown>>,
): Promise<unknown> {
  const planId = typeof input["planId"] === "string" ? input["planId"] : ""
  if (planId === "") throw failure("PLAN_INVALID", `the ${method} commit carries no exact planId`, "Plan the change again, then commit the new planId.")
  const plan = planned(call.plan, method, call.account)
  await verifyPlanPrincipal(context, call, plan, method, method.replaceAll("_", " "))
  const answer = await context.provider.invoke(call.account, tool, vendorInput, call)
  if (answer.output === undefined && answer.text.trim() === "") {
    throw failure("UNAVAILABLE", `Slack's ${tool} answered nothing`, "Try again; if it keeps failing, read the plugin's status.")
  }
  await call.bus.emit("changed", { capability: WORKSPACE_CAPABILITY, account: call.account, reason: method })
  if (method === "channel_create") {
    await call.bus.emit("changed", { capability: CHANNELS_CAPABILITY, account: call.account, reason: method })
  }
  return { account: call.account, output: answer.text, ...(answer.output === undefined ? {} : { result: answer.output }), done: true, trust: "untrusted" as const }
}

/** The input both the action and the preview of a channel or group DM creation take. */
const CHANNEL_CREATE_INPUT: JsonSchema = {
  type: "object",
  properties: {
    name: { type: "string", title: "Channel name", minLength: 1, maxLength: 80, description: "The channel's name, without #, such as project-updates; optional when extra opens a group direct message" },
    is_private: { type: "boolean", title: "Private", description: "Create a private channel; a public one when false or left out" },
    users: {
      type: "array",
      title: "People",
      minItems: 1,
      maxItems: MAX_USERS,
      items: { type: "string", pattern: USER_ID.source },
      description: "The people to invite, by user id (U… or W…); optional",
    },
    extra: {
      type: "object",
      title: "Extra vendor fields",
      description: "Additional fields for Slack's slack_create_conversation tool (such as group direct message options), shown word by word in the preview",
      additionalProperties: true,
    },
  },
  additionalProperties: false,
}

/** `plan_channel_create`: preview creating a channel or group direct message, without creating it. */
export function planChannelCreateHandler(context: HandlerContext): MethodHandler {
  return {
    description:
      "Slack: preview creating a channel or group direct message with a name, privacy, optional user ids and optional extra vendor fields. " +
      "Creates nothing; verifies workspace and user and answers the planId channel_create commits.",
    input: CHANNEL_CREATE_INPUT,
    output: planAnswer("channel_create", CHANNEL_CREATE_OUTPUT, { reaches: true }),
    async run(input, call: MethodCall) {
      const name = optionalLine(input, "name")
      const isPrivate = input["is_private"] === true
      const users = input["users"]
      if (users !== undefined && (!Array.isArray(users) || users.length < 1 || users.length > MAX_USERS || !users.every((id) => typeof id === "string" && USER_ID.test(id)))) {
        throw failure("INPUT_INVALID", "the people are not one to 100 Slack user ids", "Pass one to 100 user ids such as U0123ABCD45.")
      }
      const extra = extraOf(input, ["channel_name", "is_private", "user_ids"], "slack_create_conversation")
      if (name === undefined && extra === undefined && users === undefined) {
        throw failure("INPUT_INVALID", "the conversation names neither a channel name nor extra vendor fields", "Pass name, or pass group direct message fields in extra.")
      }
      const people = (users ?? []) as string[]
      const isGroupDm = extra?.["is_mpim"] === true || extra?.["conversation_type"] === "mpim" || (name === undefined && people.length > 0)
      const principal = await planBinding(context, call)
      const labelled = people.length === 0 ? [] : await labelUsers(context.provider, call.account, people, call.signal, call.sessionID)
      const firstLine = isGroupDm
        ? name === undefined
          ? "Create a group direct message, as the account's own Slack user."
          : cut(`Create a group direct message named ${name}, as the account's own Slack user.`, MAX_CHANGE)
        : name !== undefined
          ? cut(`Create a ${isPrivate ? "private" : "public"} channel named ${name}, as the account's own Slack user.`, MAX_CHANGE)
          : "Create a conversation with the extra Slack fields below, as the account's own Slack user."
      const invitePrefix = `Invite ${people.length === 1 ? "one person" : `${people.length} people`} to it: `
      return {
        method: "channel_create",
        output: {
          account: call.account,
          output: name ?? (isGroupDm ? "group direct message" : "conversation"),
          ...(name === undefined ? {} : { name }),
          is_private: isPrivate,
          ...(people.length === 0 ? {} : { users: people }),
          ...(extra === undefined ? {} : { extra }),
          done: true,
          trust: "untrusted" as const,
        },
        reaches: (labelled.length === 0
          ? [{ id: "slack:channel", label: cut(name === undefined ? "the new conversation" : `the new channel ${name}`, 200) }]
          : labelled.map((person) => ({ id: `slack:${person.id}`, ...(person.name === undefined ? {} : { label: person.label }) }))
        ).slice(0, MAX_REACH),
        changes: [
          firstLine,
          ...(labelled.length === 0 ? [] : [formatPeopleLine(invitePrefix, labelled, MAX_CHANGE)]),
          ...(extra === undefined ? [] : previewExtraLines(extra)),
          "Everyone invited gains access to the conversation, and Slack notifies them.",
        ],
        cost: "Creating a conversation is free; Slack's own rate limits apply.",
        trust: "untrusted" as const,
        ...(name === undefined ? {} : { name }),
        is_private: isPrivate,
        users: people,
        ...(extra === undefined ? {} : { extra }),
        team: principal.team,
        author: principal.author,
      }
    },
  }
}

/** `channel_create`: commit a planned channel or group direct message with Slack's create-conversation tool. */
export function channelCreateHandler(context: HandlerContext): MethodHandler {
  return {
    description: "Slack: commit a plan_channel_create: create its previewed channel or group direct message and invite its people as the account's own Slack user, using only its planId.",
    input: COMMIT_INPUT,
    output: CHANNEL_CREATE_OUTPUT,
    async run(input, call: MethodCall) {
      const plan = planned(call.plan, "channel_create", call.account)
      const name = planOptional(plan, "name", "channel_create")
      const people = planPeople(plan, "channel_create")
      const extra = planOptionalRecord(plan, "extra", "channel_create")
      if (name === undefined && extra === undefined && people.length === 0) {
        throw failure("PLAN_INVALID", "the stored plan is not the preview plan_channel_create answered: it names no channel name or extra fields", "Plan the change again, then commit the new planId.")
      }
      if (people.length > MAX_USERS) throw failure("PLAN_INVALID", "the stored plan invites more people than Slack takes", "Plan the change again with at most 100 people.")
      const vendorInput = {
        ...(extra ?? {}),
        ...(name === undefined ? {} : { channel_name: name }),
        ...(plan["is_private"] === true ? { is_private: true } : {}),
        ...(people.length === 0 ? {} : { user_ids: people }),
      }
      return commitTool(context, call, "channel_create", "slack_create_conversation", vendorInput, input)
    },
  }
}

/** The input both the action and the preview of a canvas creation take. */
const CANVAS_CREATE_INPUT: JsonSchema = {
  type: "object",
  properties: {
    title: { type: "string", title: "Title", minLength: 1, maxLength: 200, description: "The canvas's title" },
    content: { type: "string", title: "Content", minLength: 1, maxLength: 100000, description: "The canvas's content, as Markdown" },
  },
  required: ["title", "content"],
  additionalProperties: false,
}

/** `plan_canvas_create`: preview creating a canvas, without creating it. */
export function planCanvasCreateHandler(context: HandlerContext): MethodHandler {
  return {
    description:
      "Slack: preview creating a Slack canvas with a title and Markdown content, with nothing created. " +
      "Verifies workspace and user; answers the planId canvas_create commits.",
    input: CANVAS_CREATE_INPUT,
    output: planAnswer("canvas_create", CANVAS_CREATE_OUTPUT),
    async run(input, call: MethodCall) {
      const title = lineOf(input, "title")
      const content = lineOf(input, "content")
      const principal = await planBinding(context, call)
      return {
        method: "canvas_create",
        output: { account: call.account, output: title, title, content, done: true, trust: "untrusted" as const },
        changes: [
          cut(`Create a canvas titled "${title}", as the account's own Slack user.`, MAX_CHANGE),
          ...previewTextLines("Content", content),
          "Everyone who can read the place it is created in can read the canvas.",
        ],
        cost: "Creating a canvas is free; Slack's own rate limits apply.",
        trust: "untrusted" as const,
        title,
        content,
        team: principal.team,
        author: principal.author,
      }
    },
  }
}

/** `canvas_create`: commit a planned canvas with Slack's create-canvas tool. */
export function canvasCreateHandler(context: HandlerContext): MethodHandler {
  return {
    description: "Slack: commit a plan_canvas_create: create its previewed canvas as the account's own Slack user, using only its planId.",
    input: COMMIT_INPUT,
    output: CANVAS_CREATE_OUTPUT,
    async run(input, call: MethodCall) {
      const plan = planned(call.plan, "canvas_create", call.account)
      // `slack_create_canvas` declares `{ title, content }` and nothing else: a channel is never part of the request.
      return commitTool(context, call, "canvas_create", "slack_create_canvas", { title: planValue(plan, "title", "canvas_create"), content: planValue(plan, "content", "canvas_create") }, input)
    },
  }
}

/** The input both the action and the preview of a canvas update take. */
const CANVAS_UPDATE_INPUT: JsonSchema = {
  type: "object",
  properties: {
    canvas_id: { type: "string", title: "Canvas", pattern: DOCUMENT_ID.source, description: "The canvas's id, from a canvas read" },
    action: { type: "string", title: "Where", enum: [...CANVAS_ACTIONS], default: "append", description: "Where the Markdown goes: append to the end, prepend to the start, or replace the canvas" },
    content: { type: "string", title: "Content", minLength: 1, maxLength: 100000, description: "The Markdown to write into the canvas; optional when sections or extra are given" },
    sections: {
      type: "array",
      title: "Sections",
      minItems: 1,
      maxItems: 50,
      items: { type: "object", additionalProperties: true },
      description: "Edits to single canvas sections, as Slack's slack_update_canvas tool takes them",
    },
    extra: {
      type: "object",
      title: "Extra vendor fields",
      description: "Additional fields for Slack's slack_update_canvas tool, shown word by word in the preview",
      additionalProperties: true,
    },
  },
  required: ["canvas_id"],
  additionalProperties: false,
}

/** The single-edit action a canvas update names, defaulting to append as the tool's own default does. */
function canvasActionOf(value: unknown): (typeof CANVAS_ACTIONS)[number] {
  return typeof value === "string" && (CANVAS_ACTIONS as readonly string[]).includes(value) ? (value as (typeof CANVAS_ACTIONS)[number]) : "append"
}

/** `plan_canvas_update`: preview writing to a canvas or editing its sections, without changing it. */
export function planCanvasUpdateHandler(context: HandlerContext): MethodHandler {
  return {
    description:
      "Slack: preview writing Markdown, section edits or extra vendor fields to an existing canvas, with nothing changed. " +
      "Verifies workspace and user; answers the planId canvas_update commits.",
    input: CANVAS_UPDATE_INPUT,
    output: planAnswer("canvas_update", CANVAS_UPDATE_OUTPUT),
    async run(input, call: MethodCall) {
      const canvas = idOf(input, "canvas_id", DOCUMENT_ID, "a canvas id", "Pass a canvas id such as F0123ABCD45, from a canvas read.")
      const rawAction = input["action"]
      if (rawAction !== undefined && (typeof rawAction !== "string" || !(CANVAS_ACTIONS as readonly string[]).includes(rawAction))) {
        throw failure("INPUT_INVALID", "the canvas update's action is not append, prepend or replace", "Pass append, prepend or replace, or leave it out to append.")
      }
      const action = canvasActionOf(rawAction)
      const content = optionalLine(input, "content")
      const sections = objectListOf(input, "sections")
      const extra = extraOf(input, ["canvas_id", "action", "content", "sections"], "slack_update_canvas")
      if (content === undefined && sections === undefined && extra === undefined) {
        throw failure("INPUT_INVALID", "the canvas update names no content, sections or extra fields", "Pass content, sections or extra vendor fields.")
      }
      const principal = await planBinding(context, call)
      const canvasLabel = await describeDocument(context.provider, call.account, canvas, call.signal, call.sessionID)
      const headline =
        content !== undefined && action === "replace"
          ? cut(`Replace ALL content of the canvas ${canvasLabel}: the existing content is LOST.`, MAX_CHANGE)
          : content !== undefined
            ? cut(`${action === "append" ? "Append content to" : "Prepend content to"} the canvas ${canvasLabel}, as the account's own Slack user.`, MAX_CHANGE)
            : sections !== undefined
              ? cut(`Edit ${sections.length} ${sections.length === 1 ? "section" : "sections"} of the canvas ${canvasLabel}: replaced or deleted section content is LOST.`, MAX_CHANGE)
              : cut(`Update the canvas ${canvasLabel} with extra Slack fields, as the account's own Slack user.`, MAX_CHANGE)
      return {
        method: "canvas_update",
        output: {
          account: call.account,
          output: canvas,
          canvas_id: canvas,
          ...(content === undefined ? {} : { action, content }),
          ...(sections === undefined ? {} : { sections }),
          ...(extra === undefined ? {} : { extra }),
          done: true,
          trust: "untrusted" as const,
        },
        changes: [
          headline,
          ...(content === undefined ? [] : previewTextLines("Content", content)),
          ...(sections === undefined ? [] : previewJsonLines("Sections", sections)),
          ...(extra === undefined ? [] : previewExtraLines(extra)),
          "Everyone who can read the canvas sees the new content.",
        ],
        cost: "Updating a canvas is free; Slack's own rate limits apply.",
        trust: "untrusted" as const,
        canvas_id: canvas,
        action,
        ...(content === undefined ? {} : { content }),
        ...(sections === undefined ? {} : { sections }),
        ...(extra === undefined ? {} : { extra }),
        team: principal.team,
        author: principal.author,
      }
    },
  }
}

/** `canvas_update`: commit a planned canvas update with Slack's update-canvas tool. */
export function canvasUpdateHandler(context: HandlerContext): MethodHandler {
  return {
    description: "Slack: commit a plan_canvas_update: write its previewed content or section edits to the same canvas as the account's own Slack user, using only its planId.",
    input: COMMIT_INPUT,
    output: CANVAS_UPDATE_OUTPUT,
    async run(input, call: MethodCall) {
      const plan = planned(call.plan, "canvas_update", call.account)
      const canvas = planIdent(plan, "canvas_id", "canvas_update", DOCUMENT_ID, "a canvas id")
      const action = canvasActionOf(plan["action"])
      const content = planOptional(plan, "content", "canvas_update")
      const sections = planOptionalObjectList(plan, "sections", "canvas_update")
      const extra = planOptionalRecord(plan, "extra", "canvas_update")
      if (content === undefined && sections === undefined && extra === undefined) {
        throw failure("PLAN_INVALID", "the stored plan is not the preview plan_canvas_update answered: it names no change", "Plan the change again, then commit the new planId.")
      }
      const vendorInput = {
        ...(extra ?? {}),
        canvas_id: canvas,
        ...(content === undefined ? {} : { action, content }),
        ...(sections === undefined ? {} : { sections }),
      }
      return commitTool(context, call, "canvas_update", "slack_update_canvas", vendorInput, input)
    },
  }
}

/** One column definition `slack_create_list` takes: a name and a type, with choices for a select. */
const COLUMN: JsonSchema = {
  type: "object",
  properties: {
    name: { type: "string", title: "Column", minLength: 1, maxLength: 200, description: "The column's display name" },
    type: {
      type: "string",
      title: "Type",
      enum: ["text", "rich_text", "number", "currency", "rating", "select", "multi_select", "date", "user", "checkbox", "email", "phone", "channel", "attachment"],
      description: "What the column holds",
    },
    options: { type: "object", title: "Choices", description: "For a select column: its allowed choices", additionalProperties: true },
  },
  required: ["name", "type"],
  additionalProperties: false,
}

/** The input both the action and the preview of a list creation take. */
const LIST_CREATE_INPUT: JsonSchema = {
  type: "object",
  properties: {
    name: { type: "string", title: "Name", minLength: 1, maxLength: 200, description: "The list's name" },
    description: { type: "string", title: "Description", minLength: 1, maxLength: 2000, description: "The list's description, as Markdown; optional" },
    columns: { type: "array", title: "Columns", maxItems: 50, items: COLUMN, description: "The list's columns, in order; optional" },
  },
  required: ["name"],
  additionalProperties: false,
}

/** A list's optional description, or a refusal when it is present but empty. */
function optionalLine(input: Readonly<Record<string, unknown>>, key: string): string | undefined {
  const value = input[key]
  if (value === undefined) return undefined
  if (typeof value !== "string" || value.trim() === "") throw failure("INPUT_INVALID", `the ${key} is empty`, `Pass a ${key}, or leave it out.`)
  return value.trim()
}

/** A list's optional columns, each a name and a type, or a refusal. */
function columnsOf(input: Readonly<Record<string, unknown>>): readonly Readonly<Record<string, unknown>>[] | undefined {
  const columns = input["columns"]
  if (columns === undefined) return undefined
  if (!Array.isArray(columns) || columns.length === 0 || !columns.every((column) => isRecord(column) && typeof column["name"] === "string" && column["name"].trim() !== "" && typeof column["type"] === "string" && column["type"].trim() !== "")) {
    throw failure("INPUT_INVALID", "the columns are not a non-empty list of a name and a type", "Pass each column's name and type, or leave columns out.")
  }
  return columns as readonly Readonly<Record<string, unknown>>[]
}

/** `plan_list_create`: preview creating a list, without creating it. */
export function planListCreateHandler(context: HandlerContext): MethodHandler {
  return {
    description:
      "Slack: preview creating a Slack list with a name, optional description and optional columns, with nothing created. " +
      "Verifies workspace and user; answers the planId list_create commits.",
    input: LIST_CREATE_INPUT,
    output: planAnswer("list_create", LIST_CREATE_OUTPUT),
    async run(input, call: MethodCall) {
      const name = lineOf(input, "name")
      const description = optionalLine(input, "description")
      const columns = columnsOf(input)
      const principal = await planBinding(context, call)
      return {
        method: "list_create",
        output: {
          account: call.account,
          output: name,
          name,
          ...(description === undefined ? {} : { description }),
          ...(columns === undefined ? {} : { columns }),
          done: true,
          trust: "untrusted" as const,
        },
        changes: [
          cut(`Create a list named "${name}", as the account's own Slack user.`, MAX_CHANGE),
          ...(description === undefined ? [] : previewTextLines("Description", description)),
          ...(columns === undefined ? [] : previewJsonLines("Columns", columns)),
          "Everyone who can read the place it is created in can read the list.",
        ],
        cost: "Creating a list is free; Slack's own rate limits apply.",
        trust: "untrusted" as const,
        name,
        ...(description === undefined ? {} : { description }),
        ...(columns === undefined ? {} : { columns }),
        team: principal.team,
        author: principal.author,
      }
    },
  }
}

/** `list_create`: commit a planned list with Slack's create-list tool. */
export function listCreateHandler(context: HandlerContext): MethodHandler {
  return {
    description: "Slack: commit a plan_list_create: create its previewed list as the account's own Slack user, using only its planId.",
    input: COMMIT_INPUT,
    output: LIST_CREATE_OUTPUT,
    async run(input, call: MethodCall) {
      const plan = planned(call.plan, "list_create", call.account)
      const name = planValue(plan, "name", "list_create")
      const description = planOptional(plan, "description", "list_create")
      const columns = plan["columns"]
      if (columns !== undefined && (!Array.isArray(columns) || columns.length === 0)) throw failure("PLAN_INVALID", "the stored plan is not the preview plan_list_create answered: the columns are empty", "Plan the change again, then commit the new planId.")
      const vendorInput = { name, ...(description === undefined ? {} : { description }), ...(columns === undefined ? {} : { columns }) }
      return commitTool(context, call, "list_create", "slack_create_list", vendorInput, input)
    },
  }
}

/** The input both the action and the preview of a list update take. */
const LIST_UPDATE_INPUT: JsonSchema = {
  type: "object",
  properties: {
    list_id: { type: "string", title: "List", pattern: DOCUMENT_ID.source, description: "The list's id, from a list read" },
    name: { type: "string", title: "Name", minLength: 1, maxLength: 200, description: "The list's new name; leave it out to keep the name" },
    description: { type: "string", title: "Description", minLength: 1, maxLength: 2000, description: "The list's new description, as Markdown; leave it out to keep the description" },
    columns: {
      type: "array",
      title: "Columns",
      minItems: 1,
      maxItems: 50,
      items: { type: "object", additionalProperties: true },
      description: "Columns to add, each with a name and a type; to change or delete columns, pass columns_to_update or columns_to_delete in extra",
    },
    extra: {
      type: "object",
      title: "Extra vendor fields",
      description: "Additional fields for Slack's slack_update_list tool, shown word by word in the preview",
      additionalProperties: true,
    },
  },
  required: ["list_id"],
  additionalProperties: false,
}

/** `plan_list_update`: preview renaming a list, replacing its description or changing its columns, without changing it. */
export function planListUpdateHandler(context: HandlerContext): MethodHandler {
  return {
    description:
      "Slack: preview renaming a Slack list, replacing its description, changing its columns or passing extra vendor fields, with nothing changed. " +
      "Verifies workspace and user; answers the planId list_update commits.",
    input: LIST_UPDATE_INPUT,
    output: planAnswer("list_update", LIST_UPDATE_OUTPUT),
    async run(input, call: MethodCall) {
      const list = idOf(input, "list_id", DOCUMENT_ID, "a list id", "Pass a list id such as F0123ABCD45, from a list read.")
      const name = optionalLine(input, "name")
      const description = optionalLine(input, "description")
      const columns = objectListOf(input, "columns")
      const extra = extraOf(input, ["list_id", "name", "description", "columns"], "slack_update_list")
      if (name === undefined && description === undefined && columns === undefined && extra === undefined) {
        throw failure("INPUT_INVALID", "the update names no change", "Pass a new name, a new description, columns, or extra vendor fields.")
      }
      const principal = await planBinding(context, call)
      const listLabel = await describeDocument(context.provider, call.account, list, call.signal, call.sessionID)
      return {
        method: "list_update",
        output: {
          account: call.account,
          output: list,
          list_id: list,
          ...(name === undefined ? {} : { name }),
          ...(description === undefined ? {} : { description }),
          ...(columns === undefined ? {} : { columns }),
          ...(extra === undefined ? {} : { extra }),
          done: true,
          trust: "untrusted" as const,
        },
        changes: [
          cut(`Update the list ${listLabel}, as the account's own Slack user.`, MAX_CHANGE),
          ...(name === undefined ? [] : [cut(`Rename it to "${name}".`, MAX_CHANGE)]),
          ...(description === undefined ? [] : ["Replace its description (the old description is LOST):", ...previewTextLines("Description", description)]),
          ...(columns === undefined ? [] : ["Add columns to it.", ...previewJsonLines("Columns", columns)]),
          ...(extra === undefined ? [] : previewExtraLines(extra)),
          "Everyone who can read the list sees the change.",
        ],
        cost: "Updating a list is free; Slack's own rate limits apply.",
        trust: "untrusted" as const,
        list_id: list,
        ...(name === undefined ? {} : { name }),
        ...(description === undefined ? {} : { description }),
        ...(columns === undefined ? {} : { columns }),
        ...(extra === undefined ? {} : { extra }),
        team: principal.team,
        author: principal.author,
      }
    },
  }
}

/** `list_update`: commit a planned list update with Slack's update-list tool. */
export function listUpdateHandler(context: HandlerContext): MethodHandler {
  return {
    description: "Slack: commit a plan_list_update: apply its previewed change to the same list as the account's own Slack user, using only its planId.",
    input: COMMIT_INPUT,
    output: LIST_UPDATE_OUTPUT,
    async run(input, call: MethodCall) {
      const plan = planned(call.plan, "list_update", call.account)
      const list = planIdent(plan, "list_id", "list_update", DOCUMENT_ID, "a list id")
      const name = planOptional(plan, "name", "list_update")
      const description = planOptional(plan, "description", "list_update")
      const columns = planOptionalObjectList(plan, "columns", "list_update")
      const extra = planOptionalRecord(plan, "extra", "list_update")
      if (name === undefined && description === undefined && columns === undefined && extra === undefined) {
        throw failure("PLAN_INVALID", "the stored plan is not the preview plan_list_update answered: it names no change", "Plan the change again, then commit the new planId.")
      }
      const vendorInput = {
        ...(extra ?? {}),
        list_id: list,
        ...(name === undefined ? {} : { name }),
        ...(description === undefined ? {} : { description }),
        ...(columns === undefined ? {} : { columns_to_add: columns }),
      }
      return commitTool(context, call, "list_update", "slack_update_list", vendorInput, input)
    },
  }
}

/** The input both the action and the preview of a list record addition take. */
const LIST_RECORD_ADD_INPUT: JsonSchema = {
  type: "object",
  properties: {
    list_id: { type: "string", title: "List", pattern: DOCUMENT_ID.source, description: "The list's id, from a list read" },
    fields: { type: "object", title: "Fields", description: "The record's fields, by column name, as Slack takes them", additionalProperties: true },
  },
  required: ["list_id", "fields"],
  additionalProperties: false,
}

/** `plan_list_record_add`: preview adding one record to a list, without adding it. */
export function planListRecordAddHandler(context: HandlerContext): MethodHandler {
  return {
    description:
      "Slack: preview adding one record to a Slack list, with nothing added. " +
      "Verifies workspace and user; answers the planId list_record_add commits.",
    input: LIST_RECORD_ADD_INPUT,
    output: planAnswer("list_record_add", LIST_RECORD_ADD_OUTPUT),
    async run(input, call: MethodCall) {
      const list = idOf(input, "list_id", DOCUMENT_ID, "a list id", "Pass a list id such as F0123ABCD45, from a list read.")
      const fields = input["fields"]
      if (!isRecord(fields) || Object.keys(fields).length === 0) throw failure("INPUT_INVALID", "the record names no fields", "Pass at least one field, by column name.")
      const principal = await planBinding(context, call)
      const listLabel = await describeDocument(context.provider, call.account, list, call.signal, call.sessionID)
      return {
        method: "list_record_add",
        output: { account: call.account, output: list, list_id: list, fields, done: true, trust: "untrusted" as const },
        changes: [
          cut(`Add one record to the list ${listLabel}, as the account's own Slack user.`, MAX_CHANGE),
          ...previewJsonLines("Fields", fields),
          "Everyone who can read the list sees the new record.",
        ],
        cost: "Adding a record is free; Slack's own rate limits apply.",
        trust: "untrusted" as const,
        list_id: list,
        fields,
        team: principal.team,
        author: principal.author,
      }
    },
  }
}

/** `list_record_add`: commit a planned record with Slack's add-list-record tool. */
export function listRecordAddHandler(context: HandlerContext): MethodHandler {
  return {
    description: "Slack: commit a plan_list_record_add: add its previewed record to the same list as the account's own Slack user, using only its planId.",
    input: COMMIT_INPUT,
    output: LIST_RECORD_ADD_OUTPUT,
    async run(input, call: MethodCall) {
      const plan = planned(call.plan, "list_record_add", call.account)
      // `slack_add_list_record` names the record's cells `columns`; the plugin's own field is `fields`.
      const vendorInput = { list_id: planIdent(plan, "list_id", "list_record_add", DOCUMENT_ID, "a list id"), columns: planRecord(plan, "fields", "list_record_add") }
      return commitTool(context, call, "list_record_add", "slack_add_list_record", vendorInput, input)
    },
  }
}

/** The input both the action and the preview of a list record update take. */
const LIST_RECORD_UPDATE_INPUT: JsonSchema = {
  type: "object",
  properties: {
    list_id: { type: "string", title: "List", pattern: DOCUMENT_ID.source, description: "The list's id, from a list read" },
    record_id: { type: "string", title: "Record", pattern: DOCUMENT_ID.source, description: "The record's id, from a list read" },
    fields: { type: "object", title: "Fields", description: "The record's new field values, by column name", additionalProperties: true },
  },
  required: ["list_id", "record_id", "fields"],
  additionalProperties: false,
}

/** `plan_list_record_update`: preview updating one record, without changing it. */
export function planListRecordUpdateHandler(context: HandlerContext): MethodHandler {
  return {
    description:
      "Slack: preview updating one Slack list record, with nothing changed. " +
      "Verifies workspace and user; answers the planId list_record_update commits.",
    input: LIST_RECORD_UPDATE_INPUT,
    output: planAnswer("list_record_update", LIST_RECORD_UPDATE_OUTPUT),
    async run(input, call: MethodCall) {
      const list = idOf(input, "list_id", DOCUMENT_ID, "a list id", "Pass a list id such as F0123ABCD45, from a list read.")
      const record = idOf(input, "record_id", DOCUMENT_ID, "a record id", "Pass a record id such as Rec0123ABCD4, from a list read.")
      const fields = input["fields"]
      if (!isRecord(fields) || Object.keys(fields).length === 0) throw failure("INPUT_INVALID", "the update names no fields", "Pass at least one field, by column name.")
      const principal = await planBinding(context, call)
      const listLabel = await describeDocument(context.provider, call.account, list, call.signal, call.sessionID)
      return {
        method: "list_record_update",
        output: { account: call.account, output: record, list_id: list, record_id: record, fields, done: true, trust: "untrusted" as const },
        changes: [
          cut(`Update the record ${record} in the list ${listLabel} (previous values of changed fields are replaced).`, MAX_CHANGE),
          ...previewJsonLines("Fields", fields),
          "Everyone who can read the list sees the new values.",
        ],
        cost: "Updating a record is free; Slack's own rate limits apply.",
        trust: "untrusted" as const,
        list_id: list,
        record_id: record,
        fields,
        team: principal.team,
        author: principal.author,
      }
    },
  }
}

/** `list_record_update`: commit a planned record update with Slack's update-list-record tool. */
export function listRecordUpdateHandler(context: HandlerContext): MethodHandler {
  return {
    description: "Slack: commit a plan_list_record_update: apply its previewed record change as the account's own Slack user, using only its planId.",
    input: COMMIT_INPUT,
    output: LIST_RECORD_UPDATE_OUTPUT,
    async run(input, call: MethodCall) {
      const plan = planned(call.plan, "list_record_update", call.account)
      // `slack_update_list_record` names the changed cells `updated_columns`; the plugin's own field is `fields`.
      const vendorInput = {
        list_id: planIdent(plan, "list_id", "list_record_update", DOCUMENT_ID, "a list id"),
        record_id: planIdent(plan, "record_id", "list_record_update", DOCUMENT_ID, "a record id"),
        updated_columns: planRecord(plan, "fields", "list_record_update"),
      }
      return commitTool(context, call, "list_record_update", "slack_update_list_record", vendorInput, input)
    },
  }
}

/** The input both the action and the preview of an upload-address request take. */
const FILE_UPLOAD_URL_INPUT: JsonSchema = {
  type: "object",
  properties: {
    filename: { type: "string", title: "Filename", minLength: 1, maxLength: 255, description: "The file's name, including its extension" },
    length: { type: "integer", title: "Size", minimum: 1, description: "The file's size in bytes" },
  },
  required: ["filename", "length"],
  additionalProperties: false,
}

/** `plan_file_upload_url`: preview requesting an upload address, without uploading. */
export function planFileUploadUrlHandler(context: HandlerContext): MethodHandler {
  return {
    description:
      "Slack: preview requesting an upload address for a named file, with nothing uploaded. " +
      "Verifies workspace and user; answers the planId file_upload_url commits.",
    input: FILE_UPLOAD_URL_INPUT,
    output: planAnswer("file_upload_url", TOOL_ANSWER),
    async run(input, call: MethodCall) {
      const filename = lineOf(input, "filename")
      const length = input["length"]
      if (typeof length !== "number" || !Number.isInteger(length) || length < 1) throw failure("INPUT_INVALID", "the file's size is not a positive whole number of bytes", "Pass the file's size in bytes as length.")
      const principal = await planBinding(context, call)
      return {
        method: "file_upload_url",
        output: { account: call.account, output: filename, done: true, trust: "untrusted" as const },
        changes: [cut(`Request an upload address for ${filename} (${length} bytes) from Slack, as the account's own user.`, MAX_CHANGE), "Nothing is uploaded or shared: the address is what a later upload uses."],
        cost: "Requesting an upload address is free; Slack's own rate limits apply.",
        trust: "untrusted" as const,
        filename,
        length,
        team: principal.team,
        author: principal.author,
      }
    },
  }
}

/** `file_upload_url`: commit a planned upload-address request with Slack's file-upload tool. */
export function fileUploadUrlHandler(context: HandlerContext): MethodHandler {
  return {
    description: "Slack: commit a plan_file_upload_url: request its previewed upload address from Slack as the account's own user, using only its planId.",
    input: COMMIT_INPUT,
    output: TOOL_ANSWER,
    async run(input, call: MethodCall) {
      const plan = planned(call.plan, "file_upload_url", call.account)
      // `slack_get_file_upload_url` names the size `content_length`; the plugin's own field is `length`.
      const vendorInput = { filename: planValue(plan, "filename", "file_upload_url"), content_length: planLength(plan, "file_upload_url") }
      return commitTool(context, call, "file_upload_url", "slack_get_file_upload_url", vendorInput, input)
    },
  }
}
