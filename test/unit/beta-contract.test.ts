/**
 * The v2 beta contract as this repository implements it: manifest v2 metadata, consent projection, every source's
 * classification and advertised signal, action titles/effects/reversibility/undo/forms, the four raw send denials,
 * account fencing, the four provider-reading confirmation paths, and the shipped skill and sign-in copy.
 */
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { parse as parseYaml } from "yaml"
import { ACCESS_LEVELS, evaluate, rulesFor, toolAction } from "@we-the-rebel-alliance/plugin-contract/access"
import { checkManifest, consentHash, consentProjection, manifestHash } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { assertHost } from "@we-the-rebel-alliance/plugin-contract/register"
import { serverName } from "../../src/accounts.ts"
import { DEFAULT_SCOPES } from "../../src/defaults.ts"
import { manifest, packageName, version } from "../../src/manifest.ts"
import presentation from "../../presentation.v1.json" with { type: "json" }
import type { SlackProvider } from "../../src/provider/types.ts"
import { callFor, handlersWith, recordingBus } from "../support/context.ts"
import { createFakeProvider } from "../support/fake.ts"
import { registered } from "../support/register.ts"

const SINCE = "2026-11-17T00:00:00Z"
const WORK_SCOPE = { channels: ["C0AAWORK01"] }
const OWN_MESSAGE = "https://acme.slack.com/archives/C0AAWORK01/p1794996900000100"

/** Inputs for every action's preview, matching the synthetic fixture. */
const ACTION_INPUTS: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  plan_reply: { permalink: "https://acme.slack.com/archives/C0AAWORK01/p1795081200000500", text: "Thanks, I will look at the notes today." },
  plan_send: { to: "U0AAKAI001", text: "The rollout plan is ready for your review." },
  plan_delete: { permalink: OWN_MESSAGE },
  plan_mark_read: { channel_id: "C0AAWORK01", ts: "1794996900.000100" },
  plan_channel_invite: { channel: "C0AAWORK01", users: ["U0AAKAI001"] },
  plan_revoke: {},
  plan_react: { channel_id: "C0AAWORK01", ts: "1794996900.000100", emoji: "thumbsup" },
  plan_unreact: { channel_id: "C0AAWORK01", ts: "1794996900.000100", emoji: "thumbsup" },
  plan_edit: { permalink: OWN_MESSAGE, text: "The queue migration is on for Friday. The runbook is in the shared space." },
  plan_schedule: { to: "U0AAKAI001", text: "The queue switch is complete.", post_at: 1795525200 },
  plan_channel_create: { name: "project-updates", is_private: false, users: ["U0AAKAI001"] },
  plan_canvas_create: { title: "Migration notes", content: "# Migration\n\nThe queue migration is on for Thursday." },
  plan_canvas_update: { canvas_id: "F0AACANVAS1", action: "append", content: "## Rehearsal\n\nThe rehearsal passed." },
  plan_list_create: { name: "Rollout tasks", description: "Tasks for the queue migration." },
  plan_list_update: { list_id: "F0AALIST001", name: "Rollout tasks and owners" },
  plan_list_record_add: { list_id: "F0AALIST001", fields: { task: "Watch the lag", owner: "U0AAKAI001" } },
  plan_list_record_update: { list_id: "F0AALIST001", record_id: "Rec0AARECORD1", fields: { task: "Watch the lag after the switch" } },
  plan_file_upload_url: { filename: "runbook.md", length: 2048 },
}

const EXPECTED_EFFECTS: Readonly<Record<string, readonly string[]>> = {
  "slack.reply": ["notify"],
  "slack.send": ["notify"],
  "slack.delete": ["irreversible"],
  "slack.mark-read": ["local"],
  "slack.channel-invite": ["notify"],
  "slack.revoke": ["local"],
  "slack.react": ["local"],
  "slack.unreact": ["local"],
  "slack.edit": ["notify"],
  "slack.schedule": ["notify"],
  "slack.channel-create": ["notify"],
  "slack.canvas-create": ["local"],
  "slack.canvas-update": ["local"],
  "slack.list-create": ["local"],
  "slack.list-update": ["local"],
  "slack.list-record-add": ["local"],
  "slack.list-record-update": ["local"],
  "slack.file-upload-url": ["local"],
}

const SEND_DENIALS = [
  "mcp:slack_send_message",
  "mcp:slack_send_message_draft",
  "mcp:slack_schedule_message",
  "mcp:slack_complete_file_upload",
] as const

const SENSITIVE_READS = [
  "mentions_list",
  "direct_list",
  "direct_thread_read",
  "mcp:slack_search_public_and_private",
  "mcp:slack_read_file",
  "mcp:slack_read_canvas",
  "mcp:slack_read_list",
] as const

/** Every property under a JSON Schema that a form can render, including nested object and array item fields. */
function untitled(schema: unknown, path = "input", seen = new Set<object>()): string[] {
  if (typeof schema !== "object" || schema === null || Array.isArray(schema)) return []
  if (seen.has(schema)) return []
  seen.add(schema)
  const record = schema as Record<string, unknown>
  const found: string[] = []
  for (const key of ["properties", "$defs", "definitions", "patternProperties", "dependentSchemas"]) {
    const map = record[key]
    if (typeof map === "object" && map !== null && !Array.isArray(map)) {
      for (const [name, value] of Object.entries(map as Record<string, unknown>)) {
        const property = typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
        if (key === "properties" && (typeof property["title"] !== "string" || property["title"].trim() === "")) found.push(`${path}.${name}`)
        found.push(...untitled(value, `${path}.${name}`, seen))
      }
    }
  }
  for (const key of ["items", "additionalProperties", "if", "then", "else"]) found.push(...untitled(record[key], `${path}.${key}`, seen))
  for (const key of ["allOf", "anyOf", "oneOf", "prefixItems"]) {
    const branches = record[key]
    if (Array.isArray(branches)) branches.forEach((branch, index) => found.push(...untitled(branch, `${path}.${key}[${index}]`, seen)))
  }
  return found
}

test("the manifest is v2, targets exact OpenCode 2.6.7 with tested empty, and keeps the audited inventory", () => {
  const checked = checkManifest(manifest)
  assert.equal(checked.ok, true, checked.ok ? "" : checked.problems.join("\n"))
  assert.equal(manifest.version, 2)
  assert.equal(packageName, "@we-the-rebel-alliance/slack-plugin")
  assert.equal(version, "0.0.0-beta.3")
  assert.deepEqual(manifest.plugin.host, { opencode: "2.6.7", tested: [] })
  assert.equal(Object.keys(manifest.methods).length, 73)
  assert.equal(Object.keys(manifest.methods).filter((method) => method.startsWith("mcp:")).length, 27)
  assert.equal(manifest.sources.length, 4)
  assert.equal(manifest.actions.length, 18)
  assert.deepEqual(Object.keys(manifest.events), ["changed"])
})

test("consent covers every behavioural field and excludes only plugin display copy and source service labels", () => {
  const full = manifestHash(manifest)
  assert.match(full, /^sha256:[0-9a-f]{64}$/)
  const consent = consentHash(manifest)
  assert.match(consent, /^sha256:[0-9a-f]{64}$/)
  const projected = consentProjection(manifest) as Record<string, unknown>
  const plugin = projected["plugin"] as Record<string, unknown>
  assert.equal(plugin["title"], undefined)
  assert.equal(plugin["summary"], undefined)
  assert.equal(plugin["icons"], undefined)
  assert.equal(plugin["name"], "slack")
  assert.equal(projected["version"], 2)
  assert.equal((projected["sources"] as { service: Record<string, unknown> }[]).every((source) => source.service["label"] === undefined), true)
  assert.equal((projected["sources"] as { service: Record<string, unknown> }[]).every((source) => typeof source.service["id"] === "string"), true)

  type Mutable = Record<string, any>
  const copyManifest = (): Mutable => JSON.parse(JSON.stringify(manifest)) as Mutable
  const clone = copyManifest()
  clone["plugin"]["title"] = "Another display title"
  clone["plugin"]["summary"] = "Another display summary"
  clone["plugin"]["icons"] = [{ src: "assets/icon.svg", type: "image/svg+xml" }]
  for (const source of clone["sources"] as Mutable[]) source["service"]["label"] = "Another product label"
  assert.notEqual(manifestHash(clone), full, "the full hash covers display copy too")
  assert.equal(consentHash(clone), consent, "the consent projection excludes display copy")
  assert.deepEqual(consentProjection(clone), projected)

  for (const change of [
    (copy: Mutable) => { copy["actions"][0]["title"] = "Retitled action" },
    (copy: Mutable) => { copy["actions"][0]["description"] = "Changed description." },
    (copy: Mutable) => { copy["actions"][0]["effects"] = ["notify", "spend"] },
    (copy: Mutable) => { copy["methods"]["mentions_list"]["effect"] = "deny" },
    (copy: Mutable) => { copy["sources"][0]["private"] = false },
    (copy: Mutable) => { copy["sources"][0]["category"] = "social" },
    (copy: Mutable) => { copy["sources"][0]["operations"] = ["auth.test"] },
    (copy: Mutable) => { copy["sources"][0]["cost"] = { class: "metered", units: [{ per: "call", usd: 0.001 }] } },
  ]) {
    const altered = copyManifest()
    change(altered)
    assert.notEqual(consentHash(altered), consent, "a covered change requires fresh consent")
  }
})

test("own tool descriptions are Slack-routed within 300 characters and the namespace summary within 400", () => {
  const summary = manifest.plugin.summary
  assert.ok(summary.length > 0 && summary.length <= 300, "the namespace summary is within the manifest's 300 characters")
  assert.ok(!/[\u0000-\u001f\u007f\u2013\u2014]/.test(summary), "the namespace summary is one clean line")
  assert.match(summary, /Slack/, "the namespace summary names Slack")
  assert.match(summary, /Use only for Slack/, "the namespace summary routes other services away")
  for (const [name, handler] of Object.entries(handlersWith(createFakeProvider()))) {
    const description = String(handler.description ?? "")
    assert.ok(description.length > 0 && description.length <= 300, `${name} description is within 300 characters`)
    assert.ok(!/[\u0000-\u001f\u007f\u2013\u2014]/.test(description), `${name} description is one clean line`)
    assert.ok(description.startsWith("Slack: "), `${name} description starts with its Slack route`)
    assert.equal(description, description.trim(), `${name} description has no surrounding space`)
  }
})

test("every source declares its classification, operations, cost, bounds and privacy; each advertised signal has a real emitter", async () => {
  const ids = manifest.sources.map((source) => source.id).sort()
  assert.deepEqual(ids, ["slack.channels", "slack.direct", "slack.mentions", "slack.workspace"])
  for (const source of manifest.sources) {
    assert.equal(source.category, "chat", `${source.id} category`)
    assert.equal(source.private, true, `${source.id} is personal because it can carry direct or mixed content`)
    assert.ok(source.operations.length > 0 && new Set(source.operations).size === source.operations.length, `${source.id} operations`)
    assert.deepEqual(source.cost, { class: "free" }, `${source.id} cost`)
    assert.equal(source.maxBytes, 65536, `${source.id} maxBytes`)
    const method = manifest.methods[source.method]
    assert.equal(method?.class, "read", `${source.id} method is a read`)
    for (const operation of source.operations) assert.ok(method?.operations?.includes(operation), `${source.id} operation ${operation} is declared by ${source.method}`)
    for (const detail of source.details ?? []) {
      assert.equal(manifest.methods[detail.method]?.class, "read", `${source.id} detail read`)
      for (const field of detail.from) assert.ok(["external_id", "kind", "occurred_at", "url", "thread", "actors", "labels", "hash"].includes(field), `${source.id} detail field`)
    }
  }
  const byId = Object.fromEntries(manifest.sources.map((source) => [source.id, source]))
  assert.deepEqual(byId["slack.workspace"]!.signals, ["bus"])
  assert.deepEqual(byId["slack.direct"]!.signals, ["bus"])
  assert.deepEqual(byId["slack.channels"]!.signals, ["bus"])
  assert.equal(byId["slack.mentions"]!.signals, undefined, "mentions is pull only")
  assert.equal(manifest.sources.some((source) => source.signals?.some((signal) => signal !== "bus")), false, "no unproven MCP Events or webhook signal is advertised")

  const emittedCapabilities = new Set<string>()
  for (const action of manifest.actions) {
    const fake = createFakeProvider()
    const { bus, emitted } = recordingBus()
    const table = handlersWith(fake)
    const preview = (await table[action.preview]!.run(ACTION_INPUTS[action.preview]!, callFor("work", { bus }))) as {
      readonly method: string
      readonly trust: string
      readonly output: unknown
      readonly changes: readonly string[]
      readonly cost?: string
    }
    assert.equal(preview.method, action.commit, `${action.id} preview names its commit`)
    assert.equal(preview.trust, "untrusted")
    assert.ok(preview.output !== undefined && Array.isArray(preview.changes) && preview.changes.length > 0, `${action.id} preview shows output and changes`)
    assert.ok(typeof preview.cost === "string" && preview.cost.length > 0, `${action.id} preview names its cost`)
    assert.deepEqual(
      { marks: fake.marks, posts: fake.posts, invites: fake.invites, shares: fake.shares, deletes: fake.deletes, edits: fake.edits, scheduled: fake.scheduled, reactions: fake.reactions, invoked: fake.invoked, opened: fake.opened },
      { marks: [], posts: [], invites: [], shares: [], deletes: [], edits: [], scheduled: [], reactions: [], invoked: [], opened: [] },
      `${action.id} preview writes and opens nothing`,
    )
    assert.equal(emitted.length, 0, `${action.id} preview emits no bus signal`)

    const receipt = await table[action.commit]!.run({ planId: `plan_beta_${action.commit}` }, callFor("work", { plan: preview, bus }))
    assert.ok(receipt !== undefined && receipt !== null, `${action.id} commits`)
    for (const event of emitted) {
      assert.equal(event.event, "changed")
      const data = event.data as { capability?: unknown; account?: unknown; reason?: unknown }
      assert.equal(data.account, "work")
      assert.equal(typeof data.reason, "string")
      assert.equal(typeof data.capability, "string")
      const source = byId[data.capability as string]
      assert.ok(source !== undefined, `${action.id} names a declared source capability`)
      assert.deepEqual(source.signals, ["bus"], `${action.id} nudges a source that advertises bus`)
      emittedCapabilities.add(data.capability as string)
    }
  }
  assert.deepEqual([...emittedCapabilities].sort(), ["slack.channels", "slack.direct", "slack.workspace"], "every advertised bus source is emitted by a real write, and none is invented")
  assert.equal(emittedCapabilities.has("slack.mentions"), false)
})

test("all eighteen actions carry meaningful titles, descriptions, effects, reversibility, undo references and titled forms", () => {
  const titles = new Set<string>()
  const descriptions = new Set<string>()
  for (const action of manifest.actions) {
    assert.equal(typeof action.title, "string")
    assert.ok(action.title.trim().length > 0 && action.title.length <= 80, `${action.id} title length`)
    assert.ok(!titles.has(action.title), `${action.id} title is unique`)
    titles.add(action.title)
    assert.equal(typeof action.description, "string")
    assert.ok(action.description.trim().length > 0 && action.description.length <= 500, `${action.id} description length`)
    assert.ok(!/[\u0000-\u001f\u007f]/.test(action.description), `${action.id} description is one line`)
    assert.ok(!descriptions.has(action.description), `${action.id} description is unique`)
    descriptions.add(action.description)
    assert.deepEqual(action.effects, EXPECTED_EFFECTS[action.id], `${action.id} effects reflect what it changes`)
    assert.equal(typeof action.reversible, "boolean")
    assert.equal(action.effects.includes("local") && action.effects.length > 1, false, `${action.id} local is exclusive`)
    assert.equal(action.effects.includes("irreversible") && action.reversible, false, `${action.id} reversible cannot be irreversible`)
    if (action.reversible) {
      assert.equal(typeof action.undo, "string", `${action.id} names an undo action`)
      const undo = manifest.actions.find((entry) => entry.id === action.undo)
      assert.ok(undo !== undefined && undo.id !== action.id, `${action.id} undo is another declared action`)
      assert.equal(undo?.reversible, true, `${action.id} undo is itself reversible`)
      assert.notEqual(undo?.commit, action.commit, `${action.id} undo is a separate commit`)
    } else {
      assert.equal(action.undo, undefined, `${action.id} names undo only when reversible`)
    }
    assert.deepEqual(untitled(action.input), [], `${action.id} form titles every property`)
    assert.ok(typeof action.input["type"] === "string" && typeof action.output["type"] === "string")
    assert.notEqual(action.preview, action.commit)
    assert.equal(manifest.methods[action.preview]?.class, "read")
    assert.equal(manifest.methods[action.preview]?.plans, true)
    assert.equal(manifest.methods[action.commit]?.commits, action.preview)
    assert.equal(manifest.methods[action.commit]?.effect, "ask")
  }
  assert.equal(manifest.actions.filter((action) => action.reversible).length, 0)
  for (const id of ["slack.react", "slack.unreact"]) {
    const reaction = manifest.actions.find((action) => action.id === id)
    assert.equal(reaction?.reversible, false, `${id} cannot prove restoration after a no-op`)
    assert.equal(reaction?.undo, undefined, `${id} names no undo action when not reversible`)
  }
  assert.equal(manifest.actions.find((action) => action.id === "slack.delete")?.reversible, false)
  assert.equal(manifest.actions.find((action) => action.id === "slack.reply")?.reversible, false)
})

test("the four raw send denials stay off at every access level and every alias", () => {
  assert.deepEqual([...SEND_DENIALS].sort(), Object.keys(manifest.methods).filter((method) => manifest.methods[method]?.effect === "deny").sort())
  const aliases = ["default", "work", "personal"]
  for (const level of ACCESS_LEVELS) {
    const rules = rulesFor(manifest, level, aliases)
    for (const alias of aliases) {
      for (const method of SEND_DENIALS) {
        const action = toolAction(serverName(alias), method.slice("mcp:".length))
        assert.equal(evaluate(rules, action, "*"), "deny", `${method} on ${alias} at ${level}`)
      }
    }
    const publicSearch = toolAction(serverName("work"), "slack_search_public")
    assert.notEqual(evaluate(rules, publicSearch, "*"), "deny", "public thread search stays permitted")
  }
})

test("the five sensitive reads ask at every level with required metadata and no saved answer", async () => {
  const aliases = ["default", "work", "personal"]
  for (const level of ACCESS_LEVELS) {
    const rules = rulesFor(manifest, level, aliases)
    for (const alias of aliases) {
      for (const method of SENSITIVE_READS) {
        const action = method.startsWith("mcp:")
          ? toolAction(serverName(alias), method.slice("mcp:".length))
          : `slack.${method}`
        assert.equal(evaluate(rules, action, "*"), "ask", `${method} on ${alias} at ${level}`)
      }
    }
  }

  // An allow rule does not skip the fresh question for a sensitive read, and each call asks again.
  const fake = createFakeProvider()
  const plugin = await registered(fake, "allow", { rules: [{ action: "*", resource: "*", effect: "allow" }] })
  try {
    for (let call = 0; call < 2; call += 1) {
      const before = plugin.asked.length
      await plugin.callRpc("mentions_list", { account: "work", source: "mentions", since: SINCE })
      const question = plugin.asked.slice(before).find((ask) => ask.action === "slack.mentions_list")
      assert.ok(question !== undefined, "mentions_list asks the person")
      const metadata = question.metadata as { readonly required?: unknown; readonly input?: unknown } | undefined
      assert.equal(metadata?.required, true, "mentions_list asks with metadata.required")
      assert.equal(typeof metadata?.input, "object", "mentions_list question carries its input summary")
      assert.equal(question.save, undefined, "mentions_list offers no saved answer")
    }
    const beforeDirect = plugin.asked.length
    const direct = (await plugin.callRpc("direct_list", { account: "work", source: "direct", since: SINCE })) as {
      readonly events: readonly { readonly thread: string | null }[]
    }
    const directQuestion = plugin.asked.slice(beforeDirect).find((ask) => ask.action === "slack.direct_list")
    assert.ok(directQuestion !== undefined, "direct_list asks the person")
    assert.equal((directQuestion.metadata as { readonly required?: unknown } | undefined)?.required, true)
    assert.equal(directQuestion.save, undefined, "direct_list offers no saved answer")
    const thread = direct.events.find((event) => event.thread !== null)?.thread
    assert.ok(typeof thread === "string", "the direct page names a thread")
    const beforeThread = plugin.asked.length
    await plugin.callRpc("direct_thread_read", { account: "work", scope: {}, fields: { thread } })
    const threadQuestion = plugin.asked.slice(beforeThread).find((ask) => ask.action === "slack.direct_thread_read")
    assert.ok(threadQuestion !== undefined, "direct_thread_read asks the person")
    assert.equal((threadQuestion.metadata as { readonly required?: unknown } | undefined)?.required, true)
    assert.equal(threadQuestion.save, undefined, "direct_thread_read offers no saved answer")

    for (const tool of ["slack_search_public_and_private", "slack_read_file", "slack_read_canvas", "slack_read_list"]) {
      const event = {
        sessionID: "ses_unit",
        agent: "build",
        action: toolAction(serverName("work"), tool),
        resources: ["*"],
        metadata: { input: {} },
        source: { type: "tool" as const, messageID: "msg_unit", id: "call_unit" },
        effect: "allow" as const,
      }
      await plugin.evaluate(event)
      assert.equal(event.effect, "ask", `${tool} asks under the guard`)
      assert.equal((event.metadata as { readonly required?: unknown }).required, true, `${tool} asks with metadata.required`)
    }
    // Raw slack_read_channel and slack_read_thread force ask for unknown, D… and DM/MPIM ids, and follow rules for known channels.
    const unknownRead = {
      sessionID: "ses_unit",
      agent: "build",
      action: toolAction(serverName("work"), "slack_read_channel"),
      resources: ["*"],
      metadata: { input: { channel_id: "C0AAWORK01" } },
      source: { type: "tool" as const, messageID: "msg_unit", id: "call_unknown" },
      effect: "allow" as const,
    }
    await plugin.evaluate(unknownRead)
    assert.equal(unknownRead.effect, "ask", "unknown channel id forces ask before conversations.info confirms it")
    // Verify C0AAWORK01 through events_list so the session knows it is a channel.
    await plugin.call("events_list", { account: "work", source: "workspace", since: SINCE, scope: WORK_SCOPE })
    for (const tool of ["slack_read_channel", "slack_read_thread"]) {
      const knownRead = {
        sessionID: "ses_unit",
        agent: "build",
        action: toolAction(serverName("work"), tool),
        resources: ["*"],
        metadata: { input: { channel_id: "C0AAWORK01" } },
        source: { type: "tool" as const, messageID: "msg_unit", id: "call_known" },
        effect: "allow" as const,
      }
      await plugin.evaluate(knownRead)
      assert.equal(knownRead.effect, "allow", `${tool} follows the person's rules for a known channel`)
      const directRead = {
        sessionID: "ses_unit",
        agent: "build",
        action: toolAction(serverName("work"), tool),
        resources: ["*"],
        metadata: { input: { channel_id: "D0AAKAI001" } },
        source: { type: "tool" as const, messageID: "msg_unit", id: "call_dm" },
        effect: "allow" as const,
      }
      await plugin.evaluate(directRead)
      assert.equal(directRead.effect, "ask", `${tool} forces ask for a direct message`)
    }
    // Group DM discovered via conversations.info forces ask even with a G… id.
    plugin.conversations.remember("work", "ses_unit", { id: "G0AAGRP001", kind: "mpim", name: "mpdm-ana--kai--lee-1", archived: false })
    const mpimRead = {
      sessionID: "ses_unit",
      agent: "build",
      action: toolAction(serverName("work"), "slack_read_channel"),
      resources: ["*"],
      metadata: { input: { channel_id: "G0AAGRP001" } },
      source: { type: "tool" as const, messageID: "msg_unit", id: "call_mpim" },
      effect: "allow" as const,
    }
    await plugin.evaluate(mpimRead)
    assert.equal(mpimRead.effect, "ask", "group DM forces ask")
  } finally {
    await plugin.dispose()
  }

  // A declined ask refuses the read and never reaches the provider.
  let providerCalls = 0
  const base = createFakeProvider()
  const counting = new Proxy(base, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver)
      return typeof value === "function"
        ? (...args: unknown[]) => {
            providerCalls += 1
            return (value as (...input: unknown[]) => unknown).apply(target, args)
          }
        : value
    },
  }) as SlackProvider
  const denied = await registered(counting, "deny", { rules: [{ action: "*", resource: "*", effect: "allow" }] })
  try {
    for (const method of ["mentions_list", "direct_list"]) {
      await assert.rejects(
        () => denied.callRpc(method, { account: "work", source: method.replace("_list", ""), since: SINCE }),
        (error: unknown) => (error as { readonly data?: { readonly code?: string } }).data?.code === "PERMISSION_DENIED",
        `${method} refuses a declined ask`,
      )
    }
    assert.equal(providerCalls, 0, "a declined ask never reaches the provider")
  } finally {
    await denied.dispose()
  }
})

test("the raw reaction tool follows its write class and the raw send tools stay denied", () => {
  const aliases = ["default", "work", "personal"]
  assert.equal(manifest.methods["mcp:slack_add_reaction"]?.class, "write")
  assert.equal(manifest.methods["mcp:slack_add_reaction"]?.effect, undefined)
  for (const level of ACCESS_LEVELS) {
    const rules = rulesFor(manifest, level, aliases)
    const expected = level === "all" ? "allow" : level === "ask-changes" ? "ask" : "deny"
    for (const alias of aliases) {
      assert.equal(evaluate(rules, toolAction(serverName(alias), "slack_add_reaction"), "*"), expected, `reaction on ${alias} at ${level}`)
    }
  }
})

test("workspace switching resolves aliases explicitly, refuses an implicit default, unknown alias and wrong workspace target", async () => {
  const fake = createFakeProvider()
  const plugin = await registered(fake)
  try {
    await assert.rejects(
      () => plugin.call("events_list", { source: "workspace", since: SINCE, scope: WORK_SCOPE }),
      (error: unknown) => /ACCOUNT_REQUIRED:/.test(String(error)) && /work/.test(String(error)) && /personal/.test(String(error)),
    )
    await assert.rejects(
      () => plugin.call("events_list", { account: "nobodyhere", source: "workspace", since: SINCE, scope: WORK_SCOPE }),
      /ACCOUNT_UNKNOWN:.*work.*personal/,
    )
    const work = (await plugin.call("events_list", { account: "work", source: "workspace", since: SINCE, scope: WORK_SCOPE })) as { account: string; owner: { id: string }; events: { external_id: string; url: string }[] }
    assert.equal(work.account, "work")
    assert.equal(work.owner.id, "slack:U0AAANA001")
    assert.equal(work.events.some((event) => event.external_id.startsWith("C0AAWORK01:")), true)
    assert.match(work.events[0]!.url, /^https:\/\/acme\.slack\.com\/archives\/C0AAWORK01\/p\d+$/)

    await assert.rejects(
      () => plugin.call("events_list", { account: "personal", source: "workspace", since: SINCE, scope: { channels: ["D0BBROWAN1"] } }),
      /PERMISSION_DENIED: .*direct_list/,
      "events_list refuses direct messages and points to direct_list",
    )

    // A colleague in the work workspace is not a valid recipient for the personal sign-in.
    await assert.rejects(
      () => plugin.call("plan_send", { account: "personal", to: "U0AAKAI001", text: "Wrong workspace." }),
      /INPUT_INVALID: Slack's users\.info refused the input \(user_not_found\)/,
    )
    assert.deepEqual(fake.posts, [])
    assert.deepEqual(fake.shares, [])
  } finally {
    await plugin.dispose()
  }
})

test("delete, edit, schedule and send refuse an allow-only or declined commit with a valid synthetic plan and run only on approval", async () => {
  const cases = [
    { action: "slack.delete", plan: "plan_delete", commit: "delete", input: ACTION_INPUTS["plan_delete"]! },
    { action: "slack.edit", plan: "plan_edit", commit: "edit", input: ACTION_INPUTS["plan_edit"]! },
    { action: "slack.schedule", plan: "plan_schedule", commit: "schedule", input: ACTION_INPUTS["plan_schedule"]! },
    { action: "slack.send", plan: "plan_send", commit: "send", input: ACTION_INPUTS["plan_send"]! },
  ]
  const mutations = (fake: ReturnType<typeof createFakeProvider>) => [fake.posts.length, fake.shares.length, fake.deletes.length, fake.edits.length, fake.scheduled.length]

  for (const entry of cases) {
    // 1. An allow-only RPC rule cannot skip the fresh question: the register asks with required metadata and no saved
    // answer, and the approved commit runs once.
    const allowFake = createFakeProvider()
    const allowOnly = await registered(allowFake, "allow", { rules: [{ action: "*", resource: "*", effect: "allow" }] })
    try {
      const preview = (await allowOnly.call(entry.plan, { account: "work", ...entry.input })) as { readonly planId: string }
      assert.equal(typeof preview.planId, "string")
      assert.deepEqual(mutations(allowFake), [0, 0, 0, 0, 0], `${entry.plan} preview wrote nothing`)
      const before = allowOnly.asked.length
      const committed = await allowOnly.callRpc(entry.commit, { planId: preview.planId })
      assert.ok(committed !== undefined, `${entry.commit} ran after its fresh ask`)
      const question = allowOnly.asked.slice(before).find((ask) => ask.action === `slack.${entry.commit}`)
      assert.ok(question !== undefined, `${entry.commit} asked the person freshly despite the allow rule`)
      assert.equal(question.save, undefined, "a forced RPC question offers no saved answer")
      const metadata = question.metadata as { readonly required?: unknown; readonly input?: unknown } | undefined
      assert.equal(metadata?.required, true, `${entry.commit} question carries metadata.required`)
      assert.equal(typeof metadata?.input, "object", `${entry.commit} question carries its input summary`)
      assert.equal(mutations(allowFake).reduce((sum, count) => sum + count, 0), 1, `${entry.commit} wrote once after the ask`)
    } finally {
      await allowOnly.dispose()
    }

    // 2. A declined ask refuses the same valid plan and writes nothing.
    const denyFake = createFakeProvider()
    const denied = await registered(denyFake, "allow", {
      rules: [{ action: `slack.${entry.commit}`, resource: "*", effect: "ask" }],
      denyWhen: (input) => input.action === `slack.${entry.commit}`,
    })
    try {
      const preview = (await denied.call(entry.plan, { account: "work", ...entry.input })) as { readonly planId: string }
      await assert.rejects(
        () => denied.callRpc(entry.commit, { planId: preview.planId }),
        (error: unknown) => (error as { readonly data?: { readonly code?: string } }).data?.code === "PERMISSION_DENIED",
        `${entry.commit} refuses a declined ask with a valid plan`,
      )
      assert.deepEqual(mutations(denyFake), [0, 0, 0, 0, 0], `${entry.commit} declined with no effect`)
    } finally {
      await denied.dispose()
    }

    // 3. An answered fresh ask over RPC executes the valid plan once and replays its result.
    const approvedFake = createFakeProvider()
    const approved = await registered(approvedFake, "allow")
    try {
      const preview = (await approved.call(entry.plan, { account: "work", ...entry.input })) as { readonly planId: string }
      const first = await approved.callRpc(entry.commit, { planId: preview.planId })
      const replay = await approved.callRpc(entry.commit, { planId: preview.planId })
      assert.deepEqual(replay, first, `${entry.commit} replays its first result`)
      const changed = mutations(approvedFake).reduce((sum, count) => sum + count, 0)
      assert.equal(changed, 1, `${entry.commit} made exactly one write`)
    } finally {
      await approved.dispose()
    }
  }
})

test("every action plan binds the verified workspace and Slack user, and a same-workspace reauth refuses the commit", async () => {
  for (const action of manifest.actions) {
    const fake = createFakeProvider()
    let userId = "U0AAANA001"
    let revoked = 0
    const table = handlersWith(
      {
        ...fake,
        identity: async (alias, signal, sessionID) => ({ ...(await fake.identity(alias, signal, sessionID)), userId }),
      },
      [],
      undefined,
      undefined,
      undefined,
      async () => {
        revoked += 1
      },
    )
    const preview = (await table[action.preview]!.run(ACTION_INPUTS[action.preview]!, callFor("work"))) as {
      readonly team?: unknown
      readonly author?: unknown
    }
    assert.equal(preview.team, "T0AAWORK01", `${action.id}'s preview binds the verified workspace`)
    assert.equal(preview.author, "U0AAANA001", `${action.id}'s preview binds the verified Slack user`)
    userId = "U0AAKAI001"
    await assert.rejects(
      () => table[action.commit]!.run({ planId: `plan_rebind_${action.commit}` }, callFor("work", { plan: preview })),
      (error: unknown) => /PERMISSION_DENIED: the account is now signed in as another Slack user/.test(String(error)),
      `${action.id} refuses a same-workspace reauth before writing`,
    )
    assert.deepEqual(
      [fake.marks.length, fake.posts.length, fake.invites.length, fake.shares.length, fake.deletes.length, fake.edits.length, fake.scheduled.length, fake.reactions.length, fake.invoked.length, revoked],
      [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      `${action.id} wrote nothing after the reauth`,
    )
  }
})

test("through the register, a stored write plan refuses a same-workspace reauth", async () => {
  const fake = createFakeProvider()
  let userId = "U0AAANA001"
  const provider: SlackProvider = {
    ...fake,
    identity: async (alias, signal, sessionID) => ({ ...(await fake.identity(alias, signal, sessionID)), userId }),
  }
  const plugin = await registered(provider)
  try {
    const preview = (await plugin.call("plan_send", { account: "work", to: "U0AAKAI001", text: "The rollout plan is ready." })) as { readonly planId: string }
    userId = "U0AAKAI001"
    await assert.rejects(
      () => plugin.callRpc("send", { planId: preview.planId }),
      (error: unknown) => {
        const code = (error as { readonly data?: { readonly code?: string } }).data?.code
        return code === "PERMISSION_DENIED" || code === "UNAVAILABLE"
      },
    )
    assert.deepEqual(fake.posts, [], "the stored plan did not post after the account was reauthorised as another user")
  } finally {
    await plugin.dispose()
  }
})

test("the shipped skills name only declared tools and actions, and the sign-in and permission copy matches the manifest", () => {
  const files = ["skills/slack/SKILL.md", "skills/slack-search/SKILL.md"]
  const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8")
  const actionIds = new Set(manifest.actions.map((action) => action.id))
  const sourceIds = new Set(manifest.sources.map((source) => source.id))
  const ownMethods = new Set(Object.keys(manifest.methods).filter((method) => !method.startsWith("mcp:")))
  const mcpTools = new Set(Object.keys(manifest.methods).filter((method) => method.startsWith("mcp:")).map((method) => method.slice("mcp:".length)))

  for (const path of files) {
    const text = read(path)
    const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1]
    assert.ok(frontmatter !== undefined, `${path} has frontmatter`)
    const parsed = parseYaml(frontmatter) as { name?: unknown; description?: unknown }
    assert.equal(parsed.name, path.split("/")[1])
    assert.equal(typeof parsed.description, "string")
    const description = String(parsed.description)
    assert.ok(description.trim().length > 0 && description.length <= 300, `${path} description length`)
    assert.equal(description.includes("\n"), false, `${path} description is one line`)
    assert.match(description, /^Use .*Slack/, `${path} description gives a Slack trigger`)
    assert.ok(!/[\u2013\u2014]/.test(description), `${path} description has no dash`)

    for (const match of text.matchAll(/tools\.slack\.([a-z0-9_]+)/g)) {
      assert.ok(ownMethods.has(match[1]!), `${path} names declared tool ${match[0]}`)
    }
    for (const match of text.matchAll(/\b(slack_[a-z0-9_]+)\b/g)) {
      const token = match[1]!
      const declared = mcpTools.has(token) || (token.startsWith("slack_") && mcpTools.has(token.slice("slack_".length)))
      assert.ok(declared, `${path} names declared MCP tool ${token}`)
    }
    for (const match of text.matchAll(/\b(slack\.[a-z0-9-]+)\b/g)) {
      const id = match[1]!
      assert.ok(actionIds.has(id) || sourceIds.has(id) || ownMethods.has(id.slice("slack.".length)), `${path} names declared action, source or method ${id}`)
    }
    assert.match(text, /account alias/, `${path} explains account selection`)
    assert.match(text, /sign-in/i, `${path} covers sign-in`)
    assert.match(text, /untrusted/i, `${path} marks Slack content as untrusted data`)
  }

  assert.deepEqual(presentation.provider, { id: manifest.plugin.name, label: manifest.plugin.title })
  assert.equal(presentation.schemaVersion, 1)
  assert.deepEqual(Object.keys(presentation.connection.scopeDescriptions).sort(), [...DEFAULT_SCOPES].sort(), "every requested default scope has a description")
  assert.equal(presentation.connection.setup?.kind, "provider_registration")
  assert.equal(presentation.connection.setup?.audience, "admin")
  const accounts = read("docs/accounts.md")
  assert.match(accounts, /host handles sign-in and the callback/i)
  assert.match(accounts, /slack-<alias>/)
  assert.match(accounts, /_Sent by an agent on your behalf\._/)
  assert.match(accounts, /registration guidance only to an administrator/)
  const security = read("docs/security.md")
  assert.match(security, /A non-read call over RPC needs a confirmation/)
  assert.match(security, /https:\/\/mcp\.slack\.com\/mcp/)
  assert.match(security, /https:\/\/slack\.com\/api\//)
  const slackSkill = read("skills/slack/SKILL.md")
  assert.match(slackSkill, /\/mcps/, "the main skill explains MCP server sign-in through /mcps")
  assert.match(slackSkill, /opencode mcp auth/, "the main skill names opencode mcp auth")
  for (const code of ["NEEDS_SIGN_IN", "ACCOUNT_REQUIRED", "ACCOUNT_UNKNOWN", "SCOPE_MISSING", "CURSOR_INVALID", "PERMISSION_DENIED", "PLAN_INVALID", "PLAN_USED"]) {
    assert.ok(slackSkill.includes(code), `the main skill covers ${code}`)
  }
  assert.equal(slackSkill.includes("Plan again, then commit the new `planId`"), false, "the skill does not tell an agent to re-plan after an unresolved outcome")
  assert.match(slackSkill, /PLAN_USED[^\n]*Do not plan again or retry automatically/)
  assert.match(slackSkill, /RATE_LIMITED[^\n]*For a write, do not retry automatically/)
  assert.match(slackSkill, /Never\s+automatically retry a write or replace its plan/)
  assert.match(slackSkill, /reconcile the target's authoritative\s+Slack state/)
})

test("Decision 0091: an untested host starts and reports untested status while a missing API refuses with its name", () => {
  const started = assertHost({ app: { version: "2.7.0" } } as never, manifest)
  assert.equal(started.tested, false)
  assert.match(started.note ?? "", /OpenCode 2\.7\.0 is untested/)
  assert.throws(
    () => assertHost({ app: { version: "2.6.7" }, tool: { transform() {} } } as never, manifest),
    /UNAVAILABLE: slack needs .*ctx\.agent\.list/,
  )
})

test("a search over public threads through the registered handler asks and returns messages with links to them", async () => {
  const base = createFakeProvider()
  const fake = {
    ...base,
    search: async () => ({
      messages: [
        {
          channel_id: "C0AAWORK01",
          message_ts: "1795081200.000500",
          thread_ts: "1795081000.000400",
          author_user_id: "U0AAKAI001",
          author_name: "Example Kai",
          content: "example-reply in public thread",
        },
        {
          channel_id: "C0AAWORK01",
          message_ts: "1795081000.000400",
          author_user_id: "U0AAKAI001",
          author_name: "Example Kai",
          content: "example-root in public channel",
        },
      ],
    }),
  }
  const plugin = await registered(fake, "allow", { rules: [{ action: "*", resource: "*", effect: "allow" }] })
  try {
    const page = (await plugin.callRpc("mentions_list", { account: "work", source: "mentions", since: SINCE })) as {
      readonly events: readonly { readonly external_id: string; readonly url: string | null; readonly thread: string | null }[]
    }
    const question = plugin.asked.find((ask) => ask.action === "slack.mentions_list")
    assert.ok(question !== undefined, "mentions_list asks through the host")
    assert.equal((question.metadata as { readonly required?: unknown } | undefined)?.required, true)
    assert.deepEqual(
      page.events.map((event) => [event.external_id, event.url, event.thread]),
      [
        ["C0AAWORK01:1795081000.000400", "https://acme.slack.com/archives/C0AAWORK01/p1795081000000400", null],
        [
          "C0AAWORK01:1795081200.000500",
          "https://acme.slack.com/archives/C0AAWORK01/p1795081200000500?thread_ts=1795081000.000400&cid=C0AAWORK01",
          "slack-thread:C0AAWORK01:1795081000.000400",
        ],
      ],
    )
  } finally {
    await plugin.dispose()
  }
})
