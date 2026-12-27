/**
 * Who a conversation reaches, as an action's preview names it (contract §8): the person in a direct message, or the
 * channel or group with its member count.
 *
 * The answer comes from Slack's own description of the conversation (`conversations.info`), of the person
 * (`users.info`) and of a file (`files.info`), never from a message's text. A name Slack gives is untrusted data: it is
 * shown on the confirm screen and is never used to choose a conversation.
 */
import type { ActParty } from "@we-the-rebel-alliance/plugin-contract/act"
import { failure } from "../errors.ts"
import type { PendingFile, SlackConversation, SlackProvider } from "../provider/types.ts"
import { cut } from "./messages.ts"

/** The most characters a party's label takes on the confirm screen (contract §8). */
const LABEL_LIMIT = 200
/** The most characters a single `changes` line may carry (contract §8). */
export const CHANGE_LINE_LIMIT = 500
/** How many characters of a message or document preview lines carry (the full value stays in `output`). */
export const TEXT_PREVIEW_LIMIT = 600
/** The most people looked up via `users.info` for one preview list. */
const MAX_USER_LOOKUPS = 20

/** Where a message goes, in words, and every party it reaches. */
export interface Parties {
  /** Where, in words: `the direct message with Kai Mensah` or `#research, 3 members`. */
  readonly where: string
  readonly reaches: readonly ActParty[]
}

/** A count of people, in words. */
const counted = (count: number | undefined, one: string, many: string): string => (count === undefined ? "" : `, ${count} ${count === 1 ? one : many}`)

/** The party a direct message with `user` reaches, from that person's own Slack name. */
export async function personParty(
  provider: SlackProvider,
  alias: string,
  user: string,
  signal?: AbortSignal,
  sessionID?: string,
): Promise<Parties & { readonly deleted: boolean }> {
  const person = await provider.user(alias, user, signal, sessionID)
  const name = person.name ?? user
  return {
    where: cut(`the direct message with ${name}`, LABEL_LIMIT),
    reaches: [{ id: `slack:${user}`, label: cut(`${name} (direct message)`, LABEL_LIMIT) }],
    deleted: person.deleted,
  }
}

/** Every party `conversation` reaches: its person for a direct message, the conversation itself otherwise. */
export async function partiesOf(
  provider: SlackProvider,
  alias: string,
  conversation: SlackConversation,
  signal?: AbortSignal,
  sessionID?: string,
): Promise<Parties> {
  if (conversation.kind === "im") {
    if (conversation.user === undefined) {
      throw failure("UNAVAILABLE", `Slack did not name the person in the direct message ${conversation.id}`, "Try again; if it keeps failing, read the plugin's status.")
    }
    return personParty(provider, alias, conversation.user, signal, sessionID)
  }
  const name = conversation.name ?? conversation.id
  const label =
    conversation.kind === "mpim"
      ? `the group direct message ${name}${counted(conversation.members, "person", "people")}`
      : `#${name}${conversation.kind === "private" ? " (private)" : ""}${counted(conversation.members, "member", "members")}`
  return { where: cut(label, LABEL_LIMIT), reaches: [{ id: `slack:${conversation.id}`, label: cut(label, LABEL_LIMIT) }] }
}

/** Slice a string without splitting a surrogate pair, advancing from `start` by at most `max` UTF-16 code units. */
function chunkFrom(value: string, start: number, max: number): string {
  let end = Math.min(value.length, start + max)
  if (end < value.length && end > start) {
    const code = value.charCodeAt(end - 1)
    if (code >= 0xd800 && code <= 0xdbff) end--
  }
  return value.slice(start, end)
}

/** Slice a string's end without splitting a surrogate pair, keeping at most `max` UTF-16 code units. */
function chunkFromEnd(value: string, max: number): string {
  let start = Math.max(0, value.length - max)
  if (start > 0 && start < value.length) {
    const code = value.charCodeAt(start)
    if (code >= 0xdc00 && code <= 0xdfff) start++
  }
  return value.slice(start)
}

function wrapLines(value: string, firstPrefix: string, contPrefix: string): string[] {
  const lines: string[] = []
  let offset = 0
  while (offset < value.length) {
    const head = lines.length === 0 ? firstPrefix : contPrefix
    const room = CHANGE_LINE_LIMIT - head.length
    const part = chunkFrom(value, offset, room)
    if (part.length === 0) break
    lines.push(`${head}${part}`)
    offset += part.length
  }
  return lines
}

/**
 * Split `text` across `changes` lines of at most `CHANGE_LINE_LIMIT` characters each. When `text` exceeds `maxShown`,
 * show the start and the end, state how many characters are omitted, and note that the full text is in `output`.
 */
export function previewTextLines(label: string, text: string, maxShown: number = TEXT_PREVIEW_LIMIT): string[] {
  const total = text.length
  const contPrefix = `${label} (continued): `
  if (total === 0) return [`${label} (0 chars).`]
  if (total <= maxShown) {
    return wrapLines(text, `${label} (${total} ${total === 1 ? "char" : "chars"}): `, contPrefix)
  }
  const headBudget = Math.ceil(maxShown / 2)
  const tailBudget = Math.max(0, maxShown - headBudget)
  const startPart = chunkFrom(text, 0, headBudget)
  const endPart = chunkFromEnd(text, tailBudget)
  if (startPart.length + endPart.length >= total) {
    return wrapLines(text, `${label} (${total} ${total === 1 ? "char" : "chars"}): `, contPrefix)
  }
  const omitted = total - startPart.length - endPart.length
  const omittedWord = `${omitted} ${omitted === 1 ? "char" : "chars"} omitted`
  if (startPart.length === 0 && endPart.length === 0) {
    return [`${label} (${omittedWord}; full text in output).`]
  }
  const lines: string[] = []
  if (startPart.length > 0) {
    lines.push(...wrapLines(startPart, `${label} (start, ${startPart.length} of ${total} chars; ${omittedWord}; full text in output): `, contPrefix))
  }
  if (endPart.length > 0) {
    lines.push(...wrapLines(endPart, `${label} (end, last ${endPart.length} of ${total} chars): `, contPrefix))
  }
  return lines
}

/** Format a JSON value into `changes` lines word by word without exceeding `CHANGE_LINE_LIMIT` per line. */
export function previewJsonLines(label: string, value: unknown, maxShown: number = TEXT_PREVIEW_LIMIT): string[] {
  const raw = JSON.stringify(value)
  if (raw === undefined) return [`${label}.`]
  return previewTextLines(label, raw, maxShown)
}

/** Format an `extra` vendor-fields object word by word across `changes` lines (up to 4 lines). */
export function previewExtraLines(extra: Readonly<Record<string, unknown>>): string[] {
  const raw = JSON.stringify(extra)
  if (raw === undefined) return []
  return previewTextLines("Extra Slack fields", raw, 1800)
}

/** Detect Slack broadcast mentions (`<!channel>`, `<!here>`, `<!everyone>`) and user-group mentions (`<!subteam^S…>`). */
export function broadcastWarning(text: string, where: string): string | undefined {
  const found: string[] = []
  const seen = new Set<string>()
  const push = (key: string, wording: string) => {
    if (seen.has(key)) return
    seen.add(key)
    found.push(wording)
  }
  if (/<!channel(?:\|[^>]*)?>/i.test(text)) push("channel", `everyone in ${where} (@channel)`)
  if (/<!here(?:\|[^>]*)?>/i.test(text)) push("here", `everyone active in ${where} (@here)`)
  if (/<!everyone(?:\|[^>]*)?>/i.test(text)) push("everyone", "everyone in the workspace (@everyone)")
  for (const match of text.matchAll(/<!subteam\^(S[A-Z0-9]+)(?:\|([^>]+))?>/gi)) {
    const id = match[1]!
    const handle = match[2]?.trim()
    const label = handle !== undefined && handle !== "" ? `${handle.startsWith("@") ? handle : `@${handle}`} (${id})` : `subteam ${id}`
    push(`subteam:${id}`, `the group ${label}`)
  }
  if (found.length === 0) return undefined
  const joined = found.length === 1 ? found[0]! : `${found.slice(0, -1).join(", ")} and ${found.at(-1)}`
  return cut(`Calls ${joined}.`, CHANGE_LINE_LIMIT)
}

/** Look up Slack display names for up to `maxLookups` user ids, falling back to the raw id when unavailable. */
export async function labelUsers(
  provider: SlackProvider,
  alias: string,
  ids: readonly string[],
  signal?: AbortSignal,
  sessionID?: string,
  maxLookups: number = MAX_USER_LOOKUPS,
): Promise<{ readonly id: string; readonly name?: string; readonly label: string }[]> {
  const results: { readonly id: string; readonly name?: string; readonly label: string }[] = []
  for (const [index, id] of ids.entries()) {
    if (index >= maxLookups) {
      results.push({ id, label: id })
      continue
    }
    try {
      const person = await provider.user(alias, id, signal, sessionID)
      const name = person.name
      results.push(name === undefined ? { id, label: id } : { id, name, label: cut(`${name} (${id})`, LABEL_LIMIT) })
    } catch {
      results.push({ id, label: id })
    }
  }
  return results
}

/** Join user labels cleanly within `maxChars`, appending `and N more` when not every person fits. */
export function formatPeopleLine(prefix: string, people: readonly { readonly label: string }[], maxChars: number = CHANGE_LINE_LIMIT): string {
  const total = people.length
  const chosen: string[] = []
  for (let i = 0; i < total; i++) {
    const remaining = total - (i + 1)
    const next = [...chosen, people[i]!.label]
    const tail = remaining > 0 ? `, and ${remaining} more.` : "."
    const candidate = `${prefix}${next.join(", ")}${tail}`
    if (candidate.length <= maxChars) {
      chosen.push(people[i]!.label)
      continue
    }
    break
  }
  if (chosen.length === 0) return cut(`${prefix}${total} ${total === 1 ? "person" : "people"}.`, maxChars)
  const remaining = total - chosen.length
  return `${prefix}${chosen.join(", ")}${remaining > 0 ? `, and ${remaining} more.` : "."}`
}

/** Look up a file's real name/title from Slack when `files.info` is available, keeping any agent-supplied title visible. */
export async function describeFile(
  provider: SlackProvider,
  alias: string,
  file: PendingFile,
  signal?: AbortSignal,
  sessionID?: string,
): Promise<string> {
  const found = provider.file === undefined ? undefined : await provider.file(alias, file.id, signal, sessionID).catch(() => undefined)
  const real = found?.name ?? found?.title
  if (real !== undefined && file.title !== undefined && file.title !== real) {
    return `${real}, titled "${file.title}" (${file.id})`
  }
  if (real !== undefined) return `${real} (${file.id})`
  if (file.title !== undefined) return `${file.title} (${file.id}, real name unavailable)`
  return `${file.id} (real name unavailable)`
}

/** Look up a canvas or list's title/name from Slack when `files.info` is available, falling back to its id. */
export async function describeDocument(
  provider: SlackProvider,
  alias: string,
  id: string,
  signal?: AbortSignal,
  sessionID?: string,
): Promise<string> {
  const found = provider.file === undefined ? undefined : await provider.file(alias, id, signal, sessionID).catch(() => undefined)
  const title = found?.title ?? found?.name
  return title === undefined ? id : `"${cut(title, 80)}" (${id})`
}
