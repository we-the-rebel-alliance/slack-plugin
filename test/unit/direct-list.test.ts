/**
 * `direct_list` for the `slack.direct` source: direct messages, group DMs, mentions and own replies, oldest first,
 * with a 45-second overlap lookback cursor and `self: true` on the signed-in user's own messages.
 */
import assert from "node:assert/strict"
import { test } from "node:test"
import { ACCESS_LEVELS, evaluate, rulesFor } from "@we-the-rebel-alliance/plugin-contract/access"
import { resultProblems, type EventActor, type SourceEvent } from "@we-the-rebel-alliance/plugin-contract/events"
import { manifest } from "../../src/manifest.ts"
import type { SlackProvider } from "../../src/provider/types.ts"
import { callFor, fakeTable, handlersWith } from "../support/context.ts"
import { createFakeProvider } from "../support/fake.ts"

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
  readonly plugin?: string
  readonly asOf?: string
  readonly refused?: readonly { readonly external_id: string; readonly reason: string; readonly detail?: string }[]
}

const run = (method: string, input: Readonly<Record<string, unknown>>, account = "work") =>
  fakeTable()[method]!.run(input, callFor(account))

function withProvider(change: Partial<SlackProvider>): SlackProvider {
  return { ...createFakeProvider(), ...change }
}

test("the manifest declares direct_list and slack.direct with private-read deny, bus signal and thread detail", () => {
  const method = manifest.methods["direct_list"]
  assert.ok(method !== undefined, "direct_list is declared")
  assert.equal(method.class, "read")
  assert.equal(method.accounts, "optional")
  assert.equal(method.effect, "deny")
  assert.deepEqual(method.operations, ["auth.test", "assistant.search.context"])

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
  assert.deepEqual(source.details, [{ id: "slack.direct.thread", method: "thread_read", from: ["thread"] }])

  for (const level of ACCESS_LEVELS) {
    const rules = rulesFor(manifest, level, ["work", "personal"])
    assert.equal(evaluate(rules, "slack.direct_list", "*"), "deny", `direct_list is denied at ${level}`)
  }
  const allowed = [...rulesFor(manifest, "all", ["work"]), { action: "slack.direct_list", resource: "*", effect: "allow" as const }]
  assert.equal(evaluate(allowed, "slack.direct_list", "*"), "allow")
})

test("direct_list combines 1:1 DMs, group DMs, mentions and own replies oldest first with self: true", async () => {
  const queries: { readonly query: string; readonly channel_types: string }[] = []
  const fake = createFakeProvider()
  const table = handlersWith({
    ...fake,
    search: async (alias, input, signal) => {
      queries.push({ query: input["query"] ?? "", channel_types: input["channel_types"] ?? "" })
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
    { query: "to:me", channel_types: "im,mpim" },
    { query: "<@U0AAANA001>", channel_types: "public_channel,private_channel,mpim,im" },
    { query: "from:me", channel_types: "public_channel,private_channel,mpim,im" },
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

  const [dm, mention, groupDm, ownReply] = page.events
  assert.deepEqual(dm!.labels, ["direct", "dm", "channel:D0AAKAI001"])
  assert.equal((dm!.actors[0] as EventActor).self, undefined)

  assert.deepEqual(mention!.labels, ["mention", "channel", "channel:C0AAWORK01"])
  assert.equal((mention!.actors[0] as EventActor).self, undefined)

  assert.deepEqual(groupDm!.labels, ["direct", "group-dm", "channel:G0AAGRP001"])
  assert.equal((groupDm!.actors[0] as EventActor).self, undefined)

  assert.deepEqual(ownReply!.labels, ["self-reply", "channel", "channel:C0AAWORK01"])
  assert.equal(ownReply!.actors[0]!.id, "slack:U0AAANA001")
  assert.equal(ownReply!.actors[0]!.self, true)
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
  assert.equal(page.events[0]!.actors[0]!.self, undefined)
  // Ana's own reply in the DM is marked `self: true` with `self-reply` and `dm`.
  assert.deepEqual(page.events[1]!.labels, ["self-reply", "dm", "channel:D0BBROWAN1"])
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

test("direct_list answers TOO_LARGE when a search query exceeds its page budget", async () => {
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

test("probe accepts source direct and thread_read works without a channel scope for slack.direct.thread", async () => {
  const probed = (await run("probe", { source: "direct" })) as { source: string; account: string; owner: { id: string } }
  assert.equal(probed.source, "direct")
  assert.equal(probed.account, "work")
  assert.equal(probed.owner.id, "slack:U0AAANA001")

  const thread = (await run("thread_read", { scope: {}, fields: { thread: "slack-thread:C0AAWORK01:1794996900.000100" } })) as DirectPage
  assert.deepEqual(
    thread.events.map((event) => event.external_id),
    ["C0AAWORK01:1794996900.000100", "C0AAWORK01:1794997860.000200"],
  )
})
