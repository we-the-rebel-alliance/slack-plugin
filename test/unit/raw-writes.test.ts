/**
 * Slack's raw mutation tools: action-backed raw tools follow the access level and the person's rules, while the four
 * raw send tools stay denied by the manifest at every access level and alias. Under contract v0.8.3 permissions are
 * allowed by default under `all`; `ask-changes` asks for mutating methods and `read-only` denies them.
 */
import assert from "node:assert/strict"
import { test } from "node:test"
import { ACCESS_LEVELS, evaluate, rulesFor, toolAction } from "@we-the-rebel-alliance/plugin-contract/access"
import { serverName } from "../../src/accounts.ts"
import { createMcpActionAllowance } from "@we-the-rebel-alliance/plugin-contract/register"
import { MCP_ROUTES, mcpRoutesFor } from "../../src/mcp-routes.ts"
import { manifest } from "../../src/manifest.ts"

const RAW_SENDS = ["slack_send_message", "slack_send_message_draft", "slack_schedule_message", "slack_complete_file_upload"]
const RAW_MUTATIONS: Readonly<Record<string, string>> = {
  slack_add_list_record: "list_record_add",
  slack_create_canvas: "canvas_create",
  slack_create_conversation: "channel_create",
  slack_create_list: "list_create",
  slack_get_file_upload_url: "file_upload_url",
  slack_update_canvas: "canvas_update",
  slack_update_list: "list_update",
  slack_update_list_record: "list_record_update",
}
const ALIASES = ["default", "work", "personal"]

const effectAt = (level: (typeof ACCESS_LEVELS)[number]) => (level === "all" ? "allow" : level === "ask-changes" ? "ask" : "deny")

test("the manifest gives raw sends effect: deny and the raw reaction tool its write class", () => {
  for (const tool of RAW_SENDS) {
    const method = manifest.methods[`mcp:${tool}`]
    assert.ok(method !== undefined, `${tool} is declared`)
    assert.equal(method.class, "send", `${tool} is classed by what it does`)
    assert.equal(method.effect, "deny", `${tool} is denied`)
  }
  assert.equal(manifest.methods["mcp:slack_add_reaction"]?.class, "write", "the raw reaction tool is class write")
  assert.equal(manifest.methods["mcp:slack_add_reaction"]?.effect, undefined, "the raw reaction tool follows its class")
  for (const [tool, commit] of Object.entries(RAW_MUTATIONS)) {
    const method = manifest.methods[`mcp:${tool}`]
    assert.ok(method !== undefined, `${tool} is declared`)
    assert.notEqual(method.class, "read", `${tool} stays classed as a mutation`)
    assert.equal(method.effect, undefined, `${tool} is action-backed and follows the access rules`)
    assert.equal(manifest.methods[commit]?.effect, undefined, `${tool}'s typed action ${commit} follows the access rules`)
    assert.equal(manifest.methods[commit]?.commits !== undefined, true, `${commit} commits a declared plan`)
  }
  assert.deepEqual(Object.keys(MCP_ROUTES).sort(), Object.keys(RAW_MUTATIONS).sort())
  for (const [tool, commit] of Object.entries(RAW_MUTATIONS)) {
    const action = manifest.actions.find((entry) => entry.commit === commit)
    assert.equal(MCP_ROUTES[tool], action?.id, `${tool} maps to its declared action`)
  }
})

test("Slack's raw send tools are denied and the raw reaction tool follows its write class at every alias", () => {
  for (const level of ACCESS_LEVELS) {
    const rules = rulesFor(manifest, level, ALIASES)
    const reactionEffect = effectAt(level)
    for (const alias of ALIASES) {
      for (const tool of RAW_SENDS) {
        assert.equal(evaluate(rules, toolAction(serverName(alias), tool), "*"), "deny", `${tool} on ${alias} at ${level}`)
      }
      assert.equal(evaluate(rules, toolAction(serverName(alias), "slack_add_reaction"), "*"), reactionEffect, `slack_add_reaction on ${alias} at ${level}`)
    }
  }
})

test("the action-backed raw tools follow the access level and the shared allowance covers their inner calls", () => {
  const allowance = createMcpActionAllowance({ plugin: manifest.plugin.name, aliases: ALIASES, manifest, routes: mcpRoutesFor(ALIASES) })
  for (const level of ACCESS_LEVELS) {
    const rules = rulesFor(manifest, level, ALIASES)
    for (const alias of ALIASES) {
      for (const tool of Object.keys(RAW_MUTATIONS)) {
        const effect = evaluate(rules, toolAction(serverName(alias), tool), "*")
        assert.equal(effect, effectAt(level), `${tool} on ${alias} at ${level}`)
        const action = toolAction(serverName(alias), tool)
        assert.equal(allowance.routeFor(action)?.plan, RAW_MUTATIONS[tool] === undefined ? undefined : `plan_${RAW_MUTATIONS[tool]}`, `${tool} route names its plan`)
        assert.equal(allowance.allows("call_direct", action), false, `${tool} direct call on ${alias} is not allowed without a dispatch`)
      }
    }
  }
})

test("the typed action paths for the action-backed raw tools follow the access level", () => {
  for (const level of ACCESS_LEVELS) {
    const rules = rulesFor(manifest, level, ALIASES)
    for (const [tool, commit] of Object.entries(RAW_MUTATIONS)) {
      assert.equal(evaluate(rules, `slack.${commit}`, "*"), effectAt(level), `${tool}'s typed ${commit} at ${level}`)
      const action = manifest.actions.find((entry) => entry.commit === commit)
      assert.ok(action !== undefined, `${commit} is an action commit`)
      assert.equal(action.preview !== action.commit, true, `${commit} has a separate plan`)
    }
    for (const tool of ["slack_read_channel", "slack_read_thread", "slack_search_public", "slack_get_reactions", "slack_read_canvas", "slack_read_list"]) {
      assert.equal(evaluate(rules, toolAction(serverName("work"), tool), "*"), "allow", `${tool} follows the person's rules`)
    }
  }
})

test("the declared send and delete follow the access level", () => {
  for (const level of ACCESS_LEVELS) {
    const rules = rulesFor(manifest, level, ALIASES)
    for (const method of ["send", "delete", "reply"]) {
      assert.equal(evaluate(rules, `slack.${method}`, "*"), effectAt(level), `${method} at ${level}`)
    }
  }
})
