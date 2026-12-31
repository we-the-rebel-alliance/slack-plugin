/**
 * The provider's mapping: Slack's two answer shapes, `auth.test`, the Web API refusals, the per-alias credential and
 * the MCP tool call. The fetch is a stub, so no test reaches Slack.
 */
import assert from "node:assert/strict"
import { test } from "node:test"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import { createSlackProvider, identityOf } from "../../src/provider/slack.ts"
import { CONNECTOR_TOKEN_AUTH_ENV, CONNECTOR_TOKEN_SYMBOL, CONNECTOR_TOKEN_URL_ENV, createBrokerTokenCache, resolveBrokerToken } from "../../src/provider/broker.ts"
import { channelOptions, channelPage } from "../../src/handlers/messages.ts"
import { callTool } from "../../src/provider/mcp.ts"
import { credential, credentials, webCall, type WebContext } from "../../src/provider/web.ts"
import { DEFAULT_SCOPES } from "../../src/defaults.ts"
import { failure } from "../../src/errors.ts"
import { policyOf } from "../../src/scopes.ts"
import { callFor } from "../support/context.ts"

/** A JWT-shaped fake, assembled at runtime so no file in the repository carries a credential-shaped literal. */
const ACCESS = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIn0", "c2lnbmF0dXJlLXByb2Jl"].join(".")
const SERVERS = [
  { name: "slack", integrationID: "int-default" },
  { name: "slack-work", integrationID: "int-work" },
]

/** A context with a connection per server, as OpenCode keeps them. */
function webContext(options: { readonly connected?: boolean; readonly scope?: string } = {}): WebContext {
  const connected = options.connected ?? true
  return {
    mcp: { list: async () => ({ data: SERVERS }) },
    integration: {
      connection: {
        active: async (integrationID: string) => (connected ? { type: "credential", id: integrationID } : undefined),
        resolve: async () =>
          connected
            ? { type: "oauth", access: ACCESS, refresh: "refresh", expires: 0, metadata: { scope: options.scope ?? "channels:read users:read" } }
            : undefined,
      },
    },
  }
}

/** Run `work` with `fetch` replaced, restoring it after. */
async function withFetch<T>(stub: typeof globalThis.fetch, work: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch
  globalThis.fetch = stub
  try {
    return await work()
  } finally {
    globalThis.fetch = original
  }
}

/** Run `work` with `Date.now` replaced, restoring it after. */
async function withDateNow<T>(now: () => number, work: () => Promise<T>): Promise<T> {
  const original = Date.now
  Date.now = now
  try {
    return await work()
  } finally {
    Date.now = original
  }
}

test("channelPage reads Slack's JSON messages", () => {
  const page = channelPage({
    output: { messages: [{ ts: "1794996900.000100", user: "U0AAKAI001", text: "hello", thread_ts: "1794996800.000100", reply_count: 2 }], response_metadata: { next_cursor: "next-page" } },
    text: "",
  })
  assert.equal(page.messages.length, 1)
  assert.equal(page.messages[0]!.user, "U0AAKAI001")
  assert.equal(page.messages[0]!.threadTs, "1794996800.000100")
  assert.equal(page.next, "next-page")
})

test("channelPage reads Slack's Markdown messages", () => {
  const text = [
    "### Message 1 of 2",
    "- **From:** Kai Mensah (ID: U0AAKAI001)",
    "- **Message TS:** 1794996900.000100",
    "- **Thread TS:** 1794996800.000100",
    "- **Text:** The migration is on for Thursday.",
    "---",
    'Pagination: next_cursor: "abc123"',
  ].join("\n")
  const page = channelPage({ text })
  assert.equal(page.messages.length, 1)
  assert.equal(page.messages[0]!.user, "U0AAKAI001")
  assert.equal(page.messages[0]!.text, "The migration is on for Thursday.")
  assert.equal(page.next, "abc123")
})

test("channelPage refuses malformed entries and contradictory pagination", () => {
  assert.throws(
    () => channelPage({ output: { messages: [{ user: "U0AAKAI001", text: "no timestamp" }] }, text: "" }),
    /UNAVAILABLE: Slack's message page included an entry without a usable timestamp/,
  )
  assert.throws(
    () => channelPage({ output: { messages: [], has_more: true }, text: "" }),
    /UNAVAILABLE: Slack's message page says has_more but gave no usable next cursor/,
  )
  assert.throws(
    () => channelPage({ output: { messages: [], has_more: false, response_metadata: { next_cursor: "more" } }, text: "" }),
    /UNAVAILABLE: Slack's message page says has_more is false but also gave a next cursor/,
  )
  assert.throws(
    () => channelPage({ output: { messages: [], has_more: "yes" }, text: "" }),
    /UNAVAILABLE: Slack's message page has a non-boolean has_more flag/,
  )
  assert.deepEqual(
    channelPage({ output: { messages: [], has_more: true, response_metadata: { next_cursor: "more" } }, text: "" }),
    { messages: [], next: "more" },
  )
  assert.deepEqual(channelPage({ output: { messages: [], has_more: false }, text: "" }), { messages: [] })
})

test("channelPage refuses malformed messages fields and thread timestamps, and checks Markdown pagination", () => {
  const markdown = (extra: string) =>
    ["### Message 1", "- **Message TS:** 1794996900.000100", "- **Text:** hi", "---", extra].join("\n")
  assert.throws(
    () => channelPage({ output: { messages: { bad: true } }, text: markdown("Pagination: next_cursor: \"abc123\"") }),
    /UNAVAILABLE: Slack's message page has a malformed messages field/,
    "a non-array, non-string messages field never falls back to answer text",
  )
  assert.throws(
    () => channelPage({ output: { messages: [{ ts: "1794996900.000100", user: "U0AAKAI001", thread_ts: "not-a-ts", text: "hi" }] }, text: "" }),
    /UNAVAILABLE: Slack's message page included an entry with a malformed thread_ts/,
  )
  assert.throws(
    () => channelPage({ text: ["- **Message TS:** 1794996900.000100", "- **Thread TS:** not-a-ts"].join("\n") }),
    /UNAVAILABLE: Slack's message page included an entry with a malformed Thread TS/,
  )
  assert.throws(
    () => channelPage({ text: markdown("has_more: true") }),
    /UNAVAILABLE: Slack's message page says has_more but gave no usable next cursor/,
  )
  assert.throws(
    () => channelPage({ text: markdown('has_more: false\nnext_cursor: "abc123"') }),
    /UNAVAILABLE: Slack's message page says has_more is false but also gave a next cursor/,
  )
  assert.throws(
    () => channelPage({ text: markdown("has_more: yes") }),
    /UNAVAILABLE: Slack's message page has a non-boolean has_more flag/,
  )
  const continued = channelPage({ text: markdown('- **Has more:** true\nPagination: next_cursor: "abc123"') })
  assert.equal(continued.next, "abc123")
  assert.equal(continued.messages.length, 1)
})

test("channelOptions reads Slack's JSON channel list", () => {
  const listed = channelOptions({ output: { channels: [{ id: "C0AAWORK01", name: "research" }], response_metadata: { next_cursor: "more" } }, text: "" })
  assert.deepEqual(listed.options, [{ id: "C0AAWORK01", label: "research" }])
  assert.equal(listed.next, "more")
})

test("channelOptions reads Slack's Markdown channel layout", () => {
  const text = ["### research", "- **ID:** `C0AAWORK01`", "- **Purpose:** The team's research channel.", "", "---", 'Pagination: next_cursor: "nextpage"'].join("\n")
  assert.deepEqual(channelOptions({ text }), { options: [{ id: "C0AAWORK01", label: "research" }], next: "nextpage" })
})

test("identityOf reads the workspace, the user, the grid and the address", () => {
  assert.deepEqual(identityOf({ team_id: "T0AAWORK01", team: "Acme", user_id: "U0AAANA001", user: "Ana Silva", url: "https://acme.slack.com/" }, "work"), {
    teamId: "T0AAWORK01",
    userId: "U0AAANA001",
    teamName: "Acme",
    userName: "Ana Silva",
    host: "acme.slack.com",
  })
  assert.deepEqual(identityOf({ team_id: "T0AAWORK01", user_id: "U0AAANA001", enterprise_id: "E0AAENT001" }, "work").enterpriseId, "E0AAENT001")
  assert.throws(() => identityOf({ team_id: "nope" }, "work"), /UNAVAILABLE:/)
})

test("identityOf carries the scopes Slack lists for the sign-in, and leaves them out when it lists none", () => {
  const body = { team_id: "T0AAWORK01", user_id: "U0AAANA001" }
  assert.deepEqual(identityOf(body, "work", ["channels:read", "users:read"]).scopes, ["channels:read", "users:read"])
  assert.equal("scopes" in identityOf(body, "work"), false)
})

test("webCall resolves the alias's own credential and never returns the token", async () => {
  let seen: { url: string; authorization: string } | undefined
  const stub = (async (url: string, init: RequestInit) => {
    seen = { url, authorization: (init.headers as Record<string, string>)["authorization"]! }
    return { status: 200, headers: { get: () => null }, json: async () => ({ ok: true, team_id: "T0AAWORK01", echo: ACCESS }) }
  }) as unknown as typeof globalThis.fetch
  const answer = await withFetch(stub, () => webCall(webContext(), "work", "auth.test", {}))
  assert.equal(seen?.url, "https://slack.com/api/auth.test")
  assert.equal(seen?.authorization, `Bearer ${ACCESS}`)
  assert.equal(answer.body["echo"], undefined, "a token-shaped value is scrubbed from the answer")
})

test("webCall carries the scopes in x-oauth-scopes, and reports none when the header is absent", async () => {
  const withHeader = (header: string | null) =>
    (async () => ({
      status: 200,
      headers: { get: (name: string) => (name === "x-oauth-scopes" ? header : null) },
      json: async () => ({ ok: true, team_id: "T0AAWORK01", user_id: "U0AAANA001" }),
    })) as unknown as typeof globalThis.fetch
  const listed = await withFetch(withHeader("channels:read, groups:write users:read"), () => webCall(webContext(), "work", "auth.test", {}))
  assert.deepEqual(listed.scopes, ["channels:read", "groups:write", "users:read"])
  const absent = await withFetch(withHeader(null), () => webCall(webContext(), "work", "auth.test", {}))
  assert.equal("scopes" in absent, false)
  const empty = await withFetch(withHeader(""), () => webCall(webContext(), "work", "auth.test", {}))
  assert.equal("scopes" in empty, false)
})

test("webCall answers NEEDS_SIGN_IN without a sign-in", async () => {
  await assert.rejects(() => webCall(webContext({ connected: false }), "work", "auth.test", {}), /NEEDS_SIGN_IN:/)
})

test("webCall maps Slack's refusals to contract codes, never echoing the token", async () => {
  const cases: { body: unknown; status?: number; headers?: Record<string, string>; code: string }[] = [
    { body: { ok: false, error: "invalid_auth" }, code: "NEEDS_SIGN_IN" },
    { body: { ok: false, error: "missing_scope", needed: "groups:history" }, code: "SCOPE_MISSING" },
    { body: { ok: false, error: "channel_not_found" }, code: "INPUT_INVALID" },
    { body: { ok: false, error: "ratelimited" }, code: "RATE_LIMITED" },
    { body: undefined, status: 429, headers: { "retry-after": "7" }, code: "RATE_LIMITED" },
    { body: { ok: false, error: "fatal_error" }, code: "UNAVAILABLE" },
  ]
  for (const item of cases) {
    const stub = (async () => ({
      status: item.status ?? 200,
      headers: { get: (name: string) => item.headers?.[name.toLowerCase()] ?? null },
      json: async () => item.body,
    })) as unknown as typeof globalThis.fetch
    try {
      await withFetch(stub, () => webCall(webContext(), "work", "conversations.mark", { channel: "C0AAWORK01", ts: "1794996900.000100" }))
      assert.fail(`expected ${item.code}`)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      assert.match(message, new RegExp(`^${item.code}: `), item.code)
      assert.equal(message.includes(ACCESS), false, "the token never appears in a refusal")
    }
  }
})

test("a SCOPE_MISSING refusal carries the account and its shortfall", async () => {
  const stub = (async () => ({ status: 200, headers: { get: () => null }, json: async () => ({ ok: false, error: "missing_scope", needed: "chat:write" }) })) as unknown as typeof globalThis.fetch
  try {
    await withFetch(stub, () => webCall(webContext(), "work", "chat.postMessage", { channel: "C0AAWORK01", text: "hello" }, undefined, {}, policyOf({ access: "write" }, DEFAULT_SCOPES)))
    assert.fail("expected SCOPE_MISSING")
  } catch (error) {
    assert.equal((error as { account?: string }).account, "work")
    assert.deepEqual((error as { shortfall?: unknown }).shortfall, { what: "Slack: post, reply and delete messages", fix: "sign_in", signIn: { access: "write" } })
  }
})

test("a scope the app does not offer is a provider-admin shortfall, never a sign-in one", async () => {
  const offered = DEFAULT_SCOPES.filter((scope) => scope !== "groups:write")
  const stub = (async () => ({ status: 200, headers: { get: () => null }, json: async () => ({ ok: false, error: "missing_scope", needed: "groups:write" }) })) as unknown as typeof globalThis.fetch
  try {
    await withFetch(stub, () => webCall(webContext(), "work", "conversations.invite", { channel: "C0AAWORK01", users: "U0AAKAI001" }, undefined, {}, policyOf({ access: "write" }, offered)))
    assert.fail("expected SCOPE_MISSING")
  } catch (error) {
    assert.deepEqual((error as { shortfall?: unknown }).shortfall, { what: "Slack: create a private channel and invite people", fix: "provider_admin" })
    assert.match((error as Error).message, /The Slack app's administrator adds groups:write/)
  }
})

test("listUsers reads users.list pages, keeps valid people and reports the next page", async () => {
  const seen: { url: string; body: Record<string, string> }[] = []
  let page = 0
  const stub = (async (url: string, init: RequestInit) => {
    seen.push({ url, body: Object.fromEntries(new URLSearchParams(String(init.body))) })
    page += 1
    const body =
      page === 1
        ? { ok: true, members: [{ id: "U0AAKAI001", name: "kai", profile: { display_name: "Kai Mensah" }, deleted: false }, { id: "bad" }], response_metadata: { next_cursor: "next_page" } }
        : { ok: true, members: [{ id: "U0AAOLD001", name: "old", deleted: true }], response_metadata: { next_cursor: "" } }
    return { status: 200, headers: { get: () => null }, json: async () => body }
  }) as unknown as typeof globalThis.fetch
  const provider = createSlackProvider({ ...webContext(), tool: { list: async () => [] } } as never)
  const listed = await withFetch(stub, () => provider.listUsers("work"))
  assert.deepEqual(listed, {
    users: [
      { id: "U0AAKAI001", name: "Kai Mensah", deleted: false },
      { id: "U0AAOLD001", name: "old", deleted: true },
    ],
    truncated: false,
  })
  assert.equal(seen.length, 2)
  assert.equal(seen[0]?.url, "https://slack.com/api/users.list")
  assert.equal(seen[0]?.body["limit"], "200")
  assert.equal(seen[1]?.body["cursor"], "next_page")
})

test("listUsers refuses a page without a members list", async () => {
  const stub = (async () => ({ status: 200, headers: { get: () => null }, json: async () => ({ ok: true }) })) as unknown as typeof globalThis.fetch
  const provider = createSlackProvider({ ...webContext(), tool: { list: async () => [] } } as never)
  await assert.rejects(() => withFetch(stub, () => provider.listUsers("work")), /UNAVAILABLE: Slack's users\.list returned no members list/)
})

test("setTopic, archiveChannel and deleteScheduledMessage call their Web API methods with Slack's parameter names", async () => {
  const seen: { url: string; body: Record<string, string> }[] = []
  const stub = (async (url: string, init: RequestInit) => {
    seen.push({ url, body: Object.fromEntries(new URLSearchParams(String(init.body))) })
    return { status: 200, headers: { get: () => null }, json: async () => ({ ok: true }) }
  }) as unknown as typeof globalThis.fetch
  const provider = createSlackProvider({ ...webContext(), tool: { list: async () => [] } } as never)
  await withFetch(stub, async () => {
    await provider.setTopic("work", { channel: "C0AAWORK01", topic: "Queue migration in progress" })
    await provider.archiveChannel("work", { channel: "C0AAWORK01" })
    await provider.deleteScheduledMessage("work", { channel: "C0AAWORK01", scheduledMessageId: "Q0AASCHED01" })
  })
  assert.deepEqual(seen, [
    { url: "https://slack.com/api/conversations.setTopic", body: { channel: "C0AAWORK01", topic: "Queue migration in progress" } },
    { url: "https://slack.com/api/conversations.archive", body: { channel: "C0AAWORK01" } },
    { url: "https://slack.com/api/chat.deleteScheduledMessage", body: { channel: "C0AAWORK01", scheduled_message_id: "Q0AASCHED01" } },
  ])
})

test("archiveChannel treats already_archived as its answer", async () => {
  const stub = (async () => ({ status: 200, headers: { get: () => null }, json: async () => ({ ok: false, error: "already_archived" }) })) as unknown as typeof globalThis.fetch
  const provider = createSlackProvider({ ...webContext(), tool: { list: async () => [] } } as never)
  await withFetch(stub, () => provider.archiveChannel("work", { channel: "C0AAWORK01" }))
})

test("webCall maps a network failure to UNAVAILABLE", async () => {
  const stub = (async () => {
    throw new Error("connect ECONNREFUSED")
  }) as unknown as typeof globalThis.fetch
  await assert.rejects(() => withFetch(stub, () => webCall(webContext(), "work", "auth.test", {})), /UNAVAILABLE:/)
})

test("postMessage posts as the alias's own user, in the thread, and answers the channel and ts", async () => {
  let seen: { url: string; body: string; authorization: string } | undefined
  const stub = (async (url: string, init: RequestInit) => {
    seen = { url, body: String(init.body), authorization: (init.headers as Record<string, string>)["authorization"]! }
    return { status: 200, headers: { get: () => null }, json: async () => ({ ok: true, channel: "C0AAWORK01", ts: "1795085000.000700", message: { text: "Thanks." } }) }
  }) as unknown as typeof globalThis.fetch
  const provider = createSlackProvider({ ...webContext(), tool: { list: async () => [] } } as never)
  const answer = await withFetch(stub, () => provider.postMessage("work", { channel: "C0AAWORK01", threadTs: "1795081200.000500", text: "Thanks." }))
  assert.deepEqual(answer, { channel: "C0AAWORK01", ts: "1795085000.000700" })
  assert.equal(seen?.url, "https://slack.com/api/chat.postMessage")
  assert.equal(seen?.authorization, `Bearer ${ACCESS}`)
  assert.deepEqual(Object.fromEntries(new URLSearchParams(seen?.body)), { channel: "C0AAWORK01", text: "Thanks.", thread_ts: "1795081200.000500" })
})

test("postMessage refuses an answer without a channel and ts", async () => {
  const stub = (async () => ({ status: 200, headers: { get: () => null }, json: async () => ({ ok: true }) })) as unknown as typeof globalThis.fetch
  const provider = createSlackProvider({ ...webContext(), tool: { list: async () => [] } } as never)
  await assert.rejects(() => withFetch(stub, () => provider.postMessage("work", { channel: "C0AAWORK01", threadTs: "1795081200.000500", text: "Thanks." })), /UNAVAILABLE:/)
})

test("invite invites the named people as one comma-separated conversations.invite", async () => {
  let seen: { url: string; body: string; authorization: string } | undefined
  const stub = (async (url: string, init: RequestInit) => {
    seen = { url, body: String(init.body), authorization: (init.headers as Record<string, string>)["authorization"]! }
    return { status: 200, headers: { get: () => null }, json: async () => ({ ok: true, channel: { id: "C0AAWORK01" } }) }
  }) as unknown as typeof globalThis.fetch
  const provider = createSlackProvider({ ...webContext(), tool: { list: async () => [] } } as never)
  await withFetch(stub, () => provider.invite("work", { channel: "C0AAWORK01", users: ["U0AAKAI001", "U0AAANA001"] }))
  assert.equal(seen?.url, "https://slack.com/api/conversations.invite")
  assert.equal(seen?.authorization, `Bearer ${ACCESS}`)
  assert.deepEqual(Object.fromEntries(new URLSearchParams(seen?.body)), { channel: "C0AAWORK01", users: "U0AAKAI001,U0AAANA001" })
})

test("invite treats already_in_channel for one person as the call's answer", async () => {
  const stub = (async () => ({ status: 200, headers: { get: () => null }, json: async () => ({ ok: false, error: "already_in_channel" }) })) as unknown as typeof globalThis.fetch
  const provider = createSlackProvider({ ...webContext(), tool: { list: async () => [] } } as never)
  await withFetch(stub, () => provider.invite("work", { channel: "C0AAWORK01", users: ["U0AAKAI001"] }))
})

test("invite refuses already_in_channel when the call names several people", async () => {
  const stub = (async () => ({ status: 200, headers: { get: () => null }, json: async () => ({ ok: false, error: "already_in_channel" }) })) as unknown as typeof globalThis.fetch
  const provider = createSlackProvider({ ...webContext(), tool: { list: async () => [] } } as never)
  await assert.rejects(
    () => withFetch(stub, () => provider.invite("work", { channel: "C0AAWORK01", users: ["U0AAKAI001", "U0AAJOR003"] })),
    /INPUT_INVALID: Slack's conversations\.invite refused the input \(already_in_channel\)\. Next step: Remove the people already in the channel from users, then invite the rest\.$/,
  )
})

test("invite maps Slack's refusals to the contract's codes, with one plain next step", async () => {
  const cases: { body: unknown; code: string; next?: string }[] = [
    { body: { ok: false, error: "missing_scope", needed: "groups:write" }, code: "SCOPE_MISSING" },
    { body: { ok: false, error: "not_in_channel" }, code: "INPUT_INVALID", next: "Check the channel and user ids, then try again." },
    { body: { ok: false, error: "channel_not_found" }, code: "INPUT_INVALID", next: "Check the channel and user ids, then try again." },
    { body: { ok: false, error: "user_not_found" }, code: "INPUT_INVALID", next: "Check the channel and user ids, then try again." },
    { body: { ok: false, error: "cant_invite_self" }, code: "INPUT_INVALID", next: "Check the channel and user ids, then try again." },
    { body: { ok: false, error: "invalid_auth" }, code: "NEEDS_SIGN_IN" },
    { body: { ok: false, error: "ratelimited" }, code: "RATE_LIMITED" },
  ]
  const provider = createSlackProvider({ ...webContext(), tool: { list: async () => [] } } as never)
  for (const item of cases) {
    const stub = (async () => ({ status: 200, headers: { get: () => null }, json: async () => item.body })) as unknown as typeof globalThis.fetch
    try {
      await withFetch(stub, () => provider.invite("work", { channel: "C0AAWORK01", users: ["U0AAKAI001"] }))
      assert.fail(`expected ${item.code}`)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      assert.match(message, new RegExp(`^${item.code}: `), item.code)
      if (item.next !== undefined) assert.match(message, new RegExp(`Next step: ${item.next}$`), item.code)
      assert.equal(message.includes(ACCESS), false, "the token never appears in a refusal")
    }
  }
})

test("webCall keeps a 429's Retry-After", async () => {
  const stub = (async () => ({ status: 429, headers: { get: () => "7" }, json: async () => undefined })) as unknown as typeof globalThis.fetch
  try {
    await withFetch(stub, () => webCall(webContext(), "work", "auth.test", {}))
    assert.fail("expected RATE_LIMITED")
  } catch (error) {
    assert.equal((error as { retryAfterSec?: number }).retryAfterSec, 7)
  }
})

test("credential reads the alias's own server, and falls back to its name", async () => {
  const found = await credential(webContext(), "work")
  assert.equal(found?.token, ACCESS)
  assert.deepEqual(found?.metadata, { scope: "channels:read users:read" })
  const unnamed: WebContext = { mcp: { list: async () => ({ data: [] }) }, integration: { connection: { active: async () => ({ type: "credential", id: "slack-work" }), resolve: async () => ({ type: "oauth", access: ACCESS }) } } }
  assert.equal((await credential(unnamed, "work"))?.token, ACCESS)
})

test("credentials names every credential on the alias's server, with the active one marked", async () => {
  const tokens: Record<string, string> = { "cred-work": "access-work", "cred-personal": "access-personal" }
  const resolved: string[] = []
  const context: WebContext = {
    mcp: { list: async () => ({ data: SERVERS }) },
    integration: {
      get: async ({ integrationID }) => ({
        data: {
          id: integrationID,
          connections: [
            { type: "credential", id: "cred-work", label: "Slack", method: "oauth" },
            { type: "credential", id: "cred-personal", label: "Slack 2", method: "oauth" },
          ],
        },
      }),
      connection: {
        active: async () => ({ type: "credential", id: "cred-personal" }),
        resolve: async (connection) => {
          const id = (connection as { readonly id: string }).id
          resolved.push(id)
          return { type: "oauth", access: tokens[id], metadata: { scope: "channels:read" } }
        },
      },
    },
  }
  const found = await credentials(context, "work")
  assert.deepEqual(found.map((item) => [item.id, item.active]), [["cred-work", false], ["cred-personal", true]])
  assert.deepEqual(resolved, ["cred-work", "cred-personal"])
  assert.deepEqual(found[0]?.metadata, { scope: "channels:read" })
})

test("credentials falls back to the active credential when OpenCode gives no integration list", async () => {
  const found = await credentials(webContext(), "work")
  assert.deepEqual(found.map((item) => [item.id, item.active]), [["int-work", true]])
})

test("credentials derives a trusted revision from resolved credential values, not the connection id alone", async () => {
  let resolved: Record<string, unknown> = { type: "oauth", access: "access-a", refresh: "refresh-a", metadata: { scope: "channels:read" } }
  const context: WebContext = {
    mcp: { list: async () => ({ data: SERVERS }) },
    integration: {
      get: async ({ integrationID }) => ({
        data: { id: integrationID, connections: [{ type: "credential", id: "cred-work", label: "Slack", method: "oauth" }] },
      }),
      connection: {
        active: async () => ({ type: "credential", id: "cred-work" }),
        resolve: async () => resolved,
      },
    },
  }
  const first = await credentials(context, "work")
  assert.equal(first[0]?.id, "cred-work")
  assert.ok(first[0]?.revision !== undefined)
  resolved = { ...resolved, access: "access-b" }
  const second = await credentials(context, "work")
  assert.notEqual(second[0]?.revision, first[0]?.revision, "a changed token with the same connection id has a new revision")
  resolved = { type: "oauth", access: "access-a", refresh: "refresh-a", metadata: { scope: "channels:read", revision: "host-r1" } }
  const third = await credentials(context, "work")
  resolved = { type: "oauth", access: "access-a", refresh: "refresh-a", metadata: { scope: "channels:read", revision: "host-r2" } }
  const fourth = await credentials(context, "work")
  assert.notEqual(fourth[0]?.revision, third[0]?.revision, "a host-supplied revision change is trusted and detected")
})

test("credentials refuses when the active connection changes while resolving", async () => {
  let activeCalls = 0
  const context: WebContext = {
    mcp: { list: async () => ({ data: SERVERS }) },
    integration: {
      get: async ({ integrationID }) => ({
        data: {
          id: integrationID,
          connections: [
            { type: "credential", id: "cred-old", label: "Old", method: "oauth" },
            { type: "credential", id: "cred-new", label: "New", method: "oauth" },
          ],
        },
      }),
      connection: {
        active: async () => {
          activeCalls += 1
          return activeCalls === 1 ? { type: "credential", id: "cred-old" } : { type: "credential", id: "cred-new" }
        },
        resolve: async (connection) => ({
          type: "oauth",
          access: `access-${(connection as { readonly id: string }).id}`,
          refresh: "refresh",
        }),
      },
    },
  }
  await assert.rejects(
    () => credentials(context, "work"),
    /UNAVAILABLE: the active Slack credential for the account "work" changed while its credentials were being resolved/,
  )
})

test("web provider identity returns a trusted revision and refuses credential changes during auth.test", async () => {
  let resolveCalls = 0
  let stable = true
  const context = {
    tool: { list: async () => [] },
    mcp: { list: async () => ({ data: SERVERS }) },
    integration: {
      get: async ({ integrationID }: { readonly integrationID: string }) => ({
        data: { id: integrationID, connections: [{ type: "credential", id: "cred-work", label: "Slack", method: "oauth" }] },
      }),
      connection: {
        active: async () => ({ type: "credential", id: "cred-work" }),
        resolve: async () => {
          resolveCalls += 1
          return stable
            ? { type: "oauth", access: "access-stable", refresh: "refresh-stable" }
            : { type: "oauth", access: `access-${resolveCalls}`, refresh: `refresh-${resolveCalls}` }
        },
      },
    },
  }
  const provider = createSlackProvider(context as never)
  const stub = (async () => ({
    status: 200,
    headers: { get: () => null },
    json: async () => ({ ok: true, team_id: "T0AAWORK01", user_id: "U0AAANA001" }),
  })) as unknown as typeof globalThis.fetch
  const identity = await withFetch(stub, () => provider.identity("work"))
  assert.ok(identity.credentialRevision !== undefined, "OAuth identity carries the trusted revision it was verified with")
  stable = false
  resolveCalls = 1
  await withFetch(stub, () =>
    assert.rejects(
      () => provider.identity("work"),
      /UNAVAILABLE: the Slack credential for the account "work" changed while auth.test was running/,
    ),
  )
})

test("web provider refuses a sign-in marked needs_auth during auth.test", async () => {
  let revoked = false
  const context = {
    tool: { list: async () => [] },
    mcp: { list: async () => ({ data: SERVERS }) },
    integration: {
      get: async ({ integrationID }: { readonly integrationID: string }) => ({
        data: { id: integrationID, connections: [{ type: "credential", id: "cred-work", label: "Slack", method: "oauth" }] },
      }),
      connection: {
        active: async () => ({
          type: "credential",
          id: "cred-work",
          ...(revoked ? { status: { status: "needs_auth", message: "revoked during auth" } } : {}),
        }),
        resolve: async () => ({ type: "oauth", access: "access-stable", refresh: "refresh-stable" }),
      },
    },
  }
  const provider = createSlackProvider(context as never)
  const stub = (async () => {
    revoked = true
    return {
      status: 200,
      headers: { get: () => null },
      json: async () => ({ ok: true, team_id: "T0AAWORK01", user_id: "U0AAANA001" }),
    }
  }) as unknown as typeof globalThis.fetch
  await withFetch(stub, () =>
    assert.rejects(
      () => provider.identity("work"),
      /NEEDS_SIGN_IN: .*no usable Slack sign-in|NEEDS_SIGN_IN: the Slack credential for the account "work" is no longer available/,
    ),
  )
})

test("web provider accounts rechecks the credential binding after async auth.test", async () => {
  let resolveCalls = 0
  let stable = true
  const context = {
    tool: { list: async () => [] },
    mcp: { list: async () => ({ data: SERVERS }) },
    integration: {
      get: async ({ integrationID }: { readonly integrationID: string }) => ({
        data: { id: integrationID, connections: [{ type: "credential", id: "cred-work", label: "Slack", method: "oauth" }] },
      }),
      connection: {
        active: async () => ({ type: "credential", id: "cred-work" }),
        resolve: async () => {
          resolveCalls += 1
          return stable
            ? { type: "oauth", access: "access-stable", refresh: "refresh-stable" }
            : { type: "oauth", access: `access-${resolveCalls}`, refresh: `refresh-${resolveCalls}` }
        },
      },
    },
  }
  const provider = createSlackProvider(context as never)
  const stub = (async () => ({
    status: 200,
    headers: { get: () => null },
    json: async () => ({ ok: true, team_id: "T0AAWORK01", user_id: "U0AAANA001" }),
  })) as unknown as typeof globalThis.fetch
  const accounts = await withFetch(stub, () => provider.accounts("work"))
  assert.equal(accounts[0]?.credentialID, "cred-work")
  assert.ok(accounts[0]?.credentialRevision !== undefined)
  assert.equal(accounts[0]?.identity.credentialRevision, accounts[0]?.credentialRevision)
  stable = false
  resolveCalls = 0
  await withFetch(stub, () =>
    assert.rejects(
      () => provider.accounts("work"),
      /UNAVAILABLE: the Slack credentials for the account "work" changed while auth.test was running/,
    ),
  )
})

test("each alias's read runs that alias's own server tool", async () => {
  const seen: string[] = []
  const ctx = {
    tool: {
      list: async () => [
        {
          id: "slack-work_slack_read_channel",
          execute: async () => {
            seen.push("work")
            return { output: { messages: [] }, content: [] }
          },
        },
        {
          id: "slack-personal_slack_read_channel",
          execute: async () => {
            seen.push("personal")
            return { output: { messages: [] }, content: [] }
          },
        },
      ],
    },
    mcp: { list: async () => ({ data: [] }) },
    integration: { connection: { active: async () => undefined, resolve: async () => undefined } },
  }
  const provider = createSlackProvider(ctx as never)
  await provider.readChannel("work", { channel_id: "C0AAWORK01" }, callFor("work") as never)
  await provider.readChannel("personal", { channel_id: "D0BBROWAN1" }, callFor("personal") as never)
  assert.deepEqual(seen, ["work", "personal"])
})

test("callTool runs the alias's own Slack tool with the caller's context", async () => {
  const seen: { id?: string; input?: unknown } = {}
  const host = {
    tool: {
      list: async () => [
        {
          id: "slack-work_slack_read_channel",
          execute: async (input: unknown) => {
            seen.input = input
            return { output: { messages: [{ ts: "1794996900.000100", text: "hello" }] }, content: [{ type: "text", text: "hello" }] }
          },
        },
      ],
    },
  }
  const answer = await callTool(host as never, "work", "slack-work", "slack_read_channel", { channel_id: "C0AAWORK01" }, callFor("work"))
  assert.deepEqual((answer.output as { messages: unknown[] }).messages.length, 1)
  assert.deepEqual(seen.input, { channel_id: "C0AAWORK01" })
})

test("callTool refuses cleanly when the alias's server lists no tool", async () => {
  const host = { tool: { list: async () => [] } }
  await assert.rejects(() => callTool(host as never, "work", "slack-work", "slack_read_channel", {}, callFor("work")), /NEEDS_SIGN_IN:/)
})

test("callTool keeps a host permission refusal as PERMISSION_DENIED", async () => {
  const host = {
    tool: {
      list: async () => [
        {
          id: "slack-work_slack_read_channel",
          execute: async () => {
            throw Object.assign(new Error("blocked"), { _tag: "Permission.BlockedError" })
          },
        },
      ],
    },
  }
  await assert.rejects(() => callTool(host as never, "work", "slack-work", "slack_read_channel", {}, callFor("work")), /PERMISSION_DENIED:/)
})

test("search forwards sort_dir and after to assistant.search.context and reports page_limit_reached", async () => {
  let seen: { url: string; body: string } | undefined
  const stub = (async (url: string, init: RequestInit) => {
    seen = { url, body: String(init.body) }
    return {
      status: 200,
      headers: { get: () => null },
      json: async () => ({
        ok: true,
        results: { messages: [{ channel_id: "C0AAWORK01", message_ts: "1795081200.000100", author_user_id: "U0AAANA001", content: "hello" }] },
        response_metadata: { next_cursor: "" },
        page_limit_reached: true,
      }),
    }
  }) as unknown as typeof globalThis.fetch
  const provider = createSlackProvider({ ...webContext(), tool: { list: async () => [] } } as never)
  const page = await withFetch(stub, () =>
    provider.search("work", {
      query: "from:me",
      channel_types: "public_channel,private_channel,mpim,im",
      content_types: "messages",
      sort: "timestamp",
      sort_dir: "asc",
      after: "1795080000",
      limit: "20",
    }),
  )
  assert.equal(seen?.url, "https://slack.com/api/assistant.search.context")
  assert.deepEqual(Object.fromEntries(new URLSearchParams(seen?.body)), {
    query: "from:me",
    channel_types: "public_channel,private_channel,mpim,im",
    content_types: "messages",
    sort: "timestamp",
    sort_dir: "asc",
    after: "1795080000",
    limit: "20",
  })
  assert.equal(page.messages.length, 1)
  assert.equal(page.next, undefined)
  assert.equal(page.pageLimitReached, true)
})

test("editMessage replaces one message's text with chat.update, as the alias's own user", async () => {
  let seen: { url: string; body: string; authorization: string } | undefined
  const stub = (async (url: string, init: RequestInit) => {
    seen = { url, body: String(init.body), authorization: (init.headers as Record<string, string>)["authorization"]! }
    return { status: 200, headers: { get: () => null }, json: async () => ({ ok: true, channel: "C0AAWORK01", ts: "1794996900.000100" }) }
  }) as unknown as typeof globalThis.fetch
  const provider = createSlackProvider({ ...webContext(), tool: { list: async () => [] } } as never)
  await withFetch(stub, () => provider.editMessage("work", { channel: "C0AAWORK01", ts: "1794996900.000100", text: "A shorter note." }))
  assert.equal(seen?.url, "https://slack.com/api/chat.update")
  assert.equal(seen?.authorization, `Bearer ${ACCESS}`)
  assert.deepEqual(Object.fromEntries(new URLSearchParams(seen?.body)), { channel: "C0AAWORK01", ts: "1794996900.000100", text: "A shorter note." })
})

test("editMessage maps Slack's refusals to the contract's codes", async () => {
  const provider = createSlackProvider({ ...webContext(), tool: { list: async () => [] } } as never)
  const cases: { error: string; code: string }[] = [
    { error: "cant_update_message", code: "PERMISSION_DENIED" },
    { error: "message_not_found", code: "INPUT_INVALID" },
    { error: "ratelimited", code: "RATE_LIMITED" },
  ]
  for (const item of cases) {
    const stub = (async () => ({ status: 200, headers: { get: () => null }, json: async () => ({ ok: false, error: item.error }) })) as unknown as typeof globalThis.fetch
    try {
      await withFetch(stub, () => provider.editMessage("work", { channel: "C0AAWORK01", ts: "1794996900.000100", text: "Rewritten." }))
      assert.fail(`expected ${item.code} for ${item.error}`)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      assert.match(message, new RegExp(`^${item.code}: `), item.error)
      assert.equal(message.includes(ACCESS), false, "the token never appears in a refusal")
    }
  }
})

const SCHEDULE_NOW = Date.parse("2026-11-20T09:00:00.000Z")
const SCHEDULE_POST_AT = String(Math.floor(SCHEDULE_NOW / 1000) + 3600)

test("scheduleMessage posts post_at with chat.scheduleMessage and answers the scheduled id", async () => {
  let seen: { url: string; body: string } | undefined
  const stub = (async (url: string, init: RequestInit) => {
    seen = { url, body: String(init.body) }
    return {
      status: 200,
      headers: { get: () => null },
      json: async () => ({ ok: true, channel: "C0AAWORK01", ts: "1795085000.000700", scheduled_message_id: "Q0AASCHED01" }),
    }
  }) as unknown as typeof globalThis.fetch
  const provider = createSlackProvider({ ...webContext(), tool: { list: async () => [] } } as never)
  const answer = await withDateNow(() => SCHEDULE_NOW, () =>
    withFetch(stub, () => provider.scheduleMessage("work", { channel: "C0AAWORK01", text: "The queue switch is complete.", postAt: SCHEDULE_POST_AT, threadTs: "1795081200.000500" })),
  )
  assert.deepEqual(answer, { channel: "C0AAWORK01", ts: "1795085000.000700", scheduledID: "Q0AASCHED01" })
  assert.equal(seen?.url, "https://slack.com/api/chat.scheduleMessage")
  assert.deepEqual(Object.fromEntries(new URLSearchParams(seen?.body)), {
    channel: "C0AAWORK01",
    text: "The queue switch is complete.",
    post_at: SCHEDULE_POST_AT,
    thread_ts: "1795081200.000500",
  })
})

test("scheduleMessage keeps the planned channel when Slack answers no channel or ts", async () => {
  const stub = (async () => ({ status: 200, headers: { get: () => null }, json: async () => ({ ok: true, scheduled_message_id: "Q0AASCHED01" }) })) as unknown as typeof globalThis.fetch
  const provider = createSlackProvider({ ...webContext(), tool: { list: async () => [] } } as never)
  assert.deepEqual(
    await withDateNow(() => SCHEDULE_NOW, () =>
      withFetch(stub, () => provider.scheduleMessage("work", { channel: "C0AAWORK01", text: "Later.", postAt: SCHEDULE_POST_AT })),
    ),
    {
      channel: "C0AAWORK01",
      scheduledID: "Q0AASCHED01",
    },
  )
})

test("scheduleMessage maps Slack's time_too_far refusal to INPUT_INVALID with a supported date", async () => {
  const stub = (async () => ({ status: 200, headers: { get: () => null }, json: async () => ({ ok: false, error: "time_too_far" }) })) as unknown as typeof globalThis.fetch
  const provider = createSlackProvider({ ...webContext(), tool: { list: async () => [] } } as never)
  await assert.rejects(
    () =>
      withDateNow(() => SCHEDULE_NOW, () =>
        withFetch(stub, () => provider.scheduleMessage("work", { channel: "C0AAWORK01", text: "Later.", postAt: "1805533200" })),
      ),
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      assert.match(message, /^INPUT_INVALID: Slack's chat\.scheduleMessage refused the input \(time_too_far\)/)
      assert.match(message, /Next step: Pass a post_at time within Slack's 120-day limit/)
      assert.equal(message.includes(ACCESS), false, "the token never appears in a refusal")
      return true
    },
  )
})

test("scheduleMessage rechecks the wire deadline after OAuth credential resolution and dispatches nothing when expired", async () => {
  const base = Date.parse("2026-11-20T09:00:00.000Z")
  let nowMs = base
  const postAt = String(Math.floor(base / 1000) + 1)
  let fetched = 0
  const context: WebContext = {
    mcp: { list: async () => ({ data: SERVERS }) },
    integration: {
      connection: {
        active: async () => ({ type: "credential", id: "int-work" }),
        resolve: async () => {
          nowMs = base + 2000
          return { type: "oauth", access: ACCESS, refresh: "refresh", metadata: { scope: "channels:read" } }
        },
      },
    },
  }
  const provider = createSlackProvider({ ...context, tool: { list: async () => [] } } as never)
  const stub = (async () => {
    fetched += 1
    return { status: 200, headers: { get: () => null }, json: async () => ({ ok: true, channel: "C0AAWORK01", scheduled_message_id: "Q0AASCHED01" }) }
  }) as unknown as typeof globalThis.fetch
  await withDateNow(
    () => nowMs,
    () =>
      withFetch(stub, () =>
        assert.rejects(
          () => provider.scheduleMessage("work", { channel: "C0AAWORK01", text: "Later.", postAt }),
          (error: unknown) => {
            const message = error instanceof Error ? error.message : String(error)
            assert.match(message, /^INPUT_INVALID: the planned post_at is no longer in the future/)
            assert.equal(message.includes(ACCESS), false, "the token never appears in a refusal")
            return true
          },
        ),
      ),
  )
  assert.equal(fetched, 0, "an expired schedule dispatches no request after credentials resolve")
})

test("scheduleMessage rechecks the wire deadline after broker token refresh before each schedule attempt", async () => {
  const base = Date.parse("2026-11-20T09:00:00.000Z")
  let nowMs = base
  const postAt = String(Math.floor(base / 1000) + 1)
  let resolved = 0
  const refreshes: (boolean | undefined)[] = []
  let fetched = 0
  const broker = {
    isBroker: () => true,
    resolve: async (_alias: string, _method: string, _signal: AbortSignal | undefined, options?: { readonly forceRefresh?: boolean }) => {
      resolved += 1
      refreshes.push(options?.forceRefresh)
      if (resolved > 1) nowMs = base + 2000
      return `broker-access-${resolved}`
    },
    invalidate: () => {},
  }
  const provider = createSlackProvider(
    { tool: { list: async () => [] }, mcp: { list: async () => ({ data: [] }) }, integration: { connection: { active: async () => undefined, resolve: async () => undefined } } } as never,
    undefined,
    broker as never,
  )
  const stub = (async () => {
    fetched += 1
    if (fetched === 1) return { status: 200, headers: { get: () => null }, json: async () => ({ ok: false, error: "invalid_auth" }) }
    return { status: 200, headers: { get: () => null }, json: async () => ({ ok: true, channel: "C0AAWORK01", scheduled_message_id: "Q0AASCHED01" }) }
  }) as unknown as typeof globalThis.fetch
  await withDateNow(
    () => nowMs,
    () =>
      withFetch(stub, () =>
        assert.rejects(
          () => provider.scheduleMessage("work", { channel: "C0AAWORK01", text: "Later.", postAt }),
          (error: unknown) => {
            const message = error instanceof Error ? error.message : String(error)
            assert.match(message, /INPUT_INVALID: the planned post_at is no longer in the future/)
            return true
          },
        ),
      ),
  )
  assert.equal(resolved, 2, "the broker refreshed its token once after the auth refusal")
  assert.deepEqual(refreshes, [undefined, true])
  assert.equal(fetched, 1, "the refreshed but expired schedule attempt dispatches no request")
})

test("react adds the account's reaction with reactions.add, and already_reacted is the intent met", async () => {
  let seen: { url: string; body: string } | undefined
  const stub = (async (url: string, init: RequestInit) => {
    seen = { url, body: String(init.body) }
    return { status: 200, headers: { get: () => null }, json: async () => ({ ok: true }) }
  }) as unknown as typeof globalThis.fetch
  const provider = createSlackProvider({ ...webContext(), tool: { list: async () => [] } } as never)
  await withFetch(stub, () => provider.react("work", { channel: "C0AAWORK01", ts: "1794996900.000100", name: "thumbsup" }))
  assert.equal(seen?.url, "https://slack.com/api/reactions.add")
  assert.deepEqual(Object.fromEntries(new URLSearchParams(seen?.body)), { channel: "C0AAWORK01", timestamp: "1794996900.000100", name: "thumbsup" })

  const already = (async () => ({ status: 200, headers: { get: () => null }, json: async () => ({ ok: false, error: "already_reacted" }) })) as unknown as typeof globalThis.fetch
  await withFetch(already, () => provider.react("work", { channel: "C0AAWORK01", ts: "1794996900.000100", name: "thumbsup" }))
})

test("unreact removes the account's reaction with reactions.remove, and no_reaction is the intent met", async () => {
  let seen: { url: string; body: string } | undefined
  const stub = (async (url: string, init: RequestInit) => {
    seen = { url, body: String(init.body) }
    return { status: 200, headers: { get: () => null }, json: async () => ({ ok: true }) }
  }) as unknown as typeof globalThis.fetch
  const provider = createSlackProvider({ ...webContext(), tool: { list: async () => [] } } as never)
  await withFetch(stub, () => provider.unreact("work", { channel: "C0AAWORK01", ts: "1794996900.000100", name: "thumbsup" }))
  assert.equal(seen?.url, "https://slack.com/api/reactions.remove")
  assert.deepEqual(Object.fromEntries(new URLSearchParams(seen?.body)), { channel: "C0AAWORK01", timestamp: "1794996900.000100", name: "thumbsup" })

  const absent = (async () => ({ status: 200, headers: { get: () => null }, json: async () => ({ ok: false, error: "no_reaction" }) })) as unknown as typeof globalThis.fetch
  await withFetch(absent, () => provider.unreact("work", { channel: "C0AAWORK01", ts: "1794996900.000100", name: "thumbsup" }))
})

test("react and unreact still refuse a Slack error that is not the intent met", async () => {
  const provider = createSlackProvider({ ...webContext(), tool: { list: async () => [] } } as never)
  for (const [method, error] of [["react", "too_many_emoji"], ["unreact", "invalid_name"]] as const) {
    const stub = (async () => ({ status: 200, headers: { get: () => null }, json: async () => ({ ok: false, error }) })) as unknown as typeof globalThis.fetch
    await assert.rejects(() => withFetch(stub, () => provider[method]("work", { channel: "C0AAWORK01", ts: "1794996900.000100", name: "thumbsup" })), /INPUT_INVALID:/, error)
  }
})

test("invoke runs one of the alias's Slack tools, and passes exactly the vendor input it was given", async () => {
  const seen: { id?: string; input?: unknown } = {}
  const ctx = {
    tool: {
      list: async () => [
        {
          id: "slack-work_slack_create_canvas",
          execute: async (input: unknown) => {
            seen.input = input
            return { output: { result: "Canvas created" }, content: [] }
          },
        },
      ],
    },
    mcp: { list: async () => ({ data: [] }) },
    integration: { connection: { active: async () => undefined, resolve: async () => undefined } },
  }
  const provider = createSlackProvider(ctx as never)
  const answer = await provider.invoke("work", "slack_create_canvas", { title: "Migration notes", content: "# Notes" }, callFor("work") as never)
  assert.deepEqual(seen.input, { title: "Migration notes", content: "# Notes" })
  assert.equal(answer.text, "Canvas created")
})

test("invoke refuses a tool the alias's server does not list, and keeps a host refusal as PERMISSION_DENIED", async () => {
  const missing = createSlackProvider({ tool: { list: async () => [] }, mcp: { list: async () => ({ data: [] }) }, integration: { connection: { active: async () => undefined, resolve: async () => undefined } } } as never)
  await assert.rejects(() => missing.invoke("work", "slack_create_list", { name: "Tasks" }, callFor("work") as never), /NEEDS_SIGN_IN:/)
  const denied = createSlackProvider({
    tool: {
      list: async () => [
        {
          id: "slack-work_slack_create_list",
          execute: async () => {
            throw Object.assign(new Error("blocked"), { _tag: "Permission.BlockedError" })
          },
        },
      ],
    },
    mcp: { list: async () => ({ data: [] }) },
    integration: { connection: { active: async () => undefined, resolve: async () => undefined } },
  } as never)
  await assert.rejects(() => denied.invoke("work", "slack_create_list", { name: "Tasks" }, callFor("work") as never), /PERMISSION_DENIED:/)
})

test("a provider failure is the contract's failure", () => {
  assert.throws(() => {
    throw failure("TOO_LARGE", "a page over the limit", "Read less.")
  }, /TOO_LARGE: a page over the limit\. Next step: Read less\./)
})

test("broker token cache resolves short-lived tokens from the host endpoint and refreshes near expiry", async () => {
  let nowMs = 1_000_000
  let brokerCalls = 0
  let slackAuthHeader = ""
  const t1 = ["xoxp", "broker", "first"].join("-")
  const t2 = ["xoxp", "broker", "second"].join("-")
  const stub = (async (url: string, init: RequestInit) => {
    if (url === "http://127.0.0.1:4099/connector-tokens") {
      brokerCalls += 1
      const v = brokerCalls === 1 ? t1 : t2
      return {
        status: 200,
        text: async () => JSON.stringify({ accessToken: v, expiresAt: Math.floor((nowMs + 120_000) / 1000) }),
      }
    }
    slackAuthHeader = (init.headers as Record<string, string>)["authorization"] ?? ""
    return {
      status: 200,
      headers: { get: () => "channels:read,users:read" },
      json: async () => ({ ok: true, team_id: "T0AACORP01", team: "Corp", user_id: "U0AACORP01", user: "Ada" }),
    }
  }) as unknown as typeof globalThis.fetch

  let activeFetch: typeof globalThis.fetch = stub
  const brokerCache = createBrokerTokenCache({
    endpointFor: () => "http://127.0.0.1:4099/connector-tokens",
    scopesFor: () => ["channels:read", "users:read"],
    fetch: ((url: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => activeFetch(url, init)) as typeof globalThis.fetch,
    now: () => nowMs,
  })
  const provider = createSlackProvider(
    { ...webContext({ connected: false }), tool: { list: async () => [] } } as never,
    () => policyOf(undefined, DEFAULT_SCOPES),
    {
      isBroker: (alias) => alias === "corp",
      resolve: (alias, method, signal, callOptions) => brokerCache.resolve(alias, method, signal, callOptions),
      invalidate: (alias) => brokerCache.invalidate(alias),
    },
  )

  const id1 = await withFetch(stub, () => provider.identity("corp"))
  assert.equal(id1.teamId, "T0AACORP01")
  assert.equal(slackAuthHeader, `Bearer ${t1}`)
  assert.equal(brokerCalls, 1)

  // Still cached 30s later (> 30s margin remaining)
  nowMs += 30_000
  const accounts = await withFetch(stub, () => provider.accounts("corp"))
  assert.equal(accounts[0]?.credentialID, "broker:corp")
  assert.equal(brokerCalls, 1)

  // Within 30s of expiry -> refreshes from broker
  nowMs += 70_000
  await withFetch(stub, () => provider.identity("corp"))
  assert.equal(brokerCalls, 2)
  assert.equal(slackAuthHeader, `Bearer ${t2}`)

  // An early Slack auth refusal evicts the cached token, retries once with forceRefresh: true, and recovers if the fresh token succeeds
  const recoveredCalls: boolean[] = []
  let slackAttempts = 0
  const recoverStub = (async (url: string, init: RequestInit) => {
    if (url === "http://127.0.0.1:4099/connector-tokens") {
      brokerCalls += 1
      const body = JSON.parse(String(init.body ?? "{}")) as { forceRefresh?: boolean }
      recoveredCalls.push(body.forceRefresh === true)
      return {
        status: 200,
        text: async () => JSON.stringify({ accessToken: t1, expiresAt: Math.floor((nowMs + 120_000) / 1000) }),
      }
    }
    slackAttempts += 1
    if (slackAttempts === 1) {
      return { status: 200, headers: { get: () => null }, json: async () => ({ ok: false, error: "token_expired" }) }
    }
    slackAuthHeader = (init.headers as Record<string, string>)["authorization"] ?? ""
    return {
      status: 200,
      headers: { get: () => "channels:read,users:read" },
      json: async () => ({ ok: true, team_id: "T0AACORP01", team: "Corp", user_id: "U0AACORP01", user: "Ada" }),
    }
  }) as unknown as typeof globalThis.fetch
  activeFetch = recoverStub
  const recovered = await withFetch(recoverStub, () => provider.identity("corp"))
  assert.equal(recovered.teamId, "T0AACORP01")
  assert.equal(slackAuthHeader, `Bearer ${t1}`)
  assert.deepEqual(recoveredCalls, [true])
  assert.equal(brokerCalls, 3)

  // When Slack keeps refusing after the single forceRefresh retry, callBroker surfaces broker remediation without /connect
  const failForceFlags: boolean[] = []
  const failStub = (async (url: string, init: RequestInit) => {
    if (url === "http://127.0.0.1:4099/connector-tokens") {
      brokerCalls += 1
      const body = JSON.parse(String(init.body ?? "{}")) as { forceRefresh?: boolean }
      failForceFlags.push(body.forceRefresh === true)
      return {
        status: 200,
        text: async () => JSON.stringify({ accessToken: t1, expiresAt: Math.floor((nowMs + 120_000) / 1000) }),
      }
    }
    return {
      status: 200,
      headers: { get: () => null },
      json: async () => ({ ok: false, error: "token_revoked" }),
    }
  }) as unknown as typeof globalThis.fetch
  activeFetch = failStub
  await assert.rejects(
    () => withFetch(failStub, () => provider.identity("corp")),
    (error: unknown) => error instanceof SourceError && error.code === "NEEDS_SIGN_IN" && !error.message.includes("/connect") && error.message.includes("workspace connector settings"),
  )
  assert.deepEqual(failForceFlags, [true], "cached refusal triggers one forceRefresh retry")
  assert.equal(brokerCalls, 4)

  await assert.rejects(
    () => withFetch(failStub, () => provider.identity("corp")),
    (error: unknown) => error instanceof SourceError && error.code === "NEEDS_SIGN_IN" && !error.message.includes("/connect"),
  )
  assert.deepEqual(failForceFlags, [true, true, true], "evicted token requires fresh fetch and retries once with forceRefresh: true")
  assert.equal(brokerCalls, 6)
})

test("broker accounts expose an opaque credential revision and refuse a token change during auth.test", async () => {
  let token = ["xoxp", "broker", "one"].join("-")
  const provider = createSlackProvider(
    { ...webContext({ connected: false }), tool: { list: async () => [] } } as never,
    () => policyOf(undefined, DEFAULT_SCOPES),
    {
      isBroker: (alias) => alias === "corp",
      resolve: async () => token,
      current: () => token,
    },
  )
  const stableStub = (async () => ({
    status: 200,
    headers: { get: () => null },
    json: async () => ({ ok: true, team_id: "T0AACORP01", user_id: "U0AACORP01" }),
  })) as unknown as typeof globalThis.fetch
  const accounts = await withFetch(stableStub, () => provider.accounts("corp"))
  assert.equal(accounts[0]?.credentialID, "broker:corp")
  assert.ok(typeof accounts[0]?.credentialRevision === "string" && accounts[0].credentialRevision.startsWith("access:"))
  assert.equal(accounts[0].credentialRevision.includes(token), false)
  assert.equal((await withFetch(stableStub, () => provider.identity("corp"))).credentialRevision, accounts[0].credentialRevision)

  const movingStub = (async () => {
    token = ["xoxp", "broker", "two"].join("-")
    return {
      status: 200,
      headers: { get: () => null },
      json: async () => ({ ok: true, team_id: "T0AACORP01", user_id: "U0AACORP01" }),
    }
  }) as unknown as typeof globalThis.fetch
  await withFetch(movingStub, () =>
    assert.rejects(
      () => provider.identity("corp"),
      /UNAVAILABLE: the broker credential for the account "corp" changed while auth.test was running/,
    ),
  )
})

test("broker token cache does not repopulate stale cache or last after a mid-flight invalidate", async () => {
  const nowMs = 1_000_000
  const endpoint = "http://127.0.0.1:4099/connector-tokens"
  let fetchStartedResolve!: () => void
  const fetchStarted = new Promise<void>((resolve) => {
    fetchStartedResolve = resolve
  })
  let releaseResolve!: (value: string) => void
  const release = new Promise<string>((resolve) => {
    releaseResolve = resolve
  })
  let fetches = 0
  const fresh = ["fresh", "slack", "value"].join("-")
  const stale = ["stale", "slack", "value"].join("-")
  const stub = (async (url: string) => {
    assert.equal(url, endpoint)
    fetches += 1
    if (fetches === 1) {
      fetchStartedResolve()
      const accessToken = await release
      return { status: 200, text: async () => JSON.stringify({ accessToken, expiresAt: Math.floor((nowMs + 120_000) / 1000) }) }
    }
    return { status: 200, text: async () => JSON.stringify({ accessToken: fresh, expiresAt: Math.floor((nowMs + 120_000) / 1000) }) }
  }) as unknown as typeof globalThis.fetch
  const cache = createBrokerTokenCache({ endpointFor: () => endpoint, fetch: stub, now: () => nowMs })
  const pending = cache.resolve("corp", "auth.test", undefined, { sessionID: "ses_invalidate" })
  await fetchStarted
  cache.invalidate("corp", "ses_invalidate")
  releaseResolve(stale)
  await pending
  assert.equal(cache.current("corp", "ses_invalidate"), undefined, "the mid-flight stale token did not repopulate cache or last")
  const next = await cache.resolve("corp", "auth.test", undefined, { sessionID: "ses_invalidate" })
  assert.equal(next, fresh)
  assert.equal(cache.current("corp", "ses_invalidate"), fresh)
})

test("broker resolver supports env fallback, globalThis bridge, preserves sign-in URLs on NEEDS_SIGN_IN, and maps 401/403/5xx cleanly", async () => {
  const ev = ["xoxp", "env", "ok"].join("-")
  const bv = ["xoxp", "bridge", "ok"].join("-")
  const ba = ["broker", "auth", "hdr"].join("-")
  let seenAuth = ""
  const envFetch = (async (_url: string, init: RequestInit) => {
    seenAuth = (init.headers as Record<string, string>)["authorization"] ?? ""
    return { status: 200, text: async () => JSON.stringify({ access_token: ev, expires_in: 60 }) }
  }) as unknown as typeof globalThis.fetch
  const fromEnv = await resolveBrokerToken("corp", "auth.test", {
    env: { [CONNECTOR_TOKEN_URL_ENV]: "http://127.0.0.1:4099/t", [CONNECTOR_TOKEN_AUTH_ENV]: ba },
    fetch: envFetch,
  })
  assert.equal(fromEnv.token, ev)
  assert.equal(seenAuth, `Bearer ${ba}`)

  const sym = Symbol.for(CONNECTOR_TOKEN_SYMBOL)
  const prevBridge = (globalThis as Record<symbol, unknown>)[sym]
  ;(globalThis as Record<symbol, unknown>)[sym] = {
    connectorToken: async () => ({ accessToken: bv }),
  }
  try {
    const fromBridge = await resolveBrokerToken("corp", "auth.test", { env: {} })
    assert.equal(fromBridge.token, bv)

    // Bridge returning not_connected / NEEDS_SIGN_IN with a host sign-in URL must preserve what and next verbatim (no /connect)
    const seenForce: unknown[] = []
    ;(globalThis as Record<symbol, unknown>)[sym] = {
      connectorToken: async (_kind: string, opts?: Record<string, unknown>) => {
        seenForce.push(opts?.["forceRefresh"])
        return {
          ok: false,
          code: "NEEDS_SIGN_IN",
          what: "not_connected: Slack workspace is not connected for corp",
          next: "Open https://id.example.test/v1/connectors/slack/authorize?account=corp to authorise Slack.",
        }
      },
    }
    await assert.rejects(
      () => resolveBrokerToken("corp", "auth.test", { env: {} }),
      (error: unknown) =>
        error instanceof SourceError &&
        error.code === "NEEDS_SIGN_IN" &&
        error.message.includes("not_connected: Slack workspace is not connected for corp") &&
        error.message.includes("https://id.example.test/v1/connectors/slack/authorize?account=corp") &&
        !error.message.includes("/connect ") &&
        !error.message.includes("Run /connect"),
    )

    // Cache invalidate(alias) forces forceRefresh: true on next resolve
    const invCache = createBrokerTokenCache({ env: {} })
    invCache.invalidate("corp")
    await assert.rejects(() => invCache.resolve("corp", "auth.test"), /NEEDS_SIGN_IN:/)
    assert.deepEqual(seenForce, [undefined, true])
  } finally {
    if (prevBridge === undefined) delete (globalThis as Record<symbol, unknown>)[sym]
    else (globalThis as Record<symbol, unknown>)[sym] = prevBridge
  }

  await assert.rejects(
    () => resolveBrokerToken("corp", "auth.test", { endpoint: "http://127.0.0.1:4099/t", env: {}, fetch: (async () => ({ status: 401, text: async () => "" })) as never }),
    (error: unknown) => error instanceof SourceError && error.code === "NEEDS_SIGN_IN" && !error.message.includes("/connect"),
  )
  await assert.rejects(
    () => resolveBrokerToken("corp", "auth.test", { endpoint: "http://127.0.0.1:4099/t", env: {}, fetch: (async () => ({ status: 403, text: async () => "" })) as never }),
    /PERMISSION_DENIED:/,
  )
  await assert.rejects(
    () => resolveBrokerToken("corp", "auth.test", { endpoint: "http://127.0.0.1:4099/t", env: {}, fetch: (async () => ({ status: 502, text: async () => "bad gateway" })) as never }),
    /UNAVAILABLE:.*502/,
  )

  // When host bridge and endpoint are both absent, mode: "broker" refuses cleanly with NEEDS_SIGN_IN (no /connect) and never falls back to ctx.integration
  const absentCache = createBrokerTokenCache({ env: {} })
  const brokerProvider = createSlackProvider(
    { ...webContext({ connected: true }), tool: { list: async () => [] } } as never,
    () => policyOf(undefined, DEFAULT_SCOPES),
    {
      isBroker: (alias) => alias === "corp",
      resolve: (alias, method, signal, callOptions) => absentCache.resolve(alias, method, signal, callOptions),
      invalidate: (alias) => absentCache.invalidate(alias),
    },
  )
  await assert.rejects(
    () => brokerProvider.identity("corp"),
    (error: unknown) => error instanceof SourceError && error.code === "NEEDS_SIGN_IN" && !error.message.includes("/connect"),
  )

  const seenSessions: Array<string | undefined> = []
  let seq = 0
  const prevSessionBridge = (globalThis as Record<symbol, unknown>)[sym]
  ;(globalThis as Record<symbol, unknown>)[sym] = Object.freeze({
    connectorToken: async (_kind: string, opts?: Record<string, unknown>) => {
      seq += 1
      const sid = typeof opts?.["sessionID"] === "string" ? opts["sessionID"] : undefined
      seenSessions.push(sid)
      return { accessToken: ["mock", sid ?? "none", seq].join("-"), expiresIn: 600 }
    },
  })
  try {
    const sessionCache = createBrokerTokenCache({ env: {} })
    const tA1 = await sessionCache.resolve("corp", "auth.test", undefined, { sessionID: "ses_alpha" })
    const tA2 = await sessionCache.resolve("corp", "auth.test", undefined, { sessionID: "ses_alpha" })
    const tB1 = await sessionCache.resolve("corp", "auth.test", undefined, { sessionID: "ses_beta" })
    assert.equal(tA1, tA2)
    assert.notEqual(tB1, tA1)
    assert.deepEqual(seenSessions, ["ses_alpha", "ses_beta"])
  } finally {
    if (prevSessionBridge === undefined) delete (globalThis as Record<symbol, unknown>)[sym]
    else (globalThis as Record<symbol, unknown>)[sym] = prevSessionBridge
  }
})

test("conversation reads is_im and is_mpim and marks missing flags unknown", async () => {
  const provider = createSlackProvider({ ...webContext(), tool: { list: async () => [] } } as never)
  const stub = (body: Record<string, unknown>) =>
    (async () => ({ status: 200, headers: { get: () => null }, json: async () => body })) as unknown as typeof globalThis.fetch

  const pub = await withFetch(stub({ ok: true, channel: { id: "C0AAWORK01", name: "research", is_im: false, is_mpim: false, is_private: false, num_members: 3 } }), () =>
    provider.conversation("work", "C0AAWORK01"),
  )
  assert.equal(pub.kind, "public")
  assert.equal(pub.kindUnknown, undefined)

  const mpim = await withFetch(stub({ ok: true, channel: { id: "C0AAMPIM01", name: "mpdm-a--b-1", is_im: false, is_mpim: true, is_private: true } }), () =>
    provider.conversation("work", "C0AAMPIM01"),
  )
  assert.equal(mpim.kind, "mpim")
  assert.equal(mpim.kindUnknown, undefined)

  const unknown = await withFetch(stub({ ok: true, channel: { id: "C0AAUNKW01", name: "maybe-channel" } }), () =>
    provider.conversation("work", "C0AAUNKW01"),
  )
  assert.equal(unknown.kindUnknown, true)
})

test("file reads files.info and returns undefined when files:read is unavailable", async () => {
  const provider = createSlackProvider({ ...webContext(), tool: { list: async () => [] } } as never)
  const found = await withFetch(
    (async () => ({ status: 200, headers: { get: () => null }, json: async () => ({ ok: true, file: { id: "F0AAFILE001", name: "q4-budget.pdf", title: "Q4 Budget" } }) })) as unknown as typeof globalThis.fetch,
    () => provider.file!("work", "F0AAFILE001"),
  )
  assert.deepEqual(found, { id: "F0AAFILE001", name: "q4-budget.pdf", title: "Q4 Budget" })
  const missing = await withFetch(
    (async () => ({ status: 200, headers: { get: () => null }, json: async () => ({ ok: false, error: "missing_scope", needed: "files:read" }) })) as unknown as typeof globalThis.fetch,
    () => provider.file!("work", "F0AAFILE001"),
  )
  assert.equal(missing, undefined)
})
