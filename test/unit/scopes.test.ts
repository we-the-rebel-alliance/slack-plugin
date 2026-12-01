/**
 * The sign-in scopes that let an agent create a channel and invite people, and post a reply.
 *
 * Creating runs Slack's `slack_create_conversation` tool: a channel with a `channel_name`, and the people named in
 * `user_ids` invited in the same call. Slack's MCP server lists that tool only for a sign-in that granted
 * `channels:write` or `groups:write`, so the defaults must ask for them. A reply or a send runs `chat.postMessage`, and a
 * delete `chat.delete`, which need `chat:write`. A send to a person opens their direct message with `conversations.open`,
 * which needs `im:write`, and a send with files shares them with `files.completeUploadExternal`, which needs
 * `files:write`. The app manifest must allow everything the plugin asks for.
 */
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { DEFAULT_SCOPES } from "../../src/defaults.ts"
import { missingScopes } from "../../src/handlers/status.ts"
import { manifest } from "../../src/manifest.ts"

test("the default scopes let Slack create a channel and invite people to it", () => {
  const create = manifest.methods["mcp:slack_create_conversation"]
  assert.equal(create?.class, "share")
  assert.ok(DEFAULT_SCOPES.includes("channels:write"), "a public channel needs channels:write")
  assert.ok(DEFAULT_SCOPES.includes("groups:write"), "a private channel needs groups:write")
})

test("the default scopes let Slack post a reply", () => {
  const reply = manifest.methods["reply"]
  assert.equal(reply?.class, "send")
  assert.deepEqual(reply?.operations, ["auth.test", "chat.postMessage"])
  assert.ok(DEFAULT_SCOPES.includes("chat:write"), "chat.postMessage needs chat:write")
})

test("the default scopes let the send action open a person's direct message, share files and delete its own message", () => {
  assert.ok(manifest.methods["plan_send"]?.operations?.includes("conversations.open"))
  assert.ok(DEFAULT_SCOPES.includes("im:write"), "conversations.open with one person needs im:write")
  assert.ok(manifest.methods["send"]?.operations?.includes("files.completeUploadExternal"))
  assert.ok(DEFAULT_SCOPES.includes("files:write"), "files.completeUploadExternal needs files:write")
  assert.ok(manifest.methods["delete"]?.operations?.includes("chat.delete"))
  assert.ok(DEFAULT_SCOPES.includes("chat:write"), "chat.delete needs chat:write")
})

test("the Slack app manifest allows every default scope", () => {
  const app = JSON.parse(readFileSync(new URL("../../docs/slack-app-manifest.json", import.meta.url), "utf8")) as {
    readonly oauth_config: { readonly scopes: { readonly user: readonly string[] } }
  }
  const allowed = new Set(app.oauth_config.scopes.user)
  assert.deepEqual(DEFAULT_SCOPES.filter((scope) => !allowed.has(scope)), [])
})

test("the default scopes a sign-in lacks are the ones it was asked for", () => {
  assert.deepEqual(missingScopes(DEFAULT_SCOPES, DEFAULT_SCOPES), [])
  const granted = DEFAULT_SCOPES.filter((scope) => scope !== "channels:write" && scope !== "groups:write")
  assert.deepEqual(missingScopes(DEFAULT_SCOPES, granted), ["channels:write", "groups:write"])
  assert.deepEqual(missingScopes(DEFAULT_SCOPES, undefined), [])
  assert.deepEqual(missingScopes(["groups:history"], []), [], "a default the alias never asked for is not missing")
})
