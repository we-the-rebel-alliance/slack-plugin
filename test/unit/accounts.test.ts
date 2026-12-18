/**
 * The account wiring: the Slack-app client ID, one server per alias with that alias's scopes, and no server without a
 * client ID. Nothing here needs a real host: two transforms and a connection store are enough.
 */
import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, test } from "node:test"
import { accountName } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { DEFAULT_CONNECTOR_TOKEN_SYMBOL } from "@we-the-rebel-alliance/plugin-contract/credentials"
import { APP_INTEGRATION_ID, registerAppIntegration, registerSlackAccounts, resolveClient, serverConfig, serverName } from "../../src/accounts.ts"
import { DEFAULT_SCOPES, READ_SCOPES, WRITE_SCOPES } from "../../src/defaults.ts"
import { manifest } from "../../src/manifest.ts"
import { OAUTH_PORT_ENV, OAUTH_REDIRECT_ENV, readOptions } from "../../src/options.ts"
import { createBrokerTokenCache } from "../../src/provider/broker.ts"
import { createSlackProvider } from "../../src/provider/slack.ts"
import { policyOf, requestedScopes } from "../../src/scopes.ts"

const OPTIONS = readOptions({ accounts: { work: {}, personal: { scopes: ["channels:read"] } }, oauth: { client_id: "1234.5678", scopes: ["channels:read", "users:read"] } }, {})

// The environment a person's shell happens to carry must never reach these tests: the options reader takes the OAuth
// environment pair from `process.env`, so it is saved, cleared and restored around every test.
const AMBIENT: Record<string, string | undefined> = {}
beforeEach(() => {
  for (const key of [OAUTH_REDIRECT_ENV, OAUTH_PORT_ENV]) {
    AMBIENT[key] = process.env[key]
    delete process.env[key]
  }
})
afterEach(() => {
  for (const key of [OAUTH_REDIRECT_ENV, OAUTH_PORT_ENV]) {
    if (AMBIENT[key] === undefined) delete process.env[key]
    else process.env[key] = AMBIENT[key]
  }
})

test("one server per alias, named from the plugin's name", () => {
  assert.equal(serverName("default"), "slack")
  assert.equal(serverName("work"), "slack-work")
  assert.equal(accountName("slack", "personal"), "slack-personal")
})

test("a server carries the app's client ID, the alias's requested scopes and the plugin's redirect", () => {
  const server = serverConfig(OPTIONS, undefined) as { type: string; url: string; oauth: Record<string, unknown> }
  assert.equal(server.type, "remote")
  assert.equal(server.url, "https://mcp.slack.com/mcp")
  assert.equal(server.oauth["client_id"], "1234.5678")
  assert.equal(server.oauth["redirect_uri"], "http://localhost:8765/callback")
  assert.equal(server.oauth["scope"], "channels:read users:read")
  assert.deepEqual(requestedScopes(policyOf({ scopes: ["channels:read"] }, DEFAULT_SCOPES)), ["channels:read"])
  assert.deepEqual(requestedScopes(policyOf(undefined, DEFAULT_SCOPES)), DEFAULT_SCOPES)
})

test("a Read-only sign-in asks only the read scopes, and a Read and write sign-in asks both", () => {
  assert.deepEqual(requestedScopes(policyOf({ access: "read" }, DEFAULT_SCOPES)), READ_SCOPES)
  assert.deepEqual(requestedScopes(policyOf({ access: "write" }, DEFAULT_SCOPES)), DEFAULT_SCOPES)
  assert.deepEqual(requestedScopes(policyOf(undefined, DEFAULT_SCOPES)), DEFAULT_SCOPES, "no choice means Read and write")
  for (const scope of WRITE_SCOPES) assert.ok(requestedScopes(policyOf({ access: "write" }, DEFAULT_SCOPES)).includes(scope), scope)
  for (const scope of WRITE_SCOPES) assert.ok(!requestedScopes(policyOf({ access: "read" }, DEFAULT_SCOPES)).includes(scope), scope)
})

test("a sign-in asks only for scopes the app offers and the alias allows", () => {
  const offered = DEFAULT_SCOPES.filter((scope) => scope !== "chat:write")
  assert.ok(!requestedScopes(policyOf({ access: "write" }, offered)).includes("chat:write"), "the app does not offer it")
  assert.ok(!requestedScopes(policyOf({ access: "write", scopes: ["channels:read"] }, DEFAULT_SCOPES)).includes("chat:write"), "the alias's own list narrows it")
  assert.deepEqual(requestedScopes(policyOf({ access: "write", scopes: ["channels:read"] }, DEFAULT_SCOPES)), ["channels:read"])
})

test("a profile that leaves no scope for the chosen access is refused, never an empty sign-in", () => {
  assert.throws(() => requestedScopes(policyOf({ access: "read", scopes: ["chat:write"] }, DEFAULT_SCOPES)), /leaves no read scope/)
})

test("the Slack app integration is registered with a client-ID key method", async () => {
  const seen: { updated?: string; method?: Record<string, unknown> } = {}
  const integration = {
    transform: async (callback: (editor: unknown) => void) => {
      callback({
        update: (id: string) => {
          seen.updated = id
        },
        method: {
          update: (registration: Record<string, unknown>) => {
            seen.method = registration
          },
        },
      })
    },
  }
  await registerAppIntegration(integration as never)
  assert.equal(seen.updated, APP_INTEGRATION_ID)
  assert.equal(seen.method?.["integrationID"], APP_INTEGRATION_ID)
  assert.equal((seen.method?.["method"] as { type: string }).type, "key")
})

test("resolveClient reads options first, then the /connect entry", async () => {
  const fromOptions = await resolveClient({ connection: { active: async () => undefined, resolve: async () => undefined } } as never, OPTIONS)
  assert.equal(fromOptions.client?.id, "1234.5678")
  const integration = {
    connection: {
      active: async (id: string) => (id === APP_INTEGRATION_ID ? { type: "credential", id } : undefined),
      resolve: async () => ({ type: "key", key: "9999.0000", metadata: { client_secret: "secret" } }),
      status: async () => undefined,
    },
  }
  const fromConnect = await resolveClient(integration as never, readOptions({}))
  assert.deepEqual(fromConnect, { client: { id: "9999.0000", secret: "secret" } })
})

test("no client ID means no server, and status names it", async () => {
  const problems: string[] = []
  const ctx = {
    options: { accounts: { work: {}, personal: {} } },
    integration: { transform: async () => undefined },
    mcp: {
      transform: async () => {
        problems.push("registered")
      },
    },
  }
  const registration = await registerSlackAccounts(ctx as never, manifest, OPTIONS, { problem: "no Slack app client ID is set" })
  assert.deepEqual(problems, [])
  assert.deepEqual(registration.accounts, [])
  assert.deepEqual(registration.problems, ["no Slack app client ID is set"])
})

test("registering with a client ID asks for one server per alias", async () => {
  const registered: string[] = []
  const ctx = {
    options: { accounts: { work: {}, personal: {} } },
    integration: { transform: async () => undefined },
    mcp: {
      transform: async (callback: (editor: { set(name: string): void }) => void) => {
        callback({ set: (name: string) => void registered.push(name) })
      },
    },
  }
  const registration = await registerSlackAccounts(ctx as never, manifest, OPTIONS, { client: { id: "1234.5678" } })
  assert.deepEqual(registered.sort(), ["slack-personal", "slack-work"])
  assert.deepEqual(registration.accounts.map((account) => account.alias), ["work", "personal"])
  assert.deepEqual(registration.problems, [])
})

test("per-alias oauth overrides and hosted https redirect_uri apply independently without global client_id", async () => {
  const opts = readOptions({
    accounts: {
      org: {
        oauth: {
          client_id: "org.client",
          redirect_uri: "https://vm.example.test/oauth/slack/callback",
          callback_port: 8765,
          auth_server_metadata_url: "https://auth.example.test/slack/.well-known/oauth-authorization-server",
          scopes: ["channels:read", "users:read"],
        },
      },
      personal: {
        oauth: {
          client_id: "personal.client",
          redirect_uri: "http://[::1]:9090/callback",
        },
      },
    },
  })
  const servers = new Map<string, Record<string, unknown>>()
  const ctx = {
    options: {
      accounts: {
        org: {
          oauth: {
            client_id: "org.client",
            redirect_uri: "https://vm.example.test/oauth/slack/callback",
            callback_port: 8765,
            auth_server_metadata_url: "https://auth.example.test/slack/.well-known/oauth-authorization-server",
            scopes: ["channels:read", "users:read"],
          },
        },
        personal: {
          oauth: {
            client_id: "personal.client",
            redirect_uri: "http://[::1]:9090/callback",
          },
        },
      },
    },
    integration: { transform: async () => undefined },
    mcp: {
      transform: async (callback: (editor: { set(name: string, cfg: Record<string, unknown>): void }) => void) => {
        callback({ set: (name, cfg) => void servers.set(name, cfg) })
      },
    },
  }
  const registration = await registerSlackAccounts(ctx as never, manifest, opts, { problem: "no global client ID" })
  assert.deepEqual(registration.problems, [])
  assert.deepEqual(servers.get("slack-org"), {
    type: "remote",
    url: "https://mcp.slack.com/mcp",
    oauth: {
      client_id: "org.client",
      redirect_uri: "https://vm.example.test/oauth/slack/callback",
      callback_port: 8765,
      scope: "channels:read users:read",
      auth_server_metadata_url: "https://auth.example.test/slack/.well-known/oauth-authorization-server",
    },
  })
  assert.deepEqual(servers.get("slack-personal"), {
    type: "remote",
    url: "https://mcp.slack.com/mcp",
    oauth: {
      client_id: "personal.client",
      redirect_uri: "http://[::1]:9090/callback",
      scope: DEFAULT_SCOPES.join(" "),
    },
  })
})

test("broker mode registers without a local client_id, using metadata URL when set or oauth: false otherwise", async () => {
  const opts = readOptions({
    connectorTokenEndpoint: "https://broker.example.test/connector-tokens",
    accounts: {
      corp: {
        mode: "broker",
        oauth: {
          auth_server_metadata_url: "https://broker.example.test/slack/metadata",
          redirect_uri: "https://vm.example.test/oauth/slack",
          callback_port: 8765,
        },
      },
      webonly: {
        mode: "broker",
        broker: { endpoint: "http://127.0.0.1:4099/connector-tokens" },
      },
    },
  })
  const servers = new Map<string, Record<string, unknown>>()
  const ctx = {
    options: {
      connectorTokenEndpoint: "https://broker.example.test/connector-tokens",
      accounts: {
        corp: {
          mode: "broker",
          oauth: {
            auth_server_metadata_url: "https://broker.example.test/slack/metadata",
            redirect_uri: "https://vm.example.test/oauth/slack",
            callback_port: 8765,
          },
        },
        webonly: {
          mode: "broker",
          broker: { endpoint: "http://127.0.0.1:4099/connector-tokens" },
        },
      },
    },
    integration: { transform: async () => undefined },
    mcp: {
      transform: async (callback: (editor: { set(name: string, cfg: Record<string, unknown>): void }) => void) => {
        callback({ set: (name, cfg) => void servers.set(name, cfg) })
      },
    },
  }
  const registration = await registerSlackAccounts(ctx as never, manifest, opts, { problem: "no global client ID" })
  assert.deepEqual(registration.problems, [])
  assert.deepEqual(servers.get("slack-corp"), {
    type: "remote",
    url: "https://mcp.slack.com/mcp",
    oauth: {
      redirect_uri: "https://vm.example.test/oauth/slack",
      callback_port: 8765,
      scope: DEFAULT_SCOPES.join(" "),
      auth_server_metadata_url: "https://broker.example.test/slack/metadata",
    },
  })
  assert.deepEqual(servers.get("slack-webonly"), {
    type: "remote",
    url: "https://mcp.slack.com/mcp",
    oauth: false,
  })
})

test("invalid per-alias oauth redirect pairing and broker options without broker mode are refused", () => {
  assert.throws(
    () => readOptions({ accounts: { org: { oauth: { redirect_uri: "https://vm.example.test/cb" } } } }),
    /OPTIONS_INVALID:.*callback_port/,
  )
  assert.throws(
    () => readOptions({ accounts: { org: { broker: { endpoint: "https://broker.example.test/t" } } } }),
    /OPTIONS_INVALID:.*mode is "broker"/,
  )
})

test("mixed oauth and broker accounts never leak global client_id or client_secret into broker aliases", async () => {
  const cs = ["slack", "global", "s"].join("-")
  const rawOptions = {
    oauth: { client_id: "global.client", client_secret: cs },
    accounts: {
      personal: {},
      corp: { mode: "broker" },
      corpmeta: { mode: "broker", oauth: { auth_server_metadata_url: "https://broker.example.test/slack/meta" } },
    },
  }
  const opts = readOptions(rawOptions)
  const servers = new Map<string, Record<string, unknown>>()
  const ctx = {
    options: rawOptions,
    integration: { transform: async () => undefined },
    mcp: {
      transform: async (callback: (editor: { set(name: string, cfg: Record<string, unknown>): void }) => void) => {
        callback({ set: (name, cfg) => void servers.set(name, cfg) })
      },
    },
  }
  const registration = await registerSlackAccounts(ctx as never, manifest, opts, {
    client: { id: "global.client", secret: cs },
  })
  assert.deepEqual(registration.problems, [])
  assert.deepEqual(servers.get("slack-personal"), {
    type: "remote",
    url: "https://mcp.slack.com/mcp",
    oauth: {
      client_id: "global.client",
      client_secret: cs,
      redirect_uri: "http://localhost:8765/callback",
      scope: DEFAULT_SCOPES.join(" "),
    },
  })
  assert.deepEqual(servers.get("slack-corp"), {
    type: "remote",
    url: "https://mcp.slack.com/mcp",
    oauth: false,
  })
  const corpMetaOauth = (servers.get("slack-corpmeta") as { oauth: Record<string, unknown> }).oauth
  assert.equal(corpMetaOauth["client_id"], undefined)
  assert.equal(corpMetaOauth["client_secret"], undefined)
  assert.equal(corpMetaOauth["auth_server_metadata_url"], "https://broker.example.test/slack/meta")
})

test("broker mode parses orgId/connectorKind, uses connectorToken bridge, and persists zero secrets on disk", async () => {
  const rawOptions = {
    accounts: {
      corp: {
        mode: "broker",
        broker: { orgId: "org_acme", connectorKind: "slack" },
      },
    },
  }
  const opts = readOptions(rawOptions)
  assert.equal(opts.aliasAuth["corp"]?.brokerOrgId, "org_acme")
  assert.equal(opts.aliasAuth["corp"]?.brokerConnectorKind, "slack")
  assert.throws(() => readOptions({ accounts: { corp: { mode: "broker", broker: { connectorKind: "Bad!" } } } }), /OPTIONS_INVALID:/)
  assert.throws(() => readOptions({ accounts: { corp: { mode: "broker", broker: { orgId: "   " } } } }), /OPTIONS_INVALID:/)

  const tmpBase = process.env["TMPDIR"] ?? tmpdir()
  mkdirSync(tmpBase, { recursive: true })
  const sandbox = mkdtempSync(join(tmpBase, "slack-broker-zero-"))
  const prevHome = process.env["HOME"]
  const prevXdgData = process.env["XDG_DATA_HOME"]
  const prevXdgConfig = process.env["XDG_CONFIG_HOME"]
  process.env["HOME"] = sandbox
  process.env["XDG_DATA_HOME"] = join(sandbox, "data")
  process.env["XDG_CONFIG_HOME"] = join(sandbox, "config")
  mkdirSync(process.env["XDG_DATA_HOME"], { recursive: true })
  mkdirSync(process.env["XDG_CONFIG_HOME"], { recursive: true })

  const sym = Symbol.for(DEFAULT_CONNECTOR_TOKEN_SYMBOL)
  const store = globalThis as unknown as Record<symbol, unknown>
  const prevBridge = store[sym]
  const tok = ["xoxp", "ephemeral", "600s"].join("-")
  const seenBridge: { kind: string; opts: unknown }[] = []
  store[sym] = Object.freeze({
    connectorToken: async (kind: string, callOpts?: unknown) => {
      seenBridge.push({ kind, opts: callOpts })
      return { accessToken: tok, expiresIn: 600, orgId: "org_acme" }
    },
  })

  const prevFetch = globalThis.fetch
  globalThis.fetch = (async () => ({
    status: 200,
    headers: { get: () => "channels:read,users:read" },
    json: async () => ({ ok: true, team_id: "T0AACORP01", team: "Acme", user_id: "U0AACORP01", user: "Ada" }),
  })) as unknown as typeof globalThis.fetch

  try {
    const servers = new Map<string, Record<string, unknown>>()
    const integrationTouched: string[] = []
    const ctx = {
      options: rawOptions,
      tool: { list: async () => [] },
      integration: {
        transform: async () => {
          integrationTouched.push("transform")
        },
        connection: {
          active: async () => {
            integrationTouched.push("active")
            return undefined
          },
          resolve: async () => {
            integrationTouched.push("resolve")
            return undefined
          },
        },
      },
      mcp: {
        list: async () => ({ data: [] }),
        transform: async (callback: (editor: { set(name: string, cfg: Record<string, unknown>): void }) => void) => {
          callback({ set: (name, cfg) => void servers.set(name, cfg) })
        },
      },
    }
    const reg = await registerSlackAccounts(ctx as never, manifest, opts, { problem: "no global client ID" })
    assert.deepEqual(reg.problems, [])
    assert.deepEqual(servers.get("slack-corp"), { type: "remote", url: "https://mcp.slack.com/mcp", oauth: false })

    const cache = createBrokerTokenCache({
      endpointFor: (alias) => opts.aliasAuth[alias]?.brokerEndpoint ?? opts.connectorTokenEndpoint,
      orgIdFor: (alias) => opts.aliasAuth[alias]?.brokerOrgId,
      kindFor: (alias) => opts.aliasAuth[alias]?.brokerConnectorKind,
      scopesFor: (_alias) => requestedScopes(policyOf(undefined, opts.oauth.scopes)),
    })
    const provider = createSlackProvider(ctx as never, () => policyOf(undefined, opts.oauth.scopes), {
      isBroker: (alias) => opts.aliasAuth[alias]?.mode === "broker",
      resolve: (alias, method, signal, callOptions) => cache.resolve(alias, method, signal, callOptions),
      invalidate: (alias) => cache.invalidate(alias),
    })
    const id = await provider.identity("corp")
    assert.equal(id.teamId, "T0AACORP01")
    assert.equal(seenBridge[0]?.kind, "slack")
    assert.equal((seenBridge[0]?.opts as Record<string, unknown>)["orgId"], "org_acme")
    assert.equal((seenBridge[0]?.opts as Record<string, unknown>)["account"], "corp")
    assert.deepEqual(integrationTouched, [], "broker mode must never read or mutate OpenCode integration store")

    const walkFiles = (dir: string): string[] => {
      if (!existsSync(dir)) return []
      return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory() ? walkFiles(join(dir, entry.name)) : [join(dir, entry.name)],
      )
    }
    for (const file of walkFiles(sandbox)) {
      const content = readFileSync(file, "utf8")
      assert.equal(content.includes(tok), false, `${file} persisted broker access token`)
      assert.equal(/clientSecret|client_secret|refresh_token/.test(content), false, `${file} persisted OAuth secret`)
    }
  } finally {
    globalThis.fetch = prevFetch
    if (prevBridge === undefined) delete store[sym]
    else store[sym] = prevBridge
    if (prevHome === undefined) delete process.env["HOME"]
    else process.env["HOME"] = prevHome
    if (prevXdgData === undefined) delete process.env["XDG_DATA_HOME"]
    else process.env["XDG_DATA_HOME"] = prevXdgData
    if (prevXdgConfig === undefined) delete process.env["XDG_CONFIG_HOME"]
    else process.env["XDG_CONFIG_HOME"] = prevXdgConfig
    rmSync(sandbox, { recursive: true, force: true })
  }
})
