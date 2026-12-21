/**
 * The preview-then-commit actions whose write is one of Slack's own MCP tools (contract §8).
 *
 * Each action here has a plan that validates and shows the change, and a commit that takes only `{ planId }` and runs
 * the alias's own Slack tool through the provider. The tool is Slack's: it holds the credential and the behaviour, and
 * the plugin is the one confirmation in front of it. A plan belongs to the method that made it and to the account that
 * confirmed it, so a commit never runs one account's change under another's. After the write the commit emits `changed`
 * for the workspace feed, because a client that shows the workspace re-reads it.
 */
import { COMMIT_INPUT } from "@we-the-rebel-alliance/plugin-contract/register"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import type { MethodCall, MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import { failure } from "../errors.ts"
import type { HandlerContext } from "./index.ts"
import { WORKSPACE_CAPABILITY } from "./mark-read.ts"
import { CONVERSATION_ID } from "./messages.ts"
import { actionInput, plannedFor, previewSchema } from "./preview.ts"

/** A Slack canvas or list id: a file id `F…`, or a short alphanumeric identifier. */
const DOCUMENT_ID = /^[A-Za-z0-9_-]{6,64}$/
/** A person's Slack id. */
const USER_ID = /^[UW][A-Z0-9]{2,20}$/
/** An existing public (`C…`) or private (`G…`) channel. */
const CHANNEL_ID = /^[CG][A-Z0-9]{8,12}$/
/** The most people Slack invites when a channel is created. */
const MAX_USERS = 100

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)

/** A one-line value an input names, or a refusal naming the field. */
function lineOf(input: Readonly<Record<string, unknown>>, key: string): string {
  const value = input[key]
  if (typeof value !== "string" || value.trim() === "") throw failure("INPUT_INVALID", `the ${key} is empty`, `Pass the ${key} the preview shows.`)
  return value.trim()
}

/** The answer every MCP-backed commit gives: what Slack's tool answered, and that the change was made. */
const TOOL_ANSWER: JsonSchema = {
  type: "object",
  properties: {
    account: { type: "string" },
    output: { type: "string" },
    result: {},
    done: { type: "boolean" },
    trust: { type: "string", enum: ["untrusted"] },
  },
  required: ["account", "output", "done", "trust"],
  additionalProperties: false,
}

/** The preview fields each MCP-backed plan answers: its method, its output, its changes, its cost and its trust. */
const planAnswer = (method: string): JsonSchema => previewSchema(method, TOOL_ANSWER)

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

/** A plain object inside a plan, or a refusal. */
const planRecord = (plan: Readonly<Record<string, unknown>>, key: string, method: string): Readonly<Record<string, unknown>> => {
  const value = plan[key]
  if (!isRecord(value)) throw failure("PLAN_INVALID", `the stored plan is not the preview plan_${method} answered`, "Plan the change again, then commit the new planId.")
  return value
}

/** Run one of the alias's Slack tools for a stored plan, and answer what it said. */
async function commitTool(context: HandlerContext, call: MethodCall, method: string, tool: string, vendorInput: Readonly<Record<string, unknown>>): Promise<unknown> {
  if (planned(call.plan, method, call.account) === undefined) throw failure("PLAN_INVALID", `the stored plan is not the preview plan_${method} answered`, "Plan the change again, then commit the new planId.")
  const answer = await context.provider.invoke(call.account, tool, vendorInput, call)
  if (answer.output === undefined && answer.text.trim() === "") {
    throw failure("UNAVAILABLE", `Slack's ${tool} answered nothing`, "Try again; if it keeps failing, read the plugin's status.")
  }
  await call.bus.emit("changed", { capability: WORKSPACE_CAPABILITY, account: call.account, reason: method })
  return { account: call.account, output: answer.text, ...(answer.output === undefined ? {} : { result: answer.output }), done: true, trust: "untrusted" as const }
}

/** `plan_draft`: preview saving a draft, without saving it. */
export function planDraftHandler(_context: HandlerContext): MethodHandler {
  return {
    description:
      "Preview a message saved as a draft in Slack: the conversation, the exact text and who can read it, with nothing sent. " +
      "It answers the planId that draft commits.",
    input: {
      type: "object",
      properties: {
        channel_id: { type: "string", title: "Conversation", pattern: CONVERSATION_ID.source, description: "The channel (C…, G…) or direct message (D…) the draft is saved in" },
        text: { type: "string", title: "Text", minLength: 1, maxLength: 40000, description: "The draft's text, exactly as Slack saves it" },
      },
      required: ["channel_id", "text"],
      additionalProperties: false,
    },
    output: planAnswer("draft"),
    async run(input, call: MethodCall) {
      const channel = input["channel_id"]
      const text = input["text"]
      if (typeof channel !== "string" || !CONVERSATION_ID.test(channel)) throw failure("INPUT_INVALID", "the draft's channel_id is not a conversation id", "Pass a channel id such as C0123ABCD45.")
      if (typeof text !== "string" || text.trim() === "") throw failure("INPUT_INVALID", "the draft's text is empty", "Pass the words Slack saves as the draft.")
      return {
        method: "draft",
        output: { account: call.account, output: text.trim(), done: true, trust: "untrusted" as const },
        changes: [`Save a draft in the conversation ${channel}, as the account's own Slack user.`, "A draft is not sent: nobody is notified, and Slack saves it for the account to send later."],
        cost: "Saving a draft is free; Slack's own rate limits apply.",
        trust: "untrusted" as const,
        channel_id: channel,
        text: text.trim(),
      }
    },
  }
}

/** `draft`: commit a planned draft with Slack's send-message-draft tool. */
export function draftHandler(context: HandlerContext): MethodHandler {
  return {
    description: "Commit a plan_draft: save the draft it previewed in the same conversation, as the account's own Slack user. It takes only the planId plan_draft answered.",
    input: COMMIT_INPUT,
    output: TOOL_ANSWER,
    async run(_input, call: MethodCall) {
      const plan = planned(call.plan, "draft", call.account)
      return commitTool(context, call, "draft", "slack_send_message_draft", { channel_id: planValue(plan, "channel_id", "draft"), text: planValue(plan, "text", "draft") })
    },
  }
}

/** The input both the action and the preview of a channel creation take. */
const CHANNEL_CREATE_INPUT: JsonSchema = {
  type: "object",
  properties: {
    name: { type: "string", title: "Channel name", minLength: 1, maxLength: 80, description: "The channel's name, without #, such as project-updates" },
    is_private: { type: "boolean", title: "Private", description: "Create a private channel; a public one when false or left out" },
    users: {
      type: "array",
      title: "People",
      minItems: 1,
      maxItems: MAX_USERS,
      items: { type: "string", pattern: USER_ID.source },
      description: "The people to invite, by user id (U… or W…); optional",
    },
  },
  required: ["name"],
  additionalProperties: false,
}

/** The channel_create action's input, which adds the account selector. */
export const CHANNEL_CREATE_ACTION_INPUT = actionInput(CHANNEL_CREATE_INPUT)

/** `plan_channel_create`: preview creating a channel, without creating it. */
export function planChannelCreateHandler(_context: HandlerContext): MethodHandler {
  return {
    description:
      "Preview creating a Slack channel and inviting named people to it: the name, whether it is private and the people, with nothing created. " +
      "It answers the planId that channel_create commits.",
    input: CHANNEL_CREATE_INPUT,
    output: planAnswer("channel_create"),
    async run(input, call: MethodCall) {
      const name = lineOf(input, "name")
      const isPrivate = input["is_private"] === true
      const users = input["users"]
      if (users !== undefined && (!Array.isArray(users) || users.length < 1 || users.length > MAX_USERS || !users.every((id) => typeof id === "string" && USER_ID.test(id)))) {
        throw failure("INPUT_INVALID", "the people are not one to 100 Slack user ids", "Pass one to 100 user ids such as U0123ABCD45.")
      }
      const people = (users ?? []) as string[]
      return {
        method: "channel_create",
        output: { account: call.account, output: name, done: true, trust: "untrusted" as const },
        reaches: people.length === 0 ? [{ id: "slack:channel", label: `the new channel ${name}` }] : people.map((id) => ({ id: `slack:${id}` })),
        changes: [
          `Create a ${isPrivate ? "private" : "public"} channel named ${name}, as the account's own Slack user.`,
          ...(people.length === 0 ? [] : [`Invite ${people.length === 1 ? "one person" : `${people.length} people`} to it: ${people.join(", ")}.`]),
          "Everyone invited gains access to the channel, and Slack notifies them.",
        ],
        cost: "Creating a channel is free; Slack's own rate limits apply.",
        trust: "untrusted" as const,
        name,
        is_private: isPrivate,
        users: people,
      }
    },
  }
}

/** `channel_create`: commit a planned channel with Slack's create-conversation tool. */
export function channelCreateHandler(context: HandlerContext): MethodHandler {
  return {
    description: "Commit a plan_channel_create: create the channel and invite the people it previewed, as the account's own Slack user. It takes only the planId plan_channel_create answered.",
    input: COMMIT_INPUT,
    output: TOOL_ANSWER,
    async run(_input, call: MethodCall) {
      const plan = planned(call.plan, "channel_create", call.account)
      const users = plan["users"]
      const people = Array.isArray(users) ? users.filter((id): id is string => typeof id === "string") : []
      const vendorInput = { channel_name: planValue(plan, "name", "channel_create"), ...(plan["is_private"] === true ? { is_private: true } : {}), ...(people.length === 0 ? {} : { user_ids: people }) }
      return commitTool(context, call, "channel_create", "slack_create_conversation", vendorInput)
    },
  }
}

/** The input both the action and the preview of a canvas creation take. */
const CANVAS_CREATE_INPUT: JsonSchema = {
  type: "object",
  properties: {
    title: { type: "string", title: "Title", minLength: 1, maxLength: 200, description: "The canvas's title" },
    content: { type: "string", title: "Content", minLength: 1, maxLength: 100000, description: "The canvas's content, as Markdown" },
    channel_id: { type: "string", title: "Channel", pattern: CHANNEL_ID.source, description: "An existing public (C…) or private (G…) channel to create the canvas in; optional" },
  },
  required: ["title", "content"],
  additionalProperties: false,
}

/** `plan_canvas_create`: preview creating a canvas, without creating it. */
export function planCanvasCreateHandler(_context: HandlerContext): MethodHandler {
  return {
    description: "Preview creating a Slack canvas with a title and its Markdown content, with nothing created. It answers the planId that canvas_create commits.",
    input: CANVAS_CREATE_INPUT,
    output: planAnswer("canvas_create"),
    async run(input, call: MethodCall) {
      const title = lineOf(input, "title")
      const content = lineOf(input, "content")
      const channel = input["channel_id"]
      if (channel !== undefined && (typeof channel !== "string" || !CHANNEL_ID.test(channel))) {
        throw failure("INPUT_INVALID", "the canvas's channel_id is not a public or private channel id", "Pass a channel id such as C0123ABCD45, or leave it out.")
      }
      return {
        method: "canvas_create",
        output: { account: call.account, output: title, done: true, trust: "untrusted" as const },
        changes: [
          `Create a canvas titled ${title}${typeof channel === "string" ? ` in the channel ${channel}` : ""}, as the account's own Slack user.`,
          "Everyone who can read the place it is created in can read the canvas.",
        ],
        cost: "Creating a canvas is free; Slack's own rate limits apply.",
        trust: "untrusted" as const,
        title,
        content,
        ...(typeof channel === "string" ? { channel_id: channel } : {}),
      }
    },
  }
}

/** `canvas_create`: commit a planned canvas with Slack's create-canvas tool. */
export function canvasCreateHandler(context: HandlerContext): MethodHandler {
  return {
    description: "Commit a plan_canvas_create: create the canvas it previewed, as the account's own Slack user. It takes only the planId plan_canvas_create answered.",
    input: COMMIT_INPUT,
    output: TOOL_ANSWER,
    async run(_input, call: MethodCall) {
      const plan = planned(call.plan, "canvas_create", call.account)
      const channel = plan["channel_id"]
      const vendorInput = { title: planValue(plan, "title", "canvas_create"), content: planValue(plan, "content", "canvas_create"), ...(typeof channel === "string" ? { channel_id: channel } : {}) }
      return commitTool(context, call, "canvas_create", "slack_create_canvas", vendorInput)
    },
  }
}

/** The input both the action and the preview of a canvas update take. */
const CANVAS_UPDATE_INPUT: JsonSchema = {
  type: "object",
  properties: {
    canvas_id: { type: "string", title: "Canvas", pattern: DOCUMENT_ID.source, description: "The canvas's id, from a canvas read" },
    content: { type: "string", title: "Content", minLength: 1, maxLength: 100000, description: "The Markdown to append to the canvas" },
  },
  required: ["canvas_id", "content"],
  additionalProperties: false,
}

/** `plan_canvas_update`: preview appending to a canvas, without changing it. */
export function planCanvasUpdateHandler(_context: HandlerContext): MethodHandler {
  return {
    description: "Preview appending Markdown to an existing Slack canvas, with nothing changed. It answers the planId that canvas_update commits.",
    input: CANVAS_UPDATE_INPUT,
    output: planAnswer("canvas_update"),
    async run(input, call: MethodCall) {
      const canvas = lineOf(input, "canvas_id")
      const content = lineOf(input, "content")
      return {
        method: "canvas_update",
        output: { account: call.account, output: canvas, done: true, trust: "untrusted" as const },
        changes: [`Append content to the canvas ${canvas}, as the account's own Slack user.`, "Everyone who can read the canvas sees the new content."],
        cost: "Updating a canvas is free; Slack's own rate limits apply.",
        trust: "untrusted" as const,
        canvas_id: canvas,
        content,
      }
    },
  }
}

/** `canvas_update`: commit a planned canvas update with Slack's update-canvas tool. */
export function canvasUpdateHandler(context: HandlerContext): MethodHandler {
  return {
    description: "Commit a plan_canvas_update: append the content it previewed to the same canvas, as the account's own Slack user. It takes only the planId plan_canvas_update answered.",
    input: COMMIT_INPUT,
    output: TOOL_ANSWER,
    async run(_input, call: MethodCall) {
      const plan = planned(call.plan, "canvas_update", call.account)
      return commitTool(context, call, "canvas_update", "slack_update_canvas", { canvas_id: planValue(plan, "canvas_id", "canvas_update"), content: planValue(plan, "content", "canvas_update") })
    },
  }
}

/** The input both the action and the preview of a list creation take. */
const LIST_CREATE_INPUT: JsonSchema = {
  type: "object",
  properties: {
    name: { type: "string", title: "Name", minLength: 1, maxLength: 200, description: "The list's name" },
    description: { type: "string", title: "Description", minLength: 1, maxLength: 2000, description: "The list's description, as Markdown" },
    channel_id: { type: "string", title: "Channel", pattern: CHANNEL_ID.source, description: "An existing public (C…) or private (G…) channel to create the list in; optional" },
  },
  required: ["name", "description"],
  additionalProperties: false,
}

/** `plan_list_create`: preview creating a list, without creating it. */
export function planListCreateHandler(_context: HandlerContext): MethodHandler {
  return {
    description: "Preview creating a Slack list with a name and its Markdown description, with nothing created. It answers the planId that list_create commits.",
    input: LIST_CREATE_INPUT,
    output: planAnswer("list_create"),
    async run(input, call: MethodCall) {
      const name = lineOf(input, "name")
      const description = lineOf(input, "description")
      const channel = input["channel_id"]
      if (channel !== undefined && (typeof channel !== "string" || !CHANNEL_ID.test(channel))) {
        throw failure("INPUT_INVALID", "the list's channel_id is not a public or private channel id", "Pass a channel id such as C0123ABCD45, or leave it out.")
      }
      return {
        method: "list_create",
        output: { account: call.account, output: name, done: true, trust: "untrusted" as const },
        changes: [
          `Create a list named ${name}${typeof channel === "string" ? ` in the channel ${channel}` : ""}, as the account's own Slack user.`,
          "Everyone who can read the place it is created in can read the list.",
        ],
        cost: "Creating a list is free; Slack's own rate limits apply.",
        trust: "untrusted" as const,
        name,
        description,
        ...(typeof channel === "string" ? { channel_id: channel } : {}),
      }
    },
  }
}

/** `list_create`: commit a planned list with Slack's create-list tool. */
export function listCreateHandler(context: HandlerContext): MethodHandler {
  return {
    description: "Commit a plan_list_create: create the list it previewed, as the account's own Slack user. It takes only the planId plan_list_create answered.",
    input: COMMIT_INPUT,
    output: TOOL_ANSWER,
    async run(_input, call: MethodCall) {
      const plan = planned(call.plan, "list_create", call.account)
      const channel = plan["channel_id"]
      const vendorInput = { name: planValue(plan, "name", "list_create"), description: planValue(plan, "description", "list_create"), ...(typeof channel === "string" ? { channel_id: channel } : {}) }
      return commitTool(context, call, "list_create", "slack_create_list", vendorInput)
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
  },
  required: ["list_id"],
  additionalProperties: false,
}

/** `plan_list_update`: preview renaming a list or replacing its description, without changing it. */
export function planListUpdateHandler(_context: HandlerContext): MethodHandler {
  return {
    description: "Preview renaming a Slack list or replacing its description, with nothing changed. It answers the planId that list_update commits.",
    input: LIST_UPDATE_INPUT,
    output: planAnswer("list_update"),
    async run(input, call: MethodCall) {
      const list = lineOf(input, "list_id")
      const name = input["name"]
      const description = input["description"]
      if (name === undefined && description === undefined) throw failure("INPUT_INVALID", "the update names no change", "Pass a new name, a new description, or both.")
      if (name !== undefined && (typeof name !== "string" || name.trim() === "")) throw failure("INPUT_INVALID", "the list's name is empty", "Pass a name, or leave it out.")
      if (description !== undefined && (typeof description !== "string" || description.trim() === "")) throw failure("INPUT_INVALID", "the list's description is empty", "Pass a description, or leave it out.")
      return {
        method: "list_update",
        output: { account: call.account, output: list, done: true, trust: "untrusted" as const },
        changes: [
          `Update the list ${list}, as the account's own Slack user.`,
          ...(typeof name === "string" ? [`Rename it to ${name.trim()}.`] : []),
          ...(typeof description === "string" ? ["Replace its description with the new Markdown."] : []),
        ],
        cost: "Updating a list is free; Slack's own rate limits apply.",
        trust: "untrusted" as const,
        list_id: list,
        ...(typeof name === "string" ? { name: name.trim() } : {}),
        ...(typeof description === "string" ? { description: description.trim() } : {}),
      }
    },
  }
}

/** `list_update`: commit a planned list update with Slack's update-list tool. */
export function listUpdateHandler(context: HandlerContext): MethodHandler {
  return {
    description: "Commit a plan_list_update: apply the change it previewed to the same list, as the account's own Slack user. It takes only the planId plan_list_update answered.",
    input: COMMIT_INPUT,
    output: TOOL_ANSWER,
    async run(_input, call: MethodCall) {
      const plan = planned(call.plan, "list_update", call.account)
      const name = plan["name"]
      const description = plan["description"]
      const vendorInput = { list_id: planValue(plan, "list_id", "list_update"), ...(typeof name === "string" ? { name } : {}), ...(typeof description === "string" ? { description } : {}) }
      return commitTool(context, call, "list_update", "slack_update_list", vendorInput)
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
export function planListRecordAddHandler(_context: HandlerContext): MethodHandler {
  return {
    description: "Preview adding one record to a Slack list, with nothing added. It answers the planId that list_record_add commits.",
    input: LIST_RECORD_ADD_INPUT,
    output: planAnswer("list_record_add"),
    async run(input, call: MethodCall) {
      const list = lineOf(input, "list_id")
      const fields = input["fields"]
      if (!isRecord(fields) || Object.keys(fields).length === 0) throw failure("INPUT_INVALID", "the record names no fields", "Pass at least one field, by column name.")
      return {
        method: "list_record_add",
        output: { account: call.account, output: list, done: true, trust: "untrusted" as const },
        changes: [`Add one record to the list ${list}, with the fields ${Object.keys(fields).join(", ")}, as the account's own Slack user.`, "Everyone who can read the list sees the new record."],
        cost: "Adding a record is free; Slack's own rate limits apply.",
        trust: "untrusted" as const,
        list_id: list,
        fields,
      }
    },
  }
}

/** `list_record_add`: commit a planned record with Slack's add-list-record tool. */
export function listRecordAddHandler(context: HandlerContext): MethodHandler {
  return {
    description: "Commit a plan_list_record_add: add the record it previewed to the same list, as the account's own Slack user. It takes only the planId plan_list_record_add answered.",
    input: COMMIT_INPUT,
    output: TOOL_ANSWER,
    async run(_input, call: MethodCall) {
      const plan = planned(call.plan, "list_record_add", call.account)
      return commitTool(context, call, "list_record_add", "slack_add_list_record", { list_id: planValue(plan, "list_id", "list_record_add"), fields: planRecord(plan, "fields", "list_record_add") })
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
export function planListRecordUpdateHandler(_context: HandlerContext): MethodHandler {
  return {
    description: "Preview updating one record in a Slack list, with nothing changed. It answers the planId that list_record_update commits.",
    input: LIST_RECORD_UPDATE_INPUT,
    output: planAnswer("list_record_update"),
    async run(input, call: MethodCall) {
      const list = lineOf(input, "list_id")
      const record = lineOf(input, "record_id")
      const fields = input["fields"]
      if (!isRecord(fields) || Object.keys(fields).length === 0) throw failure("INPUT_INVALID", "the update names no fields", "Pass at least one field, by column name.")
      return {
        method: "list_record_update",
        output: { account: call.account, output: record, done: true, trust: "untrusted" as const },
        changes: [`Update the record ${record} in the list ${list}, with the fields ${Object.keys(fields).join(", ")}, as the account's own Slack user.`, "Everyone who can read the list sees the new values."],
        cost: "Updating a record is free; Slack's own rate limits apply.",
        trust: "untrusted" as const,
        list_id: list,
        record_id: record,
        fields,
      }
    },
  }
}

/** `list_record_update`: commit a planned record update with Slack's update-list-record tool. */
export function listRecordUpdateHandler(context: HandlerContext): MethodHandler {
  return {
    description: "Commit a plan_list_record_update: apply the record change it previewed, as the account's own Slack user. It takes only the planId plan_list_record_update answered.",
    input: COMMIT_INPUT,
    output: TOOL_ANSWER,
    async run(_input, call: MethodCall) {
      const plan = planned(call.plan, "list_record_update", call.account)
      const vendorInput = { list_id: planValue(plan, "list_id", "list_record_update"), record_id: planValue(plan, "record_id", "list_record_update"), fields: planRecord(plan, "fields", "list_record_update") }
      return commitTool(context, call, "list_record_update", "slack_update_list_record", vendorInput)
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
export function planFileUploadUrlHandler(_context: HandlerContext): MethodHandler {
  return {
    description: "Preview requesting an upload address from Slack for a named file, with nothing uploaded. It answers the planId that file_upload_url commits.",
    input: FILE_UPLOAD_URL_INPUT,
    output: planAnswer("file_upload_url"),
    async run(input, call: MethodCall) {
      const filename = lineOf(input, "filename")
      const length = input["length"]
      if (typeof length !== "number" || !Number.isInteger(length) || length < 1) throw failure("INPUT_INVALID", "the file's size is not a positive whole number of bytes", "Pass the file's size in bytes as length.")
      return {
        method: "file_upload_url",
        output: { account: call.account, output: filename, done: true, trust: "untrusted" as const },
        changes: [`Request an upload address for ${filename} (${length} bytes) from Slack, as the account's own user.`, "Nothing is uploaded or shared: the address is what a later upload uses."],
        cost: "Requesting an upload address is free; Slack's own rate limits apply.",
        trust: "untrusted" as const,
        filename,
        length,
      }
    },
  }
}

/** `file_upload_url`: commit a planned upload-address request with Slack's file-upload tool. */
export function fileUploadUrlHandler(context: HandlerContext): MethodHandler {
  return {
    description: "Commit a plan_file_upload_url: request the upload address it previewed from Slack, as the account's own user. It takes only the planId plan_file_upload_url answered.",
    input: COMMIT_INPUT,
    output: TOOL_ANSWER,
    async run(_input, call: MethodCall) {
      const plan = planned(call.plan, "file_upload_url", call.account)
      return commitTool(context, call, "file_upload_url", "slack_get_file_upload_url", { filename: planValue(plan, "filename", "file_upload_url"), length: plan["length"] })
    },
  }
}
