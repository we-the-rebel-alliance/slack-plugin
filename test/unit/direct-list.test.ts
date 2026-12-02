/**
 * `direct_list` for the `slack.direct` source: direct messages, group DMs, mentions and own replies, oldest first,
 * with a 45-second overlap lookback cursor and `self: true` on the signed-in user's own messages.
 */
import assert from "node:assert/strict"
import { test } from "node:test"
import { ACCESS_LEVELS, evaluate, rulesFor } from "@we-the-rebel-alliance/plugin-contract/access"
import { decodeBoundCursor } from "@we-the-rebel-alliance/plugin-contract/cursor"
import { resultProblems, type EventActor, type SourceEvent } from "@we-the-rebel-alliance/plugin-contract/events"
import { bindingOf } from "../../src/handlers/events-list.ts"
import { manifest } from "../../src/manifest.ts"
import type { SlackProvider } from "../../src/provider/types.ts"
import { callFor, fakeTable, handlersWith } from "../support/context.ts"
import { createFakeProvider } from "../support/fake.ts"
import { registered } from "../support/register.ts"

const SINCE = "2026-11-17T00:00:00Z"
/** A token-shaped fake, assembled at runtime so no file in the repository carries a credential-shaped literal. */
const FAKE_TOKEN = ["9f8e7d6c5b4a39", "281706f5e4d3c2b1a0"].join("")

interface DirectPage {
  readonly source: string
  readonly account: string
  readonly owner: { readonly id: string; readonly label: string }
  readonly events: readonly SourceEvent[]
  readonly cursor: string
  readonly more: boolean
  readonly trust: string
  readonly scope?: Readonly<Record<string, string | readonly string[]>>
  readonly plugin?: string
  readonly asOf?: string
  readonly refused?: readonly { readonly external_id: string; readonly reason: string; readonly detail?: string }[]
}

const run = (method: string, input: Readonly<Record<string, unknown>>, account = "work") =>
  fakeTable()[method]!.run(input, callFor(account))

function withProvider(change: Partial<SlackProvider>): SlackProvider {
  return { ...createFakeProvider(), ...change }
}

test("the manifest declares direct_list, direct_thread_read and slack.direct with private-read deny, bus signal and thread detail", () => {
  const method = manifest.methods["direct_list"]
  assert.ok(method !== undefined, "direct_list is declared")
  assert.equal(method.class, "read")
  assert.equal(method.accounts, "optional")
  assert.equal(method.effect, "deny")
  assert.deepEqual(method.operations, ["auth.test", "assistant.search.context"])

  const detailMethod = manifest.methods["direct_thread_read"]
  assert.ok(detailMethod !== undefined, "direct_thread_read is declared")
  assert.equal(detailMethod.class, "read")
  assert.equal(detailMethod.accounts, "optional")
  assert.equal(detailMethod.effect, "deny")
  assert.deepEqual(detailMethod.operations, ["auth.test", "slack_read_thread"])

  const source = manifest.sources.find((entry) => entry.id === "slack.direct")
  assert.ok(source !== undefined, "slack.direct is declared")
  assert.equal(source.kind, "events")
  if (source.kind !== "events") return
  assert.equal(source.reads, "message")
  assert.equal(source.method, "direct_list")
  assert.deepEqual(source.input, { source: "direct" })
  assert.deepEqual(source.service, { id: "slack.messages", label: "Slack" })
  assert.deepEqual(source.operations, ["auth.test", "assistant.search.context"])
  assert.deepEqual(source.cadence, { suggestMinutes: 2 })
  assert.deepEqual(source.signals, ["bus"])
  assert.equal(source.private, true)
  assert.deepEqual(source.cost, { class: "free" })
  assert.equal(source.maxBytes, 65536)
  assert.deepEqual(source.urlHosts, ["*.slack.com"])
  assert.deepEqual(source.details, [{ id: "slack.direct.thread", method: "direct_thread_read", from: ["thread"] }])

  for (const level of ACCESS_LEVELS) {
    const rules = rulesFor(manifest, level, ["work", "personal"])
    assert.equal(evaluate(rules, "slack.direct_list", "*"), "deny", `direct_list is denied at ${level}`)
    assert.equal(evaluate(rules, "slack.direct_thread_read", "*"), "deny", `direct_thread_read is denied at ${level}`)
  }
  const allowed = [
    ...rulesFor(manifest, "all", ["work"]),
    { action: "slack.direct_list", resource: "*", effect: "allow" as const },
    { action: "slack.direct_thread_read", resource: "*", effect: "allow" as const },
  ]
  assert.equal(evaluate(allowed, "slack.direct_list", "*"), "allow")
  assert.equal(evaluate(allowed, "slack.direct_thread_read", "*"), "allow")
})

test("direct_list combines 1:1 DMs, group DMs, mentions and own replies oldest first with self: true", async () => {
  const queries: { readonly query: string; readonly channel_types: string; readonly sort: string; readonly sort_dir: string }[] = []
  const fake = createFakeProvider()
  const table = handlersWith({
    ...fake,
    search: async (alias, input, signal) => {
      queries.push({
        query: input["query"] ?? "",
        channel_types: input["channel_types"] ?? "",
        sort: input["sort"] ?? "",
        sort_dir: input["sort_dir"] ?? "",
      })
      return fake.search(alias, input, signal)
    },
  })
  const page = (await table["direct_list"]!.run({ source: "direct", since: SINCE }, callFor("work"))) as DirectPage
  assert.deepEqual(resultProblems(page), [])
  assert.equal(page.source, "direct")
  assert.equal(page.account, "work")
  assert.equal(page.trust, "untrusted")
  assert.equal(page.owner.id, "slack:U0AAANA001")
  assert.equal(page.more, false)

  assert.deepEqual(queries, [
    { query: "to:me", channel_types: "im,mpim", sort: "timestamp", sort_dir: "asc" },
    { query: "<@U0AAANA001>", channel_types: "public_channel,private_channel,mpim,im", sort: "timestamp", sort_dir: "asc" },
    { query: "from:me", channel_types: "public_channel,private_channel,mpim,im", sort: "timestamp", sort_dir: "asc" },
  ])

  assert.deepEqual(
    page.events.map((event) => event.external_id),
    [
      "D0AAKAI001:1795065000.000400",
      "C0AAWORK01:1795081200.000500",
      "G0AAGRP001:1795081280.000100",
      "C0AAWORK01:1795081300.000600",
    ],
  )

  const [dm, mention, groupDm, ownMessage] = page.events
  assert.deepEqual(dm!.labels, ["direct", "dm", "channel:D0AAKAI001"])
  assert.equal(dm!.audience, "dm")
  assert.equal((dm!.actors[0] as EventActor).self, undefined)

  assert.deepEqual(mention!.labels, ["mention", "channel", "channel:C0AAWORK01"])
  assert.equal(mention!.audience, "channel")
  assert.equal((mention!.actors[0] as EventActor).self, undefined)

  assert.deepEqual(groupDm!.labels, ["direct", "group-dm", "channel:G0AAGRP001"])
  assert.equal(groupDm!.audience, "group")
  assert.equal((groupDm!.actors[0] as EventActor).self, undefined)

  assert.deepEqual(ownMessage!.labels, ["self", "channel", "channel:C0AAWORK01"])
  assert.equal(ownMessage!.audience, "channel")
  assert.equal(ownMessage!.actors[0]!.id, "slack:U0AAANA001")
  assert.equal(ownMessage!.actors[0]!.self, true)
})

test("direct_list deduplicates messages returned by multiple queries and preserves combined labels", async () => {
  const page = (await run("direct_list", { source: "direct", since: SINCE }, "personal")) as DirectPage
  assert.deepEqual(resultProblems(page), [])
  assert.deepEqual(
    page.events.map((event) => event.external_id),
    ["D0BBROWAN1:1794942300.000100", "D0BBROWAN1:1794942600.000200"],
  )
  // Rowan's DM matched both `to:me` and `<@self>`, so it is listed once with both `direct` and `mention`.
  assert.deepEqual(page.events[0]!.labels, ["direct", "mention", "dm", "channel:D0BBROWAN1"])
  assert.equal(page.events[0]!.audience, "dm")
  assert.equal(page.events[0]!.actors[0]!.self, undefined)
  // Ana's own top-level message in the DM is marked `self: true` with `self` and `dm`.
  assert.deepEqual(page.events[1]!.labels, ["self", "dm", "channel:D0BBROWAN1"])
  assert.equal(page.events[1]!.audience, "dm")
  assert.equal(page.events[1]!.actors[0]!.self, true)
})

test("direct_list builds permalinks and thread keys when Slack's search gives none, and labels thread replies", async () => {
  const provider = withProvider({
    search: async (_alias, input) => {
      if (input["query"] === "to:me") {
        return {
          messages: [
            {
              channel_id: "G0AAGRP002",
              message_ts: "1795081200.000500",
              thread_ts: "1795081000.000400",
              author_user_id: "U0AAKAI001",
              author_name: "Kai Mensah",
              content: "Following up in the group thread.",
            },
          ],
        }
      }
      if (input["query"] === "from:me") {
        return {
          messages: [
            {
              channel_id: "G0AAGRP002",
              channel_name: "mpdm-ana--kai--lee-1",
              message_ts: "1795081250.000600",
              thread_ts: "1795081000.000400",
              author_user_id: "U0AAANA001",
              author_name: "Ana Silva",
              content: "Got it, closing the loop now.",
            },
          ],
        }
      }
      return { messages: [] }
    },
  })
  const table = handlersWith(provider)
  const page = (await table["direct_list"]!.run({ source: "direct", since: SINCE }, callFor("work"))) as DirectPage
  assert.deepEqual(resultProblems(page), [])
  assert.deepEqual(
    page.events.map((event) => [event.external_id, event.url, event.thread, event.labels, event.actors[0]!.self]),
    [
      [
        "G0AAGRP002:1795081200.000500",
        "https://acme.slack.com/archives/G0AAGRP002/p1795081200000500?thread_ts=1795081000.000400&cid=G0AAGRP002",
        "slack-thread:G0AAGRP002:1795081000.000400",
        ["direct", "group-dm", "channel:G0AAGRP002", "thread-reply"],
        undefined,
      ],
      [
        "G0AAGRP002:1795081250.000600",
        "https://acme.slack.com/archives/G0AAGRP002/p1795081250000600?thread_ts=1795081000.000400&cid=G0AAGRP002",
        "slack-thread:G0AAGRP002:1795081000.000400",
        ["self-reply", "group-dm", "channel:G0AAGRP002", "thread-reply"],
        true,
      ],
    ],
  )
})

test("direct_list 45-second overlap cursor catches late-indexed messages and advances past older ones", async () => {
  // Poll 1 sees m1 (10:00:00) and m3 (10:02:00); m2 (10:01:30, 30s before m3) is not yet indexed by Slack.
  // Poll 2 adds m2 into the search index: the 45-second lookback window [10:01:15, ∞) catches m2 while dropping m1.
  // Poll 3 adds m4 (10:05:00): after Poll 3, the lookback window advances to 10:04:15 so m2 and m3 drop out.
  let indexed: readonly Readonly<Record<string, unknown>>[] = [
    { channel_id: "D0AAKAI001", message_ts: "1795081200.000100", author_user_id: "U0AAKAI001", author_name: "Kai Mensah", content: "m1 older message" },
    { channel_id: "D0AAKAI001", message_ts: "1795081320.000100", author_user_id: "U0AAKAI001", author_name: "Kai Mensah", content: "m3 newest at poll 1" },
  ]
  const provider = withProvider({
    search: async (_alias, input) => {
      if (input["query"] !== "to:me") return { messages: [] }
      const after = Number(input["after"] ?? "0")
      return {
        messages: [...indexed]
          .filter((item) => Number(item["message_ts"]) >= after)
          .sort((a, b) => (String(a["message_ts"]) < String(b["message_ts"]) ? 1 : -1)),
      }
    },
  })
  const table = handlersWith(provider)
  const poll = (input: Readonly<Record<string, unknown>>) =>
    table["direct_list"]!.run({ source: "direct", since: SINCE, ...input }, callFor("work")) as Promise<DirectPage>

  const first = await poll({})
  assert.deepEqual(
    first.events.map((event) => event.external_id),
    ["D0AAKAI001:1795081200.000100", "D0AAKAI001:1795081320.000100"],
  )
  assert.equal(first.more, false)

  // m2 finishes indexing 30 seconds before m3 (inside the 45s overlap window).
  indexed = [
    ...indexed,
    { channel_id: "D0AAKAI001", message_ts: "1795081290.000100", author_user_id: "U0AAKAI001", author_name: "Kai Mensah", content: "m2 late-indexed message" },
  ]
  const second = await poll({ cursor: first.cursor })
  assert.deepEqual(
    second.events.map((event) => event.external_id),
    ["D0AAKAI001:1795081290.000100", "D0AAKAI001:1795081320.000100"],
    "m1 is past the 45s window, m2 is caught, and m3 carries an identical hash",
  )
  assert.equal(second.events[1]!.hash, first.events[1]!.hash)

  // A much newer message m4 arrives; Poll 3 sees m2, m3, m4 and advances the lookback window past m2 and m3.
  indexed = [
    ...indexed,
    { channel_id: "D0AAKAI001", message_ts: "1795081500.000100", author_user_id: "U0AAKAI001", author_name: "Kai Mensah", content: "m4 later message" },
  ]
  const third = await poll({ cursor: second.cursor })
  assert.deepEqual(
    third.events.map((event) => event.external_id),
    ["D0AAKAI001:1795081290.000100", "D0AAKAI001:1795081320.000100", "D0AAKAI001:1795081500.000100"],
  )
  const fourth = await poll({ cursor: third.cursor })
  assert.deepEqual(
    fourth.events.map((event) => event.external_id),
    ["D0AAKAI001:1795081500.000100"],
  )
})

test("direct_list clamps the 45-second lookback so it never moves backwards before since or a previous cursor", async () => {
  // Event at 10 seconds after since (2026-11-17T00:00:10Z = 1794873610) and an older event before since (1794873580).
  const messages = [
    { channel_id: "D0AAKAI001", message_ts: "1794873580.000100", author_user_id: "U0AAKAI001", content: "before since" },
    { channel_id: "D0AAKAI001", message_ts: "1794873610.000100", author_user_id: "U0AAKAI001", content: "after since" },
  ]
  const provider = withProvider({
    search: async (_alias, input) => (input["query"] === "to:me" ? { messages } : { messages: [] }),
  })
  const table = handlersWith(provider)
  const first = (await table["direct_list"]!.run({ source: "direct", since: SINCE }, callFor("work"))) as DirectPage
  assert.deepEqual(first.events.map((event) => event.external_id), ["D0AAKAI001:1794873610.000100"])

  // A follow-up poll with the returned cursor must still exclude the message from before `since`.
  const second = (await table["direct_list"]!.run({ source: "direct", since: SINCE, cursor: first.cursor }, callFor("work"))) as DirectPage
  assert.deepEqual(second.events.map((event) => event.external_id), ["D0AAKAI001:1794873610.000100"])
})

test("direct_list paginates busy windows and same-timestamp ties cleanly without stalling", async () => {
  const tie = "1795082400.000100"
  const dm = (channel: string, ts: string, text: string) => ({
    channel_id: channel,
    message_ts: ts,
    author_user_id: "U0AAKAI001",
    author_name: "Kai Mensah",
    content: text,
  })
  const provider = withProvider({
    search: async (_alias, input) => {
      if (input["query"] === "to:me") {
        return {
          messages: [
            dm("D0AAKAI001", "1795082405.000100", "third message"),
            dm("D0AAKAI001", tie, "second in the tie"),
            dm("G0AAGRP001", tie, "first in the tie"),
          ],
        }
      }
      return { messages: [] }
    },
  })
  const table = handlersWith(provider)
  const read = (input: Readonly<Record<string, unknown>>) =>
    table["direct_list"]!.run({ source: "direct", since: SINCE, limit: 1, ...input }, callFor("work")) as Promise<DirectPage>

  const first = await read({})
  assert.deepEqual(first.events.map((event) => event.external_id), ["D0AAKAI001:1795082400.000100"])
  assert.equal(first.more, true)

  const second = await read({ cursor: first.cursor })
  assert.deepEqual(second.events.map((event) => event.external_id), ["G0AAGRP001:1795082400.000100"])
  assert.equal(second.events[0]!.occurred_at, first.events[0]!.occurred_at)
  assert.equal(second.more, true)

  const third = await read({ cursor: second.cursor })
  assert.deepEqual(third.events.map((event) => event.external_id), ["D0AAKAI001:1795082405.000100"])
  assert.equal(third.more, false)
})

test("direct_list refuses a message that holds a secret, for good", async () => {
  const provider = withProvider({
    search: async (_alias, input) => {
      if (input["query"] === "to:me") {
        return {
          messages: [
            {
              channel_id: "D0AAKAI001",
              message_ts: "1795081200.000100",
              author_user_id: "U0AAKAI001",
              author_name: "Kai Mensah",
              content: `use this credential token: ${FAKE_TOKEN}`,
            },
            {
              channel_id: "D0AAKAI001",
              message_ts: "1795081220.000200",
              author_user_id: "U0AAKAI001",
              author_name: "Kai Mensah",
              content: "Safe follow-up message.",
            },
          ],
        }
      }
      return { messages: [] }
    },
  })
  const table = handlersWith(provider)
  const page = (await table["direct_list"]!.run({ source: "direct", since: SINCE }, callFor("work"))) as DirectPage
  assert.deepEqual(resultProblems(page), [])
  assert.deepEqual(page.events.map((event) => event.external_id), ["D0AAKAI001:1795081220.000200"])
  assert.deepEqual(
    page.refused?.map((entry) => [entry.external_id, entry.reason]),
    [["D0AAKAI001:1795081200.000100", "secret"]],
  )
  assert.ok(page.cursor.length > 0)
})

test("direct_list refuses foreign, cross-source and malformed cursors, unknown sources and scope input", async () => {
  const workDirect = (await run("direct_list", { source: "direct", since: SINCE })) as DirectPage
  const workMentions = (await run("mentions_list", { source: "mentions", since: SINCE })) as DirectPage

  await assert.rejects(() => run("direct_list", { source: "direct", since: SINCE, cursor: workDirect.cursor }, "personal"), /CURSOR_INVALID:/)
  await assert.rejects(() => run("direct_list", { source: "direct", since: SINCE, cursor: workMentions.cursor }, "work"), /CURSOR_INVALID:/)
  await assert.rejects(() => run("direct_list", { source: "direct", since: SINCE, cursor: "not-a-cursor" }, "work"), /CURSOR_INVALID:/)
  await assert.rejects(() => run("direct_list", { source: "mentions", since: SINCE }, "work"), /SOURCE_UNKNOWN:/)
  await assert.rejects(() => run("direct_list", { source: "direct", since: SINCE, scope: { channels: ["C0AAWORK01"] } }, "work"), /INPUT_INVALID:/)
})

test("direct_list answers TOO_LARGE when more messages sit at one timestamp than one call reads", async () => {
  const provider = withProvider({
    search: async (_alias, input) => {
      if (input["query"] !== "to:me") return { messages: [] }
      return {
        messages: [
          {
            channel_id: "D0AAKAI001",
            message_ts: "1795082000.000100",
            author_user_id: "U0AAKAI001",
            content: "still more pages",
          },
        ],
        next: "page-next",
      }
    },
  })
  const table = handlersWith(provider)
  await assert.rejects(() => table["direct_list"]!.run({ source: "direct", since: SINCE }, callFor("work")), /TOO_LARGE:/)
})

test("direct_list starts and catches up cleanly across more than 100 own messages in 12 hours within 9 requests per call", async () => {
  // 125 own messages across 12 hours (spaced 5 minutes apart), interleaved with 5 DMs and 3 mentions (including
  // a same-timestamp tie at index 59 where page 3 ends). Starting with no cursor, every call stays within 9 search
  // requests and the consumer drains all 133 messages without TOO_LARGE, gaps or duplicates.
  const baseSec = 1795040000
  const ownItems = Array.from({ length: 125 }, (_, index) => {
    const ts = `${baseSec + index * 300}.000100`
    return {
      channel_id: "C0AAWORK01",
      message_ts: ts,
      author_user_id: "U0AAANA001",
      author_name: "Ana Silva",
      content: `Own update number ${index + 1}`,
    }
  })
  const dmItems = [
    { channel_id: "D0AAKAI001", message_ts: `${baseSec + 10}.000100`, author_user_id: "U0AAKAI001", author_name: "Kai Mensah", content: "Morning check-in." },
    { channel_id: "D0AAKAI001", message_ts: `${baseSec + 59 * 300}.000100`, author_user_id: "U0AAKAI001", author_name: "Kai Mensah", content: "Exact tie with the 60th own message." },
    { channel_id: "D0AAKAI001", message_ts: `${baseSec + 75 * 300 + 30}.000100`, author_user_id: "U0AAKAI001", author_name: "Kai Mensah", content: "Afternoon update." },
    { channel_id: "D0AAKAI001", message_ts: `${baseSec + 110 * 300 + 45}.000100`, author_user_id: "U0AAKAI001", author_name: "Kai Mensah", content: "Pre-deploy note." },
    { channel_id: "D0AAKAI001", message_ts: `${baseSec + 124 * 300 + 60}.000100`, author_user_id: "U0AAKAI001", author_name: "Kai Mensah", content: "End of day sign-off." },
  ]
  const mentionItems = [
    { channel_id: "C0AAWORK01", message_ts: `${baseSec + 25 * 300 + 15}.000100`, author_user_id: "U0AALEE001", author_name: "Lee Park", content: "Ana, could you check this PR?" },
    { channel_id: "C0AAWORK01", message_ts: `${baseSec + 80 * 300 + 15}.000100`, author_user_id: "U0AALEE001", author_name: "Lee Park", content: "Ana, release notes look good." },
    { channel_id: "C0AAWORK01", message_ts: `${baseSec + 120 * 300 + 15}.000100`, author_user_id: "U0AALEE001", author_name: "Lee Park", content: "Ana, metrics are green." },
  ]

  let callsInCurrentPoll = 0
  const maxCallsPerPoll: number[] = []
  const provider = withProvider({
    search: async (_alias, input) => {
      callsInCurrentPoll++
      assert.equal(input["sort"], "timestamp")
      assert.equal(input["sort_dir"], "asc")
      const query = input["query"] ?? ""
      const pool = query === "from:me" ? ownItems : query === "to:me" ? dmItems : mentionItems
      const after = Number(input["after"] ?? "0")
      const filtered = pool
        .filter((item) => Number(item.message_ts) >= after)
        .sort((a, b) => (a.message_ts < b.message_ts ? -1 : a.message_ts > b.message_ts ? 1 : 0))
      const offset = input["cursor"] === undefined ? 0 : Number(input["cursor"])
      const limit = Number(input["limit"] ?? "20")
      const slice = filtered.slice(offset, offset + limit)
      const next = offset + slice.length < filtered.length ? String(offset + slice.length) : undefined
      return next === undefined ? { messages: slice } : { messages: slice, next }
    },
  })
  const table = handlersWith(provider)
  const expectedIds = [...ownItems, ...dmItems, ...mentionItems]
    .map((item) => ({ ts: item.message_ts, id: `${item.channel_id}:${item.message_ts}` }))
    .sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : a.id < b.id ? -1 : 1))
    .map((item) => item.id)

  const seen: string[] = []
  let cursor: string | undefined
  let pages = 0
  for (; pages < 10; pages++) {
    callsInCurrentPoll = 0
    const page = (await table["direct_list"]!.run(
      { source: "direct", since: new Date((baseSec - 60) * 1000).toISOString(), ...(cursor === undefined ? {} : { cursor }) },
      callFor("work"),
    )) as DirectPage
    maxCallsPerPoll.push(callsInCurrentPoll)
    assert.ok(callsInCurrentPoll <= 9, `poll ${pages + 1} made ${callsInCurrentPoll} search requests, over 9`)
    assert.deepEqual(resultProblems(page), [])
    seen.push(...page.events.map((event) => event.external_id))
    cursor = page.cursor
    if (!page.more) break
  }

  assert.ok(pages >= 2, `expected multiple pages to drain 133 messages, got ${pages + 1}`)
  assert.equal(seen.length, expectedIds.length)
  assert.equal(new Set(seen).size, expectedIds.length, "draining pages never duplicate an event")
  assert.deepEqual(seen, expectedIds)
  assert.ok(Math.max(...maxCallsPerPoll) <= 9)
})

test("direct_list continues draining when Slack stops paging early with page_limit_reached", async () => {
  const baseSec = 1795040000
  const ownItems = Array.from({ length: 25 }, (_, index) => ({
    channel_id: "C0AAWORK01",
    message_ts: `${baseSec + index * 60}.000100`,
    author_user_id: "U0AAANA001",
    author_name: "Ana Silva",
    content: `Message ${index + 1}`,
  }))
  const provider = withProvider({
    search: async (_alias, input) => {
      if (input["query"] !== "from:me") return { messages: [] }
      const after = Number(input["after"] ?? "0")
      const filtered = ownItems.filter((item) => Number(item.message_ts) >= after)
      const slice = filtered.slice(0, 20)
      return slice.length < filtered.length ? { messages: slice, pageLimitReached: true } : { messages: slice }
    },
  })
  const table = handlersWith(provider)
  const first = (await table["direct_list"]!.run(
    { source: "direct", since: new Date((baseSec - 60) * 1000).toISOString() },
    callFor("work"),
  )) as DirectPage
  assert.equal(first.more, true)
  assert.equal(first.events.length, 19)

  const second = (await table["direct_list"]!.run(
    { source: "direct", since: new Date((baseSec - 60) * 1000).toISOString(), cursor: first.cursor },
    callFor("work"),
  )) as DirectPage
  assert.equal(second.more, false)
  assert.equal(second.events.length, 6)
  assert.deepEqual(
    [...first.events, ...second.events].map((event) => event.external_id),
    ownItems.map((item) => `${item.channel_id}:${item.message_ts}`),
  )
})

test("direct_list classifies C-prefixed group DMs as audience group and private channels as audience channel", async () => {
  const provider = withProvider({
    search: async (_alias, input) => {
      if (input["query"] === "to:me") {
        return {
          messages: [
            {
              channel_id: "C0AAGRP003",
              is_mpim: true,
              message_ts: "1795081200.000100",
              author_user_id: "U0AALEE001",
              author_name: "Lee Park",
              content: "Group DM with a C id and is_mpim true.",
            },
            {
              channel_id: "C0AAGRP004",
              message_ts: "1795081210.000100",
              author_user_id: "U0AAKAI001",
              author_name: "Kai Mensah",
              content: "Group DM with a C id trusting channel_types im,mpim.",
            },
          ],
        }
      }
      if (input["query"] === "<@U0AAANA001>") {
        return {
          messages: [
            {
              channel_id: "C0AAGRP005",
              channel_type: "mpim",
              message_ts: "1795081220.000100",
              author_user_id: "U0AALEE001",
              author_name: "Lee Park",
              content: "Mention inside a C-prefixed group DM.",
            },
            {
              channel_id: "C0AAPRV006",
              channel_type: "private_channel",
              message_ts: "1795081230.000100",
              author_user_id: "U0AAKAI001",
              author_name: "Kai Mensah",
              content: "Mention inside a C-prefixed private channel.",
            },
            {
              channel_id: "C0AAPRV007",
              channel_type: "group",
              message_ts: "1795081232.000100",
              author_user_id: "U0AAKAI001",
              author_name: "Kai Mensah",
              content: "Mention inside a group-typed private channel.",
            },
            {
              channel_id: "G0AAPRV008",
              message_ts: "1795081234.000100",
              author_user_id: "U0AAKAI001",
              author_name: "Kai Mensah",
              content: "Mention inside a legacy G-prefixed private channel.",
            },
          ],
        }
      }
      if (input["query"] === "from:me") {
        return {
          messages: [
            {
              channel_id: "C0AAGRP003",
              is_mpim: true,
              message_ts: "1795081240.000100",
              author_user_id: "U0AAANA001",
              author_name: "Ana Silva",
              content: "Own top-level post in the C-prefixed group DM.",
            },
            {
              channel_id: "C0AAGRP003",
              is_mpim: true,
              message_ts: "1795081250.000100",
              thread_ts: "1795081200.000100",
              author_user_id: "U0AAANA001",
              author_name: "Ana Silva",
              content: "Own threaded reply in the C-prefixed group DM.",
            },
          ],
        }
      }
      return { messages: [] }
    },
  })
  const table = handlersWith(provider)
  const page = (await table["direct_list"]!.run({ source: "direct", since: SINCE }, callFor("work"))) as DirectPage
  assert.deepEqual(resultProblems(page), [])
  assert.deepEqual(
    page.events.map((event) => [event.external_id, event.labels, event.audience, event.actors[0]!.self]),
    [
      ["C0AAGRP003:1795081200.000100", ["direct", "group-dm", "channel:C0AAGRP003"], "group", undefined],
      ["C0AAGRP004:1795081210.000100", ["direct", "group-dm", "channel:C0AAGRP004"], "group", undefined],
      ["C0AAGRP005:1795081220.000100", ["direct", "mention", "group-dm", "channel:C0AAGRP005"], "group", undefined],
      ["C0AAPRV006:1795081230.000100", ["mention", "group", "channel:C0AAPRV006"], "channel", undefined],
      ["C0AAPRV007:1795081232.000100", ["mention", "group", "channel:C0AAPRV007"], "channel", undefined],
      ["G0AAPRV008:1795081234.000100", ["mention", "group", "channel:G0AAPRV008"], "channel", undefined],
      ["C0AAGRP003:1795081240.000100", ["self", "group-dm", "channel:C0AAGRP003"], "group", true],
      ["C0AAGRP003:1795081250.000100", ["self-reply", "group-dm", "channel:C0AAGRP003", "thread-reply"], "group", true],
    ],
  )
})

test("probe accepts source direct, thread_read stays workspace for unscoped grants, and direct_thread_read binds direct", async () => {
  const probed = (await run("probe", { source: "direct" })) as { source: string; account: string; owner: { id: string } }
  assert.equal(probed.source, "direct")
  assert.equal(probed.account, "work")
  assert.equal(probed.owner.id, "slack:U0AAANA001")

  // An unscoped `slack.workspace` grant passes `scope: {}` to `thread_read` via `readDetail`:
  // it must stay `source: "workspace"` with a `workspace.thread` cursor and mark own messages `self: true`.
  const unscopedWorkspaceThread = (await run("thread_read", {
    scope: {},
    fields: { thread: "slack-thread:C0AAWORK01:1794996900.000100" },
  })) as DirectPage
  assert.deepEqual(resultProblems(unscopedWorkspaceThread), [])
  assert.equal(unscopedWorkspaceThread.source, "workspace")
  assert.deepEqual(unscopedWorkspaceThread.scope, { channels: ["C0AAWORK01"] })
  assert.equal(decodeBoundCursor(bindingOf("workspace.thread", "work", { channels: ["C0AAWORK01"] }), unscopedWorkspaceThread.cursor).ok, true)
  assert.deepEqual(
    unscopedWorkspaceThread.events.map((event) => [event.source, event.external_id, event.actors[0]!.self]),
    [
      ["workspace", "C0AAWORK01:1794996900.000100", true],
      ["workspace", "C0AAWORK01:1794997860.000200", undefined],
    ],
  )

  // Scoped `slack.workspace.thread` keeps `source: "workspace"` and still marks own messages with `self: true`.
  const workspaceThread = (await run("thread_read", {
    scope: { channels: ["C0AAWORK01", "D0AAKAI001"] },
    fields: { thread: "slack-thread:C0AAWORK01:1794996900.000100" },
  })) as DirectPage
  assert.deepEqual(resultProblems(workspaceThread), [])
  assert.equal(workspaceThread.source, "workspace")
  assert.deepEqual(workspaceThread.scope, { channels: ["C0AAWORK01"] })
  assert.deepEqual(
    workspaceThread.events.map((event) => [event.source, event.external_id, event.actors[0]!.self]),
    [
      ["workspace", "C0AAWORK01:1794996900.000100", true],
      ["workspace", "C0AAWORK01:1794997860.000200", undefined],
    ],
  )

  const dmThread = "slack-thread:D0AAKAI001:1795065000.000400"
  const baseFake = createFakeProvider()
  const dmProvider = withProvider({
    readThread: async (alias, input, call) => {
      if (input.channel_id !== "D0AAKAI001") return baseFake.readThread(alias, input, call)
      assert.equal(input.message_ts, "1795065000.000400")
      return {
        messages: [
          { ts: "1795065000.000400", user: "U0AAKAI001", name: "Kai Mensah", text: "No open incidents. Ping me if the queue backs up.", replies: 1 },
          { ts: "1795065120.000500", user: "U0AAANA001", name: "Ana Silva", text: "Thanks Kai, all clear on my side.", threadTs: "1795065000.000400" },
        ],
      }
    },
  })
  const dmTable = handlersWith(dmProvider)

  // `readDetail` calls `direct_thread_read` with `scope: {}` for unscoped `slack.direct.thread`.
  const directViaReadDetail = (await dmTable["direct_thread_read"]!.run({ scope: {}, fields: { thread: dmThread } }, callFor("work"))) as DirectPage
  assert.deepEqual(resultProblems(directViaReadDetail), [])
  assert.equal(directViaReadDetail.source, "direct")
  assert.equal(directViaReadDetail.scope, undefined)
  assert.equal(decodeBoundCursor(bindingOf("direct.thread", "work", undefined), directViaReadDetail.cursor).ok, true)
  assert.deepEqual(
    directViaReadDetail.events.map((event) => [event.source, event.external_id, event.actors[0]!.id, event.actors[0]!.self]),
    [
      ["direct", "D0AAKAI001:1795065000.000400", "slack:U0AAKAI001", undefined],
      ["direct", "D0AAKAI001:1795065120.000500", "slack:U0AAANA001", true],
    ],
  )

  // Omitting `scope` on `direct_thread_read` behaves identically.
  const directWithoutScope = (await dmTable["direct_thread_read"]!.run({ fields: { thread: dmThread } }, callFor("work"))) as DirectPage
  assert.equal(directWithoutScope.source, "direct")
  assert.equal(directWithoutScope.scope, undefined)
  assert.equal(directWithoutScope.events[1]!.actors[0]!.self, true)

  // `direct_thread_read` refuses a non-empty scope and malformed keys, and names `slack.direct` in TOO_LARGE.
  await assert.rejects(() => dmTable["direct_thread_read"]!.run({ scope: { channels: ["D0AAKAI001"] }, fields: { thread: dmThread } }, callFor("work")), /INPUT_INVALID:/)
  await assert.rejects(() => dmTable["direct_thread_read"]!.run({ fields: { thread: "not-a-thread" } }, callFor("work")), /INPUT_INVALID:/)
  const hugeProvider = withProvider({
    readThread: async () => ({
      messages: Array.from({ length: 24 }, (_, index) => ({
        ts: `179506${String(5000 + index).padStart(4, "0")}.000100`,
        user: "U0AAKAI001",
        text: "a".repeat(4096),
      })),
    }),
  })
  await assert.rejects(
    () => handlersWith(hugeProvider)["direct_thread_read"]!.run({ scope: {}, fields: { thread: dmThread } }, callFor("work")),
    /TOO_LARGE:.*slack\.direct/,
  )

  // Through the real register (with JSON Schema checks and account resolution), `scope: {}` keeps `thread_read` on
  // `workspace` and `direct_thread_read` on `direct`, while a non-empty scope is rejected by `direct_thread_read`'s schema.
  const plugin = await registered(dmProvider)
  try {
    const workspaceViaRegister = (await plugin.call("thread_read", {
      account: "work",
      scope: {},
      fields: { thread: "slack-thread:C0AAWORK01:1794996900.000100" },
    })) as DirectPage
    assert.equal(workspaceViaRegister.source, "workspace")
    assert.deepEqual(workspaceViaRegister.scope, { channels: ["C0AAWORK01"] })

    const directViaRegister = (await plugin.call("direct_thread_read", {
      account: "work",
      scope: {},
      fields: { thread: dmThread },
    })) as DirectPage
    assert.equal(directViaRegister.source, "direct")
    assert.equal(directViaRegister.scope, undefined)
    assert.equal(directViaRegister.events[1]!.actors[0]!.self, true)

    await assert.rejects(
      () => plugin.call("direct_thread_read", { account: "work", scope: { channels: ["D0AAKAI001"] }, fields: { thread: dmThread } }),
      /INPUT_INVALID:/,
    )
  } finally {
    await plugin.dispose()
  }
})
