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
import { DEFAULT_SCOPES, READ_SCOPES, WRITE_SCOPES } from "../../src/defaults.ts"
import { manifest } from "../../src/manifest.ts"
import { policyOf, requestedScopes, shortfallFor, shortfallsFor } from "../../src/scopes.ts"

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
  assert.ok(manifest.methods["send"]?.operations?.includes("conversations.open"), "conversations.open runs in the commit, not the read preview")
  assert.equal(manifest.methods["plan_send"]?.operations?.includes("conversations.open"), false, "plan_send opens nothing")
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

test("Read-only and Read and write split the default scopes with nothing missing or repeated", () => {
  assert.deepEqual([...READ_SCOPES].sort(), [...new Set(READ_SCOPES)].sort())
  assert.deepEqual([...WRITE_SCOPES].sort(), [...new Set(WRITE_SCOPES)].sort())
  assert.deepEqual([...READ_SCOPES, ...WRITE_SCOPES].sort(), [...DEFAULT_SCOPES].sort())
  assert.deepEqual(READ_SCOPES.filter((scope) => WRITE_SCOPES.includes(scope)), [])
  assert.deepEqual(requestedScopes(policyOf({ access: "read" }, DEFAULT_SCOPES)), READ_SCOPES)
  assert.deepEqual(requestedScopes(policyOf({ access: "write" }, DEFAULT_SCOPES)), DEFAULT_SCOPES)
})

test("a Read and write sign-in that holds every default scope has no shortfall", () => {
  const policy = policyOf({ access: "write" }, DEFAULT_SCOPES)
  assert.deepEqual(shortfallsFor(policy, DEFAULT_SCOPES), [])
  assert.deepEqual(shortfallsFor(policy, [...DEFAULT_SCOPES, "groups:history"]), [], "a scope outside the defaults is not one")
})

test("a missing write scope is a sign-in shortfall, and its answer preselects Read and write", () => {
  const policy = policyOf({ access: "write" }, DEFAULT_SCOPES)
  const granted = DEFAULT_SCOPES.filter((scope) => scope !== "channels:write" && scope !== "groups:write")
  const shortfalls = shortfallsFor(policy, granted)
  assert.deepEqual(shortfalls.map((shortfall) => shortfall.fix), ["sign_in", "sign_in"])
  assert.deepEqual(shortfalls.map((shortfall) => shortfall.signIn), [{ access: "write" }, { access: "write" }])
  assert.match(shortfalls[0]?.what ?? "", /create a public channel and invite people/)
  assert.match(shortfalls[1]?.what ?? "", /create a private channel and invite people/)
  assert.ok(shortfalls.every((shortfall) => shortfall.what.length <= 160 && !/[\u0000-\u001f\u007f]/.test(shortfall.what)))
})

test("a Read-only sign-in reports each write scope it could allow by signing in again", () => {
  const policy = policyOf({ access: "read" }, DEFAULT_SCOPES)
  const shortfalls = shortfallsFor(policy, READ_SCOPES)
  assert.deepEqual(shortfalls.map((shortfall) => shortfall.signIn), WRITE_SCOPES.map(() => ({ access: "write" })))
  assert.ok(shortfalls.every((shortfall) => shortfall.fix === "sign_in"))
  assert.ok(shortfalls.some((shortfall) => /post, reply and delete messages/.test(shortfall.what)))
})

test("a write scope the app does not offer is a provider-admin shortfall, with no sign-in answer", () => {
  const offered = DEFAULT_SCOPES.filter((scope) => scope !== "chat:write")
  const policy = policyOf({ access: "write" }, offered)
  const granted = offered
  const shortfall = shortfallsFor(policy, granted).find((entry) => /post, reply and delete messages/.test(entry.what))
  assert.deepEqual(shortfall, { what: "Slack: post, reply and delete messages", fix: "provider_admin" })
  assert.equal("signIn" in (shortfall ?? {}), false)
})

test("a write scope the alias's own list leaves out is a settings shortfall", () => {
  const ceiling = DEFAULT_SCOPES.filter((scope) => scope !== "files:write")
  const policy = policyOf({ access: "write", scopes: ceiling }, DEFAULT_SCOPES)
  const shortfall = shortfallsFor(policy, ceiling).find((entry) => /share files/.test(entry.what))
  assert.deepEqual(shortfall, { what: "Slack: share files", fix: "settings" })
})

test("a missing read scope names the same choice the person made", () => {
  assert.deepEqual(shortfallFor("users:read", policyOf({ access: "read" }, DEFAULT_SCOPES)).signIn, { access: "read" })
  assert.deepEqual(shortfallFor("users:read", policyOf({ access: "write" }, DEFAULT_SCOPES)).signIn, { access: "write" })
})
