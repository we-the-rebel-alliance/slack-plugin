/**
 * Who a conversation reaches, as an action's preview names it (contract §8): the person in a direct message, or the
 * channel or group with its member count.
 *
 * The answer comes from Slack's own description of the conversation (`conversations.info`) and of the person
 * (`users.info`), never from a message's text. A name Slack gives is untrusted data: it is shown on the confirm screen
 * and is never used to choose a conversation.
 */
import type { ActParty } from "@we-the-rebel-alliance/plugin-contract/act"
import { failure } from "../errors.ts"
import type { SlackConversation, SlackProvider } from "../provider/types.ts"
import { cut } from "./messages.ts"

/** The most characters a party's label takes on the confirm screen (contract §8). */
const LABEL_LIMIT = 200

/** Where a message goes, in words, and every party it reaches. */
export interface Parties {
  /** Where, in words: `the direct message with Kai Mensah` or `#research (3 members)`. */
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
