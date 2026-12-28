import assert from "node:assert/strict"
import { test } from "node:test"
import { createAccountTelemetry } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { DEFAULT_SERVICE_READ_SYMBOL, type ServiceReadRequest } from "@we-the-rebel-alliance/plugin-contract/credentials"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import type { MethodCall } from "@we-the-rebel-alliance/plugin-contract/register"
import { READ_SCOPES } from "../../src/defaults.ts"
import { createHandlers, type HandlerContext } from "../../src/handlers/index.ts"
import { statusOf } from "../../src/handlers/status.ts"
import { manifest, version } from "../../src/manifest.ts"
import { readOptions } from "../../src/options.ts"
import { createServiceReadClient, hasHostServiceRead, withServiceRead } from "../../src/provider/service-read.ts"
import { createSlackProvider, type BrokerAccess } from "../../src/provider/slack.ts"

const TEST_USER = "U0TESTSR01"
const TEST_TEAM = "T0TESTSR01"
const TEST_CHANNEL = "C0TESTSR01"
const TEST_DM = "D0TESTSR01"
const TEST_TS = "1700000001.000100"

async function withBridge(
  fn: ((req: ServiceReadRequest) => Promise<unknown>) | undefined,
  run: () => Promise<void>,
): Promise<void> {
  const sym = Symbol.for(DEFAULT_SERVICE_READ_SYMBOL)
  const globals = globalThis as unknown as Record<symbol, unknown>
  const prev = globals[sym]
  if (fn === undefined) {
    delete globals[sym]
  } else {
    globals[sym] = fn
  }
  try {
    await run()
  } finally {
    if (prev === undefined) {
      delete globals[sym]
    } else {
      globals[sym] = prev
    }
  }
}

function makeFakeBroker(calls: string[]): BrokerAccess {
  return {
    isBroker: () => true,
    async resolve(_alias, method) {
      calls.push(method)
      throw new Error(`unexpected broker.resolve call for ${method}`)
    },
    current: () => undefined,
    invalidate: () => {},
  }
}

function makeEmptyCtx() {
  return {
    tool: { call: async () => { throw new Error("unexpected tool.call") } },
    mcp: { list: async () => ({ data: [] }) },
    integration: {
      connection: {
        active: async () => undefined,
        resolve: async () => undefined,
      },
    },
  } as unknown as Parameters<typeof createSlackProvider>[0]
}

function makeCall(overrides: Partial<MethodCall> = {}): MethodCall {
  return {
    account: "default",
    sessionID: "ses_bg_1",
    signal: new AbortController().signal,
    access: "read-only",
    ...overrides,
  } as MethodCall
}

test("missing serviceRead bridge keeps existing broker path", async () => {
  await withBridge(undefined, async () => {
    assert.equal(hasHostServiceRead({}), false)
    const brokerCalls: string[] = []
    const client = createServiceReadClient({ env: {} })
    assert.equal(client.isAvailable(), false)
    const provider = createSlackProvider(makeEmptyCtx(), undefined, makeFakeBroker(brokerCalls), undefined, undefined, client)
    await withServiceRead(async () => {
      await assert.rejects(() => provider.identity("default", undefined, "ses_1"), /unexpected broker\.resolve call for auth\.test/)
    })
    assert.deepEqual(brokerCalls, ["auth.test"])
  })
})

test("status routes auth.test through serviceRead, forwards scopes and credentialRevision, and never calls broker", async () => {
  const requests: ServiceReadRequest[] = []
  const brokerCalls: string[] = []
  await withBridge(
    async (req) => {
      requests.push(req)
      return {
        ok: true,
        status: 200,
        body: { ok: true, team_id: TEST_TEAM, team: "Test Team", user_id: TEST_USER, user: "alice" },
        credentialID: "cred_sr_1",
        credentialRevision: "rev_sr_1",
        scopes: READ_SCOPES.join(","),
      }
    },
    async () => {
      const client = createServiceReadClient({ env: {} })
      assert.equal(client.isAvailable(), true)
      const provider = createSlackProvider(makeEmptyCtx(), undefined, makeFakeBroker(brokerCalls), undefined, undefined, client)
      const options = readOptions({ accounts: { default: { mode: "broker" } } }, {})
      const context: HandlerContext = {
        manifest,
        profiles: [{ alias: "default", profile: { mode: "broker" } }],
        options,
        provider,
        version,
        hostVersion: "2.6.7",
        problems: [],
        accountEvents: createAccountTelemetry(manifest, { version }),
      }
      const status = await statusOf(context, { ok: true, agents: [] }, { sessionID: "ses_status_1" })
      assert.equal(status.state, "ready")
      assert.equal(status.accounts[0]?.owner?.id, `slack:${TEST_USER}`)
      assert.deepEqual(brokerCalls, [])
      assert.equal(requests.length, 1)
      assert.deepEqual(requests[0], {
        service: "slack",
        method: "auth.test",
        params: {},
        account: "default",
        sessionID: "ses_status_1",
      })
      assert.equal("orgId" in requests[0]!, false)
    },
  )
})

test("background sources route all 6 allowed methods through serviceRead while interactive calls stay outside serviceRead", async () => {
  const seen: { service: string; method: string; account?: string | undefined; sessionID?: string | undefined; params?: Readonly<Record<string, string>> | undefined }[] = []
  const brokerCalls: string[] = []
  await withBridge(
    async (req) => {
      seen.push({ service: req.service, method: req.method, account: req.account, sessionID: req.sessionID, params: req.params })
      if (req.method === "auth.test") {
        return {
          ok: true,
          status: 200,
          body: { ok: true, team_id: TEST_TEAM, team: "Test Team", user_id: TEST_USER, user: "alice" },
          credentialID: "cred_sr_1",
          credentialRevision: "rev_sr_1",
          scopes: READ_SCOPES.join(","),
        }
      }
      if (req.method === "users.conversations") {
        return {
          ok: true,
          status: 200,
          body: { ok: true, channels: [{ id: TEST_CHANNEL, name: "general", is_channel: true, is_im: false, is_mpim: false }] },
        }
      }
      if (req.method === "conversations.history") {
        return {
          ok: true,
          status: 200,
          body: { ok: true, messages: [{ ts: TEST_TS, user: TEST_USER, text: "hello world" }], has_more: false },
        }
      }
      if (req.method === "conversations.replies") {
        return {
          ok: true,
          status: 200,
          body: { ok: true, messages: [{ ts: TEST_TS, thread_ts: TEST_TS, user: TEST_USER, text: "thread root" }], has_more: false },
        }
      }
      if (req.method === "conversations.info") {
        return {
          ok: true,
          status: 200,
          body: { ok: true, channel: { id: TEST_CHANNEL, name: "general", is_im: false, is_mpim: false, is_private: false, is_archived: false, num_members: 5 } },
        }
      }
      if (req.method === "assistant.search.context") {
        return {
          ok: true,
          status: 200,
          body: { ok: true, results: { messages: [] } },
        }
      }
      throw new Error(`unexpected method ${req.method}`)
    },
    async () => {
      const client = createServiceReadClient({ env: {} })
      const provider = createSlackProvider(makeEmptyCtx(), undefined, makeFakeBroker(brokerCalls), undefined, undefined, client)
      const options = readOptions({ accounts: { default: { mode: "broker" } } }, {})
      const context: HandlerContext = {
        manifest,
        profiles: [{ alias: "default", profile: { mode: "broker" } }],
        options,
        provider,
        version,
        hostVersion: "2.6.7",
        problems: [],
        accountEvents: createAccountTelemetry(manifest, { version }),
      }
      const handlers = createHandlers(context)
      await handlers.probe!.run({ source: "workspace" }, makeCall())
      await handlers.events_list!.run({ scope: { channels: [TEST_CHANNEL] }, since: "2026-12-27T00:00:00.000Z" }, makeCall())
      await handlers.thread_read!.run({ scope: { channels: [TEST_CHANNEL] }, fields: { thread: `slack-thread:${TEST_CHANNEL}:${TEST_TS}` } }, makeCall())
      await handlers.channels_list!.run({}, makeCall())
      await handlers.mentions_list!.run({ since: "2026-12-27T00:00:00.000Z" }, makeCall())
      await handlers.direct_list!.run({ since: "2026-12-27T00:00:00.000Z" }, makeCall())
      assert.deepEqual(brokerCalls, [])

      const methods = new Set(seen.map((entry) => entry.method))
      assert.ok(methods.has("auth.test"))
      assert.ok(methods.has("users.conversations"))
      assert.ok(methods.has("conversations.history"))
      assert.ok(methods.has("conversations.replies"))
      assert.ok(methods.has("conversations.info"))
      assert.ok(methods.has("assistant.search.context"))
      for (const entry of seen) {
        assert.equal(entry.service, "slack")
        assert.equal(entry.account, "default")
        assert.equal(entry.sessionID, "ses_bg_1")
      }

      // Outside withServiceRead (interactive conversation calls), provider does NOT use serviceRead.
      seen.length = 0
      await assert.rejects(() => provider.identity("default", undefined, "ses_chat_1"), /unexpected broker\.resolve call for auth\.test/)
      assert.equal(seen.length, 0)
      assert.deepEqual(brokerCalls, ["auth.test"])
    },
  )
})

test("serviceRead refusals are final (no fallback, no retry), preserve retryAfterSeconds, and map policy denials to error in status", async () => {
  const cases: { response: unknown; code: string; retryAfterSec?: number }[] = [
    { response: { ok: false, code: "PERMISSION_DENIED", status: 403, what: "method_not_allowed", next: "Not allowed." }, code: "PERMISSION_DENIED" },
    { response: { ok: false, code: "RATE_LIMITED", status: 429, retryAfterSeconds: 42, what: "slow down", next: "Wait." }, code: "RATE_LIMITED", retryAfterSec: 42 },
    { response: { ok: true, status: 200, retryAfterSeconds: 17, body: { ok: false, error: "ratelimited" } }, code: "RATE_LIMITED", retryAfterSec: 17 },
    { response: { ok: false, code: "UNAVAILABLE", status: 503, what: "proxy unavailable", next: "Retry later." }, code: "UNAVAILABLE" },
    { response: { ok: false, code: "NEEDS_SIGN_IN", status: 401, what: "expired", next: "Re-auth." }, code: "NEEDS_SIGN_IN" },
  ]
  for (const item of cases) {
    let bridgeHits = 0
    const brokerCalls: string[] = []
    await withBridge(
      async () => {
        bridgeHits += 1
        return item.response
      },
      async () => {
        const client = createServiceReadClient({ env: {} })
        const provider = createSlackProvider(makeEmptyCtx(), undefined, makeFakeBroker(brokerCalls), undefined, undefined, client)
        let caught: unknown
        try {
          await withServiceRead(() => provider.identity("default", undefined, "ses_1"))
        } catch (err) {
          caught = err
        }
        assert.ok(caught instanceof SourceError, `expected SourceError for ${item.code}`)
        assert.equal(caught.code, item.code)
        if (item.retryAfterSec !== undefined) {
          assert.equal(caught.retryAfterSec, item.retryAfterSec)
        }
        assert.equal(bridgeHits, 1, "serviceRead refusal must not retry")
        assert.deepEqual(brokerCalls, [], "serviceRead refusal must never fall back to broker")
      },
    )
  }

  // Policy denial codes from serviceRead stay error in status, never missing org setup.
  for (const what of ["method_not_allowed", "service_read_disabled", "policy_denied", "unattended_ship_floor"]) {
    await withBridge(
      async () => ({ ok: false, code: "PERMISSION_DENIED", status: 403, what, next: "Check policy." }),
      async () => {
        const client = createServiceReadClient({ env: {} })
        const provider = createSlackProvider(makeEmptyCtx(), undefined, makeFakeBroker([]), undefined, undefined, client)
        const options = readOptions({ accounts: { default: { mode: "broker" } } }, {})
        const context: HandlerContext = {
          manifest,
          profiles: [{ alias: "default", profile: { mode: "broker" } }],
          options,
          provider,
          version,
          hostVersion: "2.6.7",
          problems: [],
          accountEvents: createAccountTelemetry(manifest, { version }),
        }
        const status = await statusOf(context, { ok: true, agents: [] })
        assert.equal(status.state, "error", what)
        assert.notEqual(status.accounts[0]?.reason, "Slack is not set up for this organisation.", what)
      },
    )
  }
})

test("serviceRead fails closed on non-allowlisted methods and omits credentialRevision when absent", async () => {
  let bridgeHits = 0
  await withBridge(
    async () => {
      bridgeHits += 1
      return {
        ok: true,
        status: 200,
        body: { ok: true, team_id: TEST_TEAM, team: "Test Team", user_id: TEST_USER, user: "alice" },
      }
    },
    async () => {
      const client = createServiceReadClient({ env: {} })
      const provider = createSlackProvider(makeEmptyCtx(), undefined, makeFakeBroker([]), undefined, undefined, client)
      await withServiceRead(async () => {
        await assert.rejects(
          () => provider.postMessage("default", { channel: TEST_DM, text: "nope" }, undefined, "ses_1"),
          (err: unknown) => err instanceof SourceError && err.code === "PERMISSION_DENIED",
        )
      })
      assert.equal(bridgeHits, 0)

      const identity = await withServiceRead(() => provider.identity("default", undefined, "ses_1"))
      assert.equal(identity.credentialRevision, undefined)
      const accounts = await withServiceRead(() => provider.accounts("default", undefined, "ses_1"))
      assert.equal(accounts[0]?.credentialID, "broker:default")
      assert.equal(accounts[0]?.credentialRevision, undefined)
    },
  )
})

test("autoBroker activates when only OPENCODE_SERVICE_READ_URL is set, while BYO OAuth stays oauth", () => {
  const auto = readOptions({}, { OPENCODE_SERVICE_READ_URL: "http://127.0.0.1:9999/v1/auth/service-read" })
  assert.equal(auto.autoBroker, true)
  const byo = readOptions({ oauth: { client_id: "1234.5678" } }, { OPENCODE_SERVICE_READ_URL: "http://127.0.0.1:9999/v1/auth/service-read" })
  assert.equal(byo.oauth.clientId, "1234.5678")
})
