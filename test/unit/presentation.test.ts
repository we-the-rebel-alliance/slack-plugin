/** A host can describe a connection from package data. Only the live account policy decides what to request. */
import assert from "node:assert/strict"
import { test } from "node:test"
import presentation from "../../presentation.v1.json" with { type: "json" }
import { serverConfig } from "../../src/accounts.ts"
import { DEFAULT_SCOPES } from "../../src/defaults.ts"
import { manifest } from "../../src/manifest.ts"
import { readOptions } from "../../src/options.ts"
import { policyOf, shortfallFor } from "../../src/scopes.ts"

test("the connection describes Slack without a host, redirect, access choice or grant", () => {
  const { plugin } = manifest
  const policy = policyOf(undefined, DEFAULT_SCOPES)
  const descriptions = Object.fromEntries(DEFAULT_SCOPES.map((scope) => {
    const { what } = shortfallFor(scope, policy)
    assert.match(what, /^Slack: /)
    return [scope, what.slice("Slack: ".length)]
  }))

  assert.deepEqual(presentation, {
    schemaVersion: 1,
    provider: { id: plugin.name, label: plugin.title },
    artwork: [
      { iconIndex: 0, purpose: "provider", background: "light" },
      { iconIndex: 1, purpose: "provider", background: "light", size: 128 },
      { iconIndex: 2, purpose: "provider", background: "light", size: 256 },
    ],
    connection: {
      accountLabel: "Slack workspace",
      instructions: "Choose the Slack workspace you want to connect and review the access requested for this account.",
      setup: { kind: "provider_registration", audience: "admin" },
      scopeDescriptions: descriptions,
    },
  })
})

test("only describe the scopes the chosen workspace can request", () => {
  const work = { access: "read", scopes: ["channels:history", "users:read", "chat:write"] }
  const options = readOptions({
    oauth: { client_id: "example", scopes: ["channels:history", "im:read", "chat:write"] },
    accounts: { work },
  }, {})
  const oauth = serverConfig(options, work, "work")["oauth"] as { scope: string }
  const descriptions: Readonly<Record<string, string>> = presentation.connection.scopeDescriptions
  assert.deepEqual(oauth.scope.split(" ").map((scope) => descriptions[scope]), ["read public channel messages"])
  assert.throws(() => serverConfig(options, { ...work, scopes: ["chat:write"] }, "work"), /leaves no read scope/)
})

test("the administrator setup hint does not turn on local OAuth for a broker account", () => {
  const managed = { mode: "broker" }
  const options = readOptions({ oauth: { client_id: "example" }, accounts: { managed } }, {})
  assert.equal(serverConfig(options, managed, "managed")["oauth"], false)
})
