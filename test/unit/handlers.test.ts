/**
 * The handlers, driven through the real handler table over the synthetic workspaces.
 *
 * Each test runs the handler a door would run: its own input and a `MethodCall` with a resolved account. An observable
 * answer is asserted, never a call the test invented.
 */
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, test } from "node:test"
import type { AgentLike, PermissionRule } from "@we-the-rebel-alliance/plugin-contract/access"
import { act, type ActHost } from "@we-the-rebel-alliance/plugin-contract/act"
import { manifestHash } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { register, type RegisterContext } from "@we-the-rebel-alliance/plugin-contract/register"
import { DEFAULT_SCOPES, READ_SCOPES } from "../../src/defaults.ts"
import { failure } from "../../src/errors.ts"
import { channelPage } from "../../src/handlers/messages.ts"
import { statusText } from "../../src/handlers/status.ts"
import { manifest, packageName, version } from "../../src/manifest.ts"
import { OAUTH_PORT_ENV, OAUTH_REDIRECT_ENV, readOptions } from "../../src/options.ts"
import type { SlackProvider } from "../../src/provider/types.ts"
import { callFor, fakeTable, handlersWith, recordingBus, testAccountEvents } from "../support/context.ts"
import { createFakeProvider, WORK } from "../support/fake.ts"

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

const SINCE = "2026-11-17T00:00:00Z"
const WORK_SCOPE = { channels: ["C0AAWORK01"] }
const WORK_CHANNELS_SCOPE = { channels: ["C0AAWORK01", "G0AAWORK02"] }
const WORK_THREAD = "slack-thread:C0AAWORK01:1794996900.000100"
const WORK_MENTION_FOR_ALIAS = "https://acme.slack.com/archives/C0AAWORK01/p1795081200000500"
/** A token-shaped fake, assembled at runtime so no file in the repository carries a credential-shaped literal. */
const FAKE_TOKEN = ["9f8e7d6c5b4a39", "281706f5e4d3c2b1a0"].join("")
const PERSONAL_THREAD = "slack-thread:D0BBROWAN1:1794942300.000100"

const run = (method: string, input: Readonly<Record<string, unknown>>, account = "work") => fakeTable()[method]!.run(input, callFor(account))

/** A provider that delegates to the fake, replacing one method. */
function withProvider(change: Partial<SlackProvider>): SlackProvider {
  return { ...createFakeProvider(), ...change }
}

test("events_list lists the confirmed channels oldest first, as contract events", async () => {
  const page = (await run("events_list", { source: "workspace", since: SINCE, scope: WORK_SCOPE })) as {
    source: string
    account: string
    owner: { id: string; label: string }
    events: { external_id: string; occurred_at: string; url: string | null; hash: string; labels: string[] }[]
    cursor: string
    more: boolean
    trust: string
    plugin: string
    asOf: string
  }
  assert.equal(page.source, "workspace")
  assert.equal(page.account, "work")
  assert.equal(page.trust, "untrusted")
  assert.equal(page.plugin, "@we-the-rebel-alliance/slack-plugin")
  assert.equal(page.owner.id, "slack:U0AAANA001")
  assert.deepEqual(page.events.map((event) => event.external_id), ["C0AAWORK01:1794996900.000100", "C0AAWORK01:1794997860.000200", "C0AAWORK01:1795075200.000300"])
  for (const event of page.events) assert.match(event.hash, /^sha256:[0-9a-f]{64}$/)
  assert.match(page.events[0]!.occurred_at, /^2026-11-18T/)
  assert.equal(page.more, false)
  assert.ok(page.cursor.length > 0)
})

test("events_list advances its cursor and refuses a cursor from another account", async () => {
  const table = fakeTable()
  const first = (await table["events_list"]!.run({ source: "workspace", since: SINCE, scope: WORK_SCOPE }, callFor("work"))) as { cursor: string }
  const next = (await table["events_list"]!.run({ source: "workspace", since: SINCE, scope: WORK_SCOPE, cursor: first.cursor }, callFor("work"))) as { events: unknown[]; more: boolean }
  assert.equal(next.events.length, 0)
  assert.equal(next.more, false)
  await assert.rejects(() => table["events_list"]!.run({ source: "workspace", since: SINCE, scope: WORK_SCOPE, cursor: first.cursor }, callFor("personal")), /CURSOR_INVALID:/)
})

test("events_list never skips a same-timestamp event across a page boundary", async () => {
  // Slack's ts is the message id and is unique within a channel, and an event's external id is `<channel>:<ts>`, so two
  // messages at one ts in one channel would share an external id and the contract forbids it. A same-ts tie can only be
  // between channels, and this page cut falls between them: the first page consumes the first channel's event only.
  const tie = "1795000000.000100"
  const provider = withProvider({
    readChannel: async (_alias, input) => {
      if (input.channel_id === "C0AAWORK01") return { messages: [{ ts: tie, user: "U0AAKAI001", name: "Kai Mensah", text: "first in the tie" }] }
      if (input.channel_id === "G0AAWORK02") return { messages: [{ ts: tie, user: "U0AAKAI001", name: "Kai Mensah", text: "second in the tie" }] }
      return { messages: [] }
    },
  })
  const table = handlersWith(provider)
  const read = (input: Readonly<Record<string, unknown>>) =>
    table["events_list"]!.run({ source: "workspace", since: SINCE, scope: WORK_CHANNELS_SCOPE, limit: 1, ...input }, callFor("work")) as Promise<{
      events: { external_id: string; occurred_at: string }[]
      cursor: string
      more: boolean
    }>
  const first = await read({})
  assert.deepEqual(first.events.map((event) => event.external_id), ["C0AAWORK01:1795000000.000100"])
  assert.equal(first.more, true)
  const second = await read({ cursor: first.cursor })
  assert.deepEqual(second.events.map((event) => event.external_id), ["G0AAWORK02:1795000000.000100"])
  assert.equal(second.events[0]!.occurred_at, first.events[0]!.occurred_at)
  assert.equal(second.more, false)
  const third = await read({ cursor: second.cursor })
  assert.deepEqual(third.events, [])
})

test("events_list keeps its since filter across every cursor page and repeats no event", async () => {
  // The provider pages two messages at a time, so `C0AAWORK01` has a full first page and a later page with one more;
  // the read asks for one event per page and keeps `since` and the scope on every call, as a consumer does.
  const paged = createFakeProvider()
  const provider = withProvider({
    readChannel: async (alias, input, call) => paged.readChannel(alias, { ...input, limit: 2 }, call),
  })
  const table = handlersWith(provider)
  const run = (input: Readonly<Record<string, unknown>>) => table["events_list"]!.run({ source: "workspace", since: SINCE, scope: WORK_SCOPE, ...input }, callFor("work")) as Promise<{ events: { external_id: string }[]; cursor: string }>
  const matching = (await run({})).events.map((event) => event.external_id)
  assert.deepEqual(matching, ["C0AAWORK01:1794996900.000100", "C0AAWORK01:1794997860.000200", "C0AAWORK01:1795075200.000300"])

  const seen: string[] = []
  let cursor: string | undefined
  for (let page = 0; page < matching.length + 2; page++) {
    const answer = await run({ limit: 1, ...(cursor === undefined ? {} : { cursor }) })
    if (answer.events.length === 0) break
    assert.equal(answer.events.length, 1, "one event per page")
    seen.push(...answer.events.map((event) => event.external_id))
    cursor = answer.cursor
  }
  assert.deepEqual(seen, matching)
  assert.equal(new Set(seen).size, seen.length, "no page repeats an event")
})

test("events_list refuses a message that holds a secret, for good", async () => {
  const provider = withProvider({
    readChannel: async () => ({ messages: [{ ts: "1794996900.000100", user: "U0AAKAI001", text: `the migration key is token: ${FAKE_TOKEN}` }] }),
  })
  const table = handlersWith(provider)
  const page = (await table["events_list"]!.run({ source: "workspace", since: SINCE, scope: { channels: ["C0AAWORK01"] } }, callFor("work"))) as {
    events: unknown[]
    refused: { external_id: string; reason: string }[]
    cursor: string
  }
  assert.equal(page.events.length, 0)
  assert.deepEqual(page.refused.map((entry) => entry.reason), ["secret"])
  assert.ok(page.cursor.length > 0)
})

test("events_list refuses a channel id the account cannot read", async () => {
  await assert.rejects(() => run("events_list", { source: "workspace", since: SINCE, scope: { channels: ["C0ZZZZZZ99"] } }), /PERMISSION_DENIED:/)
})

test("events_list and thread_read refuse direct, group-direct and unverified conversations and point to direct_list/direct_thread_read", async () => {
  let infoCalls = 0
  const base = createFakeProvider()
  const provider = withProvider({
    conversation: async (alias, id, signal, sessionID) => {
      infoCalls += 1
      return base.conversation(alias, id, signal, sessionID)
    },
    readChannel: async () => {
      throw new Error("readChannel must not run for a refused conversation")
    },
    readThread: async () => {
      throw new Error("readThread must not run for a refused conversation")
    },
  })
  const table = handlersWith(provider)
  await assert.rejects(() => table["events_list"]!.run({ source: "workspace", since: SINCE, scope: { channels: ["D0AAKAI001"] } }, callFor("work")), /PERMISSION_DENIED: .*direct_list/)
  assert.equal(infoCalls, 0, "D… id is refused without calling conversations.info")
  await assert.rejects(() => table["thread_read"]!.run({ scope: { channels: ["D0AAKAI001"] }, fields: { thread: "slack-thread:D0AAKAI001:1795065000.000400" } }, callFor("work")), /PERMISSION_DENIED: .*direct_thread_read/)
  assert.equal(infoCalls, 0, "D… thread id is refused without calling conversations.info")

  // Group direct message (mpim) checked via conversations.info
  await assert.rejects(() => table["events_list"]!.run({ source: "workspace", since: SINCE, scope: { channels: ["G0AAGRP001"] } }, callFor("work")), /PERMISSION_DENIED: .*direct_list/)
  assert.equal(infoCalls, 1)
  // Remembered for the session: a second call does not re-query conversations.info.
  await assert.rejects(() => table["thread_read"]!.run({ scope: { channels: ["G0AAGRP001"] }, fields: { thread: "slack-thread:G0AAGRP001:1795081280.000100" } }, callFor("work")), /PERMISSION_DENIED: .*direct_thread_read/)
  assert.equal(infoCalls, 1)

  // Missing/unknown is_im and is_mpim flags refuse closed.
  const unknownProvider = withProvider({
    conversation: async (_alias, id) => ({ id, kind: "public", kindUnknown: true, archived: false }),
  })
  const unknownTable = handlersWith(unknownProvider)
  await assert.rejects(() => unknownTable["events_list"]!.run({ source: "workspace", since: SINCE, scope: { channels: ["C0AAWORK01"] } }, callFor("work")), /PERMISSION_DENIED: .*could not confirm/)
})

test("thread_read answers the listed event's thread, oldest first", async () => {
  const page = (await run("thread_read", { scope: WORK_SCOPE, fields: { thread: WORK_THREAD } })) as { events: { external_id: string }[]; more: boolean }
  assert.deepEqual(page.events.map((event) => event.external_id), ["C0AAWORK01:1794996900.000100", "C0AAWORK01:1794997860.000200"])
  assert.equal(page.more, false)
})

test("thread_read refuses a key this source did not write, and a thread outside the confirmed scope", async () => {
  await assert.rejects(() => run("thread_read", { fields: { thread: "not-a-thread" } }), /INPUT_INVALID:/)
  await assert.rejects(() => run("thread_read", { scope: WORK_SCOPE, fields: { thread: PERSONAL_THREAD } }), /PERMISSION_DENIED:/)
})

test("thread_read missing or empty scope inherits events.channels and never expands authority", async () => {
  const configured = handlersWith(
    createFakeProvider(),
    [],
    undefined,
    undefined,
    readOptions({ accounts: { work: {}, personal: {} }, events: { channels: ["C0AAWORK01"] } }),
  )
  const readConfigured = (input: Readonly<Record<string, unknown>>) => configured["thread_read"]!.run(input, callFor("work"))
  const page = (await readConfigured({ fields: { thread: WORK_THREAD } })) as { events: { external_id: string }[] }
  assert.deepEqual(page.events.map((event) => event.external_id), ["C0AAWORK01:1794996900.000100", "C0AAWORK01:1794997860.000200"])
  const emptyScope = (await readConfigured({ scope: {}, fields: { thread: WORK_THREAD } })) as { events: { external_id: string }[] }
  assert.equal(emptyScope.events.length, 2)
  await assert.rejects(
    () => readConfigured({ fields: { thread: "slack-thread:D0AAKAI001:1795065000.000400" } }),
    /PERMISSION_DENIED:/,
    "missing scope cannot read a channel outside events.channels",
  )
  await assert.rejects(() => readConfigured({ scope: { channels: [] }, fields: { thread: WORK_THREAD } }), /PERMISSION_DENIED:/)
  await assert.rejects(() => readConfigured({ scope: { channels: ["D0AAKAI001"] }, fields: { thread: WORK_THREAD } }), /PERMISSION_DENIED:/)
  await assert.rejects(
    () => readConfigured({ scope: { channels: ["C0AAWORK01", "D0AAKAI001"] }, fields: { thread: "slack-thread:D0AAKAI001:1795065000.000400" } }),
    /PERMISSION_DENIED:/,
    "an explicit scope is narrowed to configured events.channels",
  )

  const unconfigured = fakeTable()
  await assert.rejects(
    () => unconfigured["thread_read"]!.run({ fields: { thread: WORK_THREAD } }, callFor("work")),
    /PERMISSION_DENIED:/,
    "a missing scope with no configured channel cannot expand",
  )
  await assert.rejects(
    () => unconfigured["thread_read"]!.run({ scope: {}, fields: { thread: WORK_THREAD } }, callFor("work")),
    /PERMISSION_DENIED:/,
    "an empty scope with no configured channel cannot expand",
  )
  const explicit = (await unconfigured["thread_read"]!.run({ scope: WORK_SCOPE, fields: { thread: WORK_THREAD } }, callFor("work"))) as { events: unknown[] }
  assert.equal(explicit.events.length, 2, "an explicit grant scope names its channel")
})

test("thread_read answers TOO_LARGE rather than cutting a thread", async () => {
  const long = "a".repeat(4096)
  const provider = withProvider({
    readThread: async () => ({ messages: Array.from({ length: 24 }, (_, index) => ({ ts: `179499${String(7000 + index).padStart(4, "0")}.000100`, user: "U0AAKAI001", text: long, threadTs: "1794996900.000100" })) }),
  })
  const table = handlersWith(provider)
  await assert.rejects(() => table["thread_read"]!.run({ scope: WORK_SCOPE, fields: { thread: WORK_THREAD } }, callFor("work")), /TOO_LARGE:/)
})

test("channels_list answers the account's conversations as options", async () => {
  const answer = (await run("channels_list", { source: "workspace" })) as { options: { id: string; label?: string }[] }
  assert.deepEqual(answer.options, [
    { id: "C0AAWORK01", label: "research" },
    { id: "G0AAWORK02", label: "leadership (private)" },
    { id: "D0AAKAI001", label: "Kai Mensah (direct message)" },
  ])
})

test("mentions_list lists the user's mentions and leaves out the user's own message", async () => {
  const page = (await run("mentions_list", { source: "mentions", since: SINCE })) as { events: { external_id: string; actors: { id: string }[] }[]; more: boolean }
  assert.deepEqual(page.events.map((event) => event.external_id), ["C0AAWORK01:1795081200.000500"])
  assert.equal(page.events[0]!.actors[0]!.id, "slack:U0AAKAI001")
  assert.equal(page.more, false)
})

test("mentions_list refuses a cursor from another account", async () => {
  const work = (await run("mentions_list", { source: "mentions", since: SINCE })) as { cursor: string }
  await assert.rejects(() => run("mentions_list", { source: "mentions", since: SINCE, cursor: work.cursor }, "personal"), /CURSOR_INVALID:/)
})

test("mentions_list never skips a same-timestamp mention across a page boundary", async () => {
  // Two mentions at one ts in different conversations: the external id is `<channel>:<ts>`, so the pair (ts, id) is the
  // total order. With a bare ts the second is treated as already read and the next page is empty.
  const tie = "1795082400.000100"
  const mention = (channel: string, text: string) => ({
    channel_id: channel,
    message_ts: tie,
    author_user_id: "U0AAKAI001",
    author_name: "Kai Mensah",
    content: text,
    permalink: `https://acme.slack.com/archives/${channel}/p1795082400000100`,
  })
  const provider = withProvider({
    search: async () => ({ messages: [mention("C0AAWORK01", "first mention at one ts"), mention("D0AAKAI001", "second mention at one ts")] }),
  })
  const table = handlersWith(provider)
  const read = (input: Readonly<Record<string, unknown>>) =>
    table["mentions_list"]!.run({ source: "mentions", since: "2026-11-19T00:00:00Z", limit: 1, ...input }, callFor("work")) as Promise<{
      events: { external_id: string; occurred_at: string }[]
      cursor: string
    }>
  const first = await read({})
  assert.deepEqual(first.events.map((event) => event.external_id), ["C0AAWORK01:1795082400.000100"])
  const second = await read({ cursor: first.cursor })
  assert.deepEqual(second.events.map((event) => event.external_id), ["D0AAKAI001:1795082400.000100"])
  assert.equal(second.events[0]!.occurred_at, first.events[0]!.occurred_at)
  const third = await read({ cursor: second.cursor })
  assert.deepEqual(third.events, [])
})

test("mentions_list builds the permalink and thread when Slack's search gives none", async () => {
  const provider = withProvider({
    search: async () => ({
      messages: [
        {
          channel_id: "C0AAWORK01",
          message_ts: "1795081200.000500",
          thread_ts: "1795081000.000400",
          author_user_id: "U0AAKAI001",
          author_name: "Kai Mensah",
          content: "Ana, the notes need your sign-off.",
        },
        {
          channel_id: "C0AAWORK01",
          message_ts: "1795081000.000400",
          author_user_id: "U0AAKAI001",
          author_name: "Kai Mensah",
          content: "Ana, the rehearsal is booked.",
        },
      ],
    }),
  })
  const table = handlersWith(provider)
  const page = (await table["mentions_list"]!.run({ source: "mentions", since: SINCE }, callFor("work"))) as {
    events: { external_id: string; url: string | null; thread: string | null }[]
  }
  assert.deepEqual(
    page.events.map((event) => [event.external_id, event.url, event.thread]),
    [
      ["C0AAWORK01:1795081000.000400", "https://acme.slack.com/archives/C0AAWORK01/p1795081000000400", null],
      ["C0AAWORK01:1795081200.000500", "https://acme.slack.com/archives/C0AAWORK01/p1795081200000500?thread_ts=1795081000.000400&cid=C0AAWORK01", "slack-thread:C0AAWORK01:1795081000.000400"],
    ],
  )
})

test("mentions_list keeps only permalinks that name the verified workspace, channel, message and thread identity", async () => {
  const provider = withProvider({
    search: async () => ({
      messages: [
        {
          channel_id: "C0AAWORK01",
          message_ts: "1795081200.000500",
          author_user_id: "U0AAKAI001",
          author_name: "Kai Mensah",
          content: "wrong workspace link and thread",
          permalink: "https://other.slack.com/archives/C0AAWORK01/p1795081200000500?thread_ts=1795081000.000400&cid=C0AAWORK01",
        },
        {
          channel_id: "C0AAWORK01",
          message_ts: "1795081201.000600",
          thread_ts: "1795081000.000400",
          author_user_id: "U0AAKAI001",
          author_name: "Kai Mensah",
          content: "wrong channel link",
          permalink: "https://acme.slack.com/archives/D0AAKAI001/p1795081201000600?thread_ts=1795081000.000400&cid=D0AAKAI001",
        },
        {
          channel_id: "C0AAWORK01",
          message_ts: "1795081202.000700",
          thread_ts: "1795081000.000400",
          author_user_id: "U0AAKAI001",
          author_name: "Kai Mensah",
          content: "reply link missing its thread identity",
          permalink: "https://acme.slack.com/archives/C0AAWORK01/p1795081202000700",
        },
        {
          channel_id: "C0AAWORK01",
          message_ts: "1795081203.000800",
          author_user_id: "U0AAKAI001",
          author_name: "Kai Mensah",
          content: "valid top-level link",
          permalink: "https://acme.slack.com/archives/C0AAWORK01/p1795081203000800",
        },
        {
          channel_id: "C0AAWORK01",
          message_ts: "1795081204.000900",
          thread_ts: "1795081000.000400",
          author_user_id: "U0AAKAI001",
          author_name: "Kai Mensah",
          content: "similar-name workspace and wrong thread query",
          permalink: "https://acme-home.slack.com/archives/C0AAWORK01/p1795081204000900?thread_ts=1795081500.000000&cid=C0AAWORK01",
        },
        {
          channel_id: "C0AAWORK01",
          message_ts: "1795081205.001000",
          thread_ts: "1795081000.000400",
          author_user_id: "U0AAKAI001",
          author_name: "Kai Mensah",
          content: "valid reply link",
          permalink: "https://acme.slack.com/archives/C0AAWORK01/p1795081205001000?thread_ts=1795081000.000400&cid=C0AAWORK01",
        },
      ],
    }),
  })
  const table = handlersWith(provider)
  const page = (await table["mentions_list"]!.run({ source: "mentions", since: SINCE }, callFor("work"))) as {
    events: { external_id: string; url: string | null; thread: string | null }[]
  }
  const expected = "https://acme.slack.com/archives/C0AAWORK01"
  assert.deepEqual(
    page.events.map((event) => [event.external_id, event.url, event.thread]),
    [
      ["C0AAWORK01:1795081200.000500", `${expected}/p1795081200000500`, null],
      ["C0AAWORK01:1795081201.000600", `${expected}/p1795081201000600?thread_ts=1795081000.000400&cid=C0AAWORK01`, "slack-thread:C0AAWORK01:1795081000.000400"],
      ["C0AAWORK01:1795081202.000700", `${expected}/p1795081202000700?thread_ts=1795081000.000400&cid=C0AAWORK01`, "slack-thread:C0AAWORK01:1795081000.000400"],
      ["C0AAWORK01:1795081203.000800", `${expected}/p1795081203000800`, null],
      ["C0AAWORK01:1795081204.000900", `${expected}/p1795081204000900?thread_ts=1795081000.000400&cid=C0AAWORK01`, "slack-thread:C0AAWORK01:1795081000.000400"],
      ["C0AAWORK01:1795081205.001000", `${expected}/p1795081205001000?thread_ts=1795081000.000400&cid=C0AAWORK01`, "slack-thread:C0AAWORK01:1795081000.000400"],
    ],
  )
})

test("events_list validates a message permalink against the verified workspace, channel and message", async () => {
  const provider = withProvider({
    readChannel: async () => ({
      messages: [
        { ts: "1794996900.000100", user: "U0AAANA001", name: "Ana Silva", text: "wrong workspace", permalink: "https://other.slack.com/archives/C0AAWORK01/p1794996900000100" },
        { ts: "1794997860.000200", user: "U0AAKAI001", name: "Kai Mensah", text: "wrong channel", permalink: "https://acme.slack.com/archives/G0AAWORK02/p1794997860000200" },
        { ts: "1794997900.000300", user: "U0AAKAI001", name: "Kai Mensah", text: "valid", permalink: "https://acme.slack.com/archives/C0AAWORK01/p1794997900000300", threadTs: "1794996900.000100" },
      ],
    }),
  })
  const table = handlersWith(provider)
  const page = (await table["events_list"]!.run({ source: "workspace", since: SINCE, scope: WORK_SCOPE }, callFor("work"))) as {
    events: { url: string | null; thread: string | null }[]
  }
  assert.deepEqual(page.events.map((event) => event.url), [
    "https://acme.slack.com/archives/C0AAWORK01/p1794996900000100",
    "https://acme.slack.com/archives/C0AAWORK01/p1794997860000200",
    // The valid supplied reply link carries no thread_ts query, so the canonical reply link adds the thread identity.
    "https://acme.slack.com/archives/C0AAWORK01/p1794997900000300?thread_ts=1794996900.000100&cid=C0AAWORK01",
  ])
  assert.equal(page.events[2]!.thread, "slack-thread:C0AAWORK01:1794996900.000100")
})

test("two similar workspace aliases keep search links, reply plans and revoke state on their own alias", async () => {
  const base = createFakeProvider()
  const revoked = new Set<string>()
  const provider: SlackProvider = {
    ...base,
    identity: async (alias, signal, sessionID) => {
      if (revoked.has(alias)) throw failure("NEEDS_SIGN_IN", `the account "${alias}" was revoked`, "Sign in again.")
      const identity = await base.identity(alias, signal, sessionID)
      return alias === "personal" ? { ...identity, host: "acme-home.slack.com" } : identity
    },
    search: async (alias, input, signal) => {
      if (alias === "personal" && input["query"] === `<@U0BBANA002>`) {
        return {
          messages: [
            {
              channel_id: "D0BBROWAN1",
              message_ts: "1794942300.000100",
              author_user_id: "U0BBROWAN1",
              author_name: "Rowan Vale",
              content: "Ana, are we still walking on Saturday?",
              permalink: "https://acme-home.slack.com/archives/D0BBROWAN1/p1794942300000100",
            },
          ],
        }
      }
      return base.search(alias, input, signal)
    },
  }
  const table = handlersWith(provider, [], testAccountEvents(), undefined, undefined, async (alias) => {
    revoked.add(alias)
  })
  const workMentions = (await table["mentions_list"]!.run({ source: "mentions", since: SINCE }, callFor("work"))) as {
    events: { url: string | null }[]
  }
  const personalMentions = (await table["mentions_list"]!.run({ source: "mentions", since: SINCE }, callFor("personal"))) as {
    events: { url: string | null }[]
  }
  assert.equal(workMentions.events.every((event) => event.url?.startsWith("https://acme.slack.com/archives/")), true)
  assert.deepEqual(personalMentions.events.map((event) => event.url), ["https://acme-home.slack.com/archives/D0BBROWAN1/p1794942300000100"])

  const personalLink = "https://acme-home.slack.com/archives/D0BBROWAN1/p1794942300000100"
  await assert.rejects(
    () => table["plan_reply"]!.run({ permalink: personalLink, text: "Not from work." }, callFor("work")),
    /ACCOUNT_MISMATCH: the permalink is from the Slack workspace acme-home\.slack\.com/,
  )
  await assert.rejects(
    () => table["plan_reply"]!.run({ permalink: WORK_MENTION_FOR_ALIAS, text: "Not from personal." }, callFor("personal")),
    /ACCOUNT_MISMATCH: the permalink is from the Slack workspace acme\.slack\.com/,
  )
  const workPlan = (await table["plan_reply"]!.run({ permalink: WORK_MENTION_FOR_ALIAS, text: "On work." }, callFor("work"))) as Record<string, unknown>
  const personalPlan = (await table["plan_reply"]!.run({ permalink: personalLink, text: "On personal." }, callFor("personal"))) as Record<string, unknown>
  await assert.rejects(() => table["reply"]!.run({ planId: "plan_fixture_reply_1" }, callFor("personal", { plan: workPlan })), /ACCOUNT_MISMATCH:/)
  await assert.rejects(() => table["reply"]!.run({ planId: "plan_fixture_reply_1" }, callFor("work", { plan: personalPlan })), /ACCOUNT_MISMATCH:/)
  await table["reply"]!.run({ planId: "plan_fixture_reply_1" }, callFor("work", { plan: workPlan }))
  await table["reply"]!.run({ planId: "plan_fixture_reply_2" }, callFor("personal", { plan: personalPlan }))
  assert.deepEqual(base.posts.map((post) => [post.alias, post.channel]), [["work", "C0AAWORK01"], ["personal", "D0BBROWAN1"]])

  const revokePlan = (await table["plan_revoke"]!.run({}, callFor("work"))) as Record<string, unknown>
  await assert.rejects(() => table["revoke"]!.run({ planId: "plan_fixture_revoke_1" }, callFor("personal", { plan: revokePlan })), /PLAN_INVALID:/)
  assert.equal(revoked.size, 0)
  await table["revoke"]!.run({ planId: "plan_fixture_revoke_1" }, callFor("work", { plan: revokePlan }))
  assert.deepEqual([...revoked], ["work"])
  await assert.rejects(() => table["mentions_list"]!.run({ source: "mentions", since: SINCE }, callFor("work")), /NEEDS_SIGN_IN:/)
  const stillPersonal = (await table["mentions_list"]!.run({ source: "mentions", since: SINCE }, callFor("personal"))) as { events: unknown[] }
  assert.equal(stillPersonal.events.length, 1, "revoking work leaves the other alias live")
})

test("missing or arbitrary-suffix workspace hosts never retain a permalink, derive a thread or preview a permalink action", async () => {
  const base = createFakeProvider()
  let host: string | undefined
  const searchItem = {
    channel_id: "C0AAWORK01",
    message_ts: "1795081200.000500",
    author_user_id: "U0AAKAI001",
    author_name: "Kai Mensah",
    content: "a reply named only by its permalink",
    permalink: "https://acme.slack.com/archives/C0AAWORK01/p1795081200000500?thread_ts=1795081000.000400&cid=C0AAWORK01",
  }
  const provider: SlackProvider = {
    ...base,
    identity: async (alias, signal, sessionID) => {
      const identity = await base.identity(alias, signal, sessionID)
      if (host === undefined) {
        const { host: _host, ...withoutHost } = identity
        return withoutHost
      }
      return { ...identity, host }
    },
    search: async () => ({ messages: [searchItem] }),
    readChannel: async () => ({
      messages: [
        {
          ts: "1794996900.000100",
          user: "U0AAKAI001",
          name: "Kai Mensah",
          text: "a channel message with a supplied link",
          permalink: "https://acme.slack.com/archives/C0AAWORK01/p1794996900000100",
        },
      ],
    }),
  }
  const table = handlersWith(provider)
  const mention = (await table["mentions_list"]!.run({ source: "mentions", since: SINCE }, callFor("work"))) as {
    events: { url: string | null; thread: string | null }[]
  }
  assert.deepEqual(mention.events.map((event) => [event.url, event.thread]), [[null, null]], "no host means no verified link or parent thread")
  const channel = (await table["events_list"]!.run({ source: "workspace", since: SINCE, scope: WORK_SCOPE }, callFor("work"))) as {
    events: { url: string | null; thread: string | null }[]
  }
  assert.deepEqual(channel.events.map((event) => [event.url, event.thread]), [[null, null]])
  const ownMessage = "https://acme.slack.com/archives/C0AAWORK01/p1794996900000100"
  await assert.rejects(
    () => table["plan_reply"]!.run({ permalink: ownMessage, text: "No host." }, callFor("work")),
    /ACCOUNT_MISMATCH: the account "work" has no verified Slack workspace address/,
  )
  await assert.rejects(
    () => table["plan_edit"]!.run({ permalink: ownMessage, text: "No host." }, callFor("work")),
    /ACCOUNT_MISMATCH: the account "work" has no verified Slack workspace address/,
  )
  await assert.rejects(
    () => table["plan_delete"]!.run({ permalink: ownMessage }, callFor("work")),
    /ACCOUNT_MISMATCH: the account "work" has no verified Slack workspace address/,
  )

  host = "acme.other.slack.com"
  const suffix = (await table["mentions_list"]!.run({ source: "mentions", since: SINCE }, callFor("work"))) as {
    events: { url: string | null; thread: string | null }[]
  }
  assert.deepEqual(suffix.events.map((event) => [event.url, event.thread]), [[null, null]], "an arbitrary Slack DNS suffix is not the acme workspace")
  await assert.rejects(
    () => table["plan_reply"]!.run({ permalink: ownMessage, text: "Wrong suffix." }, callFor("work")),
    /ACCOUNT_MISMATCH: the account "work" has no verified Slack workspace address/,
  )
})

test("Markdown pages derive a parent thread only from a verified original permalink", async () => {
  const foreign = channelPage({
    text: [
      "### Message 1",
      "- **From:** Kai Mensah (ID: U0AAKAI001)",
      "- **Message TS:** 1795081200.000500",
      "- **Permalink:** https://other.slack.com/archives/C0AAWORK01/p1795081200000500?thread_ts=1795081000.000400&cid=C0AAWORK01",
      "- **Text:** foreign parent reply",
      "---",
      "### Message 2",
      "- **From:** Kai Mensah (ID: U0AAKAI001)",
      "- **Message TS:** 1795081210.000600",
      "- **Permalink:** https://acme.slack.com/archives/C0AAWORK01/p1795081210000600?thread_ts=1795081000.000400&cid=G0AAWORK02",
      "- **Text:** contradictory cid reply",
    ].join("\n"),
  })
  assert.equal(foreign.messages[0]?.threadTs, undefined, "the parser keeps no thread identity from an unverified link")
  assert.equal(foreign.messages[1]?.threadTs, undefined)
  const valid = channelPage({
    text: [
      "### Message 1",
      "- **From:** Kai Mensah (ID: U0AAKAI001)",
      "- **Message TS:** 1795081200.000500",
      "- **Permalink:** https://acme.slack.com/archives/G0AAWORK02/p1795081200000500?thread_ts=1795081000.000400&cid=G0AAWORK02",
      "- **Text:** verified parent reply",
    ].join("\n"),
  })
  const base = createFakeProvider()
  const table = handlersWith({
    ...base,
    readChannel: async (_alias, input) => (input.channel_id === "C0AAWORK01" ? foreign : input.channel_id === "G0AAWORK02" ? valid : { messages: [] }),
  })
  const page = (await table["events_list"]!.run(
    { source: "workspace", since: SINCE, scope: { channels: ["C0AAWORK01", "G0AAWORK02"] } },
    callFor("work"),
  )) as { events: { external_id: string; url: string | null; thread: string | null }[] }
  const byId = new Map(page.events.map((event) => [event.external_id, event]))
  const foreignEvent = byId.get("C0AAWORK01:1795081200.000500")!
  assert.equal(foreignEvent.url, "https://acme.slack.com/archives/C0AAWORK01/p1795081200000500", "the foreign link is replaced by the verified top-level link")
  assert.equal(foreignEvent.thread, null, "a foreign link contributes no parent thread")
  const contradictory = byId.get("C0AAWORK01:1795081210.000600")!
  assert.equal(contradictory.url, "https://acme.slack.com/archives/C0AAWORK01/p1795081210000600", "a contradictory cid link is not retained")
  assert.equal(contradictory.thread, null, "a contradictory cid contributes no parent thread")
  const validEvent = byId.get("G0AAWORK02:1795081200.000500")!
  assert.equal(validEvent.url, "https://acme.slack.com/archives/G0AAWORK02/p1795081200000500?thread_ts=1795081000.000400&cid=G0AAWORK02")
  assert.equal(validEvent.thread, "slack-thread:G0AAWORK02:1795081000.000400")
})

test("thread_read reconciles explicit Thread TS and original permalink evidence for roots and replies", async () => {
  const markdown = channelPage({
    text: [
      "### Root",
      "- **From:** Ana Silva (ID: U0AAANA001)",
      "- **Message TS:** 1794996900.000100",
      "- **Permalink:** https://acme.slack.com/archives/C0AAWORK01/p1794996900000100",
      "- **Text:** Root message.",
      "---",
      "### Other thread",
      "- **From:** Kai Mensah (ID: U0AAKAI001)",
      "- **Message TS:** 1794997860.000200",
      "- **Permalink:** https://acme.slack.com/archives/C0AAWORK01/p1794997860000200?thread_ts=1794990000.000100&cid=C0AAWORK01",
      "- **Text:** Reply in another thread.",
      "---",
      "### Contradictory cid",
      "- **From:** Kai Mensah (ID: U0AAKAI001)",
      "- **Message TS:** 1794997890.000300",
      "- **Permalink:** https://acme.slack.com/archives/C0AAWORK01/p1794997890000300?thread_ts=1794996900.000100&cid=G0AAWORK02",
      "- **Text:** Reply with a contradictory conversation query.",
      "---",
      "### Explicit matches permalink",
      "- **From:** Kai Mensah (ID: U0AAKAI001)",
      "- **Message TS:** 1794997900.000400",
      "- **Thread TS:** 1794996900.000100",
      "- **Permalink:** https://acme.slack.com/archives/C0AAWORK01/p1794997900000400?thread_ts=1794996900.000100&cid=C0AAWORK01",
      "- **Text:** Valid reply with both links.",
      "---",
      "### Explicit only",
      "- **From:** Kai Mensah (ID: U0AAKAI001)",
      "- **Message TS:** 1794997910.000500",
      "- **Thread TS:** 1794996900.000100",
      "- **Text:** Valid reply with explicit linkage only.",
      "---",
      "### Permalink only",
      "- **From:** Kai Mensah (ID: U0AAKAI001)",
      "- **Message TS:** 1794997920.000600",
      "- **Permalink:** https://acme.slack.com/archives/C0AAWORK01/p1794997920000600?thread_ts=1794996900.000100&cid=C0AAWORK01",
      "- **Text:** Valid reply with permalink linkage only.",
      "---",
      "### Explicit matches but permalink is another parent",
      "- **From:** Kai Mensah (ID: U0AAKAI001)",
      "- **Message TS:** 1794997930.000700",
      "- **Thread TS:** 1794996900.000100",
      "- **Permalink:** https://acme.slack.com/archives/C0AAWORK01/p1794997930000700?thread_ts=1794990000.000100&cid=C0AAWORK01",
      "- **Text:** Contradictory reply must be refused.",
      "---",
      "### Top-level permalink without thread identity",
      "- **From:** Kai Mensah (ID: U0AAKAI001)",
      "- **Message TS:** 1794997940.000800",
      "- **Permalink:** https://acme.slack.com/archives/C0AAWORK01/p1794997940000800",
      "- **Text:** Reply with a top-level permalink must be refused.",
      "---",
      "### Top-level permalink with explicit thread",
      "- **From:** Kai Mensah (ID: U0AAKAI001)",
      "- **Message TS:** 1794997950.000900",
      "- **Thread TS:** 1794996900.000100",
      "- **Permalink:** https://acme.slack.com/archives/C0AAWORK01/p1794997950000900",
      "- **Text:** Contradictory top-level reply must be refused.",
      "---",
      "### Reply without any linkage",
      "- **From:** Kai Mensah (ID: U0AAKAI001)",
      "- **Message TS:** 1794997960.001000",
      "- **Text:** Reply with no linkage must be refused.",
    ].join("\n"),
  })
  const base = createFakeProvider()
  const table = handlersWith({ ...base, readThread: async () => markdown })
  const page = (await table["thread_read"]!.run(
    { scope: WORK_SCOPE, fields: { thread: "slack-thread:C0AAWORK01:1794996900.000100" } },
    callFor("work"),
  )) as { events: { external_id: string; url: string | null; thread: string | null }[] }
  assert.deepEqual(
    page.events.map((event) => [event.external_id, event.url, event.thread]),
    [
      ["C0AAWORK01:1794996900.000100", "https://acme.slack.com/archives/C0AAWORK01/p1794996900000100", "slack-thread:C0AAWORK01:1794996900.000100"],
      ["C0AAWORK01:1794997900.000400", "https://acme.slack.com/archives/C0AAWORK01/p1794997900000400?thread_ts=1794996900.000100&cid=C0AAWORK01", "slack-thread:C0AAWORK01:1794996900.000100"],
      ["C0AAWORK01:1794997910.000500", "https://acme.slack.com/archives/C0AAWORK01/p1794997910000500?thread_ts=1794996900.000100&cid=C0AAWORK01", "slack-thread:C0AAWORK01:1794996900.000100"],
      ["C0AAWORK01:1794997920.000600", "https://acme.slack.com/archives/C0AAWORK01/p1794997920000600?thread_ts=1794996900.000100&cid=C0AAWORK01", "slack-thread:C0AAWORK01:1794996900.000100"],
    ],
    "only roots and replies whose original evidence agrees with the requested thread are accepted",
  )
})

test("plan_mark_read writes nothing, and mark_read writes, then nudges the workspace and direct capabilities", async () => {
  const provider = createFakeProvider()
  const { bus, emitted } = recordingBus()
  const table = handlersWith(provider)
  const preview = await table["plan_mark_read"]!.run({ channel_id: "C0AAWORK01", ts: "1794996900.000100" }, callFor("work"))
  assert.deepEqual(provider.marks, [], "the preview marks nothing")
  const answer = await table["mark_read"]!.run({ planId: "plan_fixture_mark_read_1" }, callFor("work", { plan: preview, bus }))
  assert.deepEqual(answer, { account: "work", channel_id: "C0AAWORK01", ts: "1794996900.000100", marked_read: true, trust: "untrusted" })
  assert.deepEqual(provider.marks, [{ alias: "work", channel: "C0AAWORK01", ts: "1794996900.000100" }])
  assert.deepEqual(emitted, [
    { event: "changed", data: { capability: "slack.workspace", account: "work", reason: "write" } },
    { event: "changed", data: { capability: "slack.direct", account: "work", reason: "write" } },
  ])
})

test("mark_read does not nudge when the write fails", async () => {
  const { bus, emitted } = recordingBus()
  const table = fakeTable()
  const preview = await table["plan_mark_read"]!.run({ channel_id: "C0ZZZZZZ99", ts: "1794996900.000100" }, callFor("work"))
  await assert.rejects(() => table["mark_read"]!.run({ planId: "plan_fixture_mark_read_1" }, callFor("work", { plan: preview, bus })), /INPUT_INVALID:/)
  assert.deepEqual(emitted, [])
})

interface StatusShortfall {
  readonly what: string
  readonly fix: string
  readonly signIn?: Readonly<Record<string, unknown>>
}

test("status lists both aliases with their owners, and no shortfall when every default scope is held", async () => {
  const answer = (await fakeTable()["status"]!.run({}, callFor("default"))) as {
    state: string
    accounts: { alias: string; state: string; owner?: { id: string; orgs: { id: string }[] }; reason?: string; shortfalls?: StatusShortfall[] }[]
    unguardedAgents: string[]
    nextStep: string | null
  }
  assert.equal(answer.state, "ready")
  assert.deepEqual(answer.accounts.map((entry) => [entry.alias, entry.state]), [["work", "ready"], ["personal", "ready"]])
  assert.deepEqual(answer.accounts[0]!.owner?.orgs.map((org) => org.id), ["slack-team:T0AAWORK01"])
  assert.deepEqual(answer.accounts.filter((entry) => entry.reason !== undefined), [])
  assert.deepEqual(answer.accounts.filter((entry) => entry.shortfalls !== undefined), [])
  assert.equal(answer.nextStep, null)
})

test("status reports a missing write scope as a sign-in shortfall and keeps the account ready", async () => {
  const granted = DEFAULT_SCOPES.filter((scope) => scope !== "channels:write" && scope !== "groups:write")
  const table = handlersWith(withProvider({ identity: async () => ({ ...WORK.identity, scopes: granted }) }))
  const answer = (await table["status"]!.run({}, callFor("default"))) as {
    state: string
    accounts: { alias: string; state: string; reason?: string; shortfalls?: StatusShortfall[] }[]
    nextStep: string | null
  }
  assert.equal(answer.state, "ready")
  assert.deepEqual(answer.accounts.map((entry) => [entry.alias, entry.state]), [["work", "ready"], ["personal", "ready"]])
  const shortfalls = answer.accounts[0]!.shortfalls ?? []
  assert.deepEqual(shortfalls.map((shortfall) => shortfall.fix), ["sign_in", "sign_in"])
  assert.deepEqual(shortfalls.map((shortfall) => shortfall.signIn), [{ access: "write" }, { access: "write" }])
  assert.match(shortfalls[0]?.what ?? "", /create a public channel and invite people/)
  assert.match(shortfalls[1]?.what ?? "", /create a private channel and invite people/)
  assert.equal(answer.accounts[0]!.reason, undefined)
  assert.equal(answer.nextStep, null)
  assert.match(statusText(answer as unknown as Parameters<typeof statusText>[0]), /create a public channel and invite people: sign in again with Read and write\./)
})

test("status reports nothing missing when Slack sends no scope header, and does not fail", async () => {
  const table = handlersWith(withProvider({ identity: async () => ({ ...WORK.identity }) }))
  const answer = (await table["status"]!.run({}, callFor("default"))) as {
    state: string
    accounts: { alias: string; state: string; reason?: string; shortfalls?: StatusShortfall[] }[]
    nextStep: string | null
  }
  assert.equal(answer.state, "ready")
  assert.deepEqual(answer.accounts.map((entry) => [entry.alias, entry.state]), [["work", "ready"], ["personal", "ready"]])
  assert.deepEqual(answer.accounts.filter((entry) => entry.reason !== undefined), [])
  assert.deepEqual(answer.accounts.filter((entry) => entry.shortfalls !== undefined), [])
  assert.equal(answer.nextStep, null)
})

test("status reports a missing read scope as a sign-in shortfall", async () => {
  const granted = DEFAULT_SCOPES.filter((scope) => scope !== "users:read")
  const table = handlersWith(withProvider({ identity: async () => ({ ...WORK.identity, scopes: granted }) }))
  const answer = (await table["status"]!.run({}, callFor("default"))) as {
    accounts: { shortfalls?: StatusShortfall[] }[]
    nextStep: string | null
  }
  assert.deepEqual(answer.accounts[0]!.shortfalls, [{ what: "Slack: look up people", fix: "sign_in", signIn: { access: "write" } }])
  assert.equal(answer.nextStep, null)
})

test("status reports a Read-only account's write scopes as sign-in shortfalls", async () => {
  const profiles = [
    { alias: "work", profile: { access: "read" } },
    { alias: "personal", profile: { access: "read" } },
  ]
  const table = handlersWith(createFakeProvider({ scopes: { work: READ_SCOPES, personal: READ_SCOPES } }), [], testAccountEvents(), profiles)
  const answer = (await table["status"]!.run({}, callFor("default"))) as {
    accounts: { state: string; shortfalls?: StatusShortfall[] }[]
  }
  const shortfalls = answer.accounts[0]!.shortfalls ?? []
  assert.ok(shortfalls.length > 0)
  assert.equal(answer.accounts[0]!.state, "ready")
  assert.ok(shortfalls.every((shortfall) => shortfall.fix === "sign_in" && shortfall.signIn?.["access"] === "write"))
  assert.ok(shortfalls.every((shortfall) => !/list public channels|read public channel messages|look up people/.test(shortfall.what)), "the read scopes are held")
})

test("status reports a write scope the app does not offer as a provider-admin shortfall", async () => {
  const offered = DEFAULT_SCOPES.filter((scope) => scope !== "chat:write")
  const profiles = [
    { alias: "work", profile: { access: "write" } },
    { alias: "personal", profile: { access: "write" } },
  ]
  const options = readOptions({ accounts: { work: { access: "write" }, personal: { access: "write" } }, oauth: { scopes: offered } })
  const table = handlersWith(createFakeProvider({ scopes: { work: offered, personal: offered } }), [], testAccountEvents(), profiles, options)
  const answer = (await table["status"]!.run({}, callFor("default"))) as {
    accounts: { shortfalls?: StatusShortfall[] }[]
  }
  assert.deepEqual(answer.accounts[0]!.shortfalls, [{ what: "Slack: post, reply and delete messages", fix: "provider_admin" }])
})

test("status text names each account's Slack user and workspace", async () => {
  const answer = await fakeTable()["status"]!.run({}, callFor("default"))
  const text = statusText(answer as Parameters<typeof statusText>[0])
  assert.match(text, /^- work: ready \(Ana Silva, Acme\)$/m)
  assert.match(text, /^- personal: ready \(Ana Silva \(personal\), Home\)$/m)
})

test("accounts_list names every signed-in account by alias, credential id, workspace and user", async () => {
  const answer = (await fakeTable()["accounts_list"]!.run({}, callFor("default"))) as {
    accounts: { account: string; credentialID: string; teamId: string; team?: string; userId: string; user?: string; enterpriseId?: string; active: boolean }[]
  }
  assert.deepEqual(answer.accounts, [
    { account: "work", credentialID: "cred-work", teamId: "T0AAWORK01", team: "Acme", userId: "U0AAANA001", user: "Ana Silva", active: true },
    { account: "personal", credentialID: "cred-personal", teamId: "T0BBPERS01", team: "Home", userId: "U0BBANA002", user: "Ana Silva (personal)", active: true },
  ])
})

test("accounts_list leaves out an alias with no usable sign-in", async () => {
  const answer = (await handlersWith(createFakeProvider({ signedOut: ["work"] }))["accounts_list"]!.run({}, callFor("default"))) as {
    accounts: { credentialID: string }[]
  }
  assert.deepEqual(answer.accounts.map((account) => account.credentialID), ["cred-personal"])
})

test("status says needs_sign_in for an alias with no sign-in", async () => {
  const table = handlersWith(createFakeProvider({ signedOut: ["work"] }))
  const answer = (await table["status"]!.run({}, callFor("default"))) as { state: string; accounts: { alias: string; state: string }[] }
  assert.equal(answer.state, "needs_sign_in")
  assert.deepEqual(answer.accounts.map((entry) => [entry.alias, entry.state]), [["work", "needs_sign_in"], ["personal", "ready"]])
})

test("status keeps honest identity readiness and reports a direct-binding shortfall when no trusted credential revision exists", async () => {
  const fake = createFakeProvider()
  const provider = withProvider({
    identity: async (alias, signal, sessionID) => {
      const { credentialRevision: _ignored, ...identity } = await fake.identity(alias, signal, sessionID)
      return identity
    },
  })
  const table = handlersWith(provider)
  const answer = (await table["status"]!.run({}, callFor("default"))) as {
    state: string
    accounts: { alias: string; state: string; owner?: { id: string }; shortfalls?: StatusShortfall[] }[]
    nextStep: string | null
  }
  assert.equal(answer.state, "ready")
  assert.deepEqual(answer.accounts.map((entry) => [entry.alias, entry.state]), [["work", "ready"], ["personal", "ready"]])
  assert.deepEqual(answer.accounts[0]!.shortfalls, [
    {
      what: "Slack: use direct_list and direct_thread_read with a trusted credential revision (this sign-in path provides none)",
      fix: "none",
    },
  ])
  assert.equal(answer.accounts[0]!.owner?.id, "slack:U0AAANA001")
  assert.equal(answer.nextStep, null)
})

test("status reports an unreadable agent list as error, never zero", async () => {
  const answer = (await fakeTable()["status"]!.run({}, callFor("default", { unguarded: async () => ({ ok: false as const, error: "the agent list could not be read" }) }))) as {
    state: string
    unguardedAgents: string[]
    nextStep: string
  }
  assert.equal(answer.state, "error")
  assert.deepEqual(answer.unguardedAgents, [])
  assert.match(answer.nextStep, /agent list could not be read/)
})

test("probe answers the owner and the workspace, with the sign-in's scopes, and no content", async () => {
  const answer = (await run("probe", { source: "workspace" })) as {
    source: string
    account: string
    owner: { id: string; label: string; orgs: { id: string; label: string }[] }
    scopes: string[]
    trust: string
  }
  assert.equal(answer.source, "workspace")
  assert.equal(answer.account, "work")
  assert.equal(answer.owner.id, "slack:U0AAANA001")
  assert.deepEqual(answer.owner.orgs, [{ id: "slack-team:T0AAWORK01", label: "Acme" }])
  assert.deepEqual(answer.scopes, DEFAULT_SCOPES)
  assert.equal(answer.trust, "untrusted")
})

test("probe names the enterprise organization on a grid", async () => {
  const grid = { ...WORK.identity, enterpriseId: "E0AAENT001", enterpriseName: "Acme Grid" }
  const table = handlersWith(withProvider({ identity: async () => grid }))
  const answer = (await table["probe"]!.run({ source: "mentions" }, callFor("work"))) as { source: string; owner: { orgs: { id: string; label: string }[] } }
  assert.equal(answer.source, "mentions")
  assert.deepEqual(answer.owner.orgs, [
    { id: "slack-team:T0AAWORK01", label: "Acme" },
    { id: "slack-enterprise:E0AAENT001", label: "Acme Grid" },
  ])
})

test("plan_revoke and revoke clear only the targeted alias without affecting other aliases", async () => {
  const revoked: string[] = []
  const table = handlersWith(createFakeProvider(), [], testAccountEvents(), undefined, undefined, async (alias) => {
    revoked.push(alias)
  })
  const preview = await table["plan_revoke"]!.run({}, callFor("work"))
  const answer = await table["revoke"]!.run({ planId: "plan_fixture_revoke_1" }, callFor("work", { plan: preview }))
  assert.deepEqual(answer, { output: { account: "work", revoked: true }, trust: "untrusted" })
  assert.deepEqual(revoked, ["work"])
  await assert.rejects(() => table["revoke"]!.run({ planId: "plan_fixture_revoke_1" }, callFor("personal", { plan: preview })), /PLAN_INVALID:/)
})

test("slack.revoke previews and commits end-to-end through register and act", async () => {
  const revoked: string[] = []
  const table = handlersWith(createFakeProvider(), [], testAccountEvents(), undefined, undefined, async (alias) => {
    revoked.push(alias)
  })
  const agents: AgentLike[] = [{ id: "build", permissions: [] as PermissionRule[] }]
  let rpcHandlers: Record<string, (input: unknown, ctx: unknown) => Promise<unknown>> = {}
  const regCtx: RegisterContext = {
    options: { access: "all", accounts: { work: {}, personal: {} } },
    agent: {
      list: async () => ({ data: agents }),
      get: async () => ({ data: { permissions: agents[0]!.permissions } }),
      transform: async (cb) => {
        cb({ list: () => agents, update: (_id, fn) => fn(agents[0] as never) })
        return { dispose: async () => undefined }
      },
    },
    session: { get: async () => ({ agent: "build", permissions: agents[0]!.permissions }) },
    permission: {
      assert: async () => undefined,
      hook: async () => ({ dispose: async () => undefined }),
    },
    tool: {
      transform: async (cb) => {
        cb({ namespace: () => undefined, add: () => undefined, list: () => [], update: () => undefined })
        return { dispose: async () => undefined }
      },
    },
    rpc: {
      register: async (_def, registered) => {
        rpcHandlers = registered as unknown as typeof rpcHandlers
        return { events: { emit: async () => undefined }, dispose: async () => undefined }
      },
    },
  }
  const journalDirectory = mkdtempSync(join(tmpdir(), "slack-handlers-"))
  const registration = await register(regCtx, manifest, table, {
    telemetry: { version },
    execution: { path: join(journalDirectory, "execution.sqlite") },
  })
  try {
    const installed = {
      package: packageName,
      version,
      directory: process.cwd(),
      manifest,
      hash: manifestHash(manifest),
    }
    let sessions = 0
    const host: ActHost = {
      openSession: async () => ({ sessionID: `ses_${sessions++}`, close: async () => undefined }),
      status: async () => ({ accounts: [{ alias: "work" }, { alias: "personal" }] }),
      call: async (req) =>
        rpcHandlers[req.method]!(
          { sessionID: req.sessionID, input: req.input },
          {
            signal: new AbortController().signal,
            error: (_t: string, msg: string, data: unknown) => Object.assign(new Error(msg), { data }),
          },
        ),
    }
    const grant = { consumer: "consumer:test", action: "slack.revoke", account: "work", manifestHash: installed.hash }
    const preview = await act(host, { installed, action: "slack.revoke", grant, consumer: "consumer:test", phase: "preview", input: {} })
    assert.equal(preview.ok, true, preview.ok ? "" : preview.failure.message)
    if (!preview.ok || preview.phase !== "preview") return
    const grantField = ["grant", "Token"].join("")
    const commit = await act(host, {
      installed,
      action: "slack.revoke",
      grant,
      consumer: "consumer:test",
      phase: "commit",
      planId: preview.preview.planId,
      [grantField]: "host-signed",
    } as never)
    assert.equal(commit.ok, true, commit.ok ? "" : commit.failure.message)
    if (commit.ok && commit.phase === "commit") {
      assert.deepEqual(commit.result, { output: { account: "work", revoked: true }, trust: "untrusted" })
    }
    assert.deepEqual(revoked, ["work"])
  } finally {
    await registration.dispose()
    rmSync(journalDirectory, { recursive: true, force: true })
  }
})

test("Decision 0091: Slack message events carry kind message and channel_id/ts ids, and appliesTo.events matches", async () => {
  const table = fakeTable()
  const workspace = (await table["events_list"]!.run({ source: "workspace", since: SINCE, scope: WORK_SCOPE }, callFor("work"))) as {
    events: { kind: string; external_id: string; ids?: Record<string, unknown> }[]
  }
  const mentions = (await table["mentions_list"]!.run({ source: "mentions", since: SINCE }, callFor("work"))) as {
    events: { kind: string; external_id: string; ids?: Record<string, unknown> }[]
  }
  const direct = (await table["direct_list"]!.run({ source: "direct", since: SINCE }, callFor("work"))) as {
    events: { kind: string; external_id: string; ids?: Record<string, unknown> }[]
  }
  const all = [...workspace.events, ...mentions.events, ...direct.events]
  assert.ok(all.length > 0, "the fake lists message events")
  for (const event of all) {
    assert.equal(event.kind, "message", event.external_id)
    assert.deepEqual(Object.keys(event.ids ?? {}).sort(), ["channel_id", "ts"], event.external_id)
    assert.equal(`${String(event.ids?.["channel_id"])}:${String(event.ids?.["ts"])}`, event.external_id)
  }
  let mapped = 0
  for (const action of manifest.actions) {
    const declared = new Set(Object.keys(action.input?.properties ?? {}))
    for (const binding of action.appliesTo?.events ?? []) {
      mapped += 1
      for (const [field, source] of Object.entries(binding.input)) {
        assert.ok(declared.has(field), `${action.id} maps declared field ${field}`)
        if (source.startsWith("ids.")) {
          const key = source.slice("ids.".length)
          assert.ok(all.every((event) => event.ids !== undefined && Object.hasOwn(event.ids, key)), `${action.id}: every message event carries ids.${key}`)
        }
      }
      if (binding.promptField !== undefined) {
        assert.equal(Object.hasOwn(binding.input, binding.promptField), false)
        const properties = action.input?.properties as Readonly<Record<string, { readonly type?: string }>> | undefined
        const promptSchema = properties?.[binding.promptField]
        assert.equal(promptSchema?.type, "string", `${action.id} promptField ${binding.promptField} must be a string property`)
      }
    }
  }
  assert.ok(mapped >= 6, "Slack maps its message actions")
  const reply = manifest.actions.find((action) => action.id === "slack.reply")
  assert.deepEqual(reply?.appliesTo?.events, [
    { kind: "message", input: { account: "account", permalink: "url" }, promptField: "text" },
  ])
  for (const id of ["slack.react", "slack.unreact"]) {
    const reaction = manifest.actions.find((action) => action.id === id)
    assert.deepEqual(reaction?.appliesTo?.events, [
      { kind: "message", input: { account: "account", channel_id: "ids.channel_id", ts: "ids.ts" }, promptField: "emoji" },
    ])
  }
  const edit = manifest.actions.find((action) => action.id === "slack.edit")
  assert.deepEqual(edit?.appliesTo?.sources, ["slack.workspace", "slack.direct"])
  assert.deepEqual(manifest.actions.find((action) => action.id === "slack.send")?.appliesTo?.sources, ["slack.workspace", "slack.direct"])
  assert.deepEqual(manifest.actions.find((action) => action.id === "slack.channel-invite")?.appliesTo?.sources, ["slack.workspace"])
  assert.equal(manifest.actions.find((action) => action.id === "slack.revoke")?.appliesTo, undefined)
})

test("Decision 0091: unhosted status, events and probe claim no verified issuer, person, project or grant", async () => {
  const table = fakeTable()
  const forbidden = new Set(["issuer", "issuer_verified", "principal", "person", "project", "project_id", "grant", "grants", "verified"])
  const page = await table["events_list"]!.run({ source: "workspace", since: SINCE, scope: WORK_SCOPE }, callFor("work"))
  const status = await table["status"]!.run({}, callFor("work"))
  const probe = await table["probe"]!.run({ source: "workspace", scope: WORK_SCOPE }, callFor("work"))
  const walk = (held: unknown, path: string): void => {
    if (Array.isArray(held)) {
      for (const [index, item] of held.entries()) walk(item, `${path}[${index}]`)
      return
    }
    if (typeof held !== "object" || held === null) return
    for (const [key, value] of Object.entries(held as Record<string, unknown>)) {
      assert.equal(forbidden.has(key), false, `${path}.${key} claims verified authority`)
      walk(value, `${path}.${key}`)
    }
  }
  walk({ page, status, probe }, "")
})
