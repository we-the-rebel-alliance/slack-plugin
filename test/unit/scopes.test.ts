/**
 * The sign-in scopes that let an agent create a channel and invite people.
 *
 * Both run Slack's `slack_create_conversation` tool: a channel with a `channel_name`, and the people named in
 * `user_ids` invited in the same call. Slack's MCP server lists that tool only for a sign-in that granted
 * `channels:write` or `groups:write`, so the defaults must ask for them, and the app manifest must allow everything the
 * plugin asks for.
 */
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { DEFAULT_SCOPES } from "../../src/defaults.ts"
import { manifest } from "../../src/manifest.ts"

test("the default scopes let Slack create a channel and invite people to it", () => {
  const create = manifest.methods["mcp:slack_create_conversation"]
  assert.equal(create?.class, "share")
  assert.ok(DEFAULT_SCOPES.includes("channels:write"), "a public channel needs channels:write")
  assert.ok(DEFAULT_SCOPES.includes("groups:write"), "a private channel needs groups:write")
})

test("the Slack app manifest allows every default scope", () => {
  const app = JSON.parse(readFileSync(new URL("../../docs/slack-app-manifest.json", import.meta.url), "utf8")) as {
    readonly oauth_config: { readonly scopes: { readonly user: readonly string[] } }
  }
  const allowed = new Set(app.oauth_config.scopes.user)
  assert.deepEqual(DEFAULT_SCOPES.filter((scope) => !allowed.has(scope)), [])
})
