/**
 * The line every message the plugin posts carries: an agent wrote it through a person's own Slack account.
 *
 * Slack shows the signed-in person's name on a message its sign-in posts, so without a line of its own the message
 * reads as if the person wrote it. The plugin adds the line to the text every preview answers, and the commit posts
 * exactly that text, so an agent cannot drop it by writing its own words. An alias's profile turns it off for that alias
 * alone with `attribution: false`; the profile is part of the account the grant names.
 */
import type { AccountProfile } from "@we-the-rebel-alliance/plugin-contract/accounts"

/** The line the plugin adds: one sentence, in Slack's italic Markdown, as the message's last line. */
export const AGENT_LINE = "_Sent by an agent on your behalf._"

/** The text Slack posts for `words`: the agent's words and the line, unless the account turned the line off. */
export function postedText(words: string, profiles: readonly AccountProfile[], alias: string): string {
  const profile = profiles.find((entry) => entry.alias === alias)?.profile
  return profile?.["attribution"] === false ? words : `${words}\n\n${AGENT_LINE}`
}

/** True when `text` ends with the agent line as its own last line. */
export function hasAgentLine(text: string): boolean {
  const trimmed = text.trimEnd()
  return trimmed === AGENT_LINE || trimmed.endsWith(`\n${AGENT_LINE}`)
}

/** The text of an edit: keep an existing agent line, and never add it to a message that did not carry it. */
export function editedText(previous: string, words: string): string {
  if (!hasAgentLine(previous) || hasAgentLine(words)) return words
  return `${words}\n\n${AGENT_LINE}`
}
