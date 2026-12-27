/**
 * End-to-end tests for Slack Items 1 to 3 against an in-process Slack Web API stand-in.
 *
 * Covers zero-config channel discovery beyond 16 channels, excluding channels, reading mentions and direct messages
 * without forced confirmation, private-channel history scopes (`groups:history`), broker-mode credential revisions
 * for `direct_list`/`direct_thread_read`, broker-mode Web API reads (`users.conversations`, `conversations.history`,
 * `conversations.replies`), and manifest scope parity.
 */
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { evaluate, rulesFor } from "@we-the-rebel-alliance/plugin-contract/access"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import { DEFAULT_SCOPES, READ_SCOPES, WRITE_SCOPES } from "../../src/defaults.ts"
import { createHandlers, type HandlerContext } from "../../src/handlers/index.ts"
import { manifest } from "../../src/manifest.ts"
import { readOptions } from "../../src/options.ts"
import { createSlackProvider } from "../../src/provider/slack.ts"
import { policyOf, shortfallsFor } from "../../src/scopes.ts"

const SINCE = "2026-12-20T00:00:00.000Z"

interface StandinChannel {
  readonly id: string
  readonly name: string
  readonly is_private?: boolean
  readonly is_im?: boolean
  readonly is_mpim?: boolean
  readonly is_archived?: boolean
  readonly messages: readonly { readonly ts: string; readonly user: string; readonly text: string; readonly thread_ts?: string }[]
}

interface StandinState {
  readonly teamId: string
  readonly teamName: string
  readonly host: string
  readonly userId: string
  readonly userName: string
  readonly scopes: readonly string[]
  readonly channels: readonly StandinChannel[]
  readonly calls: { readonly method: string; readonly params: Record<string, string>; readonly auth: string | null }[]
  failScope?: { readonly method: string; readonly channel: string; readonly needed: string }
}

function createSlackStandin(state: StandinState): typeof globalThis.fetch {
  const json = (body: unknown, scopes?: readonly string[]) => ({
    status: 200,
    headers: {
      get: (name: string) => {
        if (name.toLowerCase() === "x-oauth-scopes" && scopes !== undefined) return scopes.join(",")
        return null
      },
    },
    json: async () => body,
  })
  return (async (input: string | URL, init?: RequestInit) => {
    const url = String(input)
    const method = url.split("/").pop() ?? ""
    const params = Object.fromEntries(new URLSearchParams(typeof init?.body === "string" ? init.body : ""))
    const headers = (init?.headers ?? {}) as Record<string, string>
    const auth = headers["authorization"] ?? headers["Authorization"] ?? null
    state.calls.push({ method, params, auth })

    if (method === "auth.test") {
      return json(
        {
          ok: true,
          team_id: state.teamId,
          team: state.teamName,
          user_id: state.userId,
          user: state.userName,
          url: `https://${state.host}/`,
        },
        state.scopes,
      )
    }

    if (method === "users.conversations") {
      const types = new Set((params["types"] ?? "public_channel").split(","))
      const filtered = state.channels.filter((ch) => {
        if (ch.is_im === true) return types.has("im")
        if (ch.is_mpim === true) return types.has("mpim")
        if (ch.is_private === true) return types.has("private_channel")
        return types.has("public_channel")
      })
      const limit = Number(params["limit"] ?? "200")
      const offset = Number(params["cursor"] ?? "0")
      const slice = filtered.slice(offset, offset + limit)
      const next = offset + limit < filtered.length ? String(offset + limit) : ""
      return json({
        ok: true,
        channels: slice.map((ch) => ({
          id: ch.id,
          name: ch.name,
          is_private: ch.is_private === true,
          is_im: ch.is_im === true,
          is_mpim: ch.is_mpim === true,
          is_archived: ch.is_archived === true,
          is_member: true,
        })),
        response_metadata: { next_cursor: next },
      })
    }

    if (method === "conversations.info") {
      const ch = state.channels.find((item) => item.id === params["channel"])
      if (ch === undefined) return json({ ok: false, error: "channel_not_found" })
      return json({
        ok: true,
        channel: {
          id: ch.id,
          name: ch.name,
          is_private: ch.is_private === true,
          is_im: ch.is_im === true,
          is_mpim: ch.is_mpim === true,
          is_archived: ch.is_archived === true,
        },
      })
    }

    if (method === "conversations.history") {
      const chId = params["channel"] ?? ""
      if (state.failScope !== undefined && state.failScope.method === method && state.failScope.channel === chId) {
        return json({ ok: false, error: "missing_scope", needed: state.failScope.needed })
      }
      const ch = state.channels.find((item) => item.id === chId)
      if (ch === undefined) return json({ ok: false, error: "channel_not_found" })
      if (ch.is_private === true && !state.scopes.includes("groups:history")) {
        return json({ ok: false, error: "missing_scope", needed: "groups:history" })
      }
      const oldest = Number(params["oldest"] ?? "0")
      const latest = params["latest"] === undefined ? Number.POSITIVE_INFINITY : Number(params["latest"])
      const limit = Number(params["limit"] ?? "100")
      const matching = [...ch.messages]
        .filter((m) => Number(m.ts) > oldest && Number(m.ts) < latest)
        .sort((a, b) => Number(b.ts) - Number(a.ts))
      const offset = Number(params["cursor"] ?? "0")
      const slice = matching.slice(offset, offset + limit)
      const hasMore = offset + limit < matching.length
      return json({
        ok: true,
        messages: slice.map((m) => ({
          ts: m.ts,
          user: m.user,
          text: m.text,
          ...(m.thread_ts === undefined ? {} : { thread_ts: m.thread_ts }),
        })),
        has_more: hasMore,
        response_metadata: { next_cursor: hasMore ? String(offset + limit) : "" },
      })
    }

    if (method === "conversations.replies") {
      const chId = params["channel"] ?? ""
      const rootTs = params["ts"] ?? ""
      const ch = state.channels.find((item) => item.id === chId)
      if (ch === undefined) return json({ ok: false, error: "channel_not_found" })
      const replies = [...ch.messages]
        .filter((m) => m.ts === rootTs || m.thread_ts === rootTs)
        .sort((a, b) => Number(a.ts) - Number(b.ts))
      return json({
        ok: true,
        messages: replies.map((m) => ({
          ts: m.ts,
          user: m.user,
          text: m.text,
          thread_ts: m.thread_ts ?? rootTs,
        })),
        has_more: false,
        response_metadata: { next_cursor: "" },
      })
    }

    if (method === "assistant.search.context") {
      const query = params["query"] ?? ""
      const allowedTypes = new Set((params["channel_types"] ?? "").split(","))
      const hits: Record<string, unknown>[] = []
      for (const ch of state.channels) {
        const chType = ch.is_im === true ? "im" : ch.is_mpim === true ? "mpim" : ch.is_private === true ? "private_channel" : "public_channel"
        if (!allowedTypes.has(chType)) continue
        for (const m of ch.messages) {
          const matches =
            (query === "to:me" && (ch.is_im === true || ch.is_mpim === true)) ||
            (query === "from:me" && m.user === state.userId) ||
            (query === `<@${state.userId}>` && m.text.includes(`<@${state.userId}>`))
          if (!matches) continue
          hits.push({
            channel_id: ch.id,
            channel_type: chType,
            is_im: ch.is_im === true,
            is_mpim: ch.is_mpim === true,
            message_ts: m.ts,
            author_user_id: m.user,
            content: m.text,
            ...(m.thread_ts === undefined ? {} : { thread_ts: m.thread_ts }),
          })
        }
      }
      hits.sort((a, b) => Number(a["message_ts"]) - Number(b["message_ts"]))
      return json({
        ok: true,
        results: { messages: hits },
        response_metadata: { next_cursor: "" },
      })
    }

    return json({ ok: false, error: "unknown_method" })
  }) as unknown as typeof globalThis.fetch
}

async function withFetch<T>(stub: typeof globalThis.fetch, run: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch
  globalThis.fetch = stub
  try {
    return await run()
  } finally {
    globalThis.fetch = original
  }
}

function makeBrokerContext(optionsRaw: Record<string, unknown>, tokenRef: { value: string }): HandlerContext {
  const options = readOptions(optionsRaw)
  const provider = createSlackProvider(
    {
      mcp: { list: async () => ({ data: [] }) },
      integration: { connection: { active: async () => undefined, resolve: async () => undefined } },
      tool: { list: async () => [] },
    } as never,
    () => policyOf(undefined, DEFAULT_SCOPES),
    {
      isBroker: (alias) => options.aliasAuth[alias]?.mode === "broker",
      resolve: async () => tokenRef.value,
      current: () => tokenRef.value,
    },
  )
  return {
    manifest,
    profiles: [{ alias: "corp", profile: {} }],
    options,
    provider,
    version: manifest.plugin.host.opencode,
    hostVersion: "2.6.7",
    problems: [],
    accountEvents: { record: () => {} },
  }
}

function makeCall(account: string, sessionID = "ses_standin") {
  return {
    account,
    sessionID,
    agent: "build",
    messageID: "msg_1",
    id: "call_1",
    signal: new AbortController().signal,
    traceparent: "00-0123456789abcdef0123456789abcdef-0123456789abcdef-01",
    progress: async () => {},
    bus: { emit: async () => {} },
    unguardedAgents: async () => ({ ok: true as const, agents: [] }),
  }
}

function sampleWorkspace(count = 20): StandinState {
  const channels: StandinChannel[] = []
  for (let i = 1; i <= count; i++) {
    const isPrivate = i % 5 === 0
    const id = `${isPrivate ? "G" : "C"}0STANDIN${String(i).padStart(2, "0")}`
    channels.push({
      id,
      name: isPrivate ? `priv-${i}` : `chan-${i}`,
      is_private: isPrivate,
      messages: [
        {
          ts: `${1797725000 + i}.000100`,
          user: i === 2 ? "U0SELF0001" : "U0PEER0001",
          text: i === 3 ? "Hey <@U0SELF0001> please review" : `Update in channel ${i}`,
        },
      ],
    })
  }
  channels.push({
    id: "D0STANDDM01",
    name: "dm-peer",
    is_im: true,
    messages: [
      { ts: "1797726000.000100", user: "U0PEER0001", text: "Direct message root" },
      { ts: "1797726001.000100", user: "U0SELF0001", text: "Direct reply", thread_ts: "1797726000.000100" },
    ],
  })
  return {
    teamId: "T0STANDIN01",
    teamName: "Standin Org",
    host: "standin.slack.com",
    userId: "U0SELF0001",
    userName: "alice",
    scopes: [...DEFAULT_SCOPES],
    channels,
    calls: [],
  }
}

test("item 3c: DEFAULT_SCOPES matches docs/slack-app-manifest.json exactly and includes groups:history, mpim:write and reactions:write", () => {
  const app = JSON.parse(readFileSync(new URL("../../docs/slack-app-manifest.json", import.meta.url), "utf8")) as {
    readonly oauth_config: { readonly scopes: { readonly user: readonly string[] } }
  }
  const expected = [...app.oauth_config.scopes.user].sort()
  assert.deepEqual([...DEFAULT_SCOPES].sort(), expected)
  assert.ok(READ_SCOPES.includes("groups:history"))
  assert.ok(WRITE_SCOPES.includes("mpim:write"))
  assert.ok(WRITE_SCOPES.includes("reactions:write"))
})

test("item 2: missing groups:history is reported as a shortfall and surfaced as SCOPE_MISSING on private channels", async () => {
  const withoutGroups = DEFAULT_SCOPES.filter((s) => s !== "groups:history")
  const shortfalls = shortfallsFor(policyOf({ access: "write" }, DEFAULT_SCOPES), withoutGroups)
  assert.ok(shortfalls.some((s) => /private channel/i.test(s.what)))

  const state: StandinState = {
    ...sampleWorkspace(5),
    scopes: withoutGroups,
  }
  const tokenRef = { value: ["xoxp", "standin", "nogroup"].join("-") }
  const context = makeBrokerContext({ accounts: { corp: { mode: "broker" } } }, tokenRef)
  const handlers = createHandlers(context)
  await withFetch(createSlackStandin(state), () =>
    assert.rejects(
      () => handlers["events_list"]!.run({ source: "workspace", since: SINCE, scope: { channels: ["G0STANDIN05"] } }, makeCall("corp") as never),
      (error: unknown) => error instanceof SourceError && error.code === "SCOPE_MISSING" && error.message.includes("groups:history"),
    ),
  )
})

test("item 3a: broker accounts expose a stable opaque credentialRevision and allow direct_list and direct_thread_read", async () => {
  const state = sampleWorkspace(4)
  const tokenRef = { value: ["xoxp", "standin", "broker", "one"].join("-") }
  const context = makeBrokerContext({ accounts: { corp: { mode: "broker" } } }, tokenRef)
  const handlers = createHandlers(context)

  await withFetch(createSlackStandin(state), async () => {
    const id = await context.provider.identity("corp")
    assert.ok(typeof id.credentialRevision === "string" && id.credentialRevision.length > 0)
    assert.equal(id.credentialRevision.includes(tokenRef.value), false)

    const page = (await handlers["direct_list"]!.run({ source: "direct", since: SINCE }, makeCall("corp") as never)) as {
      readonly events: readonly { readonly external_id: string; readonly thread: string | null }[]
    }
    const dmEvent = page.events.find((e) => e.external_id === "D0STANDDM01:1797726001.000100")
    assert.ok(dmEvent !== undefined && dmEvent.thread !== null)

    const thread = (await handlers["direct_thread_read"]!.run({ fields: { thread: dmEvent.thread } }, makeCall("corp") as never)) as {
      readonly events: readonly { readonly external_id: string }[]
    }
    assert.equal(thread.events.length, 2)

    tokenRef.value = ["xoxp", "standin", "broker", "two"].join("-")
    await assert.rejects(
      () => handlers["direct_thread_read"]!.run({ fields: { thread: dmEvent.thread } }, makeCall("corp") as never),
      /PERMISSION_DENIED:/,
    )
  })
})

test("item 3b: broker mode reads channels, threads and channel lists via Slack Web API without MCP tools", async () => {
  const state = sampleWorkspace(3)
  const tokenRef = { value: ["xoxp", "standin", "webapi"].join("-") }
  const context = makeBrokerContext({ accounts: { corp: { mode: "broker" } } }, tokenRef)
  const handlers = createHandlers(context)

  await withFetch(createSlackStandin(state), async () => {
    const channels = (await handlers["channels_list"]!.run({ source: "workspace" }, makeCall("corp") as never)) as {
      readonly options: readonly { readonly id: string }[]
    }
    assert.ok(channels.options.length >= 3)

    const page = (await handlers["events_list"]!.run({ source: "workspace", since: SINCE, scope: { channels: ["C0STANDIN01"] } }, makeCall("corp") as never)) as {
      readonly events: readonly { readonly external_id: string }[]
    }
    assert.equal(page.events.length, 1)
    assert.equal(page.events[0]?.external_id, "C0STANDIN01:1797725001.000100")

    const methods = new Set(state.calls.map((c) => c.method))
    assert.ok(methods.has("users.conversations"))
    assert.ok(methods.has("conversations.history"))
  })
})

test("item 1a and 1b: empty events.channels discovers all joined channels (>16) including private ones, and events.excludeChannels removes channels", async () => {
  const state = sampleWorkspace(20)
  const tokenRef = { value: ["xoxp", "standin", "auto"].join("-") }
  const context = makeBrokerContext(
    {
      accounts: { corp: { mode: "broker" } },
      events: { excludeChannels: ["C0STANDIN04", "G0STANDIN05"] },
    },
    tokenRef,
  )
  const handlers = createHandlers(context)

  await withFetch(createSlackStandin(state), async () => {
    const seen = new Set<string>()
    let cursor: string | undefined
    for (let pageIndex = 0; pageIndex < 30; pageIndex++) {
      const page = (await handlers["events_list"]!.run(
        { source: "workspace", since: SINCE, ...(cursor === undefined ? {} : { cursor }) },
        makeCall("corp") as never,
      )) as {
        readonly events: readonly { readonly ids?: { readonly channel_id?: string } }[]
        readonly cursor: string
        readonly more: boolean
      }
      assert.ok(page.cursor.length <= 1024)
      for (const event of page.events) {
        if (event.ids?.channel_id !== undefined) seen.add(event.ids.channel_id)
      }
      if (!page.more) break
      cursor = page.cursor
    }
    assert.equal(seen.size, 18)
    assert.equal(seen.has("C0STANDIN04"), false)
    assert.equal(seen.has("G0STANDIN05"), false)
    assert.equal(seen.has("G0STANDIN10"), true)
    assert.equal(seen.has("C0STANDIN20".replace("C0STANDIN20", "G0STANDIN20")), true)
  })
})

test("item 1c: reading one's own mentions and direct messages does not ask at access all", () => {
  const rules = rulesFor(manifest, "all", ["corp"])
  assert.equal(evaluate(rules, "slack.mentions_list", "*"), "allow")
  assert.equal(evaluate(rules, "slack.direct_list", "*"), "allow")
  assert.equal(evaluate(rules, "slack.direct_thread_read", "*"), "allow")
  assert.equal(evaluate(rules, "slack.events_list", "*"), "allow")
})
