/**
 * Slack's raw write tools are denied by the manifest, at every access level and for every alias.
 *
 * `slack_send_message`, `slack_send_message_draft`, `slack_schedule_message` and `slack_complete_file_upload` take any
 * conversation id the model supplies, and their ask shows the words but not who receives them. The declared
 * `slack.send` action is the one way an agent posts: it resolves the conversation and names who it reaches. Only a
 * later allow rule a person writes for one agent re-enables a raw tool.
 */
import assert from "node:assert/strict"
import { test } from "node:test"
import { ACCESS_LEVELS, evaluate, rulesFor, toolAction } from "@we-the-rebel-alliance/plugin-contract/access"
import { serverName } from "../../src/accounts.ts"
import { manifest } from "../../src/manifest.ts"

const RAW_WRITES = ["slack_send_message", "slack_send_message_draft", "slack_schedule_message", "slack_complete_file_upload"]
const ALIASES = ["default", "work", "personal"]

test("the manifest gives Slack's raw write tools effect: deny", () => {
  for (const tool of RAW_WRITES) {
    const method = manifest.methods[`mcp:${tool}`]
    assert.ok(method !== undefined, `${tool} is declared`)
    assert.equal(method.class, "send", `${tool} is classed by what it does`)
    assert.equal(method.effect, "deny", `${tool} is denied`)
  }
})

test("Slack's raw write tools are denied at every access level, for every alias", () => {
  for (const level of ACCESS_LEVELS) {
    const rules = rulesFor(manifest, level, ALIASES)
    for (const alias of ALIASES) {
      for (const tool of RAW_WRITES) {
        assert.equal(evaluate(rules, toolAction(serverName(alias), tool), "*"), "deny", `${tool} on ${alias} at ${level}`)
      }
    }
  }
})

test("the declared send and delete ask at every level but read-only, where they are off", () => {
  for (const level of ACCESS_LEVELS) {
    const rules = rulesFor(manifest, level, ALIASES)
    for (const method of ["send", "delete", "reply"]) {
      assert.equal(evaluate(rules, `slack.${method}`, "*"), level === "read-only" ? "deny" : "ask", `${method} at ${level}`)
    }
  }
})

test("an explicit allow rule for one agent, written after the generated rules, re-enables a raw tool", () => {
  const rules = [...rulesFor(manifest, "all", ["work"]), { action: toolAction(serverName("work"), "slack_send_message"), resource: "*", effect: "allow" as const }]
  assert.equal(evaluate(rules, toolAction(serverName("work"), "slack_send_message"), "*"), "allow")
})
