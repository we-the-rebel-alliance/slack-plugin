/**
 * The agent line: every message `send` and `reply` post through a person's Slack account says an agent sent it.
 *
 * A person may turn the line off for one alias with `attribution: false` in that alias's profile, and the alias beside
 * it keeps it. The line is added when the plugin plans the message, so the preview shows it and the commit posts it.
 */
import assert from "node:assert/strict"
import { test } from "node:test"
import { accountsOf } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { AGENT_LINE, postedText } from "../../src/handlers/attribution.ts"
import { manifest } from "../../src/manifest.ts"

test("the agent line is one line of Slack italic Markdown", () => {
  assert.equal(AGENT_LINE, "_Sent by an agent on your behalf._")
  assert.ok(!AGENT_LINE.includes("\n"))
})

test("postedText keeps the words and adds the line after a blank line, unless the alias turned it off", () => {
  const profiles = [{ alias: "work", profile: { attribution: false } }, { alias: "personal", profile: {} }, { alias: "quiet" }]
  assert.equal(postedText("Hello", profiles, "personal"), `Hello\n\n${AGENT_LINE}`)
  assert.equal(postedText("Hello", profiles, "quiet"), `Hello\n\n${AGENT_LINE}`, "an alias with no profile keeps the line")
  assert.equal(postedText("Hello", profiles, "work"), "Hello")
  assert.equal(postedText("Hello", profiles, "absent"), `Hello\n\n${AGENT_LINE}`)
})

test("an alias's profile declares attribution, a boolean that keeps the agent line", () => {
  const profile = (manifest.options["properties"] as Record<string, Record<string, Record<string, Record<string, unknown>>>>)["accounts"]!["additionalProperties"]!
  const properties = profile["properties"] as Record<string, Record<string, unknown>>
  assert.deepEqual(properties["attribution"], {
    type: "boolean",
    description: "Say in every message the plugin posts through this alias that an agent sent it, as a last line; on unless this is false.",
  })
})

test("the contract accepts attribution in a profile, and refuses a value that is not a boolean", () => {
  const kept = accountsOf(manifest, { accounts: { work: { attribution: true } } })
  assert.ok(kept.ok, kept.ok ? "" : kept.problems.join("; "))
  assert.deepEqual(kept.value.accounts.map((account) => account.profile), [{ attribution: true }])
  const off = accountsOf(manifest, { accounts: { work: { attribution: false } } })
  assert.ok(off.ok, off.ok ? "" : off.problems.join("; "))
  const refused = accountsOf(manifest, { accounts: { work: { attribution: "no" } } })
  assert.ok(!refused.ok)
  assert.match(refused.problems.join("; "), /options\.accounts\.work\.attribution: .*boolean/)
})
