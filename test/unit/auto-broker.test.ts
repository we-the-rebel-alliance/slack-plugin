import assert from "node:assert/strict"
import test from "node:test"
import { failure } from "../../src/errors.ts"
import { createAccountTelemetry } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { statusOf } from "../../src/handlers/status.ts"
import plugin from "../../src/index.ts"
import { manifest, version } from "../../src/manifest.ts"
import { effectiveAuthMode, isAutoBrokerAlias, readOptions } from "../../src/options.ts"
import {
  DEFAULT_SCOPES,
  READ_SCOPES,
  WRITE_SCOPES,
} from "../../src/defaults.ts"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import { createBrokerTokenCache, CONNECTOR_TOKEN_SYMBOL, CONNECTOR_TOKEN_URL_ENV, hasHostConnectorToken, resolveBrokerToken, withBrokerScopes } from "../../src/provider/broker.ts"

const EMPTY_ENV: Readonly<Record<string, string | undefined>> = {}

function withSymbol(value: unknown, fn: () => Promise<void> | void): Promise<void> | void {
  const sym = Symbol.for(CONNECTOR_TOKEN_SYMBOL)
  const bag = globalThis as unknown as Record<symbol, unknown>
  const had = sym in bag
  const prev = bag[sym]
  if (value === undefined) delete bag[sym]
  else bag[sym] = value
  const restore = () => {
    if (had) bag[sym] = prev
    else delete bag[sym]
  }
  try {
    const out = fn()
    if (out instanceof Promise) return out.finally(restore)
    restore()
    return undefined
  } catch (error) {
    restore()
    throw error
  }
}

test("hasHostConnectorToken detects env URL and globalThis symbol bridge", async () => {
  await withSymbol(undefined, () => {
    assert.equal(hasHostConnectorToken(EMPTY_ENV), false)
    assert.equal(hasHostConnectorToken({ [CONNECTOR_TOKEN_URL_ENV]: "   " }), false)
    assert.equal(hasHostConnectorToken({ [CONNECTOR_TOKEN_URL_ENV]: "http://127.0.0.1:8787/token" }), true)
  })
  await withSymbol(() => undefined, () => {
    assert.equal(hasHostConnectorToken(EMPTY_ENV), true)
  })
  await withSymbol({ connectorToken: () => undefined }, () => {
    assert.equal(hasHostConnectorToken(EMPTY_ENV), true)
  })
  await withSymbol({ token: () => undefined }, () => {
    assert.equal(hasHostConnectorToken(EMPTY_ENV), true)
  })
  await withSymbol({ unrelated: () => undefined }, () => {
    assert.equal(hasHostConnectorToken(EMPTY_ENV), false)
  })
})

test("effectiveAuthMode respects explicit mode and OAuth client, else uses host broker", async () => {
  await withSymbol(undefined, () => {
    const standalone = readOptions({}, EMPTY_ENV)
    assert.equal(standalone.autoBroker, undefined)
    assert.equal(effectiveAuthMode(standalone, "default"), "oauth")

    const withEnv = readOptions({}, { [CONNECTOR_TOKEN_URL_ENV]: "http://127.0.0.1:8787/token" })
    assert.equal(withEnv.autoBroker, true)
    assert.equal(effectiveAuthMode(withEnv, "default"), "broker")
    assert.equal(effectiveAuthMode(withEnv, "work"), "broker")

    const withGlobalClient = readOptions(
      { oauth: { client_id: "1234.5678" } },
      { [CONNECTOR_TOKEN_URL_ENV]: "http://127.0.0.1:8787/token" },
    )
    assert.equal(effectiveAuthMode(withGlobalClient, "default"), "oauth")

    const withMixedAliases = readOptions(
      { accounts: { work: {}, personal: { oauth: { client_id: "9999.0000" } }, manual: { mode: "oauth" } } },
      { [CONNECTOR_TOKEN_URL_ENV]: "http://127.0.0.1:8787/token" },
    )
    assert.equal(effectiveAuthMode(withMixedAliases, "work"), "broker")
    assert.equal(isAutoBrokerAlias(withMixedAliases, "work"), true)
    assert.equal(effectiveAuthMode(withMixedAliases, "personal"), "oauth")
    assert.equal(isAutoBrokerAlias(withMixedAliases, "personal"), false)
    assert.equal(effectiveAuthMode(withMixedAliases, "manual"), "oauth")
    assert.equal(isAutoBrokerAlias(withMixedAliases, "manual"), false)

    const withGlobalMetadata = readOptions(
      { oauth: { auth_server_metadata_url: "https://auth.example.test/.well-known/oauth-authorization-server" } },
      { [CONNECTOR_TOKEN_URL_ENV]: "http://127.0.0.1:8787/token" },
    )
    assert.equal(effectiveAuthMode(withGlobalMetadata, "default"), "oauth")
    assert.equal(isAutoBrokerAlias(withGlobalMetadata, "default"), false)

    const withAliasMetadata = readOptions(
      {
        accounts: {
          work: {},
          custom: { oauth: { auth_server_metadata_url: "https://idp.example.test/.well-known/oauth-authorization-server" } },
        },
      },
      { [CONNECTOR_TOKEN_URL_ENV]: "http://127.0.0.1:8787/token" },
    )
    assert.equal(effectiveAuthMode(withAliasMetadata, "work"), "broker")
    assert.equal(effectiveAuthMode(withAliasMetadata, "custom"), "oauth")
    assert.equal(isAutoBrokerAlias(withAliasMetadata, "custom"), false)

    const explicitBroker = readOptions({ accounts: { corp: { mode: "broker" } } }, EMPTY_ENV)
    assert.equal(effectiveAuthMode(explicitBroker, "corp"), "broker")
    assert.equal(isAutoBrokerAlias(explicitBroker, "corp"), false)
  })
})

test("statusOf reports plain sentences and stays disconnected when auto-broker org or member is not connected", async () => {
  await withSymbol(undefined, async () => {
    const options = readOptions({}, { [CONNECTOR_TOKEN_URL_ENV]: "http://127.0.0.1:8787/token" })
    const makeContext = (thrown: Error, observed: boolean[]) => ({
      manifest,
      profiles: [{ alias: "default", profile: {} }],
      options,
      onStatuses: (statuses: readonly { state: string }[]) => {
        observed.push(statuses.some((s) => s.state === "ready"))
      },
      provider: {
        identity: async () => {
          throw thrown
        },
      } as never,
      conversations: { remember: () => undefined, read: () => undefined } as never,
      version,
      hostVersion: "2.6.7",
      problems: [],
      accountEvents: createAccountTelemetry(manifest, { version }),
    })

    const notAuthSeen: boolean[] = []
    const notAuth = await statusOf(makeContext(failure("NEEDS_SIGN_IN", "refused", "next"), notAuthSeen), { ok: true, agents: [] })
    assert.equal(notAuth.state, "needs_sign_in")
    assert.equal(notAuth.accounts[0]?.reason, "Slack is not authorised for this account.")
    assert.equal(notAuth.nextStep, 'Authorise Slack for the account "default" in your workspace connector settings, then read status again.')
    assert.deepEqual(notAuthSeen, [false])

    const notConfiguredSeen: boolean[] = []
    const notConfigured = await statusOf(makeContext(failure("PERMISSION_DENIED", "refused", "next"), notConfiguredSeen), { ok: true, agents: [] })
    assert.equal(notConfigured.state, "needs_sign_in")
    assert.equal(notConfigured.accounts[0]?.reason, "Slack is not set up for this organisation.")
    assert.equal(notConfigured.nextStep, "Ask your organisation's administrator to set up Slack, then read status again.")
    assert.deepEqual(notConfiguredSeen, [false])

    // Real Slack Web API refusals carry providerCode and must stay errors rather than masquerading as missing org setup.
    const slackDeniedSeen: boolean[] = []
    const slackDenied = await statusOf(
      makeContext(failure("PERMISSION_DENIED", "Slack refused auth.test for this user (not_allowed_token_type)", "Check the token.", { providerCode: "not_allowed_token_type" }), slackDeniedSeen),
      { ok: true, agents: [] },
    )
    assert.equal(slackDenied.state, "error")
    assert.equal(slackDenied.accounts[0]?.state, "error")
    assert.notEqual(slackDenied.accounts[0]?.reason, "Slack is not set up for this organisation.")
    assert.ok(slackDenied.nextStep !== null && slackDenied.nextStep.includes("default"))
    assert.deepEqual(slackDeniedSeen, [])

    // Broker policy refusals must also stay errors, never missing org setup.
    for (const reason of [
      "principal_disabled",
      "scope_not_allowed",
      "unattended_ship_floor",
      "access_denied",
      "identity_403_access_denied",
      "authority_denied",
    ]) {
      const policyDeniedSeen: boolean[] = []
      const policyDenied = await statusOf(
        makeContext(failure("PERMISSION_DENIED", reason, "Ask your admin."), policyDeniedSeen),
        { ok: true, agents: [] },
      )
      assert.equal(policyDenied.state, "error", reason)
      assert.equal(policyDenied.accounts[0]?.state, "error", reason)
      assert.notEqual(policyDenied.accounts[0]?.reason, "Slack is not set up for this organisation.", reason)
      assert.ok(policyDenied.nextStep !== null && policyDenied.nextStep.includes("default"), reason)
      assert.deepEqual(policyDeniedSeen, [], reason)
    }

    // Broker HTTP 429 / RATE_LIMITED must set top-level state to "error" and surface the reset next step.
    const rateLimitedSeen: boolean[] = []
    const rateLimited = await statusOf(
      makeContext(
        failure(
          "RATE_LIMITED",
          "host connector token request refused (unavailable, HTTP 429): identity host connector token rate limit reached",
          "Wait for the rate limit window to reset and try again.",
        ),
        rateLimitedSeen,
      ),
      { ok: true, agents: [] },
    )
    assert.equal(rateLimited.state, "error")
    assert.equal(rateLimited.accounts[0]?.state, "error")
    assert.match(rateLimited.accounts[0]?.reason ?? "", /^RATE_LIMITED:.*HTTP 429/)
    assert.equal(rateLimited.nextStep, 'Account "default": Wait for the rate limit window to reset and try again.')
    assert.deepEqual(rateLimitedSeen, [])

    // An account error must still win top-level state and nextStep even when another account needs sign-in.
    const mixedStatus = await statusOf(
      {
        ...makeContext(failure("UNAVAILABLE", "broker down", "Try again later."), []),
        profiles: [
          { alias: "work", profile: {} },
          { alias: "personal", profile: {} },
        ],
        provider: {
          identity: async (alias: string) => {
            if (alias === "work") throw failure("UNAVAILABLE", "broker down", "Try again later.")
            throw failure("NEEDS_SIGN_IN", "signed out", "Sign in.")
          },
        } as never,
      },
      { ok: true, agents: [] },
    )
    assert.equal(mixedStatus.state, "error")
    assert.equal(mixedStatus.accounts[0]?.state, "error")
    assert.equal(mixedStatus.accounts[1]?.state, "needs_sign_in")
    assert.match(mixedStatus.nextStep ?? "", /^Account "work": UNAVAILABLE: broker down/)
  })
})

test("resolveBrokerToken maps HTTP 429 and rate-limit connector refusals to RATE_LIMITED", async () => {
  const rateLimitNext = "Wait for the rate limit window to reset and try again."

  const cases: readonly { readonly label: string; readonly response: Record<string, unknown> }[] = [
    {
      label: "bridge UNAVAILABLE HTTP 429",
      response: {
        ok: false,
        code: "UNAVAILABLE",
        what: "host connector token request refused (unavailable, HTTP 429): identity host connector token rate limit reached",
        next: "Try again; if it keeps failing, check the host connector broker.",
      },
    },
    {
      label: "bridge bare overloaded (plugin-contract beta.7 fallback)",
      response: {
        ok: false,
        code: "NEEDS_SIGN_IN",
        what: "overloaded",
        next: "Try again.",
      },
    },
    {
      label: "bridge slow_down",
      response: {
        ok: false,
        code: "UNAVAILABLE",
        what: "slow_down: hourly host token ceiling reached",
        next: "Try again.",
      },
    },
    {
      label: "bridge rate_limited with invalid retryAfterSec ignored",
      response: {
        ok: false,
        code: "UNAVAILABLE",
        what: "rate_limited",
        next: "Old hint",
        retryAfterSec: -5,
      },
    },
  ]

  for (const item of cases) {
    await withSymbol(
      async () => item.response,
      async () => {
        await assert.rejects(
          () => resolveBrokerToken("default", "events_list", { env: EMPTY_ENV }),
          (error: unknown) => {
            assert.ok(error instanceof SourceError, item.label)
            assert.equal(error.code, "RATE_LIMITED", item.label)
            assert.equal(error.next, rateLimitNext, item.label)
            assert.equal(error.retryAfterSec, undefined, item.label)
            return true
          },
        )
      },
    )
  }

  // HTTP endpoint returning 429 must also surface RATE_LIMITED.
  await withSymbol(undefined, async () => {
    const endpointFetch: typeof globalThis.fetch = async () =>
      new Response(JSON.stringify({ error: "slow_down", message: "hourly host token ceiling reached" }), {
        status: 429,
        headers: { "content-type": "application/json" },
      })
    await assert.rejects(
      () =>
        resolveBrokerToken("default", "events_list", {
          endpoint: "http://127.0.0.1:8787/v1/auth/connector-tokens",
          env: EMPTY_ENV,
          fetch: endpointFetch,
        }),
      (error: unknown) => {
        assert.ok(error instanceof SourceError)
        assert.equal(error.code, "RATE_LIMITED")
        assert.equal(error.next, rateLimitNext)
        return true
      },
    )
  })

  // Non-rate-limit errors, request IDs containing 429, and 403/400 codes must NOT be remapped to RATE_LIMITED.
  const unchangedCases: readonly { readonly code: string; readonly what: string }[] = [
    { code: "UNAVAILABLE", what: "host connector broker refused connection (req_429abc)" },
    { code: "PERMISSION_DENIED", what: "denied: rate limit policy forbidden" },
    { code: "INPUT_INVALID", what: "invalid request mentioning rate limit" },
  ]
  for (const item of unchangedCases) {
    await withSymbol(
      async () => ({ ok: false, code: item.code, what: item.what, next: "Original next." }),
      async () => {
        await assert.rejects(
          () => resolveBrokerToken("default", "events_list", { env: EMPTY_ENV }),
          (error: unknown) => {
            assert.ok(error instanceof SourceError, item.what)
            assert.equal(error.code, item.code, item.what)
            return true
          },
        )
      },
    )
  }
})

function mockSetupCtx(options: Record<string, unknown>, onEvent: (name: string, detail?: unknown) => void) {
  const tools = new Set<string>()
  const skills = new Set<string>()
  const rpcMethods = new Map<string, (input: unknown, call: unknown) => Promise<unknown>>()
  const agents = [{ id: "build", permissions: [] as unknown[] }]
  const ctx = {
    app: { version: "2.6.7" },
    options,
    integration: {
      transform: async () => {
        onEvent("integration.transform")
        return { dispose: async () => undefined }
      },
      connection: {
        active: async () => undefined,
        resolve: async () => undefined,
        status: async () => undefined,
      },
    },
    mcp: {
      list: async () => ({ data: [] }),
      transform: async () => ({ dispose: async () => undefined }),
    },
    agent: {
      list: async () => ({ data: agents }),
      get: async () => ({ data: { permissions: agents[0]!.permissions } }),
      transform: async (fn: (editor: { list: () => unknown[]; update: (id: string, updater: (a: { id: string; permissions: unknown[] }) => void) => void }) => void) => {
        fn({
          list: () => agents,
          update: (_id, updater) => {
            updater(agents[0]!)
          },
        })
        return { dispose: async () => undefined }
      },
    },
    tool: {
      transform: async (fn: (editor: { list: () => unknown[]; add: (name: string, def: unknown) => void; delete: (name: string) => void; replace: (name: string, def: unknown) => void }) => void) => {
        const added: string[] = []
        fn({
          list: () => [...tools].map((name) => ({ name })),
          namespace: (spec: { name?: string }) => {
            const label = typeof spec === "string" ? spec : spec?.name ?? "ns"
            tools.add(`ns:${label}`)
            added.push(`ns:${label}`)
          },
          add: (spec: { name?: string; id?: string }) => {
            const label = typeof spec === "string" ? spec : spec?.name ?? spec?.id ?? "tool"
            tools.add(label)
            added.push(label)
          },
          replace: (name: string) => {
            tools.add(name)
          },
          update: (name: string) => {
            tools.add(name)
          },
          delete: (name: string) => {
            tools.delete(name)
          },
        } as never)
        return {
          dispose: async () => {
            for (const name of added) tools.delete(name)
          },
        }
      },
    },
    skill: {
      transform: async (fn: (editor: { add: (skill: { name: string }) => void }) => void) => {
        const added: string[] = []
        fn({
          add: (skill) => {
            skills.add(skill.name)
            added.push(skill.name)
          },
        })
        return {
          dispose: async () => {
            for (const name of added) skills.delete(name)
          },
        }
      },
    },
    command: {
      transform: async () => ({ dispose: async () => undefined }),
    },
    rpc: {
      register: async (name: string, methods: Record<string, (input: unknown, call: unknown) => Promise<unknown>>) => {
        onEvent("rpc.register", name)
        for (const [method, handler] of Object.entries(methods)) rpcMethods.set(method, handler)
        return { events: { emit: async () => undefined }, dispose: async () => undefined }
      },
    },
    permission: {
      assert: async () => undefined,
      hook: async () => ({ dispose: async () => undefined }),
      transform: async () => ({ dispose: async () => undefined }),
    },
    event: {
      subscribe: async () => ({ dispose: async () => undefined }),
    },
    session: {
      get: async () => ({ agent: "build", permissions: agents[0]!.permissions }),
      synthetic: async () => undefined,
    },
  }
  return { ctx, tools, skills, rpcMethods }
}

test("setup auto-detects connectorToken bridge, omits orgId, and hides tools and skills until Slack is ready", async () => {
  const seenCalls: Array<{ kind: string; opts: Record<string, unknown> }> = []
  let bridgeAnswer: unknown = { ok: false, code: "PERMISSION_DENIED", what: "not configured", next: "ask admin" }
  const events: string[] = []
  const { ctx, tools, skills, rpcMethods } = mockSetupCtx({}, (name) => events.push(name))

  const prevFetch = globalThis.fetch
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({ ok: true, user_id: "U0123ABCD", user: "ada", team_id: "T0123ABCD", team: "Acme" }),
      { status: 200, headers: { "content-type": "application/json" } },
    )) as typeof globalThis.fetch

  try {
    await withSymbol(
      async (kind: string, opts: Record<string, unknown>) => {
        seenCalls.push({ kind, opts })
        return bridgeAnswer
      },
      async () => {
        const dispose = await plugin.setup(ctx as never)
        try {
          assert.equal(events.includes("integration.transform"), false)
          assert.equal(tools.size, 0)
          assert.equal(skills.size, 0)
          assert.ok(seenCalls.length >= 1)
          assert.equal(seenCalls[0]?.kind, "slack")
          assert.equal("orgId" in (seenCalls[0]?.opts ?? {}), false)

          const rpcCall = () => ({
            signal: new AbortController().signal,
            error: (_t: string, msg: string, data: unknown) => Object.assign(new Error(msg), { data }),
          })
          const statusHandler = rpcMethods.get("status")
          assert.ok(statusHandler !== undefined)
          const initialRaw = (await statusHandler(
            { sessionID: "s1", input: {} },
            rpcCall(),
          )) as {
            output?: { state: string; accounts: Array<{ reason?: string }> }
            value?: { state: string; accounts: Array<{ reason?: string }> }
            data?: { state: string; accounts: Array<{ reason?: string }> }
            state?: string
            accounts?: Array<{ reason?: string }>
          }
          const initialStatus = initialRaw.data ?? initialRaw.value ?? initialRaw.output ?? initialRaw
          assert.equal(initialStatus.state, "needs_sign_in", JSON.stringify(initialRaw))
          assert.equal(initialStatus.accounts?.[0]?.reason, "Slack is not set up for this organisation.")
          assert.equal(tools.size, 0)
          assert.equal(skills.size, 0)

          // Once the org configures Slack and the member connects, reading status activates tools and skills.
          // Use a short expiresIn (< 30s refresh margin) so subsequent status checks re-query the bridge.
          bridgeAnswer = { accessToken: ["fake", "broker", "credential"].join("-"), expiresIn: 1 }
          const readyRaw = (await statusHandler(
            { sessionID: "s1", input: {} },
            rpcCall(),
          )) as {
            output?: { state: string; accounts?: Array<{ state?: string }> }
            value?: { state: string; accounts?: Array<{ state?: string }> }
            data?: { state: string; accounts?: Array<{ state?: string }> }
            state?: string
            accounts?: Array<{ state?: string }>
          }
          const readyStatus = readyRaw.data ?? readyRaw.value ?? readyRaw.output ?? readyRaw
          assert.equal(readyStatus.state, "ready", JSON.stringify(readyRaw))
          assert.equal(readyStatus.accounts?.[0]?.state, "ready", JSON.stringify(readyRaw))
          // onStatuses is awaited by statusOf, so tools and skills are already registered with no timer wait.
          assert.ok(tools.size > 0, "expected tools to register once Slack is ready")
          assert.ok(skills.size > 0, "expected skills to register once Slack is ready")

          // A transient UNAVAILABLE error keeps tools and skills active.
          bridgeAnswer = { ok: false, code: "UNAVAILABLE", what: "temporary outage", next: "retry" }
          const errorRaw = (await statusHandler(
            { sessionID: "s1", input: {} },
            rpcCall(),
          )) as {
            output?: { state: string; accounts?: Array<{ state?: string }> }
            value?: { state: string; accounts?: Array<{ state?: string }> }
            data?: { state: string; accounts?: Array<{ state?: string }> }
            state?: string
            accounts?: Array<{ state?: string }>
          }
          const errorStatus = errorRaw.data ?? errorRaw.value ?? errorRaw.output ?? errorRaw
          assert.equal(errorStatus.accounts?.[0]?.state, "error", JSON.stringify(errorRaw))
          assert.ok(tools.size > 0, "expected tools to remain registered during transient error")
          assert.ok(skills.size > 0, "expected skills to remain registered during transient error")

          // Once disconnected (NEEDS_SIGN_IN), tools and skills are torn down immediately.
          bridgeAnswer = { ok: false, code: "NEEDS_SIGN_IN", what: "disconnected", next: "authorise" }
          const disconnectedRaw = (await statusHandler(
            { sessionID: "s1", input: {} },
            rpcCall(),
          )) as {
            output?: { state: string; accounts?: Array<{ reason?: string }> }
            value?: { state: string; accounts?: Array<{ reason?: string }> }
            data?: { state: string; accounts?: Array<{ reason?: string }> }
            state?: string
            accounts?: Array<{ reason?: string }>
          }
          const disconnectedStatus = disconnectedRaw.data ?? disconnectedRaw.value ?? disconnectedRaw.output ?? disconnectedRaw
          assert.equal(disconnectedStatus.state, "needs_sign_in", JSON.stringify(disconnectedRaw))
          assert.equal(disconnectedStatus.accounts?.[0]?.reason, "Slack is not authorised for this account.")
          assert.equal(tools.size, 0, "expected tools to be removed after disconnect")
          assert.equal(skills.size, 0, "expected skills to be removed after disconnect")
        } finally {
          if (typeof dispose === "function") await dispose()
        }
      },
    )
  } finally {
    globalThis.fetch = prevFetch
  }
})

test("setup detects OPENCODE_CONNECTOR_TOKEN_URL and omits orgId from broker HTTP requests", async () => {
  const prevEnv = process.env[CONNECTOR_TOKEN_URL_ENV]
  const prevFetch = globalThis.fetch
  const brokerBodies: Array<Record<string, unknown>> = []
  process.env[CONNECTOR_TOKEN_URL_ENV] = "http://127.0.0.1:8787/connector-token"
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
    if (url.startsWith("http://127.0.0.1:8787/connector-token")) {
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {}
      brokerBodies.push(body)
      return new Response(
        JSON.stringify({ accessToken: ["fake", "env", "credential"].join("-"), expiresIn: 3600 }),
        { status: 200, headers: { "content-type": "application/json" } },
      )
    }
    return new Response(
      JSON.stringify({ ok: true, user_id: "U0123ABCD", user: "ada", team_id: "T0123ABCD", team: "Acme" }),
      { status: 200, headers: { "content-type": "application/json" } },
    )
  }) as typeof globalThis.fetch

  try {
    await withSymbol(undefined, async () => {
      const { ctx, tools, skills } = mockSetupCtx({}, () => undefined)
      const dispose = await plugin.setup(ctx as never)
      try {
        assert.ok(brokerBodies.length >= 1, "expected broker HTTP request during setup")
        assert.equal(brokerBodies[0]?.["kind"], "slack")
        assert.equal("orgId" in (brokerBodies[0] ?? {}), false)
        assert.ok(tools.size > 0, "expected tools active when broker endpoint returns a token")
        assert.ok(skills.size > 0, "expected skills active when broker endpoint returns a token")
      } finally {
        if (typeof dispose === "function") await dispose()
      }
    })
  } finally {
    globalThis.fetch = prevFetch
    if (prevEnv === undefined) delete process.env[CONNECTOR_TOKEN_URL_ENV]
    else process.env[CONNECTOR_TOKEN_URL_ENV] = prevEnv
  }
})

test("source and read handlers ask the broker only for minimal read-only scopes while keeping sessionID", async () => {
  const prevFetch = globalThis.fetch
  const brokerCalls: Array<Record<string, unknown>> = []
  let tokenSeq = 0
  const issuedTokens = new Map<string, string>()

  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
    if (url.endsWith("/auth.test")) {
      return new Response(JSON.stringify({ ok: true, user_id: "U0123ABCD", user: "ada", team_id: "T0123ABCD", team: "Acme" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    }
    if (url.endsWith("/users.conversations")) {
      return new Response(JSON.stringify({ ok: true, channels: [], response_metadata: { next_cursor: "" } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    }
    if (url.endsWith("/assistant.search.context")) {
      return new Response(JSON.stringify({ ok: true, results: { messages: [] }, response_metadata: { next_cursor: "" } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    }
    return new Response(JSON.stringify({ ok: true, messages: [], has_more: false }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })
  }) as typeof globalThis.fetch

  try {
    await withSymbol(
      async (_kind: string, opts: Record<string, unknown>) => {
        brokerCalls.push(opts)
        const key = String(opts["scope"] ?? "*")
        let tok = issuedTokens.get(key)
        if (tok === undefined) {
          tok = ["fake", "tok", String(++tokenSeq)].join("-")
          issuedTokens.set(key, tok)
        }
        return { accessToken: tok, expiresIn: 3600 }
      },
      async () => {
        const { ctx, rpcMethods } = mockSetupCtx({}, () => undefined)
        const dispose = await plugin.setup(ctx as never)
        try {
          const rpcCall = () => ({
            signal: new AbortController().signal,
            error: (_t: string, msg: string, data: unknown) => Object.assign(new Error(msg), { data }),
          })
          const writeSet = new Set(WRITE_SCOPES)
          let callSeq = 0
          const callMethod = async (name: string, input: Record<string, unknown>) => {
            const fn = rpcMethods.get(name)
            assert.ok(fn, `missing rpc method ${name}`)
            const sid = `ses_bg_${++callSeq}`
            brokerCalls.length = 0
            await fn({ sessionID: sid, input }, rpcCall())
            assert.ok(brokerCalls.length >= 1, `${name} should call broker`)
            for (const call of brokerCalls) {
              assert.equal(call["sessionID"], sid, `${name} must preserve sessionID`)
              const scopes = (call["scopes"] as string[] | undefined) ?? []
              for (const scope of scopes) {
                assert.equal(writeSet.has(scope), false, `${name} must not request write scope ${scope}`)
              }
            }
            return (brokerCalls[0]?.["scopes"] as string[] | undefined) ?? []
          }

          const expectedReadScopes = [...READ_SCOPES].sort()
          assert.deepEqual(await callMethod("probe", {}), expectedReadScopes)
          assert.deepEqual(await callMethod("probe", { source: "workspace" }), expectedReadScopes)
          assert.deepEqual(await callMethod("probe", { source: "mentions" }), expectedReadScopes)
          assert.deepEqual(await callMethod("probe", { source: "direct" }), expectedReadScopes)
          assert.deepEqual(await callMethod("probe", { source: "channels" }), expectedReadScopes)
          assert.deepEqual(await callMethod("channels_list", {}), expectedReadScopes)
          assert.deepEqual(await callMethod("channels_snapshot", { source: "channels" }), expectedReadScopes)
          assert.deepEqual(await callMethod("mentions_list", { since: "2026-12-01T00:00:00.000Z" }), expectedReadScopes)
          assert.deepEqual(await callMethod("direct_list", { since: "2026-12-01T00:00:00.000Z" }), expectedReadScopes)
          assert.deepEqual(await callMethod("events_list", { since: "2026-12-01T00:00:00.000Z" }), expectedReadScopes)

          // Interactive status (no withBrokerScopes) keeps requesting the account's full policy scopes.
          brokerCalls.length = 0
          await rpcMethods.get("status")!({ sessionID: "ses_ui_1", input: {} }, rpcCall())
          assert.equal(brokerCalls.length, 1)
          assert.equal(brokerCalls[0]?.["sessionID"], "ses_ui_1")
          assert.deepEqual(brokerCalls[0]?.["scopes"], DEFAULT_SCOPES)

          // All brokered reads in one session reuse a single cached token.
          brokerCalls.length = 0
          await rpcMethods.get("events_list")!({ sessionID: "ses_shared_1", input: { since: "2026-12-01T00:00:00.000Z" } }, rpcCall())
          await rpcMethods.get("mentions_list")!({ sessionID: "ses_shared_1", input: { since: "2026-12-01T00:00:00.000Z" } }, rpcCall())
          await rpcMethods.get("direct_list")!({ sessionID: "ses_shared_1", input: { since: "2026-12-01T00:00:00.000Z" } }, rpcCall())
          await rpcMethods.get("channels_list")!({ sessionID: "ses_shared_1", input: {} }, rpcCall())
          assert.equal(brokerCalls.length, 1, "brokered reads in one session must share one READ_SCOPES cache entry")
          assert.deepEqual(brokerCalls[0]?.["scopes"], expectedReadScopes)
        } finally {
          if (typeof dispose === "function") await dispose()
        }
      },
    )
  } finally {
    globalThis.fetch = prevFetch
  }
})

test("broker cache keys by scopes, invalidates all scopes for one session, and fails closed on empty scope set", async () => {
  const seen: Array<Record<string, unknown>> = []
  let seq = 0
  await withSymbol(
    async (_kind: string, opts: Record<string, unknown>) => {
      seen.push(opts)
      return { accessToken: ["fake", "cache", "tok", String(++seq)].join("-"), expiresIn: 3600 }
    },
    async () => {
      const cache = createBrokerTokenCache({
        env: {},
        scopesFor: (_alias, requested) => requested ?? [...DEFAULT_SCOPES],
      })
      const a = await withBrokerScopes(["users:read"], () => cache.resolve("work", "auth.test", undefined, { sessionID: "s1" }))
      const b = await withBrokerScopes(["channels:read", "users:read"], () => cache.resolve("work", "users.conversations", undefined, { sessionID: "s1" }))
      const c = await withBrokerScopes(["users:read"], () => cache.resolve("work", "auth.test", undefined, { sessionID: "s2" }))
      assert.notEqual(a, b, "different scope sets in one session must not share a cached token")
      assert.notEqual(a, c, "different sessions must not share a cached token")
      assert.equal(seen.length, 3)

      // Cache hit for same (alias, sessionID, scopes), even with input order reversed.
      const aAgain = await withBrokerScopes(["users:read"], () => cache.resolve("work", "auth.test", undefined, { sessionID: "s1" }))
      const bAgain = await withBrokerScopes(["users:read", "channels:read"], () => cache.resolve("work", "users.conversations", undefined, { sessionID: "s1" }))
      assert.equal(aAgain, a)
      assert.equal(bAgain, b)
      assert.equal(seen.length, 3)

      // Invalidating (work, s1) forces refresh for both scope sets on s1, leaving s2 cached.
      cache.invalidate("work", "s1")
      const aAfter = await withBrokerScopes(["users:read"], () => cache.resolve("work", "auth.test", undefined, { sessionID: "s1" }))
      const bAfter = await withBrokerScopes(["channels:read", "users:read"], () => cache.resolve("work", "users.conversations", undefined, { sessionID: "s1" }))
      const cAfter = await withBrokerScopes(["users:read"], () => cache.resolve("work", "auth.test", undefined, { sessionID: "s2" }))
      assert.notEqual(aAfter, a)
      assert.notEqual(bAfter, b)
      assert.equal(cAfter, c)
      assert.equal(seen.length, 5)
      assert.equal(seen[3]?.["forceRefresh"], true, "first scope set after session invalidation must send forceRefresh")
      assert.equal(seen[4]?.["forceRefresh"], true, "second scope set after session invalidation must also send forceRefresh")

      // Whole-alias invalidation forces refresh on every scope set and every session.
      cache.invalidate("work")
      const aAlias = await withBrokerScopes(["users:read"], () => cache.resolve("work", "auth.test", undefined, { sessionID: "s1" }))
      const bAlias = await withBrokerScopes(["channels:read", "users:read"], () => cache.resolve("work", "users.conversations", undefined, { sessionID: "s1" }))
      const cAlias = await withBrokerScopes(["users:read"], () => cache.resolve("work", "auth.test", undefined, { sessionID: "s2" }))
      assert.notEqual(aAlias, aAfter)
      assert.notEqual(bAlias, bAfter)
      assert.notEqual(cAlias, cAfter)
      assert.equal(seen.length, 8)
      assert.equal(seen[5]?.["forceRefresh"], true)
      assert.equal(seen[6]?.["forceRefresh"], true)
      assert.equal(seen[7]?.["forceRefresh"], true)

      // Empty intersected scope list fails closed with SCOPE_MISSING without calling the broker.
      await assert.rejects(
        () => withBrokerScopes([], () => cache.resolve("work", "auth.test", undefined, { sessionID: "s3" })),
        (error: unknown) => (error as { code?: string }).code === "SCOPE_MISSING",
      )
      assert.equal(seen.length, 8)
    },
  )
})

test("resolveBrokerToken refuses HTTP 403 policy denials with PERMISSION_DENIED in one call", async () => {
  let calls = 0
  const fakeFetch: typeof globalThis.fetch = async (_url, init) => {
    calls += 1
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
    assert.equal(body["forceRefresh"], undefined)
    return new Response(
      JSON.stringify({
        error: "unattended_ship_floor",
        message: "unattended_ship_floor: collector token exceeded allowlisted read-only scopes",
      }),
      { status: 403, headers: { "content-type": "application/json" } },
    )
  }
  await assert.rejects(
    () =>
      resolveBrokerToken("work", "auth.test", {
        endpoint: "http://127.0.0.1:8787/connector-tokens",
        env: { [CONNECTOR_TOKEN_URL_ENV]: "http://127.0.0.1:8787/connector-tokens" },
        fetch: fakeFetch,
        scopes: [...READ_SCOPES],
      }),
    (error: unknown) => error instanceof SourceError && error.code === "PERMISSION_DENIED" && /unattended_ship_floor/.test(error.message),
  )
  assert.equal(calls, 1)
})
