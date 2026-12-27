/** A host can describe a connection from package data. Only the live account policy decides what to request. */
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { connectionPage, connectionView, type PluginPresentation } from "@we-the-rebel-alliance/plugin-contract/presentation"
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

const SIDECAR = presentation as unknown as PluginPresentation
const PROVIDER_ICON = "data:image/png;base64," + readFileSync(new URL("../../assets/icon-128.png", import.meta.url)).toString("base64")
const TARGET = {
  host: "host.example.test",
  subject: "slack:U0AAANA001",
  workspace: "T0AAWORK01",
  provider: manifest.plugin.name,
  alias: "work",
  attempt: "attempt-1",
}

test("neutral and two alternate-brand connection screens render actual copy, both themes and escaped unknown scopes", () => {
  const scopes = ["channels:read", "chat:write", "custom:unknown<scope>"]
  const neutral = connectionPage({ presentation: SIDECAR, providerIcon: PROVIDER_ICON, stage: "review", scopes })
  const branded = connectionPage({
    presentation: SIDECAR,
    providerIcon: PROVIDER_ICON,
    stage: "review",
    scopes,
    account: "work",
    brand: { name: "Northwind <Deploy>", accent: "#123456" },
  })
  const alternate = connectionPage({
    presentation: SIDECAR,
    providerIcon: PROVIDER_ICON,
    stage: "waiting",
    brand: { name: "Second Host", accent: "#abcdef", icon: PROVIDER_ICON },
    theme: "dark",
  })
  assert.match(neutral, /Connect Slack/)
  assert.match(neutral, /list public channels/)
  assert.match(neutral, /post, reply and delete messages/)
  assert.match(neutral, /custom:unknown&lt;scope&gt;/)
  assert.equal(neutral.includes("Northwind"), false)
  assert.equal(neutral.includes("Second Host"), false)
  assert.match(neutral, /data-theme="auto"/)
  assert.match(branded, /Northwind &lt;Deploy&gt;/)
  assert.match(branded, /Slack workspace/)
  assert.match(branded, /data-theme="auto"/)
  assert.match(alternate, /Second Host/)
  assert.match(alternate, /Waiting for approval/)
  assert.match(alternate, /data-theme="dark"/)
  assert.match(alternate, /second host/i, "the host brand is part of the page title or card")

  const view = connectionView({ presentation: SIDECAR, stage: "review", scopes })
  assert.deepEqual(view.access, [
    { scope: "channels:read", description: "list public channels" },
    { scope: "chat:write", description: "post, reply and delete messages" },
    { scope: "custom:unknown<scope>", description: "custom:unknown<scope>" },
  ])
})

test("a callback alone stays verifying, a wrong account fails, and connected shows only the verified grant", () => {
  const requested = ["channels:read", "chat:write", "users:read"]
  const callback = connectionView({ presentation: SIDECAR, stage: "connected", target: TARGET })
  assert.equal(callback.stage, "verifying", "a callback without a fresh probe never confirms the connection")

  const connected = connectionView({
    presentation: SIDECAR,
    stage: "connected",
    target: TARGET,
    scopes: requested,
    observation: { target: TARGET, state: "ready", grantedScopes: ["channels:read"] },
  })
  assert.equal(connected.stage, "connected")
  assert.deepEqual(connected.access, [{ scope: "channels:read", description: "list public channels" }], "only the verified grant is shown, not the review request")

  const wrongAccount = connectionView({
    presentation: SIDECAR,
    stage: "connected",
    target: TARGET,
    observation: { target: { ...TARGET, alias: "personal", subject: "slack:U0BBANA002" }, state: "ready", grantedScopes: requested },
  })
  assert.equal(wrongAccount.stage, "failed")
  assert.equal(JSON.stringify(wrongAccount).includes("personal"), false, "a mismatch never displays the other account")

  const limited = connectionView({
    presentation: SIDECAR,
    stage: "connected",
    target: TARGET,
    scopes: requested,
    observation: { target: TARGET, state: "ready", grantedScopes: ["channels:read"] },
  })
  assert.equal(limited.access.some((entry) => entry.scope === "chat:write"), false)

  const unverified = connectionView({
    presentation: SIDECAR,
    stage: "connected",
    target: TARGET,
    observation: { target: TARGET, state: "needs_sign_in", grantedScopes: requested },
  })
  assert.equal(unverified.stage, "failed")

  for (const stage of ["review", "waiting", "received", "verifying", "cancelled", "expired", "failed", "unavailable"] as const) {
    const view = connectionView({ presentation: SIDECAR, stage })
    assert.equal(view.stage, stage)
    assert.ok(view.title.trim().length > 0 && view.body.trim().length > 0, `${stage} has host copy`)
  }
})
