/**
 * End-to-end tests against an in-process Slack Web API stand-in.
 *
 * Covers zero-config channel discovery beyond 16 channels, excluding channels, reading mentions and direct messages
 * without forced confirmation, private-channel history scopes (`groups:history`), broker-mode credential revisions
 * for `direct_list`/`direct_thread_read`, broker-mode Web API reads (`users.conversations`, `conversations.history`,
 * `conversations.replies`), secret screening in broker mode, compact cursor invariants, and manifest scope parity.
 */
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { decodeBoundCursor, encodeBoundCursor } from "@we-the-rebel-alliance/plugin-contract/cursor"
import { evaluate, rulesFor } from "@we-the-rebel-alliance/plugin-contract/access"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import { DEFAULT_SCOPES, READ_SCOPES, WRITE_SCOPES } from "../../src/defaults.ts"
import { bindingOf, WORKSPACE_SOURCE } from "../../src/handlers/events-list.ts"
import { createHandlers, type HandlerContext } from "../../src/handlers/index.ts"
import { channelOptions, channelPage } from "../../src/handlers/messages.ts"
import { failure } from "../../src/errors.ts"
import { manifest } from "../../src/manifest.ts"
import { readOptions } from "../../src/options.ts"
import { createSlackProvider } from "../../src/provider/slack.ts"
import { webCallWithToken } from "../../src/provider/web.ts"
import { policyOf, shortfallsFor } from "../../src/scopes.ts"

const SINCE = "2026-12-20T00:00:00.000Z"

interface StandinChannel {
  readonly id: string
  readonly name: string
  readonly is_private?: boolean
  readonly is_im?: boolean
  readonly is_mpim?: boolean
  readonly is_archived?: boolean
  readonly messages: readonly {
    readonly ts: string
    readonly user: string
    readonly text: string
    readonly user_name?: string
    readonly permalink?: string
    readonly thread_ts?: string
  }[]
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
  ignoreFilterParams?: boolean
  dropChannelsField?: boolean
  longCursorPrefix?: string
  /** Optional server-side cap on `users.conversations` page size to test multi-page cursors below 1,000 channels. */
  pageSizeCap?: number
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
      if (state.dropChannelsField === true) return json({ ok: true })
      const types = new Set((params["types"] ?? "public_channel").split(","))
      const excludeArchived = params["exclude_archived"] === "true"
      const filtered =
        state.ignoreFilterParams === true
          ? [...state.channels]
          : state.channels.filter((ch) => {
              if (excludeArchived && ch.is_archived === true) return false
              if (ch.is_im === true) return types.has("im")
              if (ch.is_mpim === true) return types.has("mpim")
              if (ch.is_private === true) return types.has("private_channel")
              return types.has("public_channel")
            })
      const requestedLimit = Number(params["limit"] ?? "200")
      const limit = state.pageSizeCap === undefined ? requestedLimit : Math.min(requestedLimit, state.pageSizeCap)
      const prefix = state.longCursorPrefix ?? ""
      const rawCursor = params["cursor"] ?? ""
      const offset = rawCursor.startsWith(prefix) ? Number(rawCursor.slice(prefix.length) || "0") : Number(rawCursor || "0")
      const slice = filtered.slice(offset, offset + limit)
      const next = offset + limit < filtered.length ? `${prefix}${offset + limit}` : ""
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
          ...(m.user_name === undefined ? {} : { user_name: m.user_name }),
          ...(m.permalink === undefined ? {} : { permalink: m.permalink }),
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

test("DEFAULT_SCOPES matches docs/slack-app-manifest.json exactly and includes groups:history, mpim:write and reactions:write", () => {
  const app = JSON.parse(readFileSync(new URL("../../docs/slack-app-manifest.json", import.meta.url), "utf8")) as {
    readonly oauth_config: { readonly scopes: { readonly user: readonly string[] } }
  }
  const expected = [...app.oauth_config.scopes.user].sort()
  assert.deepEqual([...DEFAULT_SCOPES].sort(), expected)
  assert.ok(READ_SCOPES.includes("groups:history"))
  assert.ok(WRITE_SCOPES.includes("mpim:write"))
  assert.ok(WRITE_SCOPES.includes("reactions:write"))
})

test("missing groups:history is reported as a shortfall and surfaced as SCOPE_MISSING on explicit private channels", async () => {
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

test("broker accounts expose a stable opaque credentialRevision and allow direct_list and direct_thread_read", async () => {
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

test("broker mode routes channels_list and events_list through Slack Web API without MCP tools", async () => {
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

test("empty events.channels discovers all joined channels (>16) including private ones, and events.excludeChannels removes channels", async () => {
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
    assert.equal(seen.has("G0STANDIN20"), true)
  })
})

test("reading one's own mentions and direct messages does not ask at access all", () => {
  const rules = rulesFor(manifest, "all", ["corp"])
  assert.equal(evaluate(rules, "slack.mentions_list", "*"), "allow")
  assert.equal(evaluate(rules, "slack.direct_list", "*"), "allow")
  assert.equal(evaluate(rules, "slack.direct_thread_read", "*"), "allow")
  assert.equal(evaluate(rules, "slack.events_list", "*"), "allow")
})

test("broker mode preserves message text for secret screening and compact cursor does not count refused secrets against limit", async () => {
  const fakeSecret = ["ghp", "A".repeat(36)].join("_")
  const state: StandinState = {
    teamId: "T0STANDIN01",
    teamName: "Standin Org",
    host: "standin.slack.com",
    userId: "U0SELF0001",
    userName: "alice",
    scopes: [...DEFAULT_SCOPES],
    channels: [
      {
        id: "C0SECRET001",
        name: "chan-secret",
        messages: [
          { ts: "1797725001.000100", user: "U0PEER0001", text: `key is ${fakeSecret}` },
          { ts: "1797725002.000100", user: "U0PEER0001", text: "normal message after secret" },
        ],
      },
      {
        id: "C0THREAD002",
        name: "chan-thread",
        messages: [
          { ts: "1797725010.000100", user: "U0PEER0001", text: "thread root" },
          { ts: "1797725011.000100", user: "U0PEER0001", text: `reply ${fakeSecret}`, thread_ts: "1797725010.000100" },
        ],
      },
    ],
    calls: [],
  }
  const tokenRef = { value: ["xoxp", "standin", "secret"].join("-") }
  const context = makeBrokerContext({ accounts: { corp: { mode: "broker" } } }, tokenRef)
  const handlers = createHandlers(context)

  await withFetch(createSlackStandin(state), async () => {
    const page = (await handlers["events_list"]!.run(
      { source: "workspace", since: SINCE, limit: 1 },
      makeCall("corp") as never,
    )) as {
      readonly events: readonly { readonly external_id: string; readonly text: string }[]
      readonly refused?: readonly { readonly external_id: string; readonly reason: string }[]
      readonly more: boolean
    }
    assert.equal(page.refused?.length, 1)
    assert.equal(page.refused?.[0]?.external_id, "C0SECRET001:1797725001.000100")
    assert.equal(page.refused?.[0]?.reason, "secret")
    assert.equal(page.events.length, 1)
    assert.equal(page.events[0]?.external_id, "C0SECRET001:1797725002.000100")
    assert.equal(page.events[0]?.text, "normal message after secret")
    assert.equal(page.more, true)

    await assert.rejects(
      () =>
        handlers["thread_read"]!.run(
          { scope: { channels: ["C0THREAD002"] }, fields: { thread: "slack-thread:C0THREAD002:1797725010.000100" } },
          makeCall("corp") as never,
        ),
      (error: unknown) => error instanceof SourceError && error.code === "PERMISSION_DENIED",
    )
  })
})

test("compact mode rejects legacy v1 cursors and excludeChannels changes with CURSOR_INVALID", async () => {
  const state = sampleWorkspace(3)
  const tokenRef = { value: ["xoxp", "standin", "cursor"].join("-") }
  const baseContext = makeBrokerContext({ accounts: { corp: { mode: "broker" } } }, tokenRef)
  const handlers = createHandlers(baseContext)
  const legacyCursor = encodeBoundCursor(
    { plugin: "slack", source: "workspace", account: "corp" },
    { c: { C0STANDIN01: "1797725000.000000" } },
  )

  await withFetch(createSlackStandin(state), async () => {
    await assert.rejects(
      () => handlers["events_list"]!.run({ source: "workspace", since: SINCE, cursor: legacyCursor }, makeCall("corp") as never),
      (error: unknown) => error instanceof SourceError && error.code === "CURSOR_INVALID",
    )

    const excludedContext = makeBrokerContext(
      { accounts: { corp: { mode: "broker" } }, events: { excludeChannels: ["C0STANDIN01"] } },
      tokenRef,
    )
    const excludedHandlers = createHandlers(excludedContext)
    const first = (await excludedHandlers["events_list"]!.run(
      { source: "workspace", since: SINCE, limit: 1 },
      makeCall("corp") as never,
    )) as { readonly cursor: string }

    await assert.rejects(
      () => handlers["events_list"]!.run({ source: "workspace", since: SINCE, cursor: first.cursor }, makeCall("corp") as never),
      (error: unknown) => error instanceof SourceError && error.code === "CURSOR_INVALID",
    )
  })
})

test("auto-discovery excludes archived, mpim and missing-groups:history channels without aborting public channels", async () => {
  const withoutGroups = DEFAULT_SCOPES.filter((s) => s !== "groups:history")
  const state: StandinState = {
    teamId: "T0STANDIN01",
    teamName: "Standin Org",
    host: "standin.slack.com",
    userId: "U0SELF0001",
    userName: "alice",
    scopes: withoutGroups,
    channels: [
      { id: "C0PUBLIC001", name: "general", messages: [{ ts: "1797725001.000100", user: "U0PEER0001", text: "public ok" }] },
      { id: "C0ARCH00002", name: "old", is_archived: true, messages: [{ ts: "1797725002.000100", user: "U0PEER0001", text: "archived" }] },
      { id: "C0MPIM00003", name: "mpdm-a-b", is_mpim: true, messages: [{ ts: "1797725003.000100", user: "U0PEER0001", text: "group dm" }] },
      { id: "G0PRIV00004", name: "secret-team", is_private: true, messages: [{ ts: "1797725004.000100", user: "U0PEER0001", text: "private" }] },
    ],
    calls: [],
  }
  const tokenRef = { value: ["xoxp", "standin", "autodisc"].join("-") }
  const context = makeBrokerContext({ accounts: { corp: { mode: "broker" } } }, tokenRef)
  const handlers = createHandlers(context)

  await withFetch(createSlackStandin(state), async () => {
    const page = (await handlers["events_list"]!.run({ source: "workspace", since: SINCE }, makeCall("corp") as never)) as {
      readonly events: readonly { readonly ids?: { readonly channel_id?: string } }[]
      readonly more: boolean
    }
    assert.deepEqual(
      page.events.map((e) => e.ids?.channel_id),
      ["C0PUBLIC001"],
    )
    assert.equal(page.more, false)
  })
})

test("broker users.conversations fails on missing channels field and preserves next_cursor longer than 120 characters", async () => {
  const tokenRef = { value: ["xoxp", "standin", "missing"].join("-") }
  const context = makeBrokerContext({ accounts: { corp: { mode: "broker" } } }, tokenRef)
  const handlers = createHandlers(context)

  const brokenState: StandinState = { ...sampleWorkspace(2), dropChannelsField: true }
  await withFetch(createSlackStandin(brokenState), () =>
    assert.rejects(
      () => handlers["channels_list"]!.run({ source: "workspace" }, makeCall("corp") as never),
      (error: unknown) => error instanceof SourceError && error.code === "UNAVAILABLE",
    ),
  )

  const longCursorState: StandinState = { ...sampleWorkspace(201), longCursorPrefix: "cur_" + "x".repeat(140) + "_", pageSizeCap: 200 }
  await withFetch(createSlackStandin(longCursorState), async () => {
    const page = (await handlers["events_list"]!.run({ source: "workspace", since: SINCE, limit: 1 }, makeCall("corp") as never)) as {
      readonly events: readonly { readonly ids?: { readonly channel_id?: string } }[]
      readonly more: boolean
    }
    assert.equal(page.events.length, 1)
    assert.equal(page.more, true)
    assert.ok(longCursorState.calls.some((c) => c.method === "users.conversations" && typeof c.params["cursor"] === "string" && c.params["cursor"].length > 120))
  })
})

test("explicit unsorted channel lists (>16) stay sorted when a channel is removed mid-drain", async () => {
  const ids: string[] = []
  for (let i = 1; i <= 18; i++) ids.push(`C0STANDIN${String(i).padStart(2, "0")}`)
  const reversed = [...ids].reverse()
  const base = sampleWorkspace(18)
  const state: StandinState = {
    ...base,
    channels: base.channels.map((ch) => ({ ...ch, id: ch.id.replace(/^G/, "C") })),
  }
  const tokenRef = { value: ["xoxp", "standin", "sort"].join("-") }
  const context = makeBrokerContext({ accounts: { corp: { mode: "broker" } }, events: { channels: reversed } }, tokenRef)
  const handlers = createHandlers(context)

  await withFetch(createSlackStandin(state), async () => {
    const first = (await handlers["events_list"]!.run({ source: "workspace", since: SINCE, limit: 2 }, makeCall("corp") as never)) as {
      readonly events: readonly { readonly external_id: string }[]
      readonly cursor: string
      readonly more: boolean
    }
    assert.equal(first.events.length, 2)
    assert.equal(first.more, true)
    const seen = new Set(first.events.map((e) => e.external_id))

    const withoutThird = reversed.filter((id) => id !== "C0STANDIN03")
    const nextContext = makeBrokerContext({ accounts: { corp: { mode: "broker" } }, events: { channels: withoutThird } }, tokenRef)
    const nextHandlers = createHandlers(nextContext)
    let cursor = first.cursor
    for (let i = 0; i < 20; i++) {
      const page = (await nextHandlers["events_list"]!.run({ source: "workspace", since: SINCE, limit: 2, cursor }, makeCall("corp") as never)) as {
        readonly events: readonly { readonly external_id: string }[]
        readonly cursor: string
        readonly more: boolean
      }
      for (const ev of page.events) {
        assert.equal(seen.has(ev.external_id), false, `duplicate event ${ev.external_id}`)
        seen.add(ev.external_id)
      }
      if (!page.more) break
      cursor = page.cursor
    }
    assert.equal(seen.size, 17)
  })
})

test("broker mode scrubs secret-shaped metadata fields while keeping messages[].text intact for screenEvents", async () => {
  const fakeSecret = ["ghp", "B".repeat(36)].join("_")
  const state: StandinState = {
    teamId: "T0STANDIN01",
    teamName: "Standin Org",
    host: "standin.slack.com",
    userId: "U0SELF0001",
    userName: "alice",
    scopes: [...DEFAULT_SCOPES],
    channels: [
      {
        id: "C0META00001",
        name: "meta",
        messages: [
          {
            ts: "1797725001.000100",
            user: `U0PEER0001 ${fakeSecret}`,
            user_name: `alice ${fakeSecret}`,
            permalink: `https://standin.slack.com/archives/C0META00001/p1797725001000100?tok=${fakeSecret}`,
            text: "benign message text",
          },
        ],
      },
    ],
    calls: [],
  }
  const tokenRef = { value: ["xoxp", "standin", "metascrub"].join("-") }
  const context = makeBrokerContext({ accounts: { corp: { mode: "broker" } } }, tokenRef)
  const handlers = createHandlers(context)

  await withFetch(createSlackStandin(state), async () => {
    const page = (await handlers["events_list"]!.run({ source: "workspace", since: SINCE }, makeCall("corp") as never)) as {
      readonly events: readonly { readonly text: string; readonly url?: string | null; readonly actors?: readonly { readonly id: string; readonly name?: string }[] }[]
    }
    assert.equal(page.events.length, 1)
    const serialized = JSON.stringify(page.events[0])
    assert.equal(serialized.includes(fakeSecret), false)
    assert.equal(page.events[0]?.text, "benign message text")
  })
})

test("compact cursor rejects cross-mode switches between auto-discovery and explicit channel lists", async () => {
  const ids: string[] = []
  for (let i = 1; i <= 18; i++) ids.push(`C0STANDIN${String(i).padStart(2, "0")}`)
  const base = sampleWorkspace(18)
  const state: StandinState = {
    ...base,
    channels: base.channels.map((ch) => ({ ...ch, id: ch.id.replace(/^G/, "C") })),
  }
  const tokenRef = { value: ["xoxp", "standin", "mode"].join("-") }
  const autoHandlers = createHandlers(makeBrokerContext({ accounts: { corp: { mode: "broker" } } }, tokenRef))
  const explicitHandlers = createHandlers(makeBrokerContext({ accounts: { corp: { mode: "broker" } }, events: { channels: ids } }, tokenRef))

  await withFetch(createSlackStandin(state), async () => {
    const autoFirst = (await autoHandlers["events_list"]!.run({ source: "workspace", since: SINCE, limit: 1 }, makeCall("corp") as never)) as {
      readonly cursor: string
    }
    await assert.rejects(
      () => explicitHandlers["events_list"]!.run({ source: "workspace", since: SINCE, cursor: autoFirst.cursor }, makeCall("corp") as never),
      (error: unknown) => error instanceof SourceError && error.code === "CURSOR_INVALID",
    )

    const expFirst = (await explicitHandlers["events_list"]!.run({ source: "workspace", since: SINCE, limit: 1 }, makeCall("corp") as never)) as {
      readonly cursor: string
    }
    await assert.rejects(
      () => autoHandlers["events_list"]!.run({ source: "workspace", since: SINCE, cursor: expFirst.cursor }, makeCall("corp") as never),
      (error: unknown) => error instanceof SourceError && error.code === "CURSOR_INVALID",
    )
  })
})

test("auto-discovery skips C-prefixed private channels missing groups:history and rejects truncated discovery or oversized cursors", async () => {
  const withoutGroups = DEFAULT_SCOPES.filter((s) => s !== "groups:history")
  const cPrivState: StandinState = {
    teamId: "T0STANDIN01",
    teamName: "Standin Org",
    host: "standin.slack.com",
    userId: "U0SELF0001",
    userName: "alice",
    scopes: withoutGroups,
    channels: [
      { id: "C0PUBLIC001", name: "general", messages: [{ ts: "1797725001.000100", user: "U0PEER0001", text: "public ok" }] },
      { id: "C0PRIV00002", name: "c-private", is_private: true, messages: [{ ts: "1797725002.000100", user: "U0PEER0001", text: "private" }] },
    ],
    calls: [],
  }
  const tokenRef = { value: ["xoxp", "standin", "cpriv"].join("-") }
  const handlers = createHandlers(makeBrokerContext({ accounts: { corp: { mode: "broker" } } }, tokenRef))

  await withFetch(createSlackStandin(cPrivState), async () => {
    const page = (await handlers["events_list"]!.run({ source: "workspace", since: SINCE }, makeCall("corp") as never)) as {
      readonly events: readonly { readonly ids?: { readonly channel_id?: string } }[]
    }
    assert.deepEqual(
      page.events.map((e) => e.ids?.channel_id),
      ["C0PUBLIC001"],
    )
  })

  const oversizedCursorState: StandinState = { ...sampleWorkspace(201), longCursorPrefix: "cur_" + "y".repeat(4200) + "_", pageSizeCap: 200 }
  await withFetch(createSlackStandin(oversizedCursorState), () =>
    assert.rejects(
      () => handlers["events_list"]!.run({ source: "workspace", since: SINCE }, makeCall("corp") as never),
      (error: unknown) => error instanceof SourceError && error.code === "UNAVAILABLE",
    ),
  )

  const truncatedState = sampleWorkspace(1001)
  await withFetch(createSlackStandin(truncatedState), () =>
    assert.rejects(
      () => handlers["events_list"]!.run({ source: "workspace", since: SINCE }, makeCall("corp") as never),
      (error: unknown) => error instanceof SourceError && error.code === "TOO_LARGE",
    ),
  )
})

test("auto-discovery caps skipped private channels at EMPTY_SCAN_CAP and propagates host PERMISSION_DENIED", async () => {
  const withoutGroups = DEFAULT_SCOPES.filter((s) => s !== "groups:history")
  const channels: StandinChannel[] = []
  for (let i = 1; i <= 65; i++) {
    channels.push({
      id: `G0SKIP${String(i).padStart(5, "0")}`,
      name: `priv-${i}`,
      is_private: true,
      messages: [{ ts: `17977250${String(i).padStart(2, "0")}.000100`, user: "U0PEER0001", text: `secret-${i}` }],
    })
  }
  const state: StandinState = {
    teamId: "T0STANDIN01",
    teamName: "Standin Org",
    host: "standin.slack.com",
    userId: "U0SELF0001",
    userName: "alice",
    scopes: withoutGroups,
    channels,
    calls: [],
  }
  const tokenRef = { value: ["xoxp", "standin", "skipcap"].join("-") }
  const handlers = createHandlers(makeBrokerContext({ accounts: { corp: { mode: "broker" } } }, tokenRef))

  await withFetch(createSlackStandin(state), async () => {
    const page = (await handlers["events_list"]!.run({ source: "workspace", since: SINCE, limit: 100 }, makeCall("corp") as never)) as {
      readonly events: readonly unknown[]
      readonly more: boolean
      readonly cursor: string
    }
    assert.equal(page.events.length, 0)
    assert.equal(page.more, true)
    const historyCalls = state.calls.filter((c) => c.method === "conversations.history")
    assert.equal(historyCalls.length, 50)
  })

  // A host PERMISSION_DENIED (no providerCode) must propagate rather than being skipped.
  const baseContext = makeBrokerContext({ accounts: { corp: { mode: "broker" } } }, tokenRef)
  const hostDeniedHandlers = createHandlers({
    ...baseContext,
    provider: {
      ...baseContext.provider,
      readChannel: async () => {
        throw failure("PERMISSION_DENIED", "Slack's slack_read_channel is not allowed for this session", "Ask the person to allow it.")
      },
    },
  })
  const pubState: StandinState = {
    ...state,
    scopes: [...DEFAULT_SCOPES],
    channels: [{ id: "C0HOST00001", name: "general", messages: [{ ts: "1797725001.000100", user: "U0PEER0001", text: "hi" }] }],
  }
  await withFetch(createSlackStandin(pubState), () =>
    assert.rejects(
      () => hostDeniedHandlers["events_list"]!.run({ source: "workspace", since: SINCE }, makeCall("corp") as never),
      (error: unknown) => error instanceof SourceError && error.code === "PERMISSION_DENIED",
    ),
  )
})

test("compact cursor rejects missing mode field m", async () => {
  const tokenRef = { value: ["xoxp", "standin", "nomode"].join("-") }
  const handlers = createHandlers(makeBrokerContext({ accounts: { corp: { mode: "broker" } } }, tokenRef))
  const binding = {
    plugin: "slack",
    source: "workspace",
    account: "corp",
  }
  const cursorWithoutMode = encodeBoundCursor(binding, {
    k: 2,
    i: 0,
    t: "1797724800.000000",
    hi: "1797724800.000000",
    a: "1797724800.000000",
    d: "1797724800.000000",
  })
  await withFetch(createSlackStandin(sampleWorkspace(2)), () =>
    assert.rejects(
      () => handlers["events_list"]!.run({ source: "workspace", since: SINCE, cursor: cursorWithoutMode }, makeCall("corp") as never),
      (error: unknown) => error instanceof SourceError && error.code === "CURSOR_INVALID",
    ),
  )
})

test("compact events_list keeps combined events and refused entries strictly within MAX_BYTES", async () => {
  const fakeSecret = ["ghp", "E".repeat(36)].join("_")
  const longText = "word ".repeat(650)
  const messages: { ts: string; user: string; text: string }[] = []
  for (let i = 1; i <= 40; i++) {
    messages.push({
      ts: `17977250${String(i).padStart(2, "0")}.000100`,
      user: "U0PEER0001",
      text: i % 2 === 1 ? `leak ${fakeSecret}` : longText,
    })
  }
  const state: StandinState = {
    teamId: "T0STANDIN01",
    teamName: "Standin Org",
    host: "standin.slack.com",
    userId: "U0SELF0001",
    userName: "alice",
    scopes: [...DEFAULT_SCOPES],
    channels: [{ id: "C0BUDGET001", name: "budget", messages }],
    calls: [],
  }
  const tokenRef = { value: ["xoxp", "standin", "budget"].join("-") }
  const handlers = createHandlers(makeBrokerContext({ accounts: { corp: { mode: "broker" } } }, tokenRef))
  await withFetch(createSlackStandin(state), async () => {
    const first = (await handlers["events_list"]!.run({ source: "workspace", since: SINCE, limit: 100 }, makeCall("corp") as never)) as {
      readonly events: readonly unknown[]
      readonly refused?: readonly unknown[]
      readonly more: boolean
      readonly cursor: string
    }
    assert.ok(first.events.length > 0, "expected at least one clean event")
    assert.ok((first.refused?.length ?? 0) > 0, "expected at least one refused entry")
    const totalBytes = Buffer.byteLength(JSON.stringify(first), "utf8")
    assert.ok(totalBytes <= 65536, `expected full page <= 65536 bytes, got ${totalBytes}`)
    assert.equal(first.more, true)
  })
})

test("channelOptions scrubs secret spanning the 120-char label boundary and rejects secret cursors", () => {
  const fakeSecret = ["ghp", "F".repeat(36)].join("_")
  const longName = `${"a".repeat(110)} ${fakeSecret}`
  const listed = channelOptions({
    output: { channels: [{ id: "C0LABEL0001", name: longName }] },
    text: "",
  })
  assert.equal(listed.options.length, 1)
  assert.equal(listed.options[0]?.label, undefined)

  assert.throws(
    () => channelOptions({ output: { channels: [], response_metadata: { next_cursor: `cur ${fakeSecret}` } }, text: "" }),
    (error: unknown) => error instanceof SourceError && error.code === "UNAVAILABLE",
  )
})

test("events_list refuses messages with secrets past or straddling the 4096-char event text limit", async () => {
  const fakeSecret = ["ghp", "G".repeat(36)].join("_")
  const state: StandinState = {
    teamId: "T0STANDIN01",
    teamName: "Standin Org",
    host: "standin.slack.com",
    userId: "U0SELF0001",
    userName: "alice",
    scopes: [...DEFAULT_SCOPES],
    channels: [
      {
        id: "C0LONGSEC01",
        name: "long-secrets",
        messages: [
          { ts: "1797725001.000100", user: "U0PEER0001", text: `${"a".repeat(4200)} ${fakeSecret}` },
          { ts: "1797725002.000100", user: "U0PEER0001", text: `${"b".repeat(4080)} ${fakeSecret}` },
          { ts: "1797725003.000100", user: "U0PEER0001", text: "safe message" },
        ],
      },
    ],
    calls: [],
  }
  const tokenRef = { value: ["xoxp", "standin", "longsec"].join("-") }
  const handlers = createHandlers(makeBrokerContext({ accounts: { corp: { mode: "broker" } } }, tokenRef))
  await withFetch(createSlackStandin(state), async () => {
    const page = (await handlers["events_list"]!.run({ source: "workspace", since: SINCE }, makeCall("corp") as never)) as {
      readonly events: readonly { readonly text: string }[]
      readonly refused?: readonly { readonly external_id: string }[]
    }
    assert.deepEqual(
      page.events.map((e) => e.text),
      ["safe message"],
    )
    assert.equal(page.refused?.length, 2)
  })
})

test("auto-discovery propagates account-wide Slack PERMISSION_DENIED and filters archived/mpim client-side", async () => {
  const tokenRef = { value: ["xoxp", "standin", "perm"].join("-") }
  const baseContext = makeBrokerContext({ accounts: { corp: { mode: "broker" } } }, tokenRef)
  const deniedHandlers = createHandlers({
    ...baseContext,
    provider: {
      ...baseContext.provider,
      readChannel: async () => {
        throw failure("PERMISSION_DENIED", "Slack refused conversations.history for this user (not_allowed_token_type)", "Ask a workspace admin.", { providerCode: "not_allowed_token_type" })
      },
    },
  })
  const permState: StandinState = {
    teamId: "T0STANDIN01",
    teamName: "Standin Org",
    host: "standin.slack.com",
    userId: "U0SELF0001",
    userName: "alice",
    scopes: [...DEFAULT_SCOPES],
    channels: [{ id: "C0PERM00001", name: "general", messages: [{ ts: "1797725001.000100", user: "U0PEER0001", text: "hi" }] }],
    calls: [],
  }
  await withFetch(createSlackStandin(permState), () =>
    assert.rejects(
      () => deniedHandlers["events_list"]!.run({ source: "workspace", since: SINCE }, makeCall("corp") as never),
      (error: unknown) => error instanceof SourceError && error.code === "PERMISSION_DENIED",
    ),
  )

  const ignoreState: StandinState = {
    ...permState,
    ignoreFilterParams: true,
    channels: [
      { id: "C0KEEP00001", name: "keep", messages: [{ ts: "1797725001.000100", user: "U0PEER0001", text: "kept" }] },
      { id: "C0ARCH00002", name: "archived", is_archived: true, messages: [{ ts: "1797725002.000100", user: "U0PEER0001", text: "arch" }] },
      { id: "C0MPIM00003", name: "mpim", is_mpim: true, messages: [{ ts: "1797725003.000100", user: "U0PEER0001", text: "mpim" }] },
    ],
  }
  const handlers = createHandlers(baseContext)
  await withFetch(createSlackStandin(ignoreState), async () => {
    const page = (await handlers["events_list"]!.run({ source: "workspace", since: SINCE }, makeCall("corp") as never)) as {
      readonly events: readonly { readonly ids?: { readonly channel_id?: string } }[]
    }
    assert.deepEqual(
      page.events.map((e) => e.ids?.channel_id),
      ["C0KEEP00001"],
    )
  })
})

test("channelPage and channelOptions validate cursors and fall back to JSON in answer.text when output is empty", () => {
  const fakeSecret = ["ghp", "H".repeat(36)].join("_")
  assert.throws(
    () => channelPage({ output: { messages: [], response_metadata: { next_cursor: 42 } }, text: "" }),
    (error: unknown) => error instanceof SourceError && error.code === "UNAVAILABLE",
  )
  assert.throws(
    () => channelPage({ output: { messages: [], response_metadata: { next_cursor: "x".repeat(4097) } }, text: "" }),
    (error: unknown) => error instanceof SourceError && error.code === "UNAVAILABLE",
  )
  assert.throws(
    () => channelPage({ output: { messages: [], response_metadata: { next_cursor: `cur ${fakeSecret}` } }, text: "" }),
    (error: unknown) => error instanceof SourceError && error.code === "UNAVAILABLE",
  )
  const fallbackOptions = channelOptions({
    output: "",
    text: JSON.stringify({ channels: [{ id: "C0FALLBACK1", name: "fallback" }] }),
  })
  assert.deepEqual(
    fallbackOptions.options.map((o) => o.id),
    ["C0FALLBACK1"],
  )
  const fallbackPage = channelPage({
    output: "not-json",
    text: JSON.stringify({ messages: [{ ts: "1797725001.000100", user: "U0PEER0001", text: "from text" }] }),
  })
  assert.equal(fallbackPage.messages[0]?.text, "from text")
})

test("channelOptions rejects unanchored IDs, non-string cursors, contradictory cursors, and channelPage scrubs metadata", () => {
  const fakeSecret = ["ghp", "C".repeat(36)].join("_")
  const listed = channelOptions({
    output: {
      channels: [
        { id: "C0VALID0001", name: "valid" },
        { id: "prefix D0123ABCD45", name: "bad-prefix" },
        { id: "C0VALID0002 junk", name: "bad-suffix" },
      ],
    },
    text: "",
  })
  assert.deepEqual(
    listed.options.map((o) => o.id),
    ["C0VALID0001"],
  )

  assert.throws(
    () => channelOptions({ output: { channels: [], response_metadata: { next_cursor: 123 } }, text: "" }),
    (error: unknown) => error instanceof SourceError && error.code === "UNAVAILABLE",
  )
  assert.throws(
    () => channelOptions({ output: { channels: [], response_metadata: { next_cursor: "cur_a" }, next_cursor: "cur_b" }, text: "" }),
    (error: unknown) => error instanceof SourceError && error.code === "UNAVAILABLE",
  )

  const page = channelPage({
    output: {
      messages: [
        {
          ts: "1797725001.000100",
          user: `U0PEER0001${"X".repeat(25)}`,
          user_name: `alice ${fakeSecret}`,
          permalink: `https://standin.slack.com/archives/C0VALID0001/p1?tok=${fakeSecret}`,
          text: "hello",
        },
      ],
    },
    text: "",
  })
  assert.equal(page.messages.length, 1)
  assert.equal(page.messages[0]?.user, undefined)
  assert.equal(page.messages[0]?.name, undefined)
  assert.equal(page.messages[0]?.permalink, undefined)
  assert.equal(page.messages[0]?.text, "hello")
})

test("broker mode fails closed when response_metadata.next_cursor triggers secret scrubbing", async () => {
  const fakeSecret = ["ghp", "D".repeat(36)].join("_")
  const state: StandinState = { ...sampleWorkspace(201), longCursorPrefix: `${fakeSecret}_`, pageSizeCap: 200 }
  const tokenRef = { value: ["xoxp", "standin", "curscrub"].join("-") }
  const handlers = createHandlers(makeBrokerContext({ accounts: { corp: { mode: "broker" } } }, tokenRef))
  await withFetch(createSlackStandin(state), () =>
    assert.rejects(
      () => handlers["events_list"]!.run({ source: "workspace", since: SINCE }, makeCall("corp") as never),
      (error: unknown) => error instanceof SourceError && error.code === "UNAVAILABLE",
    ),
  )
})

test("channelPage and channelOptions reject secret/contradictory pagination_info and Markdown cursors and scrub Markdown headings", () => {
  const fakeSecret = ["ghp", "J".repeat(36)].join("_")
  assert.throws(
    () => channelPage({ output: { messages: [], pagination_info: `next_cursor: "cur ${fakeSecret}"` }, text: "" }),
    (error: unknown) => error instanceof SourceError && error.code === "UNAVAILABLE",
  )
  assert.throws(
    () => channelPage({ output: { messages: [], response_metadata: { next_cursor: "cur_a" }, pagination_info: "next_cursor: cur_b" }, text: "" }),
    (error: unknown) => error instanceof SourceError && error.code === "UNAVAILABLE",
  )
  assert.throws(
    () => channelPage({ text: `next_cursor: "cur ${fakeSecret}"` }),
    (error: unknown) => error instanceof SourceError && error.code === "UNAVAILABLE",
  )
  assert.throws(
    () => channelOptions({ text: `### general\n- **ID:** C0MARK00001\n---\nPagination: cursor="cur ${fakeSecret}"` }),
    (error: unknown) => error instanceof SourceError && error.code === "UNAVAILABLE",
  )
  const heading = `${"x".repeat(108)} ${fakeSecret}`
  const mdListed = channelOptions({ text: `### ${heading}\n- **ID:** C0MARK00002\n` })
  assert.equal(mdListed.options.length, 1)
  assert.equal(mdListed.options[0]?.id, "C0MARK00002")
  assert.equal(mdListed.options[0]?.label, undefined)

  const multiAttr = channelOptions({ text: `### general\n- **ID:** C0MARK00003\n---\nPagination: cursor="cur_abc" limit="200"` })
  assert.equal(multiAttr.next, "cur_abc")
  const quotedNull = channelOptions({ text: `### general\n- **ID:** C0MARK00004\n---\nPagination: next_cursor: "null"` })
  assert.equal(quotedNull.next, undefined)
  const quotedNone = channelPage({ text: `next_cursor: "none"` })
  assert.equal(quotedNone.next, undefined)

  // Multi-token contradiction, quoted sentinel followed by real cursor, labelled trailing quoted cursor,
  // pagination_info on channelOptions, NUL-split secrets/bare NUL in labels/cursors, non-record answer.output/text,
  // word-boundary prev_cursor, mismatched/unclosed/embedded quotes, colon in unquoted cursor,
  // structured cursor preservation/contradiction when channels is absent, and short unquoted contradiction.
  assert.throws(
    () => channelOptions({ text: `### general\n- **ID:** C0MARK00005\n---\nPagination: cursor="cur_a" next_cursor="cur_b"` }),
    (error: unknown) => error instanceof SourceError && error.code === "UNAVAILABLE",
  )
  const sentinelThenReal = channelOptions({ text: `### general\n- **ID:** C0MARK00006\n---\nPagination: cursor="empty" next_cursor: cur_real` })
  assert.equal(sentinelThenReal.next, "cur_real")
  const labelledTrailing = channelOptions({ text: `### general\n- **ID:** C0MARK00007\n---\nPagination: More results available. Next page: "cur_abc"` })
  assert.equal(labelledTrailing.next, "cur_abc")
  const prevIgnored = channelOptions({ text: `### general\n- **ID:** C0MARK00008\n---\nPagination: prev_cursor="old_a" next_cursor="new_b"` })
  assert.equal(prevIgnored.next, "new_b")
  assert.throws(
    () => channelOptions({ text: `### general\n- **ID:** C0MARK00009\n---\nPagination: cursor="cur_a" next_cursor=abc` }),
    (error: unknown) => error instanceof SourceError && error.code === "UNAVAILABLE",
  )
  for (const badPagination of [
    `cursor="cur_a'`,
    `cursor="cur_a`,
    `cursor="cur_a'b"`,
    `next_cursor="cur_a"trailing`,
    `next_cursor: "cur_a".foo`,
    `next_cursor: "cur_a"."cur_b"`,
    `next_cursor: "cur_a"..`,
    `next_cursor: =cur_a`,
    `next_cursor==cur_a`,
    `next_cursor: foo=bar`,
    `next_cursor: dGVzdA===`,
    `next_cursor=cur_a:b`,
    `next_cursor: **cur_a`,
    `next_cursor: **"cur_a"`,
    `next_cursor: **"cur_a"*`,
  ]) {
    assert.throws(
      () => channelOptions({ text: `### general\n- **ID:** C0MARK00010\n---\nPagination: ${badPagination}` }),
      (error: unknown) => error instanceof SourceError && error.code === "UNAVAILABLE",
    )
  }
  assert.equal(channelOptions({ text: `### general\n- **ID:** C0MARK00013\n---\nPagination: next_cursor: "cur_a".` }).next, "cur_a")
  assert.equal(channelOptions({ text: `### general\n- **ID:** C0MARK00014\n---\nPagination: next_cursor: "cur_a". Done` }).next, "cur_a")
  assert.equal(channelOptions({ text: `### general\n- **ID:** C0MARK00015\n---\nPagination: prev_cursor="old". Next page: "cur_new"` }).next, undefined)
  assert.equal(channelOptions({ text: `### general\n- **ID:** C0MARK00016\n---\nPagination: **next_cursor:** cur_bold` }).next, "cur_bold")
  assert.equal(channelOptions({ text: `### general\n- **ID:** C0MARK00017\n---\nPagination: **next_cursor:** "cur_boldq"` }).next, "cur_boldq")
  assert.equal(channelOptions({ text: `### general\n- **ID:** C0MARK00018\n---\nPagination: next_cursor: **"cur_starq"**` }).next, "cur_starq")
  assert.equal(channelOptions({ text: `### general\n- **ID:** C0MARK00018\n---\nPagination: next_cursor: **"cur_stardot".**` }).next, "cur_stardot")
  assert.equal(channelOptions({ text: `### general\n- **ID:** C0MARK00019\n---\nPagination: next_cursor: dGVzdA==` }).next, "dGVzdA==")
  assert.equal(channelOptions({ text: `### general\n- **ID:** C0MARK00020\n---\nPagination: prev-cursor="old_a" next_cursor="new_b"` }).next, "new_b")
  assert.equal(channelOptions({ text: `### general\n- **ID:** C0MARK00021\n---\nPagination: prev-cursor="old". Next page: "cur_new"` }).next, undefined)
  assert.equal(channelOptions({ text: `### general\n- **ID:** C0MARK00022\n---\nPagination: More results. Next page: "cur_dot".` }).next, "cur_dot")
  assert.equal(channelOptions({ text: `### general\n- **ID:** C0MARK00023\n---\nPagination: More results. Next page: "=bad"` }).next, undefined)
  assert.equal(channelOptions({ text: `### general\n- **ID:** C0MARK00023\n---\nPagination: More. Next page: "a=b="` }).next, undefined)
  assert.equal(channelOptions({ text: `### general\n- **ID:** C0MARK00023\n---\nPagination: More. Next page: "a===b"` }).next, undefined)
  assert.equal(channelOptions({ text: `### general\n- **ID:** C0MARK00023\n---\nPagination: No more pages. prev_cursor: "old_page"` }).next, undefined)
  assert.equal(channelOptions({ text: `### general\n- **ID:** C0MARK00023\n---\nPagination: last_cursor: "abc123"` }).next, undefined)
  assert.equal(channelOptions({ text: `### general\n- **ID:** C0MARK00023\n---\nPagination: status: "done"` }).next, undefined)
  assert.equal(channelOptions({ text: `### general\n- **ID:** C0MARK00024\n---\nPagination: next_cursor **: "cur_unbal"` }).next, undefined)
  assert.equal(channelOptions({ text: `### general\n- **ID:** C0MARK00024\n---\nPagination: next_cursor **: cur_unbal` }).next, undefined)
  assert.equal(channelOptions({ text: `### general\n- **ID:** C0MARK00025\n---\nPagination: **next_cursor:* cur_mism` }).next, undefined)
  assert.equal(channelOptions({ text: `### general\n- **ID:** C0MARK00026\n---\nPagination: next_cursor:\ncur_ch_nl` }).next, "cur_ch_nl")
  assert.equal(channelPage({ output: { messages: [], pagination_info: "next_cursor:\ncur_nl" }, text: "" }).next, "cur_nl")
  assert.equal(channelPage({ output: { messages: [], pagination_info: "next_cursor: \ncur_nl2" }, text: "" }).next, "cur_nl2")
  assert.equal(channelPage({ output: { messages: [], pagination_info: "next_cursor:\n\nMore info: none" }, text: "" }).next, undefined)
  const mdMulti = channelPage({ text: "From: U0PEER0001\nMessage TS: 1797725001.000100\nhello\nnext_cursor:\ncur_md_nl\n" })
  assert.equal(mdMulti.next, "cur_md_nl")
  assert.equal(mdMulti.messages[0]?.text, "hello")
  assert.equal(channelPage({ text: "next_cursor:\n**cur_md_bold**\n" }).next, "cur_md_bold")
  assert.equal(channelPage({ text: 'next_cursor:\n**"cur_md_boldq"**\n' }).next, "cur_md_boldq")
  assert.equal(channelPage({ text: "next_cursor:\n-abc123\n" }).next, "-abc123")
  assert.equal(channelPage({ text: "*next_cursor:* cur_italic\n" }).next, "cur_italic")
  assert.equal(channelPage({ text: "next_cursor=cur_eq\n" }).next, "cur_eq")
  assert.throws(
    () => channelPage({ text: "next_cursor:\nhas_more = true\n" }),
    (error: unknown) => error instanceof SourceError && error.code === "UNAVAILABLE" && /has_more but gave no usable next cursor/i.test(error.message),
  )
  assert.equal(channelPage({ text: "next_cursor:\nhas_more = false\n" }).next, undefined)
  assert.equal(channelPage({ text: "next_cursor:\nNext page follows\n" }).next, undefined)
  assert.throws(
    () => channelPage({ text: `next_cursor:\n**${fakeSecret}**\n` }),
    (error: unknown) => error instanceof SourceError && error.code === "UNAVAILABLE",
  )
  assert.throws(
    () => channelPage({ output: { messages: [], pagination_info: 'next_cursor: "cur\nline"' }, text: "" }),
    (error: unknown) => error instanceof SourceError && error.code === "UNAVAILABLE",
  )
  for (const badChannels of ["oops", {}, 123, null]) {
    assert.throws(
      () => channelOptions({ output: { channels: badChannels }, text: "" }),
      (error: unknown) => error instanceof SourceError && error.code === "UNAVAILABLE",
    )
  }
  const preservedNoChannels = channelOptions({
    output: { response_metadata: { next_cursor: "cur_struct" } },
    text: `### general\n- **ID:** C0MARK00011\n`,
  })
  assert.equal(preservedNoChannels.options[0]?.id, "C0MARK00011")
  assert.equal(preservedNoChannels.next, "cur_struct")
  assert.throws(
    () =>
      channelOptions({
        output: { response_metadata: { next_cursor: "cur_struct" } },
        text: `### general\n- **ID:** C0MARK00012\n---\nPagination: next_cursor: cur_md`,
      }),
    (error: unknown) => error instanceof SourceError && error.code === "UNAVAILABLE",
  )
  assert.throws(
    () => channelOptions({ output: { channels: [], response_metadata: { next_cursor: "cur_a" }, pagination_info: "next_cursor: cur_b" }, text: "" }),
    (error: unknown) => error instanceof SourceError && error.code === "UNAVAILABLE",
  )
  assert.throws(
    () => channelOptions({ output: { channels: [], pagination_info: `next_cursor: "cur ${fakeSecret}"` }, text: "" }),
    (error: unknown) => error instanceof SourceError && error.code === "UNAVAILABLE",
  )
  const nulSecret = ["gh\0p", "N".repeat(36)].join("_")
  assert.equal(channelOptions({ output: { channels: [{ id: "C0NUL000001", name: `ch ${nulSecret}` }] }, text: "" }).options[0]?.label, undefined)
  assert.equal(channelOptions({ text: `### ch ${nulSecret}\n- **ID:** C0NUL000002\n` }).options[0]?.label, undefined)
  assert.throws(
    () => channelPage({ output: { messages: [], response_metadata: { next_cursor: `cur ${nulSecret}` } }, text: "" }),
    (error: unknown) => error instanceof SourceError && error.code === "UNAVAILABLE",
  )
  assert.throws(
    () => channelPage({ output: { messages: [], response_metadata: { next_cursor: "\0" } }, text: "" }),
    (error: unknown) => error instanceof SourceError && error.code === "UNAVAILABLE",
  )
  assert.throws(
    () => channelPage({ output: { messages: [], response_metadata: { next_cursor: "cur\0next" } }, text: "" }),
    (error: unknown) => error instanceof SourceError && error.code === "UNAVAILABLE",
  )
  for (const badText of ["null", "[]", "42"]) {
    assert.throws(
      () => channelPage({ text: badText }),
      (error: unknown) => error instanceof SourceError && error.code === "UNAVAILABLE",
    )
    assert.throws(
      () => channelOptions({ text: badText }),
      (error: unknown) => error instanceof SourceError && error.code === "UNAVAILABLE",
    )
  }
  assert.throws(
    () => channelPage({ output: [], text: JSON.stringify({ messages: [{ ts: "1797725001.000100", user: "U0PEER0001", text: "ignored" }] }) }),
    (error: unknown) => error instanceof SourceError && error.code === "UNAVAILABLE",
  )
  assert.throws(
    () => channelPage({ output: null, text: JSON.stringify({ messages: [{ ts: "1797725001.000100", user: "U0PEER0001", text: "ignored" }] }) }),
    (error: unknown) => error instanceof SourceError && error.code === "UNAVAILABLE",
  )
  assert.throws(
    () => channelOptions({ output: [], text: JSON.stringify({ channels: [{ id: "C0BAD000001", name: "bad" }] }) }),
    (error: unknown) => error instanceof SourceError && error.code === "UNAVAILABLE",
  )
  assert.throws(
    () => channelOptions({ output: null, text: JSON.stringify({ channels: [{ id: "C0BAD000002", name: "bad" }] }) }),
    (error: unknown) => error instanceof SourceError && error.code === "UNAVAILABLE",
  )
  assert.throws(
    () => channelOptions({ output: { channels: [], response_metadata: [] }, text: "" }),
    (error: unknown) => error instanceof SourceError && error.code === "UNAVAILABLE",
  )
  assert.throws(
    () => channelPage({ output: { messages: [], response_metadata: [] }, text: "" }),
    (error: unknown) => error instanceof SourceError && error.code === "UNAVAILABLE",
  )
})

test("webCallWithToken and search fail closed on non-record response_metadata and dropped cursors", async () => {
  const fakeSecret = ["ghp", "W".repeat(36)].join("_")
  const token = ["xoxp", "standin", "meta"].join("-")
  for (const body of [
    { ok: true, messages: [], response_metadata: [] },
    { ok: true, messages: [], next_cursor: `cur ${fakeSecret}` },
    { ok: true, messages: [], pagination_info: `next_cursor: "cur ${fakeSecret}"` },
  ]) {
    await withFetch(
      async () => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }),
      async () => {
        await assert.rejects(
          () => webCallWithToken("corp", "conversations.history", { channel: "C0META00001" }, token),
          (error: unknown) => error instanceof SourceError && error.code === "UNAVAILABLE",
        )
      },
    )
  }

  for (const searchBody of [
    { ok: true, results: { messages: [] }, response_metadata: [] },
    { ok: true, results: { messages: [] }, response_metadata: { next_cursor: "cur_a" }, pagination_info: "next_cursor: cur_b" },
  ]) {
    const broker = {
      isBroker: () => true,
      resolve: async () => token,
      current: () => token,
    }
    const provider = createSlackProvider(
      {
        mcp: { list: async () => ({ data: [] }) },
        integration: { connection: { active: async () => undefined, resolve: async () => undefined } },
        tool: { list: async () => [], execute: async () => "" },
      } as never,
      undefined,
      broker,
    )
    await withFetch(
      async () => new Response(JSON.stringify(searchBody), { status: 200, headers: { "content-type": "application/json" } }),
      async () => {
        await assert.rejects(
          () => provider.search("corp", { query: "hello" }),
          (error: unknown) => error instanceof SourceError && error.code === "UNAVAILABLE",
        )
      },
    )
  }
})

test("MCP listConversations fails closed on non-record JSON in answer.text and broker fails closed on non-string cursors", async () => {
  for (const badText of ["[]", "42", "true", '"error"', "null"]) {
    const provider = createSlackProvider(
      {
        mcp: { list: async () => ({ data: [{ name: "slack-work", status: "connected" }] }) },
        integration: { connection: { active: async () => undefined, resolve: async () => undefined } },
        tool: {
          list: async () => [
            {
              id: "slack-work_slack_list_user_channels",
              execute: async () => ({ content: [{ type: "text", text: badText }] }),
            },
          ],
        },
      } as never,
      () => policyOf(undefined, DEFAULT_SCOPES),
    )
    await assert.rejects(
      () => provider.listChannels("work", makeCall("work")),
      (error: unknown) => error instanceof SourceError && error.code === "UNAVAILABLE",
    )
  }

  const badOutputProvider = createSlackProvider(
    {
      mcp: { list: async () => ({ data: [{ name: "slack-work", status: "connected" }] }) },
      integration: { connection: { active: async () => undefined, resolve: async () => undefined } },
      tool: {
        list: async () => [
          {
            id: "slack-work_slack_list_user_channels",
            execute: async () => ({ output: [], content: [{ type: "text", text: JSON.stringify({ channels: [{ id: "C0GOOD00001", name: "good" }] }) }] }),
          },
        ],
      },
    } as never,
    () => policyOf(undefined, DEFAULT_SCOPES),
  )
  await assert.rejects(
    () => badOutputProvider.listChannels("work", makeCall("work")),
    (error: unknown) => error instanceof SourceError && error.code === "UNAVAILABLE",
  )

  const tokenRef = { value: ["xoxp", "standin", "nonstring"].join("-") }
  const handlers = createHandlers(makeBrokerContext({ accounts: { corp: { mode: "broker" } } }, tokenRef))
  const stub = (async (url: string | URL) => {
    const method = String(url).split("/").pop()?.split("?")[0]
    if (method === "auth.test") {
      return new Response(JSON.stringify({ ok: true, team_id: "T0STANDIN01", team: "Standin Org", url: "https://standin.slack.com/", user_id: "U0SELF0001", user: "alice" }), {
        headers: { "content-type": "application/json", "x-oauth-scopes": DEFAULT_SCOPES.join(",") },
      })
    }
    if (method === "users.conversations") {
      return new Response(JSON.stringify({ ok: true, channels: [], response_metadata: { next_cursor: 42 } }), {
        headers: { "content-type": "application/json" },
      })
    }
    return new Response(JSON.stringify({ ok: false, error: "unknown_method" }), { headers: { "content-type": "application/json" } })
  }) as unknown as typeof globalThis.fetch
  await withFetch(stub, () =>
    assert.rejects(
      () => handlers["events_list"]!.run({ source: "workspace", since: SINCE }, makeCall("corp") as never),
      (error: unknown) => error instanceof SourceError && error.code === "UNAVAILABLE",
    ),
  )
})

test("legacy events_list and thread_read screen full message text before 4096-char slice and enforce combined MAX_BYTES", async () => {
  const fakeSecret = ["ghp", "K".repeat(36)].join("_")
  const state: StandinState = {
    teamId: "T0STANDIN01",
    teamName: "Standin Org",
    host: "standin.slack.com",
    userId: "U0SELF0001",
    userName: "alice",
    scopes: [...DEFAULT_SCOPES],
    channels: [
      {
        id: "C0LEGACY001",
        name: "legacy",
        messages: [
          { ts: "1797725001.000100", user: "U0PEER0001", text: `${"a".repeat(4200)} ${fakeSecret}` },
          { ts: "1797725002.000100", user: "U0PEER0001", text: "clean legacy message" },
          ...Array.from({ length: 36 }, (_, idx) => ({
            ts: `17977250${String(10 + idx).padStart(2, "0")}.000100`,
            user: "U0PEER0001",
            text: `${"m".repeat(3800)} ${idx % 2 === 0 ? fakeSecret : ""}`.trim(),
          })),
        ],
      },
    ],
    calls: [],
  }
  const tokenRef = { value: ["xoxp", "standin", "legacysec"].join("-") }
  const handlers = createHandlers(makeBrokerContext({ accounts: { corp: { mode: "broker" } }, events: { channels: ["C0LEGACY001"] } }, tokenRef))
  await withFetch(createSlackStandin(state), async () => {
    const page = (await handlers["events_list"]!.run({ source: "workspace", since: SINCE, limit: 50 }, makeCall("corp") as never)) as {
      readonly events: readonly { readonly text: string }[]
      readonly refused?: readonly { readonly external_id: string }[]
      readonly more: boolean
    }
    assert.ok(page.events.some((e) => e.text === "clean legacy message"))
    assert.ok(page.refused?.some((entry) => entry.external_id.includes("1797725001.000100")))
    assert.equal(page.more, true)
    assert.ok(Buffer.byteLength(JSON.stringify(page), "utf8") <= 65536)

    await assert.rejects(
      () => handlers["thread_read"]!.run({ fields: { thread: "slack-thread:C0LEGACY001:1797725001.000100" } }, makeCall("corp") as never),
      (error: unknown) => error instanceof SourceError && error.code === "PERMISSION_DENIED" && /secret/i.test(error.message),
    )
  })
})

test("events_list, thread_read, and direct_thread_read refuse NUL-split secrets past 4096 chars in both compact and legacy modes", async () => {
  const nulSecret = `${"a".repeat(4200)} ${["gh\0p", "M".repeat(36)].join("_")}`
  const state: StandinState = {
    teamId: "T0STANDIN01",
    teamName: "Standin Org",
    host: "standin.slack.com",
    userId: "U0SELF0001",
    userName: "alice",
    scopes: [...DEFAULT_SCOPES],
    channels: [
      {
        id: "C0NULSEC001",
        name: "nul-secret",
        messages: [
          { ts: "1797725001.000100", user: "U0PEER0001", text: nulSecret },
          { ts: "1797725002.000100", user: "U0PEER0001", text: "clean after nul" },
        ],
      },
      {
        id: "D0NULSEC001",
        name: "dm-nul-secret",
        is_im: true,
        messages: [
          { ts: "1797725001.000100", user: "U0PEER0001", text: "clean dm parent" },
          { ts: "1797725001.000200", user: "U0SELF0001", text: "clean dm reply", thread_ts: "1797725001.000100" },
          { ts: "1797725002.000100", user: "U0PEER0001", text: nulSecret, thread_ts: "1797725001.000100" },
        ],
      },
    ],
    calls: [],
  }
  const tokenRef = { value: ["xoxp", "standin", "nulsec"].join("-") }
  const compactHandlers = createHandlers(makeBrokerContext({ accounts: { corp: { mode: "broker" } } }, tokenRef))
  const legacyHandlers = createHandlers(makeBrokerContext({ accounts: { corp: { mode: "broker" } }, events: { channels: ["C0NULSEC001"] } }, tokenRef))
  await withFetch(createSlackStandin(state), async () => {
    for (const handlers of [compactHandlers, legacyHandlers]) {
      const page = (await handlers["events_list"]!.run({ source: "workspace", since: SINCE }, makeCall("corp") as never)) as {
        readonly events: readonly { readonly text: string }[]
        readonly refused?: readonly { readonly external_id: string }[]
      }
      assert.deepEqual(
        page.events.map((e) => e.text),
        ["clean after nul"],
      )
      assert.equal(page.refused?.length, 1)
    }
    await assert.rejects(
      () => legacyHandlers["thread_read"]!.run({ fields: { thread: "slack-thread:C0NULSEC001:1797725001.000100" } }, makeCall("corp") as never),
      (error: unknown) => error instanceof SourceError && error.code === "PERMISSION_DENIED" && /secret/i.test(error.message),
    )
    const dmPage = (await compactHandlers["direct_list"]!.run({ source: "direct", since: SINCE }, makeCall("corp") as never)) as {
      readonly events: readonly { readonly external_id: string; readonly thread: string | null }[]
    }
    const dmEvent = dmPage.events.find((e) => e.external_id === "D0NULSEC001:1797725001.000200")
    assert.ok(dmEvent !== undefined && dmEvent.thread !== null)
    // First confirm direct_list omitted the secret reply, so direct_thread_read refuses it as unauthorized.
    await assert.rejects(
      () => compactHandlers["direct_thread_read"]!.run({ fields: { thread: dmEvent.thread } }, makeCall("corp") as never),
      (error: unknown) => error instanceof SourceError && error.code === "PERMISSION_DENIED" && /not an authorised direct event/i.test(error.message),
    )
    // Now swap the authorised DM reply's text in the stand-in to a >4096-char NUL-split secret so
    // direct_thread_read hits its own secret-screening guard after passing membership verification.
    const dmState: StandinState = {
      ...state,
      channels: state.channels.map((ch) =>
        ch.id === "D0NULSEC001"
          ? {
              ...ch,
              messages: [
                { ts: "1797725001.000100", user: "U0PEER0001", text: "clean dm parent" },
                { ts: "1797725001.000200", user: "U0SELF0001", text: nulSecret, thread_ts: "1797725001.000100" },
              ],
            }
          : ch,
      ),
    }
    await withFetch(createSlackStandin(dmState), async () => {
      await assert.rejects(
        () => compactHandlers["direct_thread_read"]!.run({ fields: { thread: dmEvent.thread } }, makeCall("corp") as never),
        (error: unknown) => error instanceof SourceError && error.code === "PERMISSION_DENIED" && /secret/i.test(error.message),
      )
    })
  })
})

test("compact events_list resets drain start time d when resuming from an idle cursor", async () => {
  const realNow = Date.now
  const t0 = Date.parse("2026-12-27T10:00:00.000Z")
  const t1 = Date.parse("2026-12-27T12:00:00.000Z")
  const msgTs = `${Math.floor((t1 - 10_000) / 1000)}.000100`
  const state: StandinState = {
    teamId: "T0STANDIN01",
    teamName: "Standin Org",
    host: "standin.slack.com",
    userId: "U0SELF0001",
    userName: "alice",
    scopes: [...DEFAULT_SCOPES],
    channels: [{ id: "C0IDLE00001", name: "idle", messages: [] }],
    calls: [],
  }
  const tokenRef = { value: ["xoxp", "standin", "idled"].join("-") }
  const handlers = createHandlers(makeBrokerContext({ accounts: { corp: { mode: "broker" } } }, tokenRef))
  try {
    Date.now = () => t0
    const first = (await withFetch(createSlackStandin(state), () =>
      handlers["events_list"]!.run({ source: "workspace", since: SINCE }, makeCall("corp") as never),
    )) as { readonly cursor: string }
    const withMsg: StandinState = {
      ...state,
      calls: [],
      channels: [{ id: "C0IDLE00001", name: "idle", messages: [{ ts: msgTs, user: "U0PEER0001", text: "new post" }] }],
    }
    Date.now = () => t1
    const second = (await withFetch(createSlackStandin(withMsg), () =>
      handlers["events_list"]!.run({ source: "workspace", cursor: first.cursor }, makeCall("corp") as never),
    )) as { readonly cursor: string; readonly events: readonly { readonly text: string }[] }
    assert.deepEqual(second.events.map((e) => e.text), ["new post"])
    // Verify via a third poll that an old message from t0 + 10s is NOT re-read, and oldest >= t1 - 60s
    const oldTs = `${Math.floor((t0 + 10_000) / 1000)}.000100`
    const thirdState: StandinState = {
      ...state,
      calls: [],
      channels: [{ id: "C0IDLE00001", name: "idle", messages: [{ ts: oldTs, user: "U0PEER0001", text: "stale" }, { ts: msgTs, user: "U0PEER0001", text: "new post" }] }],
    }
    const third = (await withFetch(createSlackStandin(thirdState), () =>
      handlers["events_list"]!.run({ source: "workspace", cursor: second.cursor }, makeCall("corp") as never),
    )) as { readonly events: readonly { readonly text: string }[] }
    assert.deepEqual(third.events.map((e) => e.text), ["new post"])
    const historyCall = thirdState.calls.find((c) => c.method === "conversations.history")
    assert.ok(Number(historyCall?.params["oldest"] ?? "0") >= Math.floor((t1 - 60_000) / 1000))
  } finally {
    Date.now = realNow
  }
})

test("broker mode uses limit 1000 for users.conversations, conversations.history, and conversations.replies (including NaN clamp)", async () => {
  const state = sampleWorkspace(3)
  const tokenRef = { value: ["xoxp", "standin", "limit1k"].join("-") }
  const ctx = makeBrokerContext({ accounts: { corp: { mode: "broker" } } }, tokenRef)
  const handlers = createHandlers(ctx)
  await withFetch(createSlackStandin(state), async () => {
    await handlers["events_list"]!.run({ source: "workspace", since: SINCE, limit: 50 }, makeCall("corp") as never)
    await ctx.provider.readThread("corp", { channel_id: state.channels[0]!.id, message_ts: "1797725000.000100" }, makeCall("corp") as never)
    await ctx.provider.readThread("corp", { channel_id: state.channels[0]!.id, message_ts: "1797725000.000100", limit: Number.NaN }, makeCall("corp") as never)
  })
  const listCall = state.calls.find((c) => c.method === "users.conversations")
  const histCall = state.calls.find((c) => c.method === "conversations.history")
  const replyCalls = state.calls.filter((c) => c.method === "conversations.replies")
  assert.equal(listCall?.params["limit"], "1000")
  assert.equal(histCall?.params["limit"], "1000")
  assert.deepEqual(
    replyCalls.map((c) => c.params["limit"]),
    ["1000", "1000"],
  )
})

test("webCallWithToken politely retries bounded 429 and ratelimited on reads only, never writes", async () => {
  const token = ["xoxp", "standin", "retry"].join("-")
  const sleeps: number[] = []
  let readCalls = 0
  await withFetch(
    async () => {
      readCalls++
      if (readCalls === 1) return new Response("", { status: 429, headers: { "retry-after": "2" } })
      if (readCalls === 2) return new Response(JSON.stringify({ ok: false, error: "ratelimited" }), { status: 200, headers: { "content-type": "application/json", "retry-after": "3" } })
      return new Response(JSON.stringify({ ok: true, messages: [] }), { status: 200, headers: { "content-type": "application/json" } })
    },
    async () => {
      const answer = await webCallWithToken("corp", "conversations.history", { channel: "C0RETRY0001" }, token, undefined, {
        sleep: async (ms) => {
          sleeps.push(ms)
        },
      })
      assert.deepEqual(answer.body["messages"], [])
      assert.equal(readCalls, 3)
      assert.deepEqual(sleeps, [2000, 3000])
    },
  )

  // Retry-After > 5s returns RATE_LIMITED immediately without sleeping.
  let longCalls = 0
  const longSleeps: number[] = []
  await withFetch(
    async () => {
      longCalls++
      return new Response("", { status: 429, headers: { "retry-after": "30" } })
    },
    async () => {
      await assert.rejects(
        () =>
          webCallWithToken("corp", "conversations.history", { channel: "C0RETRY0002" }, token, undefined, {
            sleep: async (ms) => {
              longSleeps.push(ms)
            },
          }),
        (error: unknown) => error instanceof SourceError && error.code === "RATE_LIMITED" && error.retryAfterSec === 30,
      )
      assert.equal(longCalls, 1)
      assert.deepEqual(longSleeps, [])
    },
  )

  // Exhausted retries (3 attempts total) throw RATE_LIMITED with retryAfterSec.
  let exhaustedCalls = 0
  const exhaustedSleeps: number[] = []
  await withFetch(
    async () => {
      exhaustedCalls++
      return new Response("", { status: 429, headers: { "retry-after": "1" } })
    },
    async () => {
      await assert.rejects(
        () =>
          webCallWithToken("corp", "conversations.history", { channel: "C0RETRY0003" }, token, undefined, {
            sleep: async (ms) => {
              exhaustedSleeps.push(ms)
            },
          }),
        (error: unknown) => error instanceof SourceError && error.code === "RATE_LIMITED" && error.retryAfterSec === 1,
      )
      assert.equal(exhaustedCalls, 3)
      assert.deepEqual(exhaustedSleeps, [1000, 1000])
    },
  )

  // Write methods are NEVER retried on 429 or JSON ratelimited.
  let writeCalls = 0
  const writeSleeps: number[] = []
  await withFetch(
    async () => {
      writeCalls++
      return new Response("", { status: 429, headers: { "retry-after": "1" } })
    },
    async () => {
      await assert.rejects(
        () =>
          webCallWithToken("corp", "chat.postMessage", { channel: "C0RETRY0004", text: "hi" }, token, undefined, {
            sleep: async (ms) => {
              writeSleeps.push(ms)
            },
          }),
        (error: unknown) => error instanceof SourceError && error.code === "RATE_LIMITED" && error.retryAfterSec === 1,
      )
      assert.equal(writeCalls, 1)
      assert.deepEqual(writeSleeps, [])
    },
  )

  let writeJsonCalls = 0
  const writeJsonSleeps: number[] = []
  await withFetch(
    async () => {
      writeJsonCalls++
      return new Response(JSON.stringify({ ok: false, error: "ratelimited" }), { status: 200, headers: { "content-type": "application/json", "retry-after": "1" } })
    },
    async () => {
      await assert.rejects(
        () =>
          webCallWithToken("corp", "chat.postMessage", { channel: "C0RETRY0005", text: "hi" }, token, undefined, {
            sleep: async (ms) => {
              writeJsonSleeps.push(ms)
            },
          }),
        (error: unknown) => error instanceof SourceError && error.code === "RATE_LIMITED" && error.retryAfterSec === 1,
      )
      assert.equal(writeJsonCalls, 1)
      assert.deepEqual(writeJsonSleeps, [])
    },
  )

  // Present-but-unparseable / huge Retry-After headers return RATE_LIMITED immediately without retrying.
  for (const badHeader of ["100000", "5.5", "Wed, 21 Oct 2015 07:28:00 GMT"]) {
    let badCalls = 0
    const badSleeps: number[] = []
    await withFetch(
      async () => {
        badCalls++
        return new Response("", { status: 429, headers: { "retry-after": badHeader } })
      },
      async () => {
        await assert.rejects(
          () =>
            webCallWithToken("corp", "conversations.history", { channel: "C0RETRY0006" }, token, undefined, {
              sleep: async (ms) => {
                badSleeps.push(ms)
              },
            }),
          (error: unknown) => error instanceof SourceError && error.code === "RATE_LIMITED" && error.retryAfterSec === undefined,
        )
        assert.equal(badCalls, 1, `expected no retry for Retry-After=${badHeader}`)
        assert.deepEqual(badSleeps, [])
      },
    )
  }

  // JSON ratelimited without Retry-After uses fallback backoff on reads.
  let noHeaderCalls = 0
  const noHeaderSleeps: number[] = []
  await withFetch(
    async () => {
      noHeaderCalls++
      if (noHeaderCalls === 1) return new Response(JSON.stringify({ ok: false, error: "ratelimited" }), { status: 200, headers: { "content-type": "application/json" } })
      return new Response(JSON.stringify({ ok: true, messages: [] }), { status: 200, headers: { "content-type": "application/json" } })
    },
    async () => {
      const answer = await webCallWithToken("corp", "conversations.history", { channel: "C0RETRY0007" }, token, undefined, {
        sleep: async (ms) => {
          noHeaderSleeps.push(ms)
        },
      })
      assert.deepEqual(answer.body["messages"], [])
      assert.equal(noHeaderCalls, 2)
      assert.deepEqual(noHeaderSleeps, [1000])
    },
  )

  // Retry-After: 0 stays bounded and retries immediately when allowed.
  let zeroCalls = 0
  const zeroSleeps: number[] = []
  await withFetch(
    async () => {
      zeroCalls++
      if (zeroCalls === 1) return new Response("", { status: 429, headers: { "retry-after": "0" } })
      return new Response(JSON.stringify({ ok: true, messages: [] }), { status: 200, headers: { "content-type": "application/json" } })
    },
    async () => {
      const answer = await webCallWithToken("corp", "conversations.history", { channel: "C0RETRY0008" }, token, undefined, {
        sleep: async (ms) => {
          zeroSleeps.push(ms)
        },
      })
      assert.deepEqual(answer.body["messages"], [])
      assert.equal(zeroCalls, 2)
      assert.deepEqual(zeroSleeps, [0])
    },
  )
})

test("auto-discovered events_list reads priority channels first across pages, drops pr when idle, and falls back without search scope", async () => {
  const state: StandinState = {
    teamId: "T0STANDIN01",
    teamName: "Standin Org",
    host: "standin.slack.com",
    userId: "U0SELF0001",
    userName: "alice",
    scopes: [...DEFAULT_SCOPES],
    channels: [
      { id: "C0AAA000001", name: "quiet-a", messages: [{ ts: "1797725001.000100", user: "U0PEER0001", text: "msg in quiet A" }] },
      { id: "C0BBB000002", name: "quiet-b", messages: [{ ts: "1797725002.000100", user: "U0PEER0001", text: "msg in quiet B" }] },
      { id: "C0ZZZ000003", name: "hot-own", messages: [{ ts: "1797725003.000100", user: "U0SELF0001", text: "my own words" }] },
      { id: "C0YYY000004", name: "hot-mention", messages: [{ ts: "1797725004.000100", user: "U0PEER0001", text: "hey <@U0SELF0001>" }] },
    ],
    calls: [],
  }
  const tokenRef = { value: ["xoxp", "standin", "prio"].join("-") }
  const handlers = createHandlers(makeBrokerContext({ accounts: { corp: { mode: "broker" } } }, tokenRef))
  const binding = bindingOf(WORKSPACE_SOURCE, "corp", undefined)
  await withFetch(createSlackStandin(state), async () => {
    const collected: string[] = []
    const intermediatePrs: unknown[] = []
    let cursor: string | undefined
    let more = true
    let pages = 0
    while (more && pages < 10) {
      pages++
      const page = (await handlers["events_list"]!.run(
        { source: "workspace", ...(cursor === undefined ? { since: SINCE } : { cursor }), limit: 1 },
        makeCall("corp") as never,
      )) as { readonly events: readonly { readonly text: string }[]; readonly cursor: string; readonly more: boolean }
      for (const event of page.events) collected.push(event.text)
      cursor = page.cursor
      more = page.more
      const decoded = decodeBoundCursor(binding, cursor)
      assert.equal(decoded.ok, true)
      if (more) {
        intermediatePrs.push(decoded.state["pr"])
      } else {
        assert.equal("pr" in decoded.state, false, "expected idle cursor to drop pr")
      }
    }
    assert.equal(more, false)
    assert.ok(intermediatePrs.length > 0)
    for (const pr of intermediatePrs) {
      assert.deepEqual(pr, ["C0YYY000004", "C0ZZZ000003"])
    }
    // Priority channels (C0YYY000004, C0ZZZ000003) are read BEFORE C0AAA000001 and C0BBB000002.
    assert.deepEqual(collected, ["hey <@U0SELF0001>", "my own words", "msg in quiet A", "msg in quiet B"])
    // Search was called only on the initial fresh backfill, never on paginated continuation calls.
    const searchCalls = state.calls.filter((c) => c.method === "assistant.search.context")
    assert.equal(searchCalls.length, 2)
  })

  // Missing search scope falls back cleanly to normal sorted channel order.
  const noSearchState: StandinState = { ...state, calls: [] }
  const baseStandin = createSlackStandin(noSearchState)
  await withFetch(
    async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      if (url.endsWith("/assistant.search.context")) {
        return new Response(JSON.stringify({ ok: false, error: "missing_scope", needed: "search:read.public" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      }
      return baseStandin(input, init)
    },
    async () => {
      const page = (await handlers["events_list"]!.run({ source: "workspace", since: SINCE, limit: 10 }, makeCall("corp") as never)) as {
        readonly events: readonly { readonly text: string }[]
      }
      assert.deepEqual(
        page.events.map((e) => e.text),
        ["msg in quiet A", "msg in quiet B", "hey <@U0SELF0001>", "my own words"],
      )
    },
  )

  // Caller abort during priority discovery propagates instead of falling through to channel reads.
  const abortState: StandinState = { ...state, calls: [] }
  const abortStandin = createSlackStandin(abortState)
  const controller = new AbortController()
  await withFetch(
    async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      if (url.endsWith("/assistant.search.context")) {
        controller.abort()
        throw new Error("aborted")
      }
      return abortStandin(input, init)
    },
    async () => {
      const abortedCall = { ...makeCall("corp"), signal: controller.signal }
      await assert.rejects(
        () => handlers["events_list"]!.run({ source: "workspace", since: SINCE, limit: 10 }, abortedCall as never),
        (error: unknown) => error instanceof SourceError && error.code === "UNAVAILABLE",
      )
      assert.equal(abortState.calls.some((c) => c.method === "conversations.history"), false)
      assert.equal(abortState.calls.some((c) => c.method === "conversations.info"), false)
    },
  )
})

test("two accounts with the same subject and messages stay isolated, reject swapped owners, and disconnect independently", async () => {
  const tokenByAlias: Record<string, string> = {
    a111111111111: ["xoxp", "standin", "acct1"].join("-"),
    a222222222222: ["xoxp", "standin", "acct2"].join("-"),
  }
  const makeState = (teamId: string, teamName: string, host: string, userId: string, userName: string, channelId: string, ts: string, text: string): StandinState => ({
    teamId,
    teamName,
    host,
    userId,
    userName,
    scopes: [...DEFAULT_SCOPES],
    channels: [
      {
        id: channelId,
        name: "general",
        messages: [{ ts, user: "U0PEER0001", text }],
      },
    ],
    calls: [],
  })
  let stateA = makeState("T0ALPHA0001", "Alpha", "alpha.slack.com", "U0SAME00001", "Ana", "C0ALPHA0001", "1797725005.000100", "Alpha workspace message")
    let stateB = makeState("T0BETA00002", "Beta", "beta.slack.com", "U0SAME00001", "Ana", "C0BETA00002", "1797725006.000100", "Beta workspace message")
  const revoked = new Set<string>()
  const options = readOptions({ accounts: { a111111111111: { mode: "broker" }, a222222222222: { mode: "broker" } } })
  const provider = createSlackProvider(
    {
      mcp: { list: async () => ({ data: [] }) },
      integration: { connection: { active: async () => undefined, resolve: async () => undefined } },
      tool: { list: async () => [] },
    } as never,
    () => policyOf(undefined, DEFAULT_SCOPES),
    {
      isBroker: (alias) => options.aliasAuth[alias]?.mode === "broker",
      resolve: async (alias) => {
        if (revoked.has(alias)) throw failure("NEEDS_SIGN_IN", `revoked ${alias}`, "Sign in again.")
        return tokenByAlias[alias]!
      },
      current: (alias) => (revoked.has(alias) ? undefined : tokenByAlias[alias]),
    },
  )
  const ctx: HandlerContext = {
    manifest,
    profiles: [
      { alias: "a111111111111", profile: {} },
      { alias: "a222222222222", profile: {} },
    ],
    options,
    provider,
    version: manifest.plugin.host.opencode,
    hostVersion: "2.6.7",
    problems: [],
    accountEvents: { record: () => undefined } as never,
  }
  const handlers = createHandlers(ctx)
  const standinA = () => createSlackStandin(stateA)
  const standinB = () => createSlackStandin(stateB)
  const routedFetch: typeof globalThis.fetch = async (input, init) => {
    const headers = init?.headers as Record<string, string> | Headers | undefined
    const auth = headers instanceof Headers ? headers.get("authorization") : headers?.["authorization"] ?? headers?.["Authorization"]
    if (auth === `Bearer ${tokenByAlias["a111111111111"]}`) return standinA()(input, init)
    if (auth === `Bearer ${tokenByAlias["a222222222222"]}`) return standinB()(input, init)
    throw new Error(`unexpected auth header: ${String(auth)}`)
  }

  await withFetch(routedFetch, async () => {
    const pageA = (await handlers["events_list"]!.run(
      { source: "workspace", since: SINCE, limit: 10 },
      makeCall("a111111111111") as never,
    )) as { readonly cursor: string; readonly events: readonly { readonly account: string; readonly text: string; readonly url?: string }[]; readonly owner: { readonly id: string } }
    const pageB = (await handlers["events_list"]!.run(
      { source: "workspace", since: SINCE, limit: 10 },
      makeCall("a222222222222") as never,
    )) as { readonly cursor: string; readonly events: readonly { readonly account: string; readonly text: string; readonly url?: string }[]; readonly owner: { readonly id: string } }
    assert.equal(pageA.events[0]?.account, "a111111111111")
    assert.equal(pageB.events[0]?.account, "a222222222222")
    assert.equal(pageA.events[0]?.text, "Alpha workspace message")
    assert.equal(pageB.events[0]?.text, "Beta workspace message")
    assert.match(pageA.events[0]?.url ?? "", /alpha\.slack\.com/)
    assert.match(pageB.events[0]?.url ?? "", /beta\.slack\.com/)
    assert.equal(pageA.owner.id, "slack:U0SAME00001")

    // Cross-account cursor refusal.
    await assert.rejects(
      () => handlers["events_list"]!.run({ source: "workspace", cursor: pageA.cursor, limit: 10 }, makeCall("a222222222222") as never),
      (error: unknown) => error instanceof SourceError && error.code === "CURSOR_INVALID",
    )

    // Same teamId, different userId refuses prior cursor before discovering channels.
    stateA = makeState("T0ALPHA0001", "Alpha", "alpha.slack.com", "U0OTHER0002", "Other", "C0ALPHA0001", "1797725005.000100", "Alpha workspace message")
    await assert.rejects(
      () => handlers["events_list"]!.run({ source: "workspace", cursor: pageA.cursor, limit: 10 }, makeCall("a111111111111") as never),
      (error: unknown) => error instanceof SourceError && error.code === "CURSOR_INVALID",
    )
    assert.equal(stateA.calls.filter((entry) => entry.method === "users.conversations").length, 0)

    // Different teamId, same userId refuses prior cursor as well.
    stateA = makeState("T0GAMMA0003", "Gamma", "gamma.slack.com", "U0SAME00001", "Ana", "C0GAMMA0003", "1797725005.000100", "Gamma workspace message")
    await assert.rejects(
      () => handlers["events_list"]!.run({ source: "workspace", cursor: pageA.cursor, limit: 10 }, makeCall("a111111111111") as never),
      (error: unknown) => error instanceof SourceError && error.code === "CURSOR_INVALID",
    )

    // Ownerless cursor (stripped `o`) is refused with CURSOR_INVALID.
    stateA = makeState("T0ALPHA0001", "Alpha", "alpha.slack.com", "U0SAME00001", "Ana", "C0ALPHA0001", "1797725005.000100", "Alpha workspace message")
    const decodedObj = JSON.parse(Buffer.from(pageA.cursor, "base64url").toString("utf8")) as Record<string, unknown>
    delete decodedObj["o"]
    const ownerlessCursor = Buffer.from(JSON.stringify(decodedObj)).toString("base64url")
    await assert.rejects(
      () => handlers["events_list"]!.run({ source: "workspace", cursor: ownerlessCursor, limit: 10 }, makeCall("a111111111111") as never),
      (error: unknown) => error instanceof SourceError && error.code === "CURSOR_INVALID",
    )

    // Disconnecting a111111111111 leaves a222222222222 live and returning its own new message.
    revoked.add("a111111111111")
    await assert.rejects(
      () => handlers["events_list"]!.run({ source: "workspace", since: SINCE, limit: 10 }, makeCall("a111111111111") as never),
      (error: unknown) => error instanceof SourceError && error.code === "NEEDS_SIGN_IN",
    )
    stateB = {
      ...stateB,
      channels: [
        {
          ...stateB.channels[0]!,
          messages: [...stateB.channels[0]!.messages, { ts: "1797725010.000100", user: "U0PEER0001", text: "Beta after disconnect" }],
        },
      ],
    }
    const afterDisconnectB = (await handlers["events_list"]!.run(
      { source: "workspace", cursor: pageB.cursor, limit: 10 },
      makeCall("a222222222222") as never,
    )) as { readonly events: readonly { readonly text: string }[] }
    assert.deepEqual(afterDisconnectB.events.map((event) => event.text), ["Beta after disconnect"])
  })
})
