/**
 * `direct_list` for the `slack.direct` source: direct messages, group DMs, mentions and own replies, oldest first,
 * with a 45-second overlap lookback cursor and `self: true` on the signed-in user's own messages.
 */
import assert from "node:assert/strict"
import { test } from "node:test"
import { ACCESS_LEVELS, evaluate, rulesFor } from "@we-the-rebel-alliance/plugin-contract/access"
import { decodeBoundCursor } from "@we-the-rebel-alliance/plugin-contract/cursor"
import { resultProblems, type EventActor, type SourceEvent } from "@we-the-rebel-alliance/plugin-contract/events"
import { DIRECT_PAGE_MAX_PAGES, DIRECT_PAGE_TTL_MS } from "../../src/handlers/direct-pages.ts"
import { bindingOf } from "../../src/handlers/events-list.ts"
import { failure } from "../../src/errors.ts"
import { channelPage } from "../../src/handlers/messages.ts"
import { manifest } from "../../src/manifest.ts"
import { readOptions } from "../../src/options.ts"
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

/** Mutable work-alias sign-in state for reauthorisation and revocation regressions. */
interface MutableWorkAuth {
  userId: string
  credentialID: string
  credentialRevision: string
  revoked: boolean
}

/** Wrap a provider so the work alias's identity, credential generation and revocation can change between awaits. */
function withMutableWorkAuth(
  base: SlackProvider = createFakeProvider(),
  state: MutableWorkAuth = { userId: "U0AAANA001", credentialID: "cred-work", credentialRevision: "rev-work", revoked: false },
): { readonly provider: SlackProvider; readonly state: MutableWorkAuth } {
  const provider: SlackProvider = {
    ...base,
    identity: async (alias, signal, sessionID) => {
      if (state.revoked) throw failure("NEEDS_SIGN_IN", "the Slack sign-in was revoked during the read", "Sign in again, then read again.")
      const identity = await base.identity(alias, signal, sessionID)
      return alias === "work" ? { ...identity, userId: state.userId, credentialRevision: state.credentialRevision } : identity
    },
    accounts: async (alias, signal, sessionID) => {
      if (state.revoked) throw failure("NEEDS_SIGN_IN", "the Slack sign-in was revoked during the read", "Sign in again, then read again.")
      const accounts = await base.accounts(alias, signal, sessionID)
      return accounts.map((account) =>
        alias === "work"
          ? {
              ...account,
              credentialID: state.credentialID,
              credentialRevision: state.credentialRevision,
              identity: { ...account.identity, userId: state.userId, credentialRevision: state.credentialRevision },
            }
          : account,
      )
    },
  }
  return { provider, state }
}

test("the manifest declares direct_list, direct_thread_read and slack.direct with own-account reads, bus signal and thread detail", () => {
  const method = manifest.methods["direct_list"]
  assert.ok(method !== undefined, "direct_list is declared")
  assert.equal(method.class, "read")
  assert.equal(method.accounts, "optional")
  assert.equal(method.effect, undefined)
  assert.deepEqual(method.operations, ["auth.test", "assistant.search.context"])

  const detailMethod = manifest.methods["direct_thread_read"]
  assert.ok(detailMethod !== undefined, "direct_thread_read is declared")
  assert.equal(detailMethod.class, "read")
  assert.equal(detailMethod.accounts, "optional")
  assert.equal(detailMethod.effect, undefined)
  assert.deepEqual(detailMethod.operations, ["auth.test", "assistant.search.context", "conversations.replies", "slack_read_thread"])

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
    assert.equal(evaluate(rules, "slack.direct_list", "*"), "allow", `direct_list allows at ${level}`)
    assert.equal(evaluate(rules, "slack.direct_thread_read", "*"), "allow", `direct_thread_read allows at ${level}`)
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
      "D0AAKAI001:1795065120.000500",
      "C0AAWORK01:1795081200.000500",
      "G0AAGRP001:1795081280.000100",
      "C0AAWORK01:1795081300.000600",
    ],
  )

  const [dm, dmReply, mention, groupDm, ownMessage] = page.events
  assert.deepEqual(dm!.labels, ["direct", "dm", "channel:D0AAKAI001"])
  assert.equal(dm!.audience, "dm")
  assert.equal(dm!.thread, null)
  assert.equal((dm!.actors[0] as EventActor).self, undefined)

  assert.equal(dmReply!.thread, "slack-thread:D0AAKAI001:1795065000.000400")
  assert.deepEqual(dmReply!.labels, ["self-reply", "dm", "channel:D0AAKAI001", "thread-reply"])
  assert.equal(dmReply!.audience, "dm")
  assert.equal(dmReply!.actors[0]!.id, "slack:U0AAANA001")
  assert.equal(dmReply!.actors[0]!.self, true)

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
    page.events.map((event) => [event.external_id, event.url, event.thread === "slack-thread:G0AAGRP002:1795081000.000400", event.labels, event.actors[0]!.self]),
    [
      [
        "G0AAGRP002:1795081200.000500",
        "https://acme.slack.com/archives/G0AAGRP002/p1795081200000500?thread_ts=1795081000.000400&cid=G0AAGRP002",
        true,
        ["direct", "group-dm", "channel:G0AAGRP002", "thread-reply"],
        undefined,
      ],
      [
        "G0AAGRP002:1795081250.000600",
        "https://acme.slack.com/archives/G0AAGRP002/p1795081250000600?thread_ts=1795081000.000400&cid=G0AAGRP002",
        true,
        ["self-reply", "group-dm", "channel:G0AAGRP002", "thread-reply"],
        true,
      ],
    ],
  )
  assert.equal(page.events[0]!.thread, page.events[1]!.thread, "the same selected page and root share one thread binding")
})

test("direct_list validates Slack-supplied permalinks against the verified workspace, channel, message and thread", async () => {
  const provider = withProvider({
    search: async (_alias, input) => {
      if (input["query"] !== "to:me") return { messages: [] }
      return {
        messages: [
          {
            channel_id: "D0AAKAI001",
            message_ts: "1795081200.000500",
            author_user_id: "U0AAKAI001",
            author_name: "Kai Mensah",
            content: "wrong workspace link",
            permalink: "https://other.slack.com/archives/D0AAKAI001/p1795081200000500?thread_ts=1795081000.000400&cid=D0AAKAI001",
          },
          {
            channel_id: "D0AAKAI001",
            message_ts: "1795081201.000600",
            thread_ts: "1795081000.000400",
            author_user_id: "U0AAKAI001",
            author_name: "Kai Mensah",
            content: "wrong channel link",
            permalink: "https://acme.slack.com/archives/C0AAWORK01/p1795081201000600?thread_ts=1795081000.000400&cid=C0AAWORK01",
          },
          {
            channel_id: "D0AAKAI001",
            message_ts: "1795081202.000700",
            thread_ts: "1795081000.000400",
            author_user_id: "U0AAKAI001",
            author_name: "Kai Mensah",
            content: "reply link missing its thread identity",
            permalink: "https://acme.slack.com/archives/D0AAKAI001/p1795081202000700",
          },
          {
            channel_id: "D0AAKAI001",
            message_ts: "1795081203.000800",
            author_user_id: "U0AAKAI001",
            author_name: "Kai Mensah",
            content: "valid top-level link",
            permalink: "https://acme.slack.com/archives/D0AAKAI001/p1795081203000800",
          },
          {
            channel_id: "D0AAKAI001",
            message_ts: "1795081204.000900",
            thread_ts: "1795081000.000400",
            author_user_id: "U0AAKAI001",
            author_name: "Kai Mensah",
            content: "similar-name workspace and wrong thread query",
            permalink: "https://acme-home.slack.com/archives/D0AAKAI001/p1795081204000900?thread_ts=1795081500.000000&cid=D0AAKAI001",
          },
        ],
      }
    },
  })
  const table = handlersWith(provider)
  const page = (await table["direct_list"]!.run({ source: "direct", since: SINCE }, callFor("work"))) as DirectPage
  const expected = "https://acme.slack.com/archives/D0AAKAI001"
  assert.deepEqual(
    page.events.map((event) => [event.external_id, event.url, event.thread]),
    [
      ["D0AAKAI001:1795081200.000500", `${expected}/p1795081200000500`, null],
      ["D0AAKAI001:1795081201.000600", `${expected}/p1795081201000600?thread_ts=1795081000.000400&cid=D0AAKAI001`, "slack-thread:D0AAKAI001:1795081000.000400"],
      ["D0AAKAI001:1795081202.000700", `${expected}/p1795081202000700?thread_ts=1795081000.000400&cid=D0AAKAI001`, "slack-thread:D0AAKAI001:1795081000.000400"],
      ["D0AAKAI001:1795081203.000800", `${expected}/p1795081203000800`, null],
      ["D0AAKAI001:1795081204.000900", `${expected}/p1795081204000900?thread_ts=1795081000.000400&cid=D0AAKAI001`, "slack-thread:D0AAKAI001:1795081000.000400"],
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

test("probe accepts source direct, thread_read stays workspace for unscoped grants, and direct_thread_read binds its exact selected page", async () => {
  const probed = (await run("probe", { source: "direct" })) as { source: string; account: string; owner: { id: string } }
  assert.equal(probed.source, "direct")
  assert.equal(probed.account, "work")
  assert.equal(probed.owner.id, "slack:U0AAANA001")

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

  // An unscoped `slack.workspace` grant passes `scope: {}` to `thread_read` via `readDetail`: it inherits the
  // configured events.channels, stays `source: "workspace"` with a `workspace.thread` cursor and marks own messages
  // `self: true`. With no configured channel, an empty scope cannot expand to every channel.
  const configuredTable = handlersWith(
    dmProvider,
    [],
    undefined,
    undefined,
    readOptions({ accounts: { work: {}, personal: {} }, events: { channels: ["C0AAWORK01"] } }),
  )
  const unscopedWorkspaceThread = (await configuredTable["thread_read"]!.run({
    scope: {},
    fields: { thread: "slack-thread:C0AAWORK01:1794996900.000100" },
  }, callFor("work"))) as DirectPage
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

  // The stable direct thread key comes from the direct_list page; its proof is the live server-side selected-page snapshot.
  const bareDmThread = "slack-thread:D0AAKAI001:1795065000.000400"
  const beforeListing = handlersWith(dmProvider)
  await assert.rejects(
    () => beforeListing["direct_thread_read"]!.run({ scope: {}, fields: { thread: bareDmThread } }, callFor("work")),
    /PERMISSION_DENIED: the thread D0AAKAI001:1795065000\.000400 is not the thread of an authorised direct event on the exact direct_list page/,
    "a direct thread key without a live selected page snapshot is refused",
  )
  const workDirect = (await dmTable["direct_list"]!.run({ source: "direct", since: SINCE }, callFor("work"))) as DirectPage
  const dmThread = workDirect.events.find((event) => event.thread === bareDmThread)?.thread
  assert.equal(dmThread, bareDmThread, "the direct_list page lists the threaded reply with its stable thread key")

  // `readDetail` calls `direct_thread_read` with `scope: {}` for unscoped `slack.direct.thread`.
  const directViaReadDetail = (await dmTable["direct_thread_read"]!.run({ scope: {}, fields: { thread: dmThread } }, callFor("work"))) as DirectPage
  assert.deepEqual(resultProblems(directViaReadDetail), [])
  assert.equal(directViaReadDetail.source, "direct")
  assert.equal(directViaReadDetail.scope, undefined)
  assert.equal(decodeBoundCursor(bindingOf("direct.thread", "work", undefined), directViaReadDetail.cursor).ok, true)
  assert.equal(directViaReadDetail.more, false)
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

  // `direct_thread_read` refuses a non-empty scope, malformed keys and unsupported legacy page proof.
  await assert.rejects(() => dmTable["direct_thread_read"]!.run({ scope: { channels: ["D0AAKAI001"] }, fields: { thread: dmThread } }, callFor("work")), /INPUT_INVALID:/)
  await assert.rejects(() => dmTable["direct_thread_read"]!.run({ fields: { thread: "not-a-thread" } }, callFor("work")), /INPUT_INVALID:/)
  await assert.rejects(() => dmTable["direct_thread_read"]!.run({ fields: { thread: `${bareDmThread}?p=legacy_handle` } }, callFor("work")), /INPUT_INVALID:/)

  // A detail page over the source's byte limit is refused, not cut.
  const hugeMessages = Array.from({ length: 24 }, (_, index) => ({
    ts: `1795065000.${String(500 + index).padStart(6, "0")}`,
    user: "U0AAKAI001",
    text: "a".repeat(4096),
    threadTs: "1795065000.000400",
  }))
  const hugeProvider = withProvider({
    search: async (_alias, input) =>
      input["query"] === "to:me"
        ? {
            messages: hugeMessages.map((item) => ({
              channel_id: "D0AAKAI001",
              message_ts: item.ts,
              thread_ts: "1795065000.000400",
              author_user_id: "U0AAKAI001",
              author_name: "Kai Mensah",
              content: "a".repeat(64),
            })),
          }
        : { messages: [] },
    readThread: async () => ({ messages: hugeMessages }),
  })
  const hugeTable = handlersWith(hugeProvider)
  const hugePage = (await hugeTable["direct_list"]!.run({ source: "direct", since: SINCE }, callFor("work"))) as DirectPage
  const hugeThread = hugePage.events.find((event) => event.thread !== null)?.thread
  assert.ok(typeof hugeThread === "string")
  await assert.rejects(
    () => hugeTable["direct_thread_read"]!.run({ scope: {}, fields: { thread: hugeThread } }, callFor("work")),
    /TOO_LARGE:.*slack\.direct/,
  )

  // Through the real register (with JSON Schema checks and account resolution), an empty scope with no configured
  // `events.channels` cannot expand `thread_read`, an explicit grant scope keeps it on `workspace`, and `direct_thread_read`
  // stays on `direct` while a non-empty scope is rejected by its schema.
  const plugin = await registered(dmProvider)
  try {
    await assert.rejects(
      () => plugin.call("thread_read", {
        account: "work",
        scope: {},
        fields: { thread: "slack-thread:C0AAWORK01:1794996900.000100" },
      }),
      /PERMISSION_DENIED:/,
    )
    const workspaceViaRegister = (await plugin.call("thread_read", {
      account: "work",
      scope: { channels: ["C0AAWORK01"] },
      fields: { thread: "slack-thread:C0AAWORK01:1794996900.000100" },
    })) as DirectPage
    assert.equal(workspaceViaRegister.source, "workspace")
    assert.deepEqual(workspaceViaRegister.scope, { channels: ["C0AAWORK01"] })

    const beforeDirect = plugin.asked.length
    const directPage = (await plugin.call("direct_list", { account: "work", source: "direct", since: SINCE })) as DirectPage
    assert.equal(directPage.source, "direct")
    const directAsk = plugin.asked.slice(beforeDirect).find((ask) => ask.action === "slack.direct_list")
    assert.notEqual((directAsk?.metadata as { readonly required?: unknown } | undefined)?.required, true)
    const thread = directPage.events.find((event) => event.thread !== null)?.thread
    assert.ok(typeof thread === "string")
    const beforeThread = plugin.asked.length
    const detail = (await plugin.call("direct_thread_read", { account: "work", scope: {}, fields: { thread } })) as DirectPage
    assert.equal(detail.source, "direct")
    const threadAsk = plugin.asked.slice(beforeThread).find((ask) => ask.action === "slack.direct_thread_read")
    assert.notEqual((threadAsk?.metadata as { readonly required?: unknown } | undefined)?.required, true)
  } finally {
    await plugin.dispose()
  }
})

test("direct_thread_read refuses keys without live snapshots and unsupported proof before search or thread reads", async () => {
  const base = createFakeProvider()
  const calls: string[] = []
  const provider: SlackProvider = {
    ...base,
    identity: async (alias, signal, sessionID) => {
      calls.push("identity")
      return base.identity(alias, signal, sessionID)
    },
    search: async (alias, input, signal, sessionID) => {
      calls.push("search")
      return base.search(alias, input, signal, sessionID)
    },
    readThread: async (alias, input, call) => {
      calls.push("readThread")
      return base.readThread(alias, input, call)
    },
  }
  const table = handlersWith(provider)
  for (const key of [
    "slack-thread:C0AAWORK01:1794996900.000100",
    "slack-thread:D0AAKAI001:1795065000.000400",
    "slack-thread:D0AAKAI001:1795066000.000100",
  ]) {
    await assert.rejects(
      () => table["direct_thread_read"]!.run({ scope: {}, fields: { thread: key } }, callFor("work")),
      /PERMISSION_DENIED: the thread .* is not the thread of an authorised direct event on the exact direct_list page/,
    )
  }
  assert.deepEqual(calls, ["identity", "identity", "identity"], "a key without a live snapshot reaches no search or thread read")
  await assert.rejects(
    () => table["direct_thread_read"]!.run({ scope: {}, fields: { thread: "slack-thread:D0AAKAI001:1795065000.000400?p=notbase64" } }, callFor("work")),
    /INPUT_INVALID:.*not a thread key this source wrote/,
  )
  assert.deepEqual(calls, ["identity", "identity", "identity"], "a legacy or malformed page proof reaches no provider operation at all")
})

test("direct_thread_read uses the exact selected page limit, cursor and byte budget", async () => {
  const rootTs = "1795066000.000100"
  const reply1 = "1795066001.000200"
  const reply2 = "1795066002.000300"
  const entry = (ts: string, text: string, threadTs?: string) => ({
    channel_id: "D0AAKAI001",
    message_ts: ts,
    ...(threadTs === undefined ? {} : { thread_ts: threadTs }),
    author_user_id: "U0AAKAI001",
    author_name: "Kai Mensah",
    content: text,
  })
  const messages = [
    entry(rootTs, "Root message."),
    entry(reply1, "First reply.", rootTs),
    entry(reply2, "Second reply.", rootTs),
  ]
  const provider = withProvider({
    search: async (_alias, input) => (input["query"] === "to:me" ? { messages } : { messages: [] }),
    readThread: async (_alias, input) => {
      assert.equal(input.channel_id, "D0AAKAI001")
      assert.equal(input.message_ts, rootTs)
      return {
        messages: [
          { ts: rootTs, user: "U0AAKAI001", name: "Kai Mensah", text: "Root message.", replies: 2 },
          { ts: reply1, user: "U0AAKAI001", name: "Kai Mensah", text: "First reply.", threadTs: rootTs },
          { ts: reply2, user: "U0AAKAI001", name: "Kai Mensah", text: "Second reply.", threadTs: rootTs },
        ],
      }
    },
  })
  const limitedTable = handlersWith(provider)

  // A limit-2 page selects only the root and the first reply; the second reply is refused by the direct thread detail.
  const limited = (await limitedTable["direct_list"]!.run({ source: "direct", since: SINCE, limit: 2 }, callFor("work"))) as DirectPage
  const limitedThread = limited.events.find((event) => event.external_id === `D0AAKAI001:${reply1}`)?.thread
  assert.ok(typeof limitedThread === "string")
  await assert.rejects(
    () => limitedTable["direct_thread_read"]!.run({ scope: {}, fields: { thread: limitedThread } }, callFor("work")),
    /PERMISSION_DENIED: the direct thread contains D0AAKAI001:1795066002\.000300, which is not an authorised direct event on the exact selected direct_list page/,
  )

  // A limit-3 page selects the whole thread and the detail answers it as one whole page.
  const wholeTable = handlersWith(provider)
  const whole = (await wholeTable["direct_list"]!.run({ source: "direct", since: SINCE, limit: 3 }, callFor("work"))) as DirectPage
  const wholeThread = whole.events.find((event) => event.external_id === `D0AAKAI001:${reply2}`)?.thread
  assert.ok(typeof wholeThread === "string")
  const page = (await wholeTable["direct_thread_read"]!.run({ scope: {}, fields: { thread: wholeThread } }, callFor("work"))) as DirectPage
  assert.deepEqual(page.events.map((event) => event.external_id), [`D0AAKAI001:${rootTs}`, `D0AAKAI001:${reply1}`, `D0AAKAI001:${reply2}`])
  assert.equal(page.more, false)

  // Cursor pages that exclude a message cannot authorise a thread detail containing that message.
  const cursorTable = handlersWith(provider)
  const first = (await cursorTable["direct_list"]!.run({ source: "direct", since: SINCE, limit: 1 }, callFor("work"))) as DirectPage
  const afterCursor = (await cursorTable["direct_list"]!.run({ source: "direct", since: SINCE, limit: 1, cursor: first.cursor }, callFor("work"))) as DirectPage
  const cursorThread = afterCursor.events.find((event) => event.external_id === `D0AAKAI001:${reply1}`)?.thread
  assert.ok(typeof cursorThread === "string")
  await assert.rejects(
    () => cursorTable["direct_thread_read"]!.run({ scope: {}, fields: { thread: cursorThread } }, callFor("work")),
    /PERMISSION_DENIED: the direct thread contains D0AAKAI001:1795066000\.000100, which is not an authorised direct event on the exact selected direct_list page/,
    "a cursor-excluded root is not admitted by a fresh window",
  )

  // A byte-budget page that excludes later replies refuses the thread rather than admitting them from a fresh search.
  const heavyText = "a".repeat(4000)
  const heavyRootTs = "1795066999.000100"
  const heavyItems = Array.from({ length: 20 }, (_, index) => entry(`1795067000.${String(100 + index).padStart(6, "0")}`, heavyText, heavyRootTs))
  const heavyAll = [entry(heavyRootTs, "Root message."), ...heavyItems]
  const heavy = withProvider({
    search: async (_alias, input) => (input["query"] === "to:me" ? { messages: heavyAll } : { messages: [] }),
    readThread: async () => ({
      messages: [
        { ts: heavyRootTs, user: "U0AAKAI001", name: "Kai Mensah", text: "Root message.", replies: 20 },
        ...heavyItems.map((item) => ({ ts: item.message_ts, user: "U0AAKAI001", name: "Kai Mensah", text: heavyText, threadTs: heavyRootTs })),
      ],
    }),
  })
  const heavyTable = handlersWith(heavy)
  const heavyPage = (await heavyTable["direct_list"]!.run({ source: "direct", since: SINCE, limit: 25 }, callFor("work"))) as DirectPage
  assert.ok(heavyPage.events.length < heavyAll.length, "the byte budget excluded later replies from the selected page")
  const heavyThread = heavyPage.events.find((event) => event.thread === `slack-thread:D0AAKAI001:${heavyRootTs}`)?.thread
  assert.equal(heavyThread, `slack-thread:D0AAKAI001:${heavyRootTs}`)
  await assert.rejects(
    () => heavyTable["direct_thread_read"]!.run({ scope: {}, fields: { thread: heavyThread } }, callFor("work")),
    /PERMISSION_DENIED: the direct thread contains D0AAKAI001:.*which is not an authorised direct event on the exact selected direct_list page/,
  )
})

test("direct_thread_read admits only exact thread membership on its selected page", async () => {
  const rootTs = "1795067000.000100"
  const otherRoot = "1795066500.000100"
  const replyTs = "1795067001.000200"
  const otherTs = "1795067002.000300"
  const items = [
    { channel_id: "D0AAKAI001", message_ts: rootTs, author_user_id: "U0AAKAI001", author_name: "Kai Mensah", content: "Thread root." },
    { channel_id: "D0AAKAI001", message_ts: replyTs, thread_ts: rootTs, author_user_id: "U0AAKAI001", author_name: "Kai Mensah", content: "Thread reply." },
    // Same channel and same selected page, but a different thread: its id must not be admitted as a member of this one.
    { channel_id: "D0AAKAI001", message_ts: otherTs, thread_ts: otherRoot, author_user_id: "U0AAKAI001", author_name: "Kai Mensah", content: "Other thread reply." },
  ]
  const provider = withProvider({
    search: async (_alias, input) => (input["query"] === "to:me" ? { messages: items } : { messages: [] }),
    readThread: async (_alias, input) => {
      assert.equal(input.message_ts, rootTs)
      return {
        messages: [
          { ts: rootTs, user: "U0AAKAI001", name: "Kai Mensah", text: "Thread root.", replies: 1 },
          { ts: replyTs, user: "U0AAKAI001", name: "Kai Mensah", text: "Thread reply.", threadTs: rootTs },
          { ts: otherTs, user: "U0AAKAI001", name: "Kai Mensah", text: "Other thread reply.", threadTs: rootTs },
        ],
      }
    },
  })
  const table = handlersWith(provider)
  const page = (await table["direct_list"]!.run({ source: "direct", since: SINCE }, callFor("work"))) as DirectPage
  const thread = page.events.find((event) => event.external_id === `D0AAKAI001:${replyTs}`)?.thread
  assert.ok(typeof thread === "string")
  await assert.rejects(
    () => table["direct_thread_read"]!.run({ scope: {}, fields: { thread } }, callFor("work")),
    /PERMISSION_DENIED: the direct thread contains D0AAKAI001:1795067002\.000300, which is not an authorised direct event on the exact selected direct_list page/,
    "an unrelated authorised direct event on the same page is not a member of this exact thread",
  )
})

test("thread_read selects only exact thread members and binds reply thread, channel and time", async () => {
  const provider = withProvider({
    readThread: async (_alias, input) => {
      assert.equal(input.channel_id, "C0AAWORK01")
      assert.equal(input.message_ts, "1794996900.000100")
      return {
        messages: [
          { ts: "1794996800.000100", user: "U0AAKAI001", name: "Kai Mensah", text: "Before the root.", threadTs: "1794996900.000100" },
          { ts: "1794996900.000100", user: "U0AAANA001", name: "Ana Silva", text: "Root message.", replies: 2 },
          { ts: "1794997860.000200", user: "U0AAKAI001", name: "Kai Mensah", text: "First reply.", threadTs: "1794996900.000100" },
          { ts: "1794997900.000300", user: "U0AALEE001", name: "Lee Park", text: "Another thread's reply.", threadTs: "1794990000.000100" },
        ],
      }
    },
  })
  const table = handlersWith(provider)
  const workspace = (await table["thread_read"]!.run({ scope: { channels: ["C0AAWORK01"] }, fields: { thread: "slack-thread:C0AAWORK01:1794996900.000100" } }, callFor("work"))) as DirectPage
  assert.deepEqual(
    workspace.events.map((event) => event.external_id),
    ["C0AAWORK01:1794996900.000100", "C0AAWORK01:1794997860.000200"],
    "only the root and replies bound to the requested thread and time are selected",
  )
  assert.equal(workspace.more, false)
})

test("direct_thread_read reconciles explicit Thread TS and original permalink evidence for roots and replies", async () => {
  const rootTs = "1795067000.000100"
  const replyTs = "1795067001.000200"
  const items = [
    { channel_id: "D0AAKAI001", message_ts: rootTs, author_user_id: "U0AAKAI001", author_name: "Kai Mensah", content: "Root message." },
    { channel_id: "D0AAKAI001", message_ts: replyTs, thread_ts: rootTs, author_user_id: "U0AAKAI001", author_name: "Kai Mensah", content: "Reply message." },
  ]
  const markdownFor = (replyLines: readonly string[]) =>
    channelPage({
      text: [
        "### Root",
        "- **From:** Kai Mensah (ID: U0AAKAI001)",
        `- **Message TS:** ${rootTs}`,
        "- **Permalink:** https://acme.slack.com/archives/D0AAKAI001/p1795067000000100",
        "- **Text:** Root message.",
        "---",
        "### Reply",
        "- **From:** Kai Mensah (ID: U0AAKAI001)",
        `- **Message TS:** ${replyTs}`,
        ...replyLines,
        "- **Text:** Reply message.",
      ].join("\n"),
    })
  const providerWithThread = (replyLines: readonly string[]): SlackProvider =>
    withProvider({
      search: async (_alias, input) => (input["query"] === "to:me" ? { messages: items } : { messages: [] }),
      readThread: async () => markdownFor(replyLines),
    })
  const validReply = [
    `- **Thread TS:** ${rootTs}`,
    `- **Permalink:** https://acme.slack.com/archives/D0AAKAI001/p1795067001000200?thread_ts=${rootTs}&cid=D0AAKAI001`,
  ]
  const validTable = handlersWith(providerWithThread(validReply))
  const validPage = (await validTable["direct_list"]!.run({ source: "direct", since: SINCE }, callFor("work"))) as DirectPage
  const validThread = validPage.events.find((event) => event.external_id === `D0AAKAI001:${replyTs}`)?.thread
  assert.equal(validThread, `slack-thread:D0AAKAI001:${rootTs}`)
  const validDetail = (await validTable["direct_thread_read"]!.run({ scope: {}, fields: { thread: validThread } }, callFor("work"))) as DirectPage
  assert.deepEqual(validDetail.events.map((event) => event.external_id), [`D0AAKAI001:${rootTs}`, `D0AAKAI001:${replyTs}`])

  for (const scenario of [
    {
      name: "explicit Thread TS matches but permalink names another parent",
      lines: [`- **Thread TS:** ${rootTs}`, "- **Permalink:** https://acme.slack.com/archives/D0AAKAI001/p1795067001000200?thread_ts=1795060000.000100&cid=D0AAKAI001"],
    },
    {
      name: "non-root reply has a top-level permalink with no thread identity",
      lines: ["- **Permalink:** https://acme.slack.com/archives/D0AAKAI001/p1795067001000200"],
    },
    {
      name: "non-root reply has a top-level permalink and explicit Thread TS",
      lines: [`- **Thread TS:** ${rootTs}`, "- **Permalink:** https://acme.slack.com/archives/D0AAKAI001/p1795067001000200"],
    },
    { name: "non-root reply has no linkage at all", lines: [] },
  ]) {
    const table = handlersWith(providerWithThread(scenario.lines))
    const page = (await table["direct_list"]!.run({ source: "direct", since: SINCE }, callFor("work"))) as DirectPage
    const thread = page.events.find((event) => event.external_id === `D0AAKAI001:${replyTs}`)?.thread
    assert.equal(thread, `slack-thread:D0AAKAI001:${rootTs}`)
    await assert.rejects(
      () => table["direct_thread_read"]!.run({ scope: {}, fields: { thread } }, callFor("work")),
      /PERMISSION_DENIED: the direct thread is missing D0AAKAI001:1795067001\.000200, which is an authorised direct event on the exact selected direct_list page/,
      scenario.name,
    )
  }
})

test("thread_read refuses an incomplete thread when the page budget is exhausted with a remaining cursor", async () => {
  let calls = 0
  const provider = withProvider({
    readThread: async (_alias, input) => {
      calls += 1
      assert.equal(input.channel_id, "C0AAWORK01")
      return {
        messages: [{ ts: "1794996900.000100", user: "U0AAANA001", name: "Ana Silva", text: `Page ${calls}.` }],
        next: "more-pages",
      }
    },
  })
  const table = handlersWith(provider)
  await assert.rejects(
    () => table["thread_read"]!.run({ scope: { channels: ["C0AAWORK01"] }, fields: { thread: "slack-thread:C0AAWORK01:1794996900.000100" } }, callFor("work")),
    /TOO_LARGE: the thread has more messages than one detail read takes/,
    "a detail page is whole or refused, never an incomplete final page with an unusable cursor",
  )
  assert.equal(calls, 3, "the bounded page budget is still enforced before refusing")
})

test("direct_thread_read refuses unknown keys and stale snapshots before any thread read", async () => {
  let clock = 1_000_000
  const base = createFakeProvider()
  let reads = 0
  const provider: SlackProvider = {
    ...base,
    readThread: async (alias, input, call) => {
      reads += 1
      return base.readThread(alias, input, call)
    },
  }
  const table = handlersWith(provider, [], undefined, undefined, undefined, undefined, () => clock)
  const page = (await table["direct_list"]!.run({ source: "direct", since: SINCE }, callFor("work"))) as DirectPage
  const thread = page.events.find((event) => event.external_id === "D0AAKAI001:1795065120.000500")?.thread
  assert.ok(typeof thread === "string")
  const positive = (await table["direct_thread_read"]!.run({ scope: {}, fields: { thread } }, callFor("work"))) as DirectPage
  assert.equal(positive.events.length, 2)
  assert.equal(reads, 1)

  // An edited root timestamp or another channel key has no live selected page snapshot.
  await assert.rejects(
    () => table["direct_thread_read"]!.run({ scope: {}, fields: { thread: "slack-thread:D0AAKAI001:1795065001.000100" } }, callFor("work")),
    /PERMISSION_DENIED: the thread D0AAKAI001:1795065001\.000100 is not the thread of an authorised direct event on the exact direct_list page/,
  )
  await assert.rejects(
    () => table["direct_thread_read"]!.run({ scope: {}, fields: { thread: "slack-thread:C0AAWORK01:1794996900.000100" } }, callFor("work")),
    /PERMISSION_DENIED: the thread C0AAWORK01:1794996900\.000100 is not the thread of an authorised direct event on the exact direct_list page/,
  )
  // A stale snapshot expires and is refused before any thread read.
  clock += DIRECT_PAGE_TTL_MS + 1
  await assert.rejects(
    () => table["direct_thread_read"]!.run({ scope: {}, fields: { thread } }, callFor("work")),
    /PERMISSION_DENIED: the thread D0AAKAI001:1795065000\.000400 is not the thread of an authorised direct event on the exact direct_list page/,
  )
  assert.equal(reads, 1, "unknown and stale keys never reach the provider thread read")
})

test("direct_thread_read refuses a stored snapshot under another account, user, reauthorisation or session", async () => {
  const base = createFakeProvider()
  let reads = 0
  const { provider, state } = withMutableWorkAuth({
    ...base,
    readThread: async (alias, input, call) => {
      reads += 1
      return base.readThread(alias, input, call)
    },
  })
  const table = handlersWith(provider)
  const page = (await table["direct_list"]!.run({ source: "direct", since: SINCE }, callFor("work"))) as DirectPage
  const thread = page.events.find((event) => event.external_id === "D0AAKAI001:1795065120.000500")?.thread
  assert.ok(typeof thread === "string")

  await assert.rejects(
    () => table["direct_thread_read"]!.run({ scope: {}, fields: { thread } }, callFor("personal")),
    /PERMISSION_DENIED: the thread D0AAKAI001:1795065000\.000400 is not the thread of an authorised direct event on the exact direct_list page/,
    "the same thread key is not valid under another account alias",
  )
  state.userId = "U0AAKAI001"
  await assert.rejects(
    () => table["direct_thread_read"]!.run({ scope: {}, fields: { thread } }, callFor("work")),
    /PERMISSION_DENIED: the thread D0AAKAI001:1795065000\.000400 is not the thread of an authorised direct event on the exact direct_list page/,
    "the same alias reauthorised as another Slack user cannot replay the stored page snapshot",
  )
  state.userId = "U0AAANA001"
  state.credentialID = "cred-work-reauth"
  await assert.rejects(
    () => table["direct_thread_read"]!.run({ scope: {}, fields: { thread } }, callFor("work")),
    /PERMISSION_DENIED: the thread D0AAKAI001:1795065000\.000400 is not the thread of an authorised direct event on the exact direct_list page/,
    "same-user reauthorisation with a new credential generation cannot revive the earlier snapshot",
  )
  state.credentialID = "cred-work"
  state.credentialRevision = "rev-work-reauth"
  await assert.rejects(
    () => table["direct_thread_read"]!.run({ scope: {}, fields: { thread } }, callFor("work")),
    /PERMISSION_DENIED: the thread D0AAKAI001:1795065000\.000400 is not the thread of an authorised direct event on the exact direct_list page/,
    "same-user reauthorisation with a changed trusted revision cannot revive the earlier snapshot",
  )
  state.credentialRevision = "rev-work"
  await assert.rejects(
    () => table["direct_thread_read"]!.run({ scope: {}, fields: { thread } }, callFor("work", { sessionID: "ses_other" })),
    /PERMISSION_DENIED: the thread D0AAKAI001:1795065000\.000400 is not the thread of an authorised direct event on the exact direct_list page/,
    "another session cannot replay the stored page snapshot",
  )
  assert.equal(reads, 0, "a replayed snapshot reaches no provider thread read")
})

test("direct_list keeps overlapping poll thread keys and event hashes stable without random handles", async () => {
  const rootTs = "1795081000.000400"
  const replyTs = "1795081200.000500"
  const messages = [
    { channel_id: "D0AAKAI001", message_ts: replyTs, thread_ts: rootTs, author_user_id: "U0AAKAI001", author_name: "Kai Mensah", content: "Following up in the direct thread." },
  ]
  const provider = withProvider({
    search: async (_alias, input) => (input["query"] === "to:me" ? { messages } : { messages: [] }),
  })
  const table = handlersWith(provider)
  const first = (await table["direct_list"]!.run({ source: "direct", since: SINCE }, callFor("work"))) as DirectPage
  const firstEvent = first.events.find((event) => event.external_id === `D0AAKAI001:${replyTs}`)
  assert.ok(firstEvent !== undefined)
  assert.equal(firstEvent.thread, `slack-thread:D0AAKAI001:${rootTs}`)
  const second = (await table["direct_list"]!.run({ source: "direct", since: SINCE, cursor: first.cursor }, callFor("work"))) as DirectPage
  const secondEvent = second.events.find((event) => event.external_id === `D0AAKAI001:${replyTs}`)
  assert.ok(secondEvent !== undefined, "the unchanged overlapping poll still lists the thread reply")
  assert.equal(secondEvent.thread, firstEvent.thread, "the stable thread key is unchanged across overlapping polls")
  assert.equal(secondEvent.hash, firstEvent.hash, "the unchanged event hash is stable across overlapping polls")

  const freshTable = handlersWith(provider)
  const fresh = (await freshTable["direct_list"]!.run({ source: "direct", since: SINCE }, callFor("work"))) as DirectPage
  const freshEvent = fresh.events.find((event) => event.external_id === `D0AAKAI001:${replyTs}`)
  assert.ok(freshEvent !== undefined)
  assert.equal(freshEvent.thread, firstEvent.thread, "a fresh page store mints no handle into the thread key")
  assert.equal(freshEvent.hash, firstEvent.hash, "a fresh page store uses the same event hash")

  const personal = (await table["direct_list"]!.run({ source: "direct", since: SINCE }, callFor("personal"))) as DirectPage
  const personalEvent = personal.events.find((event) => event.external_id === `D0AAKAI001:${replyTs}`)
  assert.ok(personalEvent !== undefined)
  assert.equal(personalEvent.thread, firstEvent.thread, "the thread key is stable and carries no account-random handle")
  assert.notEqual(personalEvent.hash, firstEvent.hash, "the event hash still binds its account")
})

test("direct_list keeps distinct immutable page snapshots for simultaneous pages", async () => {
  const rootTs = "1795081000.000400"
  const reply1 = "1795081200.000500"
  const reply2 = "1795081300.000600"
  const entry = (ts: string, text: string, threadTs?: string) => ({
    channel_id: "D0AAKAI001",
    message_ts: ts,
    ...(threadTs === undefined ? {} : { thread_ts: threadTs }),
    author_user_id: "U0AAKAI001",
    author_name: "Kai Mensah",
    content: text,
  })
  const items = [entry(rootTs, "Root message."), entry(reply1, "First reply.", rootTs), entry(reply2, "Second reply.", rootTs)]
  const rootMessage = { ts: rootTs, user: "U0AAKAI001", name: "Kai Mensah", text: "Root message.", replies: 2 }
  const reply1Message = { ts: reply1, user: "U0AAKAI001", name: "Kai Mensah", text: "First reply.", threadTs: rootTs }
  const reply2Message = { ts: reply2, user: "U0AAANA001", name: "Ana Silva", text: "Second reply.", threadTs: rootTs }
  let detailMessages = [rootMessage, reply1Message]
  const base = createFakeProvider()
  const provider: SlackProvider = {
    ...base,
    search: async (_alias, input) => (input["query"] === "to:me" ? { messages: items } : { messages: [] }),
    readThread: async () => ({ messages: detailMessages }),
  }
  const table = handlersWith(provider)
  const narrow = (await table["direct_list"]!.run({ source: "direct", since: SINCE, limit: 2 }, callFor("work"))) as DirectPage
  const wide = (await table["direct_list"]!.run({ source: "direct", since: SINCE, limit: 3 }, callFor("work"))) as DirectPage
  assert.deepEqual(narrow.events.map((event) => event.external_id), [`D0AAKAI001:${rootTs}`, `D0AAKAI001:${reply1}`])
  assert.deepEqual(wide.events.map((event) => event.external_id), [`D0AAKAI001:${rootTs}`, `D0AAKAI001:${reply1}`, `D0AAKAI001:${reply2}`])
  const thread = narrow.events.find((event) => event.external_id === `D0AAKAI001:${reply1}`)?.thread
  assert.equal(thread, `slack-thread:D0AAKAI001:${rootTs}`)
  assert.equal(wide.events.find((event) => event.external_id === `D0AAKAI001:${reply1}`)?.thread, `slack-thread:D0AAKAI001:${rootTs}`)
  assert.equal(narrow.events[0]!.hash, wide.events[0]!.hash, "the same event hash is stable across simultaneous selected pages")

  // The wider page does not overwrite the earlier page's immutable snapshot.
  detailMessages = [rootMessage, reply1Message]
  const narrowDetail = (await table["direct_thread_read"]!.run({ scope: {}, fields: { thread } }, callFor("work"))) as DirectPage
  assert.deepEqual(narrowDetail.events.map((event) => event.external_id), [`D0AAKAI001:${rootTs}`, `D0AAKAI001:${reply1}`])
  detailMessages = [rootMessage, reply1Message, reply2Message]
  const wideDetail = (await table["direct_thread_read"]!.run({ scope: {}, fields: { thread } }, callFor("work"))) as DirectPage
  assert.deepEqual(wideDetail.events.map((event) => event.external_id), [`D0AAKAI001:${rootTs}`, `D0AAKAI001:${reply1}`, `D0AAKAI001:${reply2}`])
})

test("direct_thread_read pins originating snapshots at entry against new membership during the read", async () => {
  const rootTs = "1795081000.000400"
  const reply1 = "1795081200.000500"
  const reply2 = "1795081300.000600"
  const entry = (ts: string, text: string, threadTs?: string) => ({
    channel_id: "D0AAKAI001",
    message_ts: ts,
    ...(threadTs === undefined ? {} : { thread_ts: threadTs }),
    author_user_id: "U0AAKAI001",
    author_name: "Kai Mensah",
    content: text,
  })
  const items = [entry(rootTs, "Root message."), entry(reply1, "First reply.", rootTs), entry(reply2, "Second reply.", rootTs)]
  const rootMessage = { ts: rootTs, user: "U0AAKAI001", name: "Kai Mensah", text: "Root message.", replies: 2 }
  const reply1Message = { ts: reply1, user: "U0AAKAI001", name: "Kai Mensah", text: "First reply.", threadTs: rootTs }
  const reply2Message = { ts: reply2, user: "U0AAANA001", name: "Ana Silva", text: "Second reply.", threadTs: rootTs }
  let detailMessages = [rootMessage, reply1Message, reply2Message]
  let readStartedResolve!: () => void
  const readStarted = new Promise<void>((resolve) => {
    readStartedResolve = resolve
  })
  let releaseResolve!: () => void
  const release = new Promise<void>((resolve) => {
    releaseResolve = resolve
  })
  const base = createFakeProvider()
  const provider: SlackProvider = {
    ...base,
    search: async (_alias, input) => (input["query"] === "to:me" ? { messages: items } : { messages: [] }),
    readThread: async () => {
      readStartedResolve()
      await release
      return { messages: detailMessages }
    },
  }
  const table = handlersWith(provider)
  const narrow = (await table["direct_list"]!.run({ source: "direct", since: SINCE, limit: 2 }, callFor("work"))) as DirectPage
  const thread = narrow.events.find((event) => event.external_id === `D0AAKAI001:${reply1}`)?.thread
  assert.ok(typeof thread === "string")

  const outstanding = table["direct_thread_read"]!.run({ scope: {}, fields: { thread } }, callFor("work"))
  await readStarted
  // A wider page appears while the detail read is outstanding; it must not authorise its new membership for this read.
  const wider = (await table["direct_list"]!.run({ source: "direct", since: SINCE, limit: 3 }, callFor("work"))) as DirectPage
  assert.deepEqual(wider.events.map((event) => event.external_id), [`D0AAKAI001:${rootTs}`, `D0AAKAI001:${reply1}`, `D0AAKAI001:${reply2}`])
  releaseResolve()
  await assert.rejects(
    outstanding,
    /PERMISSION_DENIED: the direct thread contains D0AAKAI001:1795081300\.000600, which is not an authorised direct event on the exact selected direct_list page/,
    "the pinned entry snapshot, not a snapshot registered during the read, controls membership",
  )

  // The pinned earlier snapshot still authorises its own exact membership afterward.
  detailMessages = [rootMessage, reply1Message]
  const narrowDetail = (await table["direct_thread_read"]!.run({ scope: {}, fields: { thread } }, callFor("work"))) as DirectPage
  assert.deepEqual(narrowDetail.events.map((event) => event.external_id), [`D0AAKAI001:${rootTs}`, `D0AAKAI001:${reply1}`])
})

test("direct_list refuses a sign-in path without a trusted credential revision", async () => {
  const base = createFakeProvider()
  const provider: SlackProvider = {
    ...base,
    identity: async (alias, signal, sessionID) => {
      const { credentialRevision: _ignored, ...identity } = await base.identity(alias, signal, sessionID)
      return identity
    },
    accounts: async (alias, signal, sessionID) => {
      const accounts = await base.accounts(alias, signal, sessionID)
      return accounts.map((account) => {
        const { credentialRevision: _ignored, ...rest } = account
        const { credentialRevision: _identityIgnored, ...identity } = rest.identity
        return { ...rest, identity }
      })
    },
  }
  const table = handlersWith(provider)
  await assert.rejects(
    () => table["direct_list"]!.run({ source: "direct", since: SINCE }, callFor("work")),
    /UNAVAILABLE: the account "work" sign-in path cannot establish a trusted credential revision for direct_list and direct_thread_read/,
    "an alias or connection id alone is not accepted as a credential generation",
  )
})

test("direct_list revalidates binding and revocation after async search before delivery", async () => {
  const scenarios = [
    {
      name: "same-user credential generation change",
      mutate: (state: MutableWorkAuth) => {
        state.credentialID = "cred-work-reauth"
      },
      expected: /PERMISSION_DENIED: the Slack sign-in, session or credential generation changed during the direct read/,
    },
    {
      name: "same-user trusted revision change",
      mutate: (state: MutableWorkAuth) => {
        state.credentialRevision = "rev-work-reauth"
      },
      expected: /PERMISSION_DENIED: the Slack sign-in, session or credential generation changed during the direct read/,
    },
    {
      name: "revocation",
      mutate: (state: MutableWorkAuth) => {
        state.revoked = true
      },
      expected: /NEEDS_SIGN_IN:/,
    },
  ]
  for (const scenario of scenarios) {
    const base = createFakeProvider()
    let armed = true
    const { provider, state } = withMutableWorkAuth({
      ...base,
      search: async (alias, input, signal, sessionID) => {
        const answer = await base.search(alias, input, signal, sessionID)
        if (armed) {
          armed = false
          scenario.mutate(state)
        }
        return answer
      },
    })
    const table = handlersWith(provider)
    await assert.rejects(() => table["direct_list"]!.run({ source: "direct", since: SINCE }, callFor("work")), scenario.expected, scenario.name)
  }
})

test("direct_thread_read revalidates binding and revocation after async thread read", async () => {
  const scenarios = [
    {
      name: "same-user credential generation change",
      mutate: (state: MutableWorkAuth) => {
        state.credentialID = "cred-work-reauth"
      },
      expected: /PERMISSION_DENIED: the Slack sign-in, session or credential generation changed during the thread read/,
    },
    {
      name: "same-user trusted revision change",
      mutate: (state: MutableWorkAuth) => {
        state.credentialRevision = "rev-work-reauth"
      },
      expected: /PERMISSION_DENIED: the Slack sign-in, session or credential generation changed during the thread read/,
    },
    {
      name: "another Slack user",
      mutate: (state: MutableWorkAuth) => {
        state.userId = "U0AAKAI001"
      },
      expected: /PERMISSION_DENIED: the Slack sign-in, session or credential generation changed during the thread read/,
    },
    {
      name: "revocation",
      mutate: (state: MutableWorkAuth) => {
        state.revoked = true
      },
      expected: /NEEDS_SIGN_IN:/,
    },
  ]
  for (const scenario of scenarios) {
    const base = createFakeProvider()
    let armed = false
    const { provider, state } = withMutableWorkAuth({
      ...base,
      readThread: async (alias, input, call) => {
        const answer = await base.readThread(alias, input, call)
        if (armed) scenario.mutate(state)
        return answer
      },
    })
    const table = handlersWith(provider)
    const page = (await table["direct_list"]!.run({ source: "direct", since: SINCE }, callFor("work"))) as DirectPage
    const thread = page.events.find((event) => event.external_id === "D0AAKAI001:1795065120.000500")?.thread
    assert.ok(typeof thread === "string")
    armed = true
    await assert.rejects(() => table["direct_thread_read"]!.run({ scope: {}, fields: { thread } }, callFor("work")), scenario.expected, scenario.name)
  }
})

test("direct_thread_read refuses snapshot expiry or eviction after async thread read", async () => {
  // Expiry after the thread read but before the post-read snapshot recheck.
  let clock = 2_000_000
  const base = createFakeProvider()
  const expiryProvider: SlackProvider = {
    ...base,
    readThread: async (alias, input, call) => {
      const answer = await base.readThread(alias, input, call)
      clock += DIRECT_PAGE_TTL_MS + 1
      return answer
    },
  }
  const expiryTable = handlersWith(expiryProvider, [], undefined, undefined, undefined, undefined, () => clock)
  const expiryPage = (await expiryTable["direct_list"]!.run({ source: "direct", since: SINCE }, callFor("work"))) as DirectPage
  const expiryThread = expiryPage.events.find((event) => event.external_id === "D0AAKAI001:1795065120.000500")?.thread
  assert.ok(typeof expiryThread === "string")
  await assert.rejects(
    () => expiryTable["direct_thread_read"]!.run({ scope: {}, fields: { thread: expiryThread } }, callFor("work")),
    /PERMISSION_DENIED: the thread D0AAKAI001:1795065000\.000400 is not the thread of an authorised direct event on the exact direct_list page/,
    "a snapshot that expires during the async thread read is refused before delivery",
  )

  // Eviction by concurrent selected pages during the thread read.
  const evictionBase = createFakeProvider()
  let evicting = false
  const evictionMessages = [
    { channel_id: "G0AAGRP001", message_ts: "1795099999.000100", thread_ts: "1795099900.000100", author_user_id: "U0AAKAI001", author_name: "Kai Mensah", content: "Eviction page thread." },
  ]
  let evictionTable: ReturnType<typeof handlersWith>
  const evictionProvider: SlackProvider = {
    ...evictionBase,
    search: async (alias, input, signal, sessionID) => {
      if (!evicting) return evictionBase.search(alias, input, signal, sessionID)
      return input["query"] === "to:me" ? { messages: evictionMessages } : { messages: [] }
    },
    readThread: async (alias, input, call) => {
      evicting = true
      try {
        for (let index = 0; index < DIRECT_PAGE_MAX_PAGES; index++) {
          await evictionTable["direct_list"]!.run({ source: "direct", since: SINCE }, callFor("work"))
        }
      } finally {
        evicting = false
      }
      return evictionBase.readThread(alias, input, call)
    },
  }
  evictionTable = handlersWith(evictionProvider)
  const evictionPage = (await evictionTable["direct_list"]!.run({ source: "direct", since: SINCE }, callFor("work"))) as DirectPage
  const evictionThread = evictionPage.events.find((event) => event.external_id === "D0AAKAI001:1795065120.000500")?.thread
  assert.ok(typeof evictionThread === "string")
  await assert.rejects(
    () => evictionTable["direct_thread_read"]!.run({ scope: {}, fields: { thread: evictionThread } }, callFor("work")),
    /PERMISSION_DENIED: the thread D0AAKAI001:1795065000\.000400 is not the thread of an authorised direct event on the exact direct_list page/,
    "a snapshot evicted during the async thread read is refused before delivery",
  )
})

test("direct_thread_read refuses partial or empty detail when authorised messages are missing", async () => {
  const rootTs = "1795065000.000400"
  const replyTs = "1795065120.000500"
  const rootMessage = { ts: rootTs, user: "U0AAKAI001", name: "Kai Mensah", text: "No open incidents. Ping me if the queue backs up.", replies: 1 }
  const replyMessage = { ts: replyTs, user: "U0AAANA001", name: "Ana Silva", text: "Thanks Kai, all clear on my side.", threadTs: rootTs }
  let messages = [rootMessage, replyMessage]
  const base = createFakeProvider()
  const provider: SlackProvider = {
    ...base,
    readThread: async () => ({ messages }),
  }
  const table = handlersWith(provider)
  const page = (await table["direct_list"]!.run({ source: "direct", since: SINCE }, callFor("work"))) as DirectPage
  const thread = page.events.find((event) => event.external_id === `D0AAKAI001:${replyTs}`)?.thread
  assert.ok(typeof thread === "string")

  messages = [rootMessage]
  await assert.rejects(
    () => table["direct_thread_read"]!.run({ scope: {}, fields: { thread } }, callFor("work")),
    /PERMISSION_DENIED: the direct thread is missing D0AAKAI001:1795065120\.000500, which is an authorised direct event on the exact selected direct_list page, so no partial direct thread is returned/,
    "a detail missing an authorised reply is refused whole rather than returned partially",
  )
  messages = []
  await assert.rejects(
    () => table["direct_thread_read"]!.run({ scope: {}, fields: { thread } }, callFor("work")),
    /PERMISSION_DENIED: the direct thread is missing D0AAKAI001:1795065000\.000400, which is an authorised direct event/,
    "an empty detail is refused rather than returning an empty success",
  )
  messages = [replyMessage]
  await assert.rejects(
    () => table["direct_thread_read"]!.run({ scope: {}, fields: { thread } }, callFor("work")),
    /PERMISSION_DENIED: the direct thread is missing D0AAKAI001:1795065000\.000400, which is an authorised direct event/,
    "a detail missing the authorised root is refused whole",
  )
})

test("thread_read refuses the whole thread when detail screening finds a secret", async () => {
  const provider = withProvider({
    readThread: async () => ({
      messages: [
        { ts: "1794996900.000100", user: "U0AAANA001", name: "Ana Silva", text: "Safe root.", replies: 1 },
        { ts: "1794997860.000200", user: "U0AAKAI001", name: "Kai Mensah", text: `the key is token: ${FAKE_TOKEN}`, threadTs: "1794996900.000100" },
      ],
    }),
  })
  const table = handlersWith(provider)
  await assert.rejects(
    () => table["thread_read"]!.run({ scope: { channels: ["C0AAWORK01"] }, fields: { thread: "slack-thread:C0AAWORK01:1794996900.000100" } }, callFor("work")),
    /PERMISSION_DENIED: the thread contains a message holding a secret, so no part of the thread is returned/,
    "a secret during detail screening refuses the whole thread rather than returning a partial page",
  )
})

test("direct_thread_read refuses the whole thread when detail screening finds a secret", async () => {
  const rootTs = "1795065000.000400"
  const replyTs = "1795065120.000500"
  const safeItems = [
    { channel_id: "D0AAKAI001", message_ts: rootTs, author_user_id: "U0AAKAI001", author_name: "Kai Mensah", content: "Safe direct root." },
    { channel_id: "D0AAKAI001", message_ts: replyTs, thread_ts: rootTs, author_user_id: "U0AAANA001", author_name: "Ana Silva", content: "Safe direct reply." },
  ]
  const provider = withProvider({
    search: async (_alias, input) => (input["query"] === "to:me" ? { messages: safeItems } : { messages: [] }),
    readThread: async () => ({
      messages: [
        { ts: rootTs, user: "U0AAKAI001", name: "Kai Mensah", text: "Safe direct root.", replies: 1 },
        { ts: replyTs, user: "U0AAANA001", name: "Ana Silva", text: `direct reply token: ${FAKE_TOKEN}`, threadTs: rootTs },
      ],
    }),
  })
  const table = handlersWith(provider)
  const page = (await table["direct_list"]!.run({ source: "direct", since: SINCE }, callFor("work"))) as DirectPage
  const thread = page.events.find((event) => event.external_id === `D0AAKAI001:${replyTs}`)?.thread
  assert.ok(typeof thread === "string")
  await assert.rejects(
    () => table["direct_thread_read"]!.run({ scope: {}, fields: { thread } }, callFor("work")),
    /PERMISSION_DENIED: the thread contains a message holding a secret, so no part of the thread is returned/,
    "a secret during direct detail screening refuses the whole thread rather than returning a partial page",
  )
})
