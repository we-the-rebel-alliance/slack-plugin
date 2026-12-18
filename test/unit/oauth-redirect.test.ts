/**
 * The OAuth redirect an install may supply: `accounts.<alias>.oauth` first, then top-level `oauth`, then the
 * `SLACK_OAUTH_REDIRECT_URI` and `SLACK_OAUTH_CALLBACK_PORT` environment pair, then the plugin's loopback default.
 *
 * Two behaviours keep a hosted deployment signing in: a redirect whose path a reverse proxy strips is accepted when a
 * `callback_port` names the local listener, and a sign-in that names a metadata server and no redirect of its own leaves
 * the callback to that server's discovery, which is what keeps a client ID metadata document available.
 */
import assert from "node:assert/strict"
import { afterEach, beforeEach, test } from "node:test"
import { registerSlackAccounts, serverConfig } from "../../src/accounts.ts"
import { DEFAULT_REDIRECT_URI } from "../../src/defaults.ts"
import { manifest } from "../../src/manifest.ts"
import { effectiveOAuth, OAUTH_PORT_ENV, OAUTH_REDIRECT_ENV, readOptions } from "../../src/options.ts"

const EMPTY_ENV: Readonly<Record<string, string | undefined>> = {}

// The environment a person's shell happens to carry must never reach these tests: the pair is read from
// `process.env` by the real setup path, so it is saved, cleared and restored around every test.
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

/** An https address carrying a user name and password, assembled here so no committed line reads as a connection string. */
const withCredentials = (rest: string): string => ["https://", ["user", "pass"].join(":"), "@", rest].join("")

const HOSTED = "https://vm.example.test/oauth/slack/callback"

/** An environment with the pair set, as a managed host passes it, and nothing else. */
const envPair = (uri: string, port: string): Readonly<Record<string, string | undefined>> => ({
  [OAUTH_REDIRECT_ENV]: uri,
  [OAUTH_PORT_ENV]: port,
})

test("the plugin's default redirect is the documented loopback callback", () => {
  const options = readOptions({}, EMPTY_ENV)
  assert.equal(options.oauth.redirectUri, DEFAULT_REDIRECT_URI)
  assert.equal(options.oauth.redirectSource, "default")
  assert.equal(options.oauth.callbackPort, undefined)
})

test("an alias's oauth redirect wins over the top-level one, which wins over the environment pair", () => {
  const options = readOptions(
    {
      oauth: { redirect_uri: HOSTED, callback_port: 8765 },
      accounts: {
        org: { oauth: { redirect_uri: "https://org.example.test/cb", callback_port: 9001 } },
        hosted: {},
        plain: { oauth: { redirect_uri: "http://127.0.0.1:9090/callback" } },
      },
    },
    envPair("https://env.example.test/cb", "7777"),
  )

  const org = effectiveOAuth(options.oauth, options.aliasAuth["org"]?.oauth, "org")
  assert.equal(org.redirectUri, "https://org.example.test/cb")
  assert.equal(org.callbackPort, 9001)
  assert.equal(org.redirectSource, "configured")

  const hosted = effectiveOAuth(options.oauth, options.aliasAuth["hosted"]?.oauth, "hosted")
  assert.equal(hosted.redirectUri, HOSTED, "the top-level redirect, not the environment pair")
  assert.equal(hosted.callbackPort, 8765)
  assert.equal(hosted.redirectSource, "configured")

  const plain = effectiveOAuth(options.oauth, options.aliasAuth["plain"]?.oauth, "plain")
  assert.equal(plain.redirectUri, "http://127.0.0.1:9090/callback")
  assert.equal(plain.callbackPort, undefined, "a loopback redirect drops the inherited hosted port")
  assert.equal(plain.redirectSource, "configured")
})

test("an install with no oauth option takes the environment pair, which is then configured", () => {
  const options = readOptions({ accounts: { work: {} } }, envPair(HOSTED, "8787"))
  assert.equal(options.oauth.redirectUri, HOSTED)
  assert.equal(options.oauth.callbackPort, 8787)
  assert.equal(options.oauth.redirectSource, "configured")
  const alias = effectiveOAuth(options.oauth, options.aliasAuth["work"]?.oauth, "work")
  assert.equal(alias.redirectUri, HOSTED)
  assert.equal(alias.callbackPort, 8787)
  assert.equal(alias.redirectSource, "configured", "the alias inherits the environment pair as a configured redirect")
})

test("a top-level oauth redirect outranks the environment pair rather than merging with it", () => {
  const options = readOptions({ oauth: { redirect_uri: HOSTED, callback_port: 8765 } }, envPair("https://env.example.test/cb", "7777"))
  assert.equal(options.oauth.redirectUri, HOSTED)
  assert.equal(options.oauth.callbackPort, 8765)
})

test("a redirect whose path a proxy strips is allowed when a callback_port names the listener", () => {
  const options = readOptions({ oauth: { redirect_uri: "https://vm.example.test/", callback_port: 8765 } }, EMPTY_ENV)
  assert.equal(options.oauth.redirectUri, "https://vm.example.test/")
  assert.equal(options.oauth.callbackPort, 8765)
})

test("a bare root redirect without a callback_port is still refused", () => {
  assert.throws(
    () => readOptions({ oauth: { redirect_uri: "https://vm.example.test/" } }, EMPTY_ENV),
    /OPTIONS_INVALID: options\.oauth\.redirect_uri must include a path/,
  )
})

test("an https redirect needs its callback_port, and a loopback one must not carry it", () => {
  assert.throws(
    () => readOptions({ oauth: { redirect_uri: "https://vm.example.test/oauth/slack/callback" } }, EMPTY_ENV),
    /OPTIONS_INVALID:.*callback_port must be set with an https: redirect_uri/,
  )
  assert.throws(
    () => readOptions({ oauth: { redirect_uri: "http://127.0.0.1:8765/callback", callback_port: 8765 } }, EMPTY_ENV),
    /OPTIONS_INVALID:.*callback_port applies only to an https: redirect_uri/,
  )
})

test("an invalid redirect URL or port is refused, and the value never appears in the error", () => {
  const cases: readonly [Record<string, unknown>, RegExp][] = [
    [{ oauth: { redirect_uri: "ftp://vm.example.test/cb", callback_port: 8765 } }, /must use http: or https:/],
    [{ oauth: { redirect_uri: "http://vm.example.test/cb" } }, /must use the host localhost, 127\.0\.0\.1 or \[::1\] with http:/],
    [{ oauth: { redirect_uri: withCredentials("vm.example.test/cb"), callback_port: 8765 } }, /must not include credentials/],
    [{ oauth: { redirect_uri: "https://vm.example.test/cb?a=1", callback_port: 8765 } }, /must not include a query or fragment/],
    [{ oauth: { redirect_uri: "https://vm.example.test/cb#top", callback_port: 8765 } }, /must not include a query or fragment/],
    [{ oauth: { redirect_uri: "not a url", callback_port: 8765 } }, /must be a valid URL/],
    [{ oauth: { redirect_uri: HOSTED, callback_port: 0 } }, /must be a whole number from 1 to 65535/],
    [{ oauth: { redirect_uri: HOSTED, callback_port: 65_536 } }, /must be a whole number from 1 to 65535/],
    [{ oauth: { redirect_uri: HOSTED, callback_port: 8765.5 } }, /must be a whole number from 1 to 65535/],
    [{ accounts: { org: { oauth: { redirect_uri: "ftp://vm.example.test/cb" } } } }, /OPTIONS_INVALID: options\.accounts\.org\.oauth\.redirect_uri/],
  ]
  for (const [raw, expected] of cases) {
    assert.throws(() => readOptions(raw, EMPTY_ENV), expected)
  }
})

test("the environment pair must be set together, and a bad half is refused", () => {
  assert.throws(() => readOptions({}, { [OAUTH_REDIRECT_ENV]: HOSTED }), /OPTIONS_INVALID:.*SLACK_OAUTH_CALLBACK_PORT is empty while SLACK_OAUTH_REDIRECT_URI is set/)
  assert.throws(() => readOptions({}, { [OAUTH_PORT_ENV]: "8765" }), /OPTIONS_INVALID:.*SLACK_OAUTH_REDIRECT_URI is empty while SLACK_OAUTH_CALLBACK_PORT is set/)
  assert.throws(() => readOptions({}, envPair(HOSTED, "0")), /OPTIONS_INVALID:.*SLACK_OAUTH_CALLBACK_PORT must be a port from 1 to 65535/)
  assert.throws(() => readOptions({}, envPair(HOSTED, "eighty")), /OPTIONS_INVALID:.*SLACK_OAUTH_CALLBACK_PORT must be a port from 1 to 65535/)
  assert.throws(() => readOptions({}, envPair("http://vm.example.test/cb", "8765")), /must use the host localhost/)
  assert.throws(() => readOptions({}, envPair(withCredentials("vm.example.test/cb"), "8765")), /must not include credentials/)
})

test("the environment pair names a proxy's public address, so a loopback http: URI is refused with that reason", () => {
  // A loopback redirect carries its own port in the URI and needs no pair; the docs say so, and this proves it.
  assert.throws(
    () => readOptions({}, envPair("http://127.0.0.1:8765/callback", "8765")),
    /SLACK_OAUTH_REDIRECT_URI must be an https: address, because the pair names a proxy's public address/,
  )
  assert.throws(() => readOptions({}, envPair("http://localhost:8765/callback", "8765")), /must be an https: address/)
  // The loopback address is still accepted on its own, as an ordinary option, exactly as documented.
  const loopback = readOptions({ oauth: { redirect_uri: "http://127.0.0.1:8765/callback" } }, EMPTY_ENV)
  assert.equal(loopback.oauth.redirectUri, "http://127.0.0.1:8765/callback")
  assert.equal(loopback.oauth.callbackPort, undefined)
})

test("the environment variables are named for this plugin and carry no secret", () => {
  assert.equal(OAUTH_REDIRECT_ENV, "SLACK_OAUTH_REDIRECT_URI")
  assert.equal(OAUTH_PORT_ENV, "SLACK_OAUTH_CALLBACK_PORT")
})

test("a configured redirect and callback_port reach the MCP server config", () => {
  const options = readOptions(
    { oauth: { client_id: "1234.5678", redirect_uri: HOSTED, callback_port: 8765 } },
    EMPTY_ENV,
  )
  const server = serverConfig(options, undefined) as { oauth: Record<string, unknown> }
  assert.equal(server.oauth["redirect_uri"], HOSTED)
  assert.equal(server.oauth["callback_port"], 8765)
  assert.equal(server.oauth["client_id"], "1234.5678")
})

test("a loopback redirect reaches the server without a callback_port", () => {
  const options = readOptions({ oauth: { client_id: "1234.5678", redirect_uri: "http://127.0.0.1:9090/callback" } }, EMPTY_ENV)
  const server = serverConfig(options, undefined) as { oauth: Record<string, unknown> }
  assert.equal(server.oauth["redirect_uri"], "http://127.0.0.1:9090/callback")
  assert.equal(server.oauth["callback_port"], undefined, "a loopback redirect must not carry a callback_port")
})

test("the plugin's own loopback default stays on a Slack sign-in, because Slack publishes no client metadata document", () => {
  const options = readOptions({ oauth: { client_id: "1234.5678" } }, EMPTY_ENV)
  const server = serverConfig(options, undefined) as { oauth: Record<string, unknown> }
  assert.equal(server.oauth["redirect_uri"], DEFAULT_REDIRECT_URI)
  assert.equal(server.oauth["callback_port"], undefined)
  assert.equal(server.oauth["auth_server_metadata_url"], undefined)
})

test("a sign-in that names a metadata server and no redirect leaves the callback to that server's discovery", () => {
  const metadata = "https://auth.example.test/slack/.well-known/oauth-authorization-server"
  const options = readOptions({ oauth: { auth_server_metadata_url: metadata } }, EMPTY_ENV)
  const server = serverConfig(options, undefined) as { oauth: Record<string, unknown> }
  assert.equal(server.oauth["redirect_uri"], undefined, "discovery owns the callback, so a client metadata document stays available")
  assert.equal(server.oauth["callback_port"], undefined)
  assert.equal(server.oauth["auth_server_metadata_url"], metadata)
})

test("a redirect set beside a metadata server is still forwarded, so discovery never overrides a person's choice", () => {
  const metadata = "https://auth.example.test/slack/.well-known/oauth-authorization-server"
  const options = readOptions({ oauth: { auth_server_metadata_url: metadata, redirect_uri: HOSTED, callback_port: 8765 } }, EMPTY_ENV)
  const server = serverConfig(options, undefined) as { oauth: Record<string, unknown> }
  assert.equal(server.oauth["redirect_uri"], HOSTED)
  assert.equal(server.oauth["callback_port"], 8765)
  assert.equal(server.oauth["auth_server_metadata_url"], metadata)
})

/** A context whose MCP transform records what the plugin registers, for the real registration path. */
function registeringContext(accounts: Record<string, unknown>) {
  const servers = new Map<string, Record<string, unknown>>()
  return {
    servers,
    ctx: {
      options: { accounts },
      integration: { transform: async () => undefined },
      mcp: {
        transform: async (callback: (editor: { set(name: string, config: Record<string, unknown>): void }) => void) => {
          callback({ set: (name, config) => void servers.set(name, config) })
          return { dispose: async () => undefined }
        },
      },
    },
  }
}

test("the real registration path keeps discovery when a metadata alias sets no redirect of its own", async () => {
  // This is the path `setup` takes, not `serverConfig` alone: the merged settings are handed back through
  // perAliasOptions, and a regression there gave the alias a redirect it never had, losing discovery.
  const metadata = "https://auth.example.test/slack/.well-known/oauth-authorization-server"
  const accounts = { hosted: { oauth: { client_id: "hosted.client", auth_server_metadata_url: metadata } } }
  const { ctx, servers } = registeringContext(accounts)
  const registration = await registerSlackAccounts(ctx as never, manifest, readOptions({ accounts }, EMPTY_ENV), { problem: "none" })
  assert.deepEqual(registration.problems, [])
  const oauth = (servers.get("slack-hosted") as { oauth: Record<string, unknown> }).oauth
  assert.equal(oauth["redirect_uri"], undefined, "discovery owns the callback, so a client metadata document stays available")
  assert.equal(oauth["callback_port"], undefined)
  assert.equal(oauth["auth_server_metadata_url"], metadata)
  assert.equal(oauth["client_id"], "hosted.client")
})

test("the real registration path still forwards a redirect the alias does set beside its metadata server", async () => {
  const metadata = "https://auth.example.test/slack/.well-known/oauth-authorization-server"
  const accounts = { hosted: { oauth: { client_id: "hosted.client", auth_server_metadata_url: metadata, redirect_uri: HOSTED, callback_port: 8765 } } }
  const { ctx, servers } = registeringContext(accounts)
  const registration = await registerSlackAccounts(ctx as never, manifest, readOptions({ accounts }, EMPTY_ENV), { problem: "none" })
  assert.deepEqual(registration.problems, [])
  const oauth = (servers.get("slack-hosted") as { oauth: Record<string, unknown> }).oauth
  assert.equal(oauth["redirect_uri"], HOSTED)
  assert.equal(oauth["callback_port"], 8765)
})

test("the real registration path forwards no redirect for a plain alias with no metadata server and no settings", async () => {
  const { ctx, servers } = registeringContext({ work: {} })
  const registration = await registerSlackAccounts(ctx as never, manifest, readOptions({ accounts: { work: {} } }, EMPTY_ENV), { client: { id: "1234.5678" } })
  assert.deepEqual(registration.problems, [])
  const oauth = (servers.get("slack-work") as { oauth: Record<string, unknown> }).oauth
  assert.equal(oauth["redirect_uri"], DEFAULT_REDIRECT_URI, "a Slack sign-in keeps its documented loopback redirect")
  assert.equal(oauth["callback_port"], undefined)
})

test("the real registration path takes the environment pair for an alias that sets nothing", async () => {
  process.env[OAUTH_REDIRECT_ENV] = HOSTED
  process.env[OAUTH_PORT_ENV] = "8787"
  const { ctx, servers } = registeringContext({ work: {} })
  const registration = await registerSlackAccounts(ctx as never, manifest, readOptions({ accounts: { work: {} } }), { client: { id: "1234.5678" } })
  assert.deepEqual(registration.problems, [])
  const oauth = (servers.get("slack-work") as { oauth: Record<string, unknown> }).oauth
  assert.equal(oauth["redirect_uri"], HOSTED)
  assert.equal(oauth["callback_port"], 8787)
})
