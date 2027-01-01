/**
 * Scoped Slack #236 conformance proof.
 *
 * The programmatic fixture is checked through its public factory and adapters, then through real Slack plugin callbacks
 * from the byte-checked packed entry on the pinned OpenCode 2.6.7 SDK host and through the repository's faithful public
 * registration harness. No real Slack account, network, model or service is touched. Direct fixture checks are not a
 * generic `runConformance` result, and the synthetic results are distinct from real provider or workflow qualification.
 */
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { test } from "node:test"
import { OpenCode } from "@opencode/sdk"
import { ACCESS_LEVELS, evaluate, rulesFor, toolAction, type PermissionRule } from "@we-the-rebel-alliance/plugin-contract/access"
import {
  isTrustedSyntheticFixture,
  syntheticProviderFixture,
  type SyntheticEffectInput,
  type SyntheticProviderContext,
  type SyntheticProviderFixture,
} from "@we-the-rebel-alliance/plugin-contract/conformance"
import { serverName } from "../../src/accounts.ts"
import { manifest } from "../../src/manifest.ts"
import { createSlackProvider } from "../../src/provider/slack.ts"
import { callFor, handlersWith } from "../support/context.ts"
import { registered } from "../support/register.ts"
import {
  SLACK_ACTION_INPUTS,
  SLACK_EXPECTED_EFFECTS,
  SLACK_FIXTURE_ACCOUNTS,
  SLACK_FIXTURE_ALIASES,
  SLACK_FIXTURE_AS_OF,
  SLACK_FIXTURE_CREDENTIALS,
  SLACK_FIXTURE_INPUTS,
  SLACK_MCP_TOOLS,
  SLACK_FIXTURE_REFERENCE,
  SLACK_MCP_READ_ARGUMENTS,
  SLACK_RAW_MUTATION_ARGUMENTS,
  createFixture,
  createSlackFixtureProvider,
  createSlackFixtureState,
  slackAnswerAsk,
  slackSyntheticFixture,
  type SlackFetchObservation,
  type SlackMcpObservation,
  callSlackFetch,
  callSlackMcp,
} from "../conformance/synthetic-fixture.ts"

const ROOT = fileURLToPath(new URL("../..", import.meta.url))
const WORK_PUBLIC = "C0AAWORK01"
const WORK_DM = "D0AAKAI001"
const WORK_SELF = "U0AAANA001"
const WORK_KAI = "U0AAKAI001"
const WORK_LEE = "U0AALEE001"
const PERSONAL_SELF = "U0BBANA002"
const PERSONAL_DM = "D0BBROWAN1"
const REPLY_TS = "1795085000.000700"
const POST_AT = "1808000000"
const AGENT_LINE = "_Sent by an agent on your behalf._"
const WORK_POSTED_REPLY = `Thanks, I will look at the notes today.\n\n${AGENT_LINE}`
const WORK_POSTED_SEND = `The rollout plan is ready for your review.\n\n${AGENT_LINE}`
const WORK_POSTED_SCHEDULE = `The queue switch is complete.\n\n${AGENT_LINE}`
const WORK_UPDATED_TEXT = "The queue migration is on for Friday. The runbook is in the shared space."
const WORK_CANVAS_INITIAL = "# Migration notes\n\nInitial canvas content."

function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null) return value
  for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child)
  return Object.freeze(value)
}

function freshState(): Record<string, unknown> {
  return structuredClone(createSlackFixtureState()) as unknown as Record<string, unknown>
}

function contextOf(state: Record<string, unknown>, account: "work" | "personal" = "work", effects: SyntheticEffectInput[] = []): {
  readonly context: SyntheticProviderContext
  readonly effects: SyntheticEffectInput[]
} {
  const context: SyntheticProviderContext = {
    state,
    account,
    credentials: { ...SLACK_FIXTURE_CREDENTIALS },
    recordEffect(input) {
      effects.push(structuredClone(input))
    },
  }
  return { context, effects }
}

function fetchRequest(account: "work" | "personal", method: string, params: Record<string, string>, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const body = new URLSearchParams(params).toString()
  return {
    url: `https://slack.com/api/${method}`,
    method: "POST",
    headers: {
      authorization: `Bearer ${SLACK_FIXTURE_CREDENTIALS[account]}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body,
    json: undefined,
    account,
    ...overrides,
  }
}

async function runFetch(
  state: Record<string, unknown>,
  account: "work" | "personal",
  method: string,
  params: Record<string, string>,
  options: { readonly overrides?: Record<string, unknown>; readonly contextAccount?: "work" | "personal" | undefined } = {},
) {
  const effects: SyntheticEffectInput[] = []
  const attempts: SlackFetchObservation[] = []
  const context = contextOf(state, options.contextAccount ?? account, effects).context
  const request = fetchRequest(account, method, params, options.overrides) as never
  const response = await callSlackFetch(request, context, (observation) => attempts.push(observation))
  return { response, effects, attempts, request }
}

async function attemptFetch(
  state: Record<string, unknown>,
  account: "work" | "personal",
  method: string,
  params: Record<string, string>,
  options: { readonly overrides?: Record<string, unknown>; readonly contextAccount?: "work" | "personal" | undefined } = {},
) {
  const effects: SyntheticEffectInput[] = []
  const attempts: SlackFetchObservation[] = []
  const context = contextOf(state, options.contextAccount ?? account, effects).context
  const request = fetchRequest(account, method, params, options.overrides) as never
  try {
    const response = await callSlackFetch(request, context, (observation) => attempts.push(observation))
    return { ok: true as const, response, effects, attempts, request }
  } catch (error) {
    return { ok: false as const, error: error instanceof Error ? error.message : String(error), effects, attempts, request }
  }
}

async function runMcp(
  state: Record<string, unknown>,
  account: "work" | "personal",
  tool: string,
  args: Record<string, unknown>,
  options: { readonly server?: string; readonly callAccount?: string | undefined; readonly contextAccount?: "work" | "personal" | undefined } = {},
) {
  const effects: SyntheticEffectInput[] = []
  const attempts: SlackMcpObservation[] = []
  const call = {
    server: options.server ?? serverName(account),
    ...(Object.hasOwn(options, "callAccount") ? (options.callAccount === undefined ? {} : { account: options.callAccount }) : { account }),
    tool,
    arguments: structuredClone(args),
  }
  const context = contextOf(state, Object.hasOwn(options, "contextAccount") ? (options.contextAccount as "work" | "personal") : account, effects).context
  const response = await callSlackMcp(call as never, context, (observation) => attempts.push(observation))
  return { response, effects, attempts, call }
}

async function attemptMcp(
  state: Record<string, unknown>,
  account: "work" | "personal",
  tool: string,
  args: Record<string, unknown>,
  options: { readonly server?: string; readonly callAccount?: string | undefined; readonly contextAccount?: "work" | "personal" | undefined } = {},
) {
  const effects: SyntheticEffectInput[] = []
  const attempts: SlackMcpObservation[] = []
  const call = {
    server: options.server ?? serverName(account),
    ...(Object.hasOwn(options, "callAccount") ? (options.callAccount === undefined ? {} : { account: options.callAccount }) : { account }),
    tool,
    arguments: structuredClone(args),
  }
  const context = contextOf(state, Object.hasOwn(options, "contextAccount") ? (options.contextAccount as "work" | "personal") : account, effects).context
  try {
    const response = await callSlackMcp(call as never, context, (observation) => attempts.push(observation))
    return { ok: true as const, response, effects, attempts, call }
  } catch (error) {
    return { ok: false as const, error: error instanceof Error ? error.message : String(error), effects, attempts, call }
  }
}

function atPath(root: unknown, path: readonly string[]): { present: boolean; value: unknown } {
  let current: unknown = root
  for (const segment of path) {
    if (typeof current !== "object" || current === null || Array.isArray(current) || !Object.hasOwn(current, segment)) return { present: false, value: undefined }
    current = (current as Record<string, unknown>)[segment]
  }
  return { present: true, value: current }
}

function withoutPath(root: unknown, path: readonly string[]): unknown {
  const copy = structuredClone(root)
  let parent: unknown = copy
  for (const segment of path.slice(0, -1)) {
    if (typeof parent !== "object" || parent === null) return copy
    parent = (parent as Record<string, unknown>)[segment]
  }
  if (typeof parent === "object" && parent !== null) delete (parent as Record<string, unknown>)[path.at(-1)!]
  return copy
}

function applyExpectedTransition(root: Record<string, unknown>, expected: { readonly path: readonly string[]; readonly before?: unknown; readonly after?: unknown }): Record<string, unknown> {
  const copy = structuredClone(root)
  let parent: Record<string, unknown> = copy
  for (const segment of expected.path.slice(0, -1)) {
    const next = parent[segment]
    if (typeof next !== "object" || next === null || Array.isArray(next)) {
      if (!Object.hasOwn(expected, "after")) return copy
      const created: Record<string, unknown> = {}
      parent[segment] = created
      parent = created
    } else {
      parent = next as Record<string, unknown>
    }
  }
  const leaf = expected.path.at(-1)!
  if (Object.hasOwn(expected, "after")) parent[leaf] = structuredClone(expected.after)
  else delete parent[leaf]
  return copy
}

function assertTransition(before: Record<string, unknown>, after: Record<string, unknown>, expected: { readonly path: readonly string[]; readonly before?: unknown; readonly after?: unknown }): void {
  assert.deepEqual(withoutPath(before, expected.path), withoutPath(after, expected.path), `only ${expected.path.join(".")} may change`)
  const beforeAt = atPath(before, expected.path)
  const afterAt = atPath(after, expected.path)
  assert.equal(beforeAt.present, Object.hasOwn(expected, "before"), `before presence at ${expected.path.join(".")}`)
  if (Object.hasOwn(expected, "before")) assert.deepEqual(beforeAt.value, expected.before)
  assert.equal(afterAt.present, Object.hasOwn(expected, "after"), `after presence at ${expected.path.join(".")}`)
  if (Object.hasOwn(expected, "after")) assert.deepEqual(afterAt.value, expected.after)
}

const WORK_ACTION_DEFINITIONS_REFERENCE = deepFreeze(structuredClone(SLACK_FIXTURE_REFERENCE.expectedEffects))

test("the fixture is trusted, immutable, matches the captured reference and delegates to a separately loaded public factory", async () => {
  const reference = deepFreeze({
    plugin: "slack",
    accounts: structuredClone(SLACK_FIXTURE_ACCOUNTS),
    state: createSlackFixtureState(),
    inputs: structuredClone(SLACK_FIXTURE_INPUTS),
    expectedEffects: structuredClone(SLACK_EXPECTED_EFFECTS),
    mcpTools: structuredClone(SLACK_MCP_TOOLS),
    actionInputs: structuredClone(SLACK_ACTION_INPUTS),
    rawMutationArguments: structuredClone(SLACK_RAW_MUTATION_ARGUMENTS),
    rawReadArguments: structuredClone(SLACK_MCP_READ_ARGUMENTS),
  })
  assert.equal(isTrustedSyntheticFixture(slackSyntheticFixture), true)
  assert.equal(slackSyntheticFixture.kind, "synthetic-provider-fixture")
  assert.equal(slackSyntheticFixture.plugin, manifest.plugin.name)
  assert.equal(slackSyntheticFixture.plugin, "slack")
  assert.deepEqual(slackSyntheticFixture.accounts, reference.accounts)
  assert.deepEqual(slackSyntheticFixture.state, reference.state)
  assert.deepEqual(slackSyntheticFixture.inputs, reference.inputs)
  assert.deepEqual(slackSyntheticFixture.expectedEffects, reference.expectedEffects)
  assert.equal(Object.isFrozen(slackSyntheticFixture.state), true)
  assert.equal(Object.isFrozen(slackSyntheticFixture.inputs), true)
  assert.equal(Object.isFrozen(slackSyntheticFixture.expectedEffects), true)
  assert.deepEqual(slackSyntheticFixture.accounts.map((account) => account.alias), ["work", "personal"])
  for (const account of slackSyntheticFixture.accounts) {
    assert.match(account.credential ?? "", /^synthetic-/)
    assert.deepEqual(account.profile, {})
  }
  assert.deepEqual(Object.keys(slackSyntheticFixture.inputs).sort(), [
    ...manifest.actions.map((action) => action.preview),
    "status",
    "accounts_list",
    "probe",
    "events_list",
    "mentions_list",
    "direct_list",
    "thread_read",
    "direct_thread_read",
    "channels_list",
    "channels_snapshot",
    "users_snapshot",
  ].sort())
  assert.deepEqual(
    SLACK_MCP_TOOLS.map((tool) => tool.name).sort(),
    Object.keys(manifest.methods)
      .filter((method) => method.startsWith("mcp:"))
      .map((method) => method.slice("mcp:".length))
      .sort(),
  )
  assert.equal(SLACK_MCP_TOOLS.length, 27)
  const mutating = Object.entries(manifest.methods)
    .filter(([method, item]) => method.startsWith("mcp:") && (item.class !== "read" || item.effect === "deny"))
    .map(([method]) => method.slice("mcp:".length))
    .sort()
  assert.deepEqual(SLACK_MCP_TOOLS.filter((tool) => tool.mutating === true).map((tool) => tool.name).sort(), mutating)
  assert.equal(Object.keys(SLACK_EXPECTED_EFFECTS).length, 33)
  for (const key of Object.keys(SLACK_EXPECTED_EFFECTS)) {
    assert.notEqual(key, "revoke")
    const expected = SLACK_EXPECTED_EFFECTS[key]!
    assert.equal(expected.account, "work")
    assert.equal(expected.operation.length > 0, true)
    assert.equal(expected.target.length > 0, true)
    assert.equal(Object.hasOwn(expected.state, "before") || Object.hasOwn(expected.state, "after"), true)
  }
  assert.equal(Object.hasOwn(SLACK_EXPECTED_EFFECTS, "revoke"), false)
  assert.equal(Object.hasOwn(SLACK_EXPECTED_EFFECTS, "plan_revoke"), false)
  assert.deepEqual(Object.keys(SLACK_EXPECTED_EFFECTS).filter((key) => key.startsWith("mcp:")).sort(), mutating.map((tool) => `mcp:${tool}`).sort())

  let capturedSpec: Record<string, unknown> | undefined
  const capture = (spec: unknown): Record<string, unknown> => {
    const held = spec as Record<string, unknown>
    return { ...held, mcp: { ...(held["mcp"] as Record<string, unknown>) } }
  }
  const fixture = createFixture((spec) => {
    capturedSpec = capture(spec)
    assert.equal(spec.plugin, "slack")
    return syntheticProviderFixture(spec)
  })
  assert.equal(isTrustedSyntheticFixture(fixture), true)
  assert.notEqual(fixture, slackSyntheticFixture)
  assert.deepEqual(capturedSpec?.["plugin"], reference.plugin)
  assert.deepEqual(capturedSpec?.["accounts"], reference.accounts)
  assert.deepEqual(capturedSpec?.["state"], reference.state)
  assert.deepEqual(capturedSpec?.["inputs"], reference.inputs)
  assert.deepEqual(capturedSpec?.["expectedEffects"], reference.expectedEffects)
  assert.deepEqual((capturedSpec?.["mcp"] as { tools?: unknown } | undefined)?.tools, reference.mcpTools)
  assert.equal(capturedSpec?.["fetch"], callSlackFetch, "the factory received the retained fetch adapter")
  assert.equal((capturedSpec?.["mcp"] as { call?: unknown } | undefined)?.call, callSlackMcp, "the factory received the retained MCP adapter")
  assert.equal(capturedSpec?.["answerAsk"], slackAnswerAsk, "the factory received the retained ask adapter")
  assert.equal(Object.hasOwn(capturedSpec ?? {}, "options"), false)
  assert.equal(Object.hasOwn(capturedSpec ?? {}, "mcpStatus"), false)
  assert.deepEqual(fixture.accounts, reference.accounts)
  assert.deepEqual(fixture.state, reference.state)
  assert.deepEqual(fixture.inputs, reference.inputs)
  assert.deepEqual(fixture.expectedEffects, reference.expectedEffects)

  // Instrumented graph: invoke the adapters actually retained in the factory spec, not only the module exports.
  const graphState = structuredClone(reference.state) as unknown as Record<string, unknown>
  const graphEffects: SyntheticEffectInput[] = []
  const graphContext: SyntheticProviderContext = {
    state: graphState,
    account: "work",
    credentials: { ...SLACK_FIXTURE_CREDENTIALS },
    recordEffect(input) {
      graphEffects.push(structuredClone(input))
    },
  }
  const retainedFetch = capturedSpec?.["fetch"] as typeof callSlackFetch
  const retainedMcp = (capturedSpec?.["mcp"] as { call: typeof callSlackMcp }).call
  const retainedAsk = capturedSpec?.["answerAsk"] as (ask: { action: string; resources: readonly string[]; probe: string }) => string
  const authResponse = await retainedFetch(
    {
      url: "https://slack.com/api/auth.test",
      method: "POST",
      headers: { authorization: `Bearer ${SLACK_FIXTURE_CREDENTIALS.work}`, "content-type": "application/x-www-form-urlencoded" },
      body: "",
      json: undefined,
      account: "work",
    } as never,
    graphContext,
  )
  assert.deepEqual(authResponse.body, { ok: true, team_id: "T0AAWORK01", team: "Acme", user_id: WORK_SELF, user: "Ana Silva", url: "https://acme.slack.com/" })
  assert.equal(graphEffects.length, 0, "the retained fetch read recorded no effect")
  const retainedResult = await retainedMcp(
    {
      server: "slack-work",
      account: "work",
      tool: "slack_create_canvas",
      arguments: { title: "Migration notes", content: "# Migration\n\nThe queue migration is on for Thursday." },
    },
    graphContext,
  )
  assert.deepEqual(retainedResult, MUTATION_RESPONSES["slack_create_canvas"], "retained MCP adapter response")
  assert.equal(graphEffects.length, 1)
  assert.deepEqual(
    { operation: graphEffects[0]!.operation, account: graphEffects[0]!.account, target: graphEffects[0]!.target },
    { operation: "slack_create_canvas", account: "work", target: "F0AACANVAS2" },
  )
  const expectedGraphState = applyExpectedTransition(reference.state as unknown as Record<string, unknown>, reference.expectedEffects["mcp:slack_create_canvas"]!.state)
  assert.deepEqual(graphState, expectedGraphState, "instrumented graph full state equals independent reference")
  assert.equal(retainedAsk({ action: "slack.send", resources: ["work:chat.postMessage"], probe: "refusal" }), "deny")

  const sentinel = { kind: "external-kit-fixture", trustedBy: "caller" } as unknown as ReturnType<typeof syntheticProviderFixture>
  assert.throws(() => createFixture(() => sentinel), /SYNTHETIC_FIXTURE_INVALID: .*(unchecked fixture|unexpected descriptors)/)
  assert.throws(() => createFixture((spec) => ({ ...syntheticProviderFixture(spec) }) as ReturnType<typeof syntheticProviderFixture>), /SYNTHETIC_FIXTURE_INVALID: .*mutable/)
  assert.throws(
    () => createFixture((spec) => Object.freeze({ ...syntheticProviderFixture(spec), state: { ...spec.state } }) as ReturnType<typeof syntheticProviderFixture>),
    /SYNTHETIC_FIXTURE_INVALID: .*mutable/,
  )
  assert.equal(isTrustedSyntheticFixture({ ...syntheticProviderFixture({ plugin: "slack" }) }), false)
  for (const tampered of [
    (spec: Parameters<typeof syntheticProviderFixture>[0]) => syntheticProviderFixture({ ...spec, plugin: "other" }),
    (spec: Parameters<typeof syntheticProviderFixture>[0]) => syntheticProviderFixture({ ...spec, accounts: [] }),
    (spec: Parameters<typeof syntheticProviderFixture>[0]) => syntheticProviderFixture({ ...spec, state: {} }),
    (spec: Parameters<typeof syntheticProviderFixture>[0]) => syntheticProviderFixture({ ...spec, inputs: {} }),
    (spec: Parameters<typeof syntheticProviderFixture>[0]) => syntheticProviderFixture({ ...spec, expectedEffects: {} }),
  ]) {
    assert.throws(() => createFixture(tampered as never), /SYNTHETIC_FIXTURE_INVALID: .*immutable Slack fixture reference|unexpected descriptors|uncertain descriptor/)
  }
  assert.throws(
    () => createFixture((spec) => syntheticProviderFixture({ ...spec, uncertain: { method: "reply" } }) as never),
    /SYNTHETIC_FIXTURE_INVALID: .*uncertain descriptor/,
  )
  assert.throws(
    () =>
      createFixture((spec) => {
        const mutableSpec = spec as unknown as { readonly inputs: Record<string, Record<string, unknown>>; readonly accounts: { readonly profile: Record<string, unknown> }[] }
        mutableSpec.inputs["extra_method"] = {}
        mutableSpec.accounts[0]!.profile["unexpected"] = true
        return syntheticProviderFixture(spec)
      }),
    /SYNTHETIC_FIXTURE_INVALID: .*immutable Slack fixture reference/,
    "the reference was captured before the factory could mutate its supplied spec",
  )
  for (const [label, tampered] of [
    ["hidden uncertain", (source: ReturnType<typeof syntheticProviderFixture>) => {
      const copy = { ...source }
      Object.defineProperty(copy, "uncertain", { value: Object.freeze({ method: "reply" }), enumerable: false, configurable: false, writable: false })
      return Object.freeze(copy)
    }],
    ["extra field", (source: ReturnType<typeof syntheticProviderFixture>) => Object.freeze({ ...source, extra: null })],
    ["symbol field", (source: ReturnType<typeof syntheticProviderFixture>) => {
      const copy = { ...source }
      Object.defineProperty(copy, Symbol("extra"), { value: true })
      return Object.freeze(copy)
    }],
    ["getter", (source: ReturnType<typeof syntheticProviderFixture>) => {
      const copy = { ...source }
      Object.defineProperty(copy, "plugin", { get: () => "slack", enumerable: true, configurable: false })
      return Object.freeze(copy)
    }],
    ["null accounts", (source: ReturnType<typeof syntheticProviderFixture>) => Object.freeze({ ...source, accounts: null })],
    ["undefined state", (source: ReturnType<typeof syntheticProviderFixture>) => Object.freeze({ ...source, state: undefined })],
    ["undefined extra", (source: ReturnType<typeof syntheticProviderFixture>) => Object.freeze({ ...source, extra: undefined })],
    ["nested undefined", (source: ReturnType<typeof syntheticProviderFixture>) => {
      const inputs = Object.freeze({ ...source.inputs, extra: undefined })
      return Object.freeze({ ...source, inputs })
    }],
    ["sparse accounts", (source: ReturnType<typeof syntheticProviderFixture>) => Object.freeze({ ...source, accounts: Object.freeze(new Array(source.accounts.length)) })],
    ["decorated accounts", (source: ReturnType<typeof syntheticProviderFixture>) => Object.freeze({ ...source, accounts: Object.freeze(Object.assign([...source.accounts], { unexpected: true })) })],
    ["extensible root", (source: ReturnType<typeof syntheticProviderFixture>) => Object.create(Object.getPrototypeOf(source), Object.getOwnPropertyDescriptors(source))],
  ] as const) {
    assert.throws(
      () => createFixture((spec) => tampered(syntheticProviderFixture(spec)) as ReturnType<typeof syntheticProviderFixture>),
      /SYNTHETIC_FIXTURE_INVALID/,
      label,
    )
  }


  const poetry = createFixture((spec) => {
    capturedSpec = capture(spec)
    return syntheticProviderFixture(spec)
  }, { options: { events: { channels: [WORK_PUBLIC] } }, mcpStatus: { "slack-work": { status: "connected" } } })
  assert.equal(isTrustedSyntheticFixture(poetry), true)
  assert.deepEqual(capturedSpec?.["options"], { events: { channels: [WORK_PUBLIC] } })
  assert.deepEqual(capturedSpec?.["mcpStatus"], { "slack-work": { status: "connected" } })

  const copyRoot = mkdtempSync(join(tmpdir(), "slack-fixture-kit-copy-"))
  try {
    const sourceDist = join(ROOT, "node_modules", "@we-the-rebel-alliance", "plugin-contract", "dist")
    const cleanDir = join(copyRoot, "clean")
    const probeDir = join(copyRoot, "probe")
    cpSync(sourceDist, cleanDir, { recursive: true })
    cpSync(sourceDist, probeDir, { recursive: true })
    const probeChunkFile = readdirSync(join(probeDir, "chunks"))
      .filter((name) => name.endsWith(".js"))
      .map((name) => join(probeDir, "chunks", name))
      .find((file) => readFileSync(file, "utf8").includes("function serializeSyntheticFixture("))
    assert.ok(probeChunkFile !== undefined, "the disposable probe copy has one serialization chunk")
    appendFileSync(probeChunkFile, "\nexport { serializeSyntheticFixture as observeRealFixture }\n")
    const clean = (await import(pathToFileURL(join(cleanDir, "conformance.js")).href)) as {
      readonly syntheticProviderFixture: typeof syntheticProviderFixture
      readonly isTrustedSyntheticFixture: (value: unknown) => value is SyntheticProviderFixture
    }
    const probe = (await import(pathToFileURL(join(probeDir, "conformance.js")).href)) as {
      readonly syntheticProviderFixture: typeof syntheticProviderFixture
      readonly isTrustedSyntheticFixture: (value: unknown) => value is SyntheticProviderFixture
    }
    const probeChunk = (await import(pathToFileURL(probeChunkFile).href)) as {
      readonly observeRealFixture: (value: SyntheticProviderFixture) => {
        readonly serialized: Record<string, unknown>
        readonly adapters: { readonly fetch?: unknown; readonly answerAsk?: unknown; readonly mcpCall?: unknown }
      }
    }
    assert.notEqual(clean.syntheticProviderFixture, syntheticProviderFixture)
    assert.notEqual(probe.syntheticProviderFixture, syntheticProviderFixture)
    const cleanFixture = createFixture(clean.syntheticProviderFixture as never)
    assert.equal(isTrustedSyntheticFixture(cleanFixture), false, "the local verifier does not own a clean module graph fixture")
    assert.equal(clean.isTrustedSyntheticFixture(cleanFixture), true, "the clean module graph owns its supplied factory's fixture")
    assert.equal(cleanFixture.plugin, reference.plugin)
    assert.deepEqual(cleanFixture.accounts, reference.accounts)
    assert.deepEqual(cleanFixture.state, reference.state)
    assert.deepEqual(cleanFixture.inputs, reference.inputs)
    assert.deepEqual(cleanFixture.expectedEffects, reference.expectedEffects)

    let originalProbeSpec:
      | {
          readonly fetch: unknown
          readonly answerAsk: unknown
          readonly mcpCall: unknown
          readonly mcpTools: unknown
        }
      | undefined
    const probeFixture = createFixture((spec) => {
      originalProbeSpec = { fetch: spec.fetch, answerAsk: spec.answerAsk, mcpCall: spec.mcp?.call, mcpTools: structuredClone(spec.mcp?.tools ?? []) }
      return probe.syntheticProviderFixture(spec) as never
    })
    assert.equal(isTrustedSyntheticFixture(probeFixture), false, "the local verifier does not own the probe module graph fixture")
    assert.equal(probe.isTrustedSyntheticFixture(probeFixture), true)
    const observed = probeChunk.observeRealFixture(probeFixture)
    assert.deepEqual(observed.serialized, {
      plugin: reference.plugin,
      accounts: reference.accounts,
      state: reference.state,
      inputs: reference.inputs,
      expectedEffects: reference.expectedEffects,
      mcpTools: reference.mcpTools,
      hasFetch: true,
      hasAnswerAsk: true,
      hasMcp: true,
      hasMcpCall: true,
    })
    assert.equal(observed.adapters.fetch, originalProbeSpec?.fetch, "probe fixture retained the supplied fetch callback")
    assert.equal(observed.adapters.answerAsk, originalProbeSpec?.answerAsk, "probe fixture retained the supplied ask callback")
    assert.equal(observed.adapters.mcpCall, originalProbeSpec?.mcpCall, "probe fixture retained the supplied MCP callback")
    assert.equal(observed.adapters.fetch, callSlackFetch)
    assert.equal(observed.adapters.answerAsk, slackAnswerAsk)
    assert.equal(observed.adapters.mcpCall, callSlackMcp)
    assert.deepEqual(originalProbeSpec?.mcpTools, reference.mcpTools)

    const retainedState = structuredClone(reference.state) as unknown as Record<string, unknown>
    const retainedEffects: SyntheticEffectInput[] = []
    const retainedContext: SyntheticProviderContext = {
      state: retainedState,
      account: "work",
      credentials: { ...SLACK_FIXTURE_CREDENTIALS },
      recordEffect(input) {
        retainedEffects.push(structuredClone(input))
      },
    }
    const retainedFetch = observed.adapters.fetch as typeof callSlackFetch
    const retainedMcp = observed.adapters.mcpCall as typeof callSlackMcp
    const retainedAsk = observed.adapters.answerAsk as typeof slackAnswerAsk
    assert.deepEqual(
      (
        await retainedFetch(
          {
            url: "https://slack.com/api/auth.test",
            method: "POST",
            headers: { authorization: `Bearer ${SLACK_FIXTURE_CREDENTIALS.work}`, "content-type": "application/x-www-form-urlencoded" },
            body: "",
            json: undefined,
            account: "work",
          } as never,
          retainedContext,
        )
      ).body,
      { ok: true, team_id: "T0AAWORK01", team: "Acme", user_id: WORK_SELF, user: "Ana Silva", url: "https://acme.slack.com/" },
    )
    assert.equal(retainedEffects.length, 0)
    assert.deepEqual(
      await retainedMcp(
        { server: "slack-work", account: "work", tool: "slack_create_canvas", arguments: { title: "Migration notes", content: "# Migration\n\nThe queue migration is on for Thursday." } },
        retainedContext,
      ),
      MUTATION_RESPONSES["slack_create_canvas"],
    )
    assert.deepEqual(retainedEffects.map((effect) => [effect.operation, effect.account, effect.target]), [["slack_create_canvas", "work", "F0AACANVAS2"]])
    assert.deepEqual(retainedState, applyExpectedTransition(reference.state as unknown as Record<string, unknown>, reference.expectedEffects["mcp:slack_create_canvas"]!.state))
    assert.equal(retainedAsk({ action: "slack.send", resources: ["work:chat.postMessage"], probe: "refusal" }), "deny")
    assert.throws(() => retainedAsk({ action: "slack.send", resources: [], probe: "approval" }), /INPUT_INVALID/)

    // Hidden substitution is invisible in the public fields but is caught at the instrumented boundary.
    for (const [label, mutate] of [
      ["fetch callback", (spec: Parameters<typeof syntheticProviderFixture>[0]) => ({ ...spec, fetch: () => ({ status: 200, body: { ok: true } }) })],
      ["ask callback", (spec: Parameters<typeof syntheticProviderFixture>[0]) => ({ ...spec, answerAsk: () => "approve" as const })],
      ["MCP callback", (spec: Parameters<typeof syntheticProviderFixture>[0]) => ({ ...spec, mcp: { ...spec.mcp, call: () => ({ ok: false }) } })],
      ["MCP tool declarations", (spec: Parameters<typeof syntheticProviderFixture>[0]) => ({ ...spec, mcp: { ...spec.mcp, tools: [] } })],
    ] as const) {
      let captured:
        | { readonly fetch: unknown; readonly answerAsk: unknown; readonly mcpCall: unknown; readonly mcpTools: unknown }
        | undefined
      const substituted = createFixture((spec) => {
        captured = { fetch: spec.fetch, answerAsk: spec.answerAsk, mcpCall: spec.mcp?.call, mcpTools: structuredClone(spec.mcp?.tools ?? []) }
        return probe.syntheticProviderFixture(mutate(spec) as never) as never
      })
      assert.equal(probe.isTrustedSyntheticFixture(substituted), true, `${label} still returns a trusted probe fixture`)
      const hidden = probeChunk.observeRealFixture(substituted)
      assert.equal(hidden.adapters.fetch === captured?.fetch && hidden.adapters.answerAsk === captured?.answerAsk && hidden.adapters.mcpCall === captured?.mcpCall && JSON.stringify(hidden.serialized["mcpTools"]) === JSON.stringify(captured?.mcpTools), false, `${label} substitution is detectable only through the instrumented graph`)
    }
    const substitutedTools = createFixture((spec) =>
      probe.syntheticProviderFixture({ ...spec, mcp: { ...spec.mcp, tools: [] } }) as never,
    )
    assert.deepEqual(probeChunk.observeRealFixture(substitutedTools).serialized["mcpTools"], [])
    assert.notDeepEqual(probeChunk.observeRealFixture(substitutedTools).serialized["mcpTools"], reference.mcpTools)
  } finally {
    rmSync(copyRoot, { recursive: true, force: true })
  }
  const fixtureUrl = JSON.stringify(pathToFileURL(join(ROOT, "test/conformance/synthetic-fixture.ts")).href)
  const childScript = `const mod = await import(${fixtureUrl}); const api = await import("@we-the-rebel-alliance/plugin-contract/conformance"); let captured; const fixture = mod.createFixture((spec) => { captured = spec; return api.syntheticProviderFixture(spec); }); const state = structuredClone(fixture.state); const effects = []; const context = { state, account: "work", credentials: mod.SLACK_FIXTURE_CREDENTIALS, recordEffect: (effect) => effects.push(effect) }; const auth = await captured.fetch({ url: "https://slack.com/api/auth.test", method: "POST", headers: { authorization: "Bearer " + mod.SLACK_FIXTURE_CREDENTIALS.work, "content-type": "application/x-www-form-urlencoded" }, body: "", account: "work" }, context); const response = await captured.mcp.call({ server: "slack-work", account: "work", tool: "slack_create_canvas", arguments: mod.SLACK_RAW_MUTATION_ARGUMENTS.slack_create_canvas }, context); const ask = captured.answerAsk({ action: "slack.send", resources: ["work:chat.postMessage"], probe: "refusal" }); let rejected = false; try { mod.createFixture((spec) => api.syntheticProviderFixture({ ...spec, plugin: "other" })); } catch { rejected = true; } let cleanRejected = false; try { mod.createFixture(() => ({ kind: "synthetic-provider-fixture", plugin: "slack" })); } catch { cleanRejected = true; } console.log(JSON.stringify({ trusted: api.isTrustedSyntheticFixture(fixture), plugin: fixture.plugin, accounts: fixture.accounts, initialState: fixture.state, inputs: fixture.inputs, expectedEffects: fixture.expectedEffects, authBody: auth.body, response, effects, finalState: state, ask, rejected, cleanRejected }));`
  const child = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", childScript], { cwd: ROOT, encoding: "utf8" })) as {
    readonly trusted: boolean
    readonly plugin: string
    readonly accounts: unknown
    readonly initialState: unknown
    readonly inputs: unknown
    readonly expectedEffects: unknown
    readonly authBody: unknown
    readonly response: unknown
    readonly effects: readonly { readonly operation: string; readonly account?: string; readonly target: string }[]
    readonly finalState: unknown
    readonly ask: string
    readonly rejected: boolean
    readonly cleanRejected: boolean
  }
  assert.equal(child.trusted, true)
  assert.deepEqual(child.accounts, reference.accounts)
  assert.deepEqual(child.initialState, reference.state)
  assert.deepEqual(child.inputs, reference.inputs)
  assert.deepEqual(child.expectedEffects, reference.expectedEffects)
  assert.equal(child.plugin, reference.plugin)
  assert.deepEqual(child.authBody, { ok: true, team_id: "T0AAWORK01", team: "Acme", user_id: WORK_SELF, user: "Ana Silva", url: "https://acme.slack.com/" })
  assert.deepEqual(child.response, MUTATION_RESPONSES["slack_create_canvas"])
  assert.deepEqual(child.effects.map((effect) => [effect.operation, effect.account, effect.target]), [["slack_create_canvas", "work", "F0AACANVAS2"]])
  assert.deepEqual(child.finalState, applyExpectedTransition(reference.state as unknown as Record<string, unknown>, reference.expectedEffects["mcp:slack_create_canvas"]!.state))
  assert.equal(child.ask, "deny")
  assert.equal(child.rejected, true, "clean graph rejects a mismatched plugin identity")
  assert.equal(child.cleanRejected, true, "clean graph rejects an untrusted fixture")

  for (const invalid of [
    () => createFixture(null as never),
    () => createFixture([] as never),
    () => createFixture({ permission: { allow: "*" } } as never),
    () => createFixture({ options: null as never }),
    () => createFixture({ options: { access: "all" } }),
    () => createFixture({ options: { accounts: {} } }),
    () => createFixture({ options: { allowUntestedHost: true } }),
    () => createFixture({ options: { execution: {} } }),
    () => createFixture({ options: { nested: { permission: "all" } } }),
    () => createFixture({ options: { constructor: "x" } }),
    () => createFixture({ mcpStatus: null as never }),
    () => createFixture({ mcpStatus: [] as never }),
    () => createFixture({ mcpStatus: { "slack-work": { status: "broken" } } as never }),
    () => createFixture({ mcpStatus: { "slack-work": { status: "failed" } } as never }),
    () => createFixture({ mcpStatus: { "slack-work": { status: "failed", error: "x", extra: true } } as never }),
    () => createFixture({ mcpStatus: { "slack-work": { status: "connected", error: "x" } } as never }),
  ]) {
    assert.throws(invalid, /SYNTHETIC_FIXTURE_INVALID/)
  }
  assert.equal(slackAnswerAsk({ action: "slack.send", resources: ["work:chat.postMessage"], probe: "refusal" }), "deny")
  assert.equal(slackAnswerAsk({ action: "slack.send", resources: ["work:chat.postMessage"], probe: "approval" }), "approve")
  for (const malformed of [
    null,
    {},
    { action: "other.send", resources: ["*"], probe: "approval" },
    { action: "slack.send", resources: "bad", probe: "approval" },
    { action: "slack.send", resources: [1], probe: "approval" },
    { action: "slack.send", resources: [""], probe: "approval" },
    { action: "slack.send", resources: [], probe: "approval" },
    { action: "slack.send", resources: ["*"], probe: "bogus" },
    { action: "slack.send", resources: ["*"], probe: "approval", extra: true },
  ]) {
    assert.throws(() => slackAnswerAsk(malformed as never), /INPUT_INVALID/)
  }
})

const ACTION_PROVIDER_CALLS: Readonly<
  Record<string, { readonly kind: "fetch"; readonly method: string; readonly params: Record<string, string>; readonly response: Record<string, unknown> } | { readonly kind: "mcp"; readonly tool: string }>
> = {
  reply: {
    kind: "fetch",
    method: "chat.postMessage",
    params: { channel: WORK_PUBLIC, text: WORK_POSTED_REPLY, thread_ts: "1795081200.000500" },
    response: { status: 200, body: { ok: true, channel: WORK_PUBLIC, ts: REPLY_TS } },
  },
  send: {
    kind: "fetch",
    method: "chat.postMessage",
    params: { channel: WORK_DM, text: WORK_POSTED_SEND },
    response: { status: 200, body: { ok: true, channel: WORK_DM, ts: REPLY_TS } },
  },
  delete: {
    kind: "fetch",
    method: "chat.delete",
    params: { channel: WORK_PUBLIC, ts: "1794996900.000100" },
    response: { status: 200, body: { ok: true, channel: WORK_PUBLIC, ts: "1794996900.000100" } },
  },
  mark_read: {
    kind: "fetch",
    method: "conversations.mark",
    params: { channel: WORK_PUBLIC, ts: "1794996900.000100" },
    response: { status: 200, body: { ok: true } },
  },
  channel_invite: {
    kind: "fetch",
    method: "conversations.invite",
    params: { channel: WORK_PUBLIC, users: WORK_LEE },
    response: { status: 200, body: { ok: true } },
  },
  react: {
    kind: "fetch",
    method: "reactions.add",
    params: { channel: WORK_PUBLIC, timestamp: "1794996900.000100", name: "thumbsup" },
    response: { status: 200, body: { ok: true } },
  },
  unreact: {
    kind: "fetch",
    method: "reactions.remove",
    params: { channel: WORK_PUBLIC, timestamp: "1794996900.000100", name: "wave" },
    response: { status: 200, body: { ok: true } },
  },
  edit: {
    kind: "fetch",
    method: "chat.update",
    params: { channel: WORK_PUBLIC, ts: "1794996900.000100", text: WORK_UPDATED_TEXT },
    response: { status: 200, body: { ok: true, channel: WORK_PUBLIC, ts: "1794996900.000100", text: WORK_UPDATED_TEXT } },
  },
  schedule: {
    kind: "fetch",
    method: "chat.scheduleMessage",
    params: { channel: WORK_DM, text: WORK_POSTED_SCHEDULE, post_at: POST_AT },
    response: { status: 200, body: { ok: true, channel: WORK_DM, ts: REPLY_TS, scheduled_message_id: "Q0AASCHED02" } },
  },
  channel_create: { kind: "mcp", tool: "slack_create_conversation" },
  canvas_create: { kind: "mcp", tool: "slack_create_canvas" },
  canvas_update: { kind: "mcp", tool: "slack_update_canvas" },
  list_create: { kind: "mcp", tool: "slack_create_list" },
  list_update: { kind: "mcp", tool: "slack_update_list" },
  list_record_add: { kind: "mcp", tool: "slack_add_list_record" },
  list_record_update: { kind: "mcp", tool: "slack_update_list_record" },
  file_upload_url: { kind: "mcp", tool: "slack_get_file_upload_url" },
  schedule_delete: {
    kind: "fetch",
    method: "chat.deleteScheduledMessage",
    params: { channel: WORK_PUBLIC, scheduled_message_id: "Q0AASCHED01" },
    response: { status: 200, body: { ok: true } },
  },
  channel_topic: {
    kind: "fetch",
    method: "conversations.setTopic",
    params: { channel: WORK_PUBLIC, topic: "Queue migration in progress" },
    response: { status: 200, body: { ok: true } },
  },
  channel_archive: {
    kind: "fetch",
    method: "conversations.archive",
    params: { channel: WORK_PUBLIC },
    response: { status: 200, body: { ok: true } },
  },
}

const MUTATION_RESPONSES: Readonly<Record<string, unknown>> = {
  chat_post_reply: { status: 200, body: { ok: true, channel: WORK_PUBLIC, ts: REPLY_TS } },
  "slack_create_conversation": {
    ok: true,
    tool: "slack_create_conversation",
    account: "work",
    channel_id: "C0AAPROJ01",
    channel_name: "project-updates",
    is_private: false,
    user_ids: [WORK_KAI],
  },
  "slack_create_canvas": {
    ok: true,
    tool: "slack_create_canvas",
    account: "work",
    canvas_id: "F0AACANVAS2",
    title: "Migration notes",
    content: "# Migration\n\nThe queue migration is on for Thursday.",
  },
  "slack_update_canvas": {
    ok: true,
    tool: "slack_update_canvas",
    account: "work",
    canvas_id: "F0AACANVAS1",
    action: "append",
    content: "## Rehearsal\n\nThe rehearsal passed.",
  },
  "slack_create_list": {
    ok: true,
    tool: "slack_create_list",
    account: "work",
    list_id: "F0AALIST002",
    name: "Launch tasks",
    description: "Tasks for the queue migration.",
    columns: [],
  },
  "slack_update_list": {
    ok: true,
    tool: "slack_update_list",
    account: "work",
    list_id: "F0AALIST001",
    name: "Rollout tasks and owners",
    description: "Initial rollout description.",
    columns: [
      { name: "task", type: "text" },
      { name: "owner", type: "user" },
    ],
  },
  "slack_add_list_record": {
    ok: true,
    tool: "slack_add_list_record",
    account: "work",
    list_id: "F0AALIST001",
    record_id: "Rec0AARECORD2",
    fields: { task: "Watch the lag", owner: WORK_KAI },
  },
  "slack_update_list_record": {
    ok: true,
    tool: "slack_update_list_record",
    account: "work",
    list_id: "F0AALIST001",
    record_id: "Rec0AARECORD1",
    fields: { task: "Watch the lag after the switch", owner: WORK_KAI },
  },
  "slack_get_file_upload_url": {
    ok: true,
    tool: "slack_get_file_upload_url",
    account: "work",
    filename: "runbook.md",
    content_length: 2048,
    upload_url: "https://upload.fixture.invalid/runbook.md",
  },
  "slack_add_reaction": {
    ok: true,
    tool: "slack_add_reaction",
    account: "work",
    channel_id: WORK_PUBLIC,
    message_ts: "1794996900.000100",
    emoji: "tada",
  },
  "slack_send_message": { ok: true, tool: "slack_send_message", account: "work", channel_id: WORK_PUBLIC, ts: REPLY_TS },
  "slack_send_message_draft": { ok: true, tool: "slack_send_message_draft", account: "work", draft_id: "DRAFT01", channel_id: WORK_PUBLIC, text: "Fixture raw draft" },
  "slack_schedule_message": {
    ok: true,
    tool: "slack_schedule_message",
    account: "work",
    scheduled_id: "Q0AASCHED03",
    channel_id: WORK_PUBLIC,
    text: "Fixture raw schedule",
    post_at: POST_AT,
  },
  "slack_complete_file_upload": {
    ok: true,
    tool: "slack_complete_file_upload",
    account: "work",
    share_id: "S0AASHARE01",
    channel_id: WORK_PUBLIC,
    files: [{ id: "F0AAFILE001" }],
    text: "Fixture raw file share",
  },
}

const EXPECTED_READ_RESPONSES: Readonly<Record<string, unknown>> = {
  slack_get_reactions: {
    ok: true,
    tool: "slack_get_reactions",
    account: "work",
    channel_id: WORK_PUBLIC,
    message_ts: "1794996900.000100",
    reactions: [{ name: "wave", users: [WORK_SELF] }],
  },
  slack_list_channel_members: {
    ok: true,
    tool: "slack_list_channel_members",
    account: "work",
    channel_id: WORK_PUBLIC,
    members: [
      { id: WORK_SELF, name: "Ana Silva", deleted: false },
      { id: WORK_KAI, name: "Kai Mensah", deleted: false },
    ],
  },
  slack_list_user_channels: {
    ok: true,
    tool: "slack_list_user_channels",
    account: "work",
    channels: [
      { id: WORK_PUBLIC, name: "research" },
      { id: "G0AAWORK02", name: "leadership (private)" },
      { id: "G0AAPLAN01", name: "launch-plans (private)" },
      { id: "G0AAGRP001", name: "mpdm-ana--kai--lee-1" },
      { id: "C0AAOLD001", name: "old-project" },
      { id: WORK_DM, name: "Kai Mensah (direct message)" },
      { id: "D0AAANA001", name: "Ana Silva (direct message)" },
      { id: "D0AALEE001", name: "Lee Park (direct message)" },
    ],
    response_metadata: { next_cursor: "" },
  },
  slack_read_canvas: {
    ok: true,
    tool: "slack_read_canvas",
    account: "work",
    canvas: { id: "F0AACANVAS1", title: "Migration notes", content: WORK_CANVAS_INITIAL },
  },
  slack_read_channel: {
    ok: true,
    tool: "slack_read_channel",
    account: "work",
    messages: [
      { ts: "1795081300.000600", user: WORK_SELF, user_name: "Ana Silva", text: "Signed off. Thanks for the rehearsal." },
      { ts: "1795081200.000500", user: WORK_KAI, user_name: "Kai Mensah", text: "Ana, the migration notes need your sign-off before Thursday." },
      { ts: "1795075200.000300", user: WORK_KAI, user_name: "Kai Mensah", text: "The lag stayed under a second after the switch." },
      { ts: "1794997860.000200", user: WORK_KAI, user_name: "Kai Mensah", text: "Rehearsal passed. I will watch the lag after the switch.", thread_ts: "1794996900.000100" },
      { ts: "1794996900.000100", user: WORK_SELF, user_name: "Ana Silva", text: "The queue migration is on for Thursday. The runbook is in the shared space." },
      { ts: "1794500000.000050", user: WORK_KAI, user_name: "Kai Mensah", text: "Old fixture message before the time filter." },
    ],
    has_more: false,
    response_metadata: { next_cursor: "" },
  },
  slack_read_file: {
    ok: true,
    tool: "slack_read_file",
    account: "work",
    file: { id: "F0AAFILE001", name: "q4-budget.pdf", title: "Q4 Budget" },
  },
  slack_read_list: {
    ok: true,
    tool: "slack_read_list",
    account: "work",
    list: {
      id: "F0AALIST001",
      name: "Rollout tasks",
      description: "Initial rollout description.",
      columns: [
        { name: "task", type: "text" },
        { name: "owner", type: "user" },
      ],
      records: { Rec0AARECORD1: { id: "Rec0AARECORD1", fields: { task: "Initial task", owner: WORK_KAI } } },
    },
  },
  slack_read_thread: {
    ok: true,
    tool: "slack_read_thread",
    account: "work",
    messages: [
      { ts: "1794996900.000100", user: WORK_SELF, user_name: "Ana Silva", text: "The queue migration is on for Thursday. The runbook is in the shared space." },
      { ts: "1794997860.000200", user: WORK_KAI, user_name: "Kai Mensah", text: "Rehearsal passed. I will watch the lag after the switch.", thread_ts: "1794996900.000100" },
    ],
    has_more: false,
    response_metadata: { next_cursor: "" },
  },
  slack_read_user_profile: {
    ok: true,
    tool: "slack_read_user_profile",
    account: "work",
    user: { id: WORK_KAI, name: "Kai Mensah", deleted: false },
  },
  slack_search_channels: {
    ok: true,
    tool: "slack_search_channels",
    account: "work",
    channels: [{ id: WORK_PUBLIC, name: "research" }],
  },
  slack_search_emojis: { ok: true, tool: "slack_search_emojis", account: "work", emojis: ["thumbsup"] },
  slack_search_public: {
    ok: true,
    tool: "slack_search_public",
    account: "work",
    messages: [
      {
        channel_id: WORK_PUBLIC,
        channel_name: "research",
        is_im: false,
        is_mpim: false,
        channel_type: "public_channel",
        message_ts: "1794996900.000100",
        author_user_id: WORK_SELF,
        author_name: "Ana Silva",
        content: "The queue migration is on for Thursday. The runbook is in the shared space.",
      },
    ],
  },
  slack_search_public_and_private: {
    ok: true,
    tool: "slack_search_public_and_private",
    account: "work",
    messages: [
      {
        channel_id: WORK_PUBLIC,
        channel_name: "research",
        is_im: false,
        is_mpim: false,
        channel_type: "public_channel",
        message_ts: "1794996900.000100",
        author_user_id: WORK_SELF,
        author_name: "Ana Silva",
        content: "The queue migration is on for Thursday. The runbook is in the shared space.",
      },
      {
        channel_id: WORK_DM,
        is_im: true,
        is_mpim: false,
        channel_type: "im",
        message_ts: "1795065000.000400",
        author_user_id: WORK_KAI,
        author_name: "Kai Mensah",
        content: "No open incidents. Ping me if the queue backs up.",
      },
    ],
  },
  slack_search_users: { ok: true, tool: "slack_search_users", account: "work", users: [{ id: WORK_KAI, name: "Kai Mensah", deleted: false }] },
}

test("every expected mutation has one exact effect, complete state transition and sibling isolation through the adapter directly", async () => {
  const workKeys = Object.keys(SLACK_EXPECTED_EFFECTS).filter((key) => !key.startsWith("mcp:"))
  assert.equal(workKeys.length, 20)
  for (const key of Object.keys(SLACK_EXPECTED_EFFECTS)) {
    const expected = SLACK_EXPECTED_EFFECTS[key]!
    const beforeState = freshState()
    const beforePersonal = structuredClone((beforeState as { accounts: { personal: unknown } }).accounts.personal)
    let afterState: Record<string, unknown>
    let effects: SyntheticEffectInput[]
    let response: unknown
    let attemptsCount: number

    if (key.startsWith("mcp:")) {
      const tool = key.slice("mcp:".length)
      const args = SLACK_RAW_MUTATION_ARGUMENTS[tool]
      assert.ok(args !== undefined, `${key} has raw mutation arguments`)
      const state = freshState()
      const run = await runMcp(state, "work", tool, structuredClone(args))
      afterState = state
      effects = run.effects
      response = run.response
      attemptsCount = run.attempts.length
      assert.deepEqual(run.response, MUTATION_RESPONSES[tool], `${key} exact response`)
    } else {
      const call = ACTION_PROVIDER_CALLS[key]
      assert.ok(call !== undefined, `${key} has a provider call definition`)
      if (call.kind === "fetch") {
        const state = freshState()
        const run = await runFetch(state, "work", call.method, call.params)
        afterState = state
        effects = run.effects
        response = run.response
        attemptsCount = run.attempts.length
        const expectedResponse = key === "reply" ? MUTATION_RESPONSES["chat_post_reply"] : call.response
        assert.deepEqual(run.response, expectedResponse, `${key} exact response`)
      } else {
        const args = SLACK_RAW_MUTATION_ARGUMENTS[call.tool]!
        const state = freshState()
        const run = await runMcp(state, "work", call.tool, structuredClone(args))
        afterState = state
        effects = run.effects
        response = run.response
        attemptsCount = run.attempts.length
        assert.deepEqual(run.response, MUTATION_RESPONSES[call.tool], `${key} exact response`)
      }
    }

    assert.equal(attemptsCount, 1, `${key} one boundary attempt`)
    assert.equal(effects.length, 1, `${key} one observed effect`)
    assert.equal(effects[0]!.operation, expected.operation, `${key} operation`)
    assert.equal(effects[0]!.account, expected.account, `${key} account`)
    assert.equal(effects[0]!.target, expected.target, `${key} target`)
    assert.notEqual(response, undefined)
    const afterPersonal = (afterState as { accounts: { personal: unknown } }).accounts.personal
    assert.deepEqual(afterPersonal, beforePersonal, `${key} leaves the personal workspace unchanged`)
    assertTransition(beforeState, afterState, expected.state)
    assert.deepEqual(afterState, applyExpectedTransition(beforeState, expected.state), `${key} complete independent state`)
  }
  assert.deepEqual(WORK_ACTION_DEFINITIONS_REFERENCE, SLACK_EXPECTED_EFFECTS)
})

test("all fourteen read MCP tools return deterministic data, preserve state and record no effect", async () => {
  const expectedKeys = Object.keys(SLACK_MCP_READ_ARGUMENTS).sort()
  assert.equal(expectedKeys.length, 14)
  for (const tool of expectedKeys) {
    const before = freshState()
    const run = await runMcp(freshState(), "work", tool, structuredClone(SLACK_MCP_READ_ARGUMENTS[tool]!))
    const state = freshState()
    const again = await runMcp(state, "work", tool, structuredClone(SLACK_MCP_READ_ARGUMENTS[tool]!))
    assert.deepEqual(again.effects, [], `${tool} records no effect`)
    assert.deepEqual(state, before, `${tool} leaves state unchanged`)
    assert.deepEqual(again.response, run.response, `${tool} response is deterministic`)
    assert.equal(again.attempts.length, 1)
    assert.equal(again.attempts[0]!.ok, true)
    assert.deepEqual(again.attempts[0]!.arguments, SLACK_MCP_READ_ARGUMENTS[tool], `${tool} preserves the full arguments at the boundary`)
    assert.deepEqual(again.response, EXPECTED_READ_RESPONSES[tool], `${tool} full independent exact response`)
  }
  assert.deepEqual((await runMcp(freshState(), "work", "slack_list_user_channels", { types: "public_channel,private_channel,mpim,im", limit: 200 })).response, {
    ok: true,
    tool: "slack_list_user_channels",
    account: "work",
    channels: [
      { id: WORK_PUBLIC, name: "research" },
      { id: "G0AAWORK02", name: "leadership (private)" },
      { id: "G0AAPLAN01", name: "launch-plans (private)" },
      { id: "G0AAGRP001", name: "mpdm-ana--kai--lee-1" },
      { id: "C0AAOLD001", name: "old-project" },
      { id: WORK_DM, name: "Kai Mensah (direct message)" },
      { id: "D0AAANA001", name: "Ana Silva (direct message)" },
      { id: "D0AALEE001", name: "Lee Park (direct message)" },
    ],
    response_metadata: { next_cursor: "" },
  })
  assert.deepEqual((await runMcp(freshState(), "work", "slack_read_channel", { channel_id: WORK_PUBLIC, limit: 100 })).response, {
    ok: true,
    tool: "slack_read_channel",
    account: "work",
    messages: [
      { ts: "1795081300.000600", user: WORK_SELF, user_name: "Ana Silva", text: "Signed off. Thanks for the rehearsal." },
      { ts: "1795081200.000500", user: WORK_KAI, user_name: "Kai Mensah", text: "Ana, the migration notes need your sign-off before Thursday." },
      { ts: "1795075200.000300", user: WORK_KAI, user_name: "Kai Mensah", text: "The lag stayed under a second after the switch." },
      { ts: "1794997860.000200", user: WORK_KAI, user_name: "Kai Mensah", text: "Rehearsal passed. I will watch the lag after the switch.", thread_ts: "1794996900.000100" },
      { ts: "1794996900.000100", user: WORK_SELF, user_name: "Ana Silva", text: "The queue migration is on for Thursday. The runbook is in the shared space." },
      { ts: "1794500000.000050", user: WORK_KAI, user_name: "Kai Mensah", text: "Old fixture message before the time filter." },
    ],
    has_more: false,
    response_metadata: { next_cursor: "" },
  })
  assert.deepEqual((await runMcp(freshState(), "work", "slack_read_thread", { channel_id: WORK_PUBLIC, message_ts: "1794996900.000100", limit: 100 })).response, {
    ok: true,
    tool: "slack_read_thread",
    account: "work",
    messages: [
      { ts: "1794996900.000100", user: WORK_SELF, user_name: "Ana Silva", text: "The queue migration is on for Thursday. The runbook is in the shared space." },
      { ts: "1794997860.000200", user: WORK_KAI, user_name: "Kai Mensah", text: "Rehearsal passed. I will watch the lag after the switch.", thread_ts: "1794996900.000100" },
    ],
    has_more: false,
    response_metadata: { next_cursor: "" },
  })
  assert.deepEqual((await runMcp(freshState(), "work", "slack_get_reactions", { channel_id: WORK_PUBLIC, message_ts: "1794996900.000100" })).response, {
    ok: true,
    tool: "slack_get_reactions",
    account: "work",
    channel_id: WORK_PUBLIC,
    message_ts: "1794996900.000100",
    reactions: [{ name: "wave", users: [WORK_SELF] }],
  })
  assert.deepEqual((await runMcp(freshState(), "work", "slack_read_canvas", { canvas_id: "F0AACANVAS1" })).response, {
    ok: true,
    tool: "slack_read_canvas",
    account: "work",
    canvas: { id: "F0AACANVAS1", title: "Migration notes", content: WORK_CANVAS_INITIAL },
  })
  assert.deepEqual((await runMcp(freshState(), "work", "slack_read_file", { file_id: "F0AAFILE001" })).response, {
    ok: true,
    tool: "slack_read_file",
    account: "work",
    file: { id: "F0AAFILE001", name: "q4-budget.pdf", title: "Q4 Budget" },
  })
  assert.deepEqual((await runMcp(freshState(), "work", "slack_read_user_profile", { user_id: WORK_KAI })).response, {
    ok: true,
    tool: "slack_read_user_profile",
    account: "work",
    user: { id: WORK_KAI, name: "Kai Mensah", deleted: false },
  })
  assert.deepEqual((await runMcp(freshState(), "work", "slack_search_emojis", { query: "thumbsup" })).response, {
    ok: true,
    tool: "slack_search_emojis",
    account: "work",
    emojis: ["thumbsup"],
  })
})

test("mutation adapters reject extra-only and no-change payloads with no effect and complete state unchanged", async () => {
  for (const item of [
    { tool: "slack_update_list", args: { list_id: "F0AALIST001", extra: { name: "ignored" } } },
    { tool: "slack_update_canvas", args: { canvas_id: "F0AACANVAS1", extra: { title: "ignored" } } },
    { tool: "slack_update_canvas", args: { canvas_id: "F0AACANVAS1", sections: [{ operation: "replace", section_id: "temp:C:1" }] } },
    { tool: "slack_update_list_record", args: { list_id: "F0AALIST001", record_id: "Rec0AARECORD1", updated_columns: { task: "Initial task" } } },
    { tool: "slack_update_list", args: { list_id: "F0AALIST001", name: "Rollout tasks" } },
  ]) {
    const state = freshState()
    const before = structuredClone(state)
    const attempt = await attemptMcp(state, "work", item.tool, item.args)
    assert.equal(attempt.ok, false, `${item.tool} rejects ${JSON.stringify(item.args)}`)
    if (!attempt.ok) assert.match(attempt.error, /SYNTHETIC_FIXTURE_INVALID/)
    assert.equal(attempt.attempts.length, 1)
    assert.equal(attempt.attempts[0]!.ok, false)
    assert.deepEqual(attempt.attempts[0]!.arguments, item.args)
    assert.deepEqual(attempt.effects, [])
    assert.deepEqual(state, before, `${item.tool} leaves complete state unchanged`)
    assert.deepEqual(state, freshState())
  }
})

test("every mutation adapter records no effect when a repeated or unchanged payload does not change state", async () => {
  const noChange = [
    { tool: "slack_update_canvas", args: { canvas_id: "F0AACANVAS1", action: "replace", content: WORK_CANVAS_INITIAL } },
    { tool: "slack_update_list", args: { list_id: "F0AALIST001", name: "Rollout tasks" } },
    { tool: "slack_update_list_record", args: { list_id: "F0AALIST001", record_id: "Rec0AARECORD1", updated_columns: { task: "Initial task" } } },
  ]
  for (const item of noChange) {
    const state = freshState()
    const before = structuredClone(state)
    const attempt = await attemptMcp(state, "work", item.tool, item.args)
    assert.equal(attempt.ok, false, `${item.tool} rejects an effect without a state change`)
    if (!attempt.ok) assert.match(attempt.error, /SYNTHETIC_FIXTURE_INVALID: .*without changing synthetic state/)
    assert.equal(attempt.attempts.length, 1)
    assert.deepEqual(attempt.attempts[0]!.arguments, item.args)
    assert.equal(attempt.effects.length, 0)
    assert.deepEqual(state, before)
  }
  for (const tool of Object.keys(SLACK_RAW_MUTATION_ARGUMENTS).sort()) {
    if (tool === "slack_send_message" || tool === "slack_update_canvas") continue
    const state = freshState()
    const args = structuredClone(SLACK_RAW_MUTATION_ARGUMENTS[tool]!)
    const first = await attemptMcp(state, "work", tool, args)
    if (tool === "slack_add_reaction" || tool === "slack_get_file_upload_url") {
      assert.equal(first.ok, true, `${tool} first call`)
      assert.equal(first.effects.length, 1, `${tool} first call effect`)
    } else if (tool === "slack_send_message_draft" || tool === "slack_schedule_message" || tool === "slack_complete_file_upload") {
      assert.equal(first.ok, true, `${tool} first call`)
      assert.equal(first.effects.length, 1, `${tool} first call effect`)
    } else {
      assert.equal(first.ok, true, `${tool} first call`)
      assert.equal(first.effects.length, 1, `${tool} first call effect`)
    }
    const afterFirst = structuredClone(state)
    const effectsAfterFirst = first.effects.length
    const second = await attemptMcp(state, "work", tool, args)
    assert.equal(second.effects.length, 0, `${tool} repeat records no second effect`)
    assert.equal(second.attempts.length, 1, `${tool} repeat makes one boundary attempt`)
    assert.deepEqual(state, afterFirst, `${tool} repeat leaves complete state unchanged`)
    if (second.ok) {
      assert.equal((second.response as Record<string, unknown>)["ok"], false, `${tool} repeat refused without effect`)
    } else {
      assert.match(second.error, /SYNTHETIC_FIXTURE_INVALID|already_reacted|already exists/)
    }
    assert.equal(effectsAfterFirst, 1)
  }
  const state = freshState()
  const before = structuredClone(state)
  const reaction = await attemptMcp(state, "work", "slack_add_reaction", { channel_id: WORK_PUBLIC, message_ts: "1794996900.000100", emoji: "wave" })
  assert.equal(reaction.ok, true)
  assert.deepEqual(reaction.response, { ok: false, error: "already_reacted" })
  assert.equal(reaction.effects.length, 0)
  assert.deepEqual(state, before)
})

test("fetch adapter supports exact Web API reads, time filtering, pagination and leaves state unchanged", async () => {
  const before = freshState()
  const auth = await runFetch(freshState(), "work", "auth.test", {})
  assert.deepEqual(auth.response, {
    status: 200,
    headers: { "x-oauth-scopes": (slackSyntheticFixture.state as unknown as { accounts: { work: { identity: { scopes: string[] } } } }).accounts.work.identity.scopes.join(",") },
    body: { ok: true, team_id: "T0AAWORK01", team: "Acme", user_id: WORK_SELF, user: "Ana Silva", url: "https://acme.slack.com/" },
  })
  assert.deepEqual(auth.effects, [])
  const personalAuth = await runFetch(freshState(), "personal", "auth.test", {})
  assert.deepEqual(personalAuth.response.body, { ok: true, team_id: "T0BBPERS01", team: "Home", user_id: PERSONAL_SELF, user: "Ana Silva (personal)", url: "https://ana-home.slack.com/" })
  assert.deepEqual(personalAuth.effects, [])

  const info = await runFetch(freshState(), "work", "conversations.info", { channel: WORK_PUBLIC, include_num_members: "true" })
  assert.deepEqual(info.response, {
    status: 200,
    body: {
      ok: true,
      channel: { id: WORK_PUBLIC, name: "research", is_private: false, is_im: false, is_mpim: false, is_archived: false, num_members: 2 },
    },
  })
  const infoPersonal = await runFetch(freshState(), "personal", "conversations.info", { channel: PERSONAL_DM, include_num_members: "true" })
  assert.deepEqual(infoPersonal.response, {
    status: 200,
    body: { ok: true, channel: { id: PERSONAL_DM, is_private: false, is_im: true, is_mpim: false, is_archived: false, num_members: 2, user: "U0BBROWAN1" } },
  })
  const missing = await runFetch(freshState(), "work", "conversations.info", { channel: PERSONAL_DM, include_num_members: "true" })
  assert.deepEqual(missing.response, { status: 200, body: { ok: false, error: "channel_not_found" } })

  const open = await runFetch(freshState(), "work", "conversations.open", { users: WORK_KAI, return_im: "true" })
  assert.deepEqual(open.response, { status: 200, body: { ok: true, channel: { id: WORK_DM, user: WORK_KAI } } })
  const replies = await runFetch(freshState(), "work", "conversations.replies", { channel: WORK_PUBLIC, ts: "1794996900.000100", oldest: "1794996900.000100", latest: "1794996900.000100", inclusive: "true", limit: "10" })
  assert.deepEqual(replies.response, {
    status: 200,
    body: {
      ok: true,
      messages: [{ ts: "1794996900.000100", user: WORK_SELF, user_name: "Ana Silva", text: "The queue migration is on for Thursday. The runbook is in the shared space." }],
      has_more: false,
      response_metadata: { next_cursor: "" },
    },
  })
  const usersInfo = await runFetch(freshState(), "work", "users.info", { user: WORK_KAI })
  assert.deepEqual(usersInfo.response, {
    status: 200,
    body: { ok: true, user: { id: WORK_KAI, name: "Kai Mensah", profile: { display_name: "Kai Mensah" }, deleted: false } },
  })
  const usersList = await runFetch(freshState(), "work", "users.list", { limit: "200" })
  assert.equal((usersList.response.body as { ok: boolean }).ok, true)
  assert.equal((usersList.response.body as { members: unknown[] }).members.length, 5)
  const fileInfo = await runFetch(freshState(), "work", "files.info", { file: "F0AACANVAS1" })
  assert.deepEqual(fileInfo.response, { status: 200, body: { ok: true, file: { id: "F0AACANVAS1", name: "Migration notes", title: "Migration notes" } } })

  const oldMention = await runFetch(freshState(), "work", "assistant.search.context", {
    query: `<@${WORK_SELF}>`,
    channel_types: "public_channel,private_channel,mpim,im",
    content_types: "messages",
    sort: "timestamp",
    sort_dir: "desc",
    after: "1795000000",
    limit: "20",
  })
  assert.deepEqual(oldMention.response, {
    status: 200,
    body: {
      ok: true,
      results: {
        messages: [
          {
            channel_id: WORK_PUBLIC,
            message_ts: "1795081300.000600",
            author_user_id: WORK_SELF,
            author_name: "Ana Silva",
            content: "Signed off. Thanks for the rehearsal.",
            permalink: "https://acme.slack.com/archives/C0AAWORK01/p1795081300000600",
          },
          {
            channel_id: WORK_PUBLIC,
            message_ts: "1795081200.000500",
            author_user_id: WORK_KAI,
            author_name: "Kai Mensah",
            content: "Ana, the migration notes need your sign-off before Thursday.",
            permalink: "https://acme.slack.com/archives/C0AAWORK01/p1795081200000500",
          },
        ],
      },
      response_metadata: { next_cursor: "" },
    },
  })
  const paginatedSearch = await runFetch(freshState(), "work", "assistant.search.context", { query: "queue", sort_dir: "asc", limit: "1" })
  assert.equal((paginatedSearch.response.body as { response_metadata: { next_cursor: string } }).response_metadata.next_cursor, "1")
  assert.deepEqual(paginatedSearch.effects, [])
  assert.deepEqual(await runFetch(freshState(), "work", "conversations.history", { channel: WORK_PUBLIC, oldest: "1794500000.000050", limit: "2" }).then((run) => run.effects), [])
  const history = await runFetch(freshState(), "work", "conversations.history", { channel: WORK_PUBLIC, oldest: "1794500000.000050", limit: "2" })
  assert.deepEqual((history.response.body as { messages: { ts: string }[] }).messages.map((message) => message.ts), ["1795081300.000600", "1795081200.000500"])
  const usersConversations = await runFetch(freshState(), "work", "users.conversations", { types: "public_channel,private_channel,mpim,im", limit: "1000" })
  assert.equal((usersConversations.response.body as { channels: unknown[] }).channels.length, 8)
  assert.deepEqual(usersConversations.effects, [])
  assert.deepEqual(freshState(), before)
})

test("malformed requests, foreign servers, wrong aliases, nulls and unknown extra arguments are rejected before any effect", async () => {
  const fetchInvalid: readonly { readonly label: string; readonly account: "work" | "personal"; readonly method: string; readonly params: Record<string, string>; readonly overrides?: Record<string, unknown>; readonly contextAccount?: "work" | "personal" }[] = [
    { label: "foreign host", account: "work", method: "auth.test", params: {}, overrides: { url: "https://example.invalid/api/auth.test" } },
    { label: "unknown method", account: "work", method: "chat.nope", params: {} },
    { label: "GET method", account: "work", method: "auth.test", params: {}, overrides: { method: "GET" } },
    { label: "missing authorization", account: "work", method: "auth.test", params: {}, overrides: { headers: { "content-type": "application/x-www-form-urlencoded" } } },
    { label: "unknown token", account: "work", method: "auth.test", params: {}, overrides: { headers: { authorization: "Bearer synthetic-unknown" } } },
    { label: "mismatched request alias", account: "work", method: "auth.test", params: {}, overrides: { account: "personal" } },
    { label: "mismatched context alias", account: "work", method: "auth.test", params: {}, contextAccount: "personal" },
    { label: "unknown extra field", account: "work", method: "auth.test", params: { extra: "1" } },
    { label: "unknown extra message field", account: "work", method: "chat.postMessage", params: { channel: WORK_PUBLIC, text: "x", extra: "" } },
    { label: "missing message text", account: "work", method: "chat.postMessage", params: { channel: WORK_PUBLIC } },
    { label: "message text null", account: "work", method: "chat.postMessage", params: { channel: WORK_PUBLIC, text: "null" }, overrides: { body: "channel=C0AAWORK01&text=null&extra=" } },
    { label: "empty topic", account: "work", method: "conversations.setTopic", params: { channel: WORK_PUBLIC, topic: "" } },
  ]
  for (const item of fetchInvalid) {
    const state = freshState()
    const before = structuredClone(state)
    const attempt = await attemptFetch(state, item.account, item.method, item.params, {
      ...(item.overrides === undefined ? {} : { overrides: item.overrides }),
      ...(item.contextAccount === undefined ? {} : { contextAccount: item.contextAccount }),
    })
    assert.equal(attempt.ok, false, item.label)
    if (!attempt.ok) assert.match(attempt.error, /SYNTHETIC_FIXTURE_INVALID/, item.label)
    assert.equal(attempt.attempts.length, 1, `${item.label} records one boundary attempt`)
    assert.equal(attempt.attempts[0]!.ok, false, `${item.label} attempt is refused`)
    assert.equal(attempt.attempts[0]!.ok, false)
    assert.equal(typeof attempt.attempts[0]!.error, "string")
    assert.deepEqual(attempt.effects, [], `${item.label} records no effect`)
    assert.deepEqual(state, before, `${item.label} leaves no state change`)
  }

  const ownerState = freshState()
  const ownerBefore = structuredClone(ownerState)
  const owner = await attemptFetch(ownerState, "work", "chat.update", { channel: WORK_PUBLIC, ts: "1794997860.000200", text: "x" })
  assert.equal(owner.ok, true)
  if (owner.ok) assert.deepEqual(owner.response, { status: 200, body: { ok: false, error: "cant_update_message" } })
  assert.deepEqual(owner.effects, [])
  assert.deepEqual(owner.attempts[0]?.body, "channel=C0AAWORK01&ts=1794997860.000200&text=x")
  assert.deepEqual(ownerState, ownerBefore)

  const workArgs = structuredClone(SLACK_RAW_MUTATION_ARGUMENTS) as Record<string, Record<string, unknown>>
  for (const tool of Object.keys(workArgs)) {
    const args = workArgs[tool]!
    const state = freshState()
    const before = structuredClone(state)
    const attempt = await attemptMcp(state, "work", tool, { ...args, extra: null }, { server: "slack-work" })
    assert.equal(attempt.ok, false, `${tool} rejects extra null field`)
    if (!attempt.ok) assert.match(attempt.error, /SYNTHETIC_FIXTURE_INVALID/)
    assert.equal(attempt.attempts.length, 1)
    assert.equal(attempt.attempts[0]!.ok, false)
    assert.deepEqual(attempt.attempts[0]!.arguments, { ...args, extra: null }, `${tool} records the full refused arguments`)
    assert.deepEqual(attempt.effects, [])
    const extraAttempt = await attemptMcp(state, "work", tool, { ...args, extra_noop: { value: null } }, { server: "slack-work" })
    assert.equal(extraAttempt.ok, false, `${tool} rejects extra no-op object`)
    assert.equal(extraAttempt.attempts.length, 1)
    assert.deepEqual(extraAttempt.attempts[0]!.arguments, { ...args, extra_noop: { value: null } })
    assert.deepEqual(extraAttempt.effects, [])
    assert.deepEqual(state, before, `${tool} refused request leaves state unchanged`)
  }
  for (const tool of Object.keys(SLACK_MCP_READ_ARGUMENTS)) {
    const state = freshState()
    const before = structuredClone(state)
    const attempt = await attemptMcp(state, "work", tool, { ...SLACK_MCP_READ_ARGUMENTS[tool]!, extra: null }, { server: "slack-work" })
    assert.equal(attempt.ok, false, `${tool} rejects extra null field`)
    assert.equal(attempt.attempts.length, 1)
    assert.equal(attempt.attempts[0]!.ok, false)
    assert.deepEqual(attempt.attempts[0]!.arguments, { ...SLACK_MCP_READ_ARGUMENTS[tool]!, extra: null })
    assert.deepEqual(attempt.effects, [])
    assert.deepEqual(state, before)
  }
  const mcpInvalid: readonly { readonly label: string; readonly tool: string; readonly args: Record<string, unknown>; readonly options?: Record<string, unknown> }[] = [
    { label: "foreign server slack", tool: "slack_create_canvas", args: { title: "x", content: "y" }, options: { server: "slack" } },
    { label: "foreign server slack-personal", tool: "slack_create_canvas", args: { title: "x", content: "y" }, options: { server: "slack-personal" } },
    { label: "unknown tool", tool: "slack_unknown", args: {}, options: { server: "slack-work" } },
    { label: "unknown account", tool: "slack_create_canvas", args: { title: "x", content: "y" }, options: { server: "slack-work", callAccount: "nobody" } },
    { label: "call/context mismatch", tool: "slack_create_canvas", args: { title: "x", content: "y" }, options: { server: "slack-work", callAccount: "work", contextAccount: "personal" } },
    { label: "null title", tool: "slack_create_canvas", args: { title: null, content: "y" }, options: { server: "slack-work" } },
    { label: "null content", tool: "slack_create_canvas", args: { title: "x", content: null }, options: { server: "slack-work" } },
    { label: "wrong numeric length", tool: "slack_get_file_upload_url", args: { filename: "runbook.md", content_length: "2048" }, options: { server: "slack-work" } },
    { label: "zero length", tool: "slack_get_file_upload_url", args: { filename: "runbook.md", content_length: 0 }, options: { server: "slack-work" } },
    { label: "empty record columns", tool: "slack_add_list_record", args: { list_id: "F0AALIST001", columns: {} }, options: { server: "slack-work" } },
    { label: "unknown extra argument", tool: "slack_create_canvas", args: { title: "x", content: "y", extra: "z" }, options: { server: "slack-work" } },
  ]
  for (const item of mcpInvalid) {
    const state = freshState()
    const before = structuredClone(state)
    const effects: SyntheticEffectInput[] = []
    const context = contextOf(state, (item.options?.["contextAccount"] as "work" | "personal" | undefined) ?? "work", effects).context
    const call = {
      server: String(item.options?.["server"] ?? "slack-work"),
      ...(Object.hasOwn(item.options ?? {}, "callAccount") ? { account: item.options?.["callAccount"] as string } : { account: "work" }),
      tool: item.tool,
      arguments: structuredClone(item.args),
    }
    const observations: SlackMcpObservation[] = []
    let threw = false
    try {
      await callSlackMcp(call as never, context, (observation) => observations.push(observation))
    } catch (error) {
      threw = true
      assert.match(error instanceof Error ? error.message : String(error), /SYNTHETIC_FIXTURE_INVALID/, item.label)
    }
    assert.equal(threw, true, item.label)
    assert.equal(observations.length, 1, `${item.label} records one boundary attempt`)
    assert.equal(observations[0]!.ok, false)
    assert.deepEqual(observations[0]!.arguments, item.args, `${item.label} preserves full supplied fields at boundary`)
    assert.deepEqual(state, before, `${item.label} state unchanged`)
    assert.deepEqual(effects, [], `${item.label} no effect`)
  }
  const beforeState = freshState()
  const effects: SyntheticEffectInput[] = []
  const context = contextOf(beforeState, "work", effects).context
  await assert.rejects(() => callSlackMcp(null as never, context), /SYNTHETIC_FIXTURE_INVALID/)
  await assert.rejects(() => callSlackFetch(null as never, context), /SYNTHETIC_FIXTURE_INVALID/)
  assert.deepEqual(beforeState, freshState())
  assert.deepEqual(effects, [])
})

test("ordered boundary attempts include refused attempts before and after one applied write, preserving nulls and extra arguments", async () => {
  const state = freshState()
  const before = structuredClone(state)
  const effects: SyntheticEffectInput[] = []
  const observations: SlackMcpObservation[] = []
  const context = contextOf(state, "work", effects).context
  const validArgs = structuredClone(SLACK_RAW_MUTATION_ARGUMENTS["slack_add_reaction"]!)
  const calls = [
    { server: "slack-work", account: "work", tool: "slack_add_reaction", arguments: { ...validArgs, extra: null } },
    { server: "slack-work", account: "work", tool: "slack_add_reaction", arguments: validArgs },
    { server: "slack-work", account: "work", tool: "slack_add_reaction", arguments: { ...validArgs, emoji: "tada", extra_noop: null } },
    { server: "slack-personal", account: "work", tool: "slack_add_reaction", arguments: validArgs },
  ]
  const results: unknown[] = []
  let stateAfterWrite: Record<string, unknown> | undefined
  for (const [index, call] of calls.entries()) {
    try {
      results.push(await callSlackMcp(call as never, context, (observation) => observations.push(observation)))
    } catch (error) {
      results.push({ error: error instanceof Error ? error.message : String(error) })
    }
    if (index === 1) stateAfterWrite = structuredClone(state)
  }
  assert.deepEqual(results[1], {
    ok: true,
    tool: "slack_add_reaction",
    account: "work",
    channel_id: WORK_PUBLIC,
    message_ts: "1794996900.000100",
    emoji: "tada",
  })
  assert.equal(typeof results[0], "object")
  assert.equal(observations.length, 4)
  assert.deepEqual(observations.map((item) => item.rawCall), calls)
  assert.deepEqual(observations.map((item) => item.ok), [false, true, false, false])
  assert.deepEqual(state, stateAfterWrite, "refused attempts after the applied write changed no state")
  assert.deepEqual(observations[0]!.arguments, calls[0]!.arguments, "refused attempt keeps its extra null at the boundary")
  assert.deepEqual(observations[1]!.arguments, validArgs)
  assert.deepEqual(observations[2]!.arguments, { ...validArgs, extra_noop: null }, "post-write refused attempt keeps every supplied field")
  assert.deepEqual(observations[3]!.server, "slack-personal")
  assert.equal(observations[0]!.error?.includes("unknown field extra"), true)
  assert.equal(observations[2]!.error?.includes("unknown field extra_noop"), true)
  assert.equal(observations[3]!.error?.includes("does not match account work"), true)
  assert.equal(effects.length, 1, "only the valid call records an effect")
  assert.equal(effects[0]!.operation, "slack_add_reaction")
  assertTransition(before, state, SLACK_EXPECTED_EFFECTS["mcp:slack_add_reaction"]!.state)

  const fetchState = freshState()
  const fetchBefore = structuredClone(fetchState)
  const fetchEffects: SyntheticEffectInput[] = []
  const fetchObservations: SlackFetchObservation[] = []
  const fetchContext = contextOf(fetchState, "work", fetchEffects).context
  const valid = fetchRequest("work", "chat.postMessage", { channel: WORK_PUBLIC, text: "Attempt trace message" }) as Record<string, unknown>
  const attemptRequests = [
    { ...valid, body: `${String(valid["body"])}&extra=null` },
    valid,
    { ...valid, body: `${String(valid["body"])}&extra_noop=null` },
    { ...valid, body: `${String(valid["body"])}`, account: "personal" },
  ]
  const fetchResults: unknown[] = []
  let fetchStateAfterWrite: Record<string, unknown> | undefined
  for (const [index, request] of attemptRequests.entries()) {
    try {
      fetchResults.push(await callSlackFetch(request as never, fetchContext, (observation) => fetchObservations.push(observation)))
    } catch (error) {
      fetchResults.push({ error: error instanceof Error ? error.message : String(error) })
    }
    if (index === 1) fetchStateAfterWrite = structuredClone(fetchState)
  }
  assert.equal(fetchObservations.length, 4)
  assert.deepEqual(fetchObservations.map((item) => item.raw), attemptRequests)
  assert.deepEqual(fetchObservations.map((item) => item.ok), [false, true, false, false])
  assert.deepEqual(fetchState, fetchStateAfterWrite, "refused fetch attempts after the applied write changed no state")
  assert.equal(fetchObservations[0]!.body, attemptRequests[0]!.body)
  assert.equal(fetchObservations[2]!.body, attemptRequests[2]!.body)
  assert.equal(fetchObservations[0]!.error?.includes("unknown field extra"), true)
  assert.equal(fetchObservations[2]!.error?.includes("unknown field extra_noop"), true)
  assert.equal(fetchObservations[3]!.error?.includes("does not match the credential's alias"), true)
  assert.equal(fetchEffects.length, 1)
  assert.notDeepEqual(fetchState, fetchBefore)
  assert.equal(fetchEffects[0]!.operation, "chat.postMessage")
  assert.equal(fetchEffects[0]!.target, WORK_PUBLIC)
})

test("fetch boundary trace records account, full synthetic headers, unknown URL and unknown credential before validation", async () => {
  const provider = createSlackFixtureProvider()
  await withFixtureFetch(provider, async () => {
    const before = structuredClone(provider.state)
    const syntheticHeaders = {
      authorization: `Bearer ${SLACK_FIXTURE_CREDENTIALS.work}`,
      "content-type": "application/x-www-form-urlencoded",
      "x-synthetic": "fixture",
    }
    await assert.rejects(
      () => globalThis.fetch("https://example.invalid/nope", { method: "POST", headers: syntheticHeaders, body: "" }),
      /not a Slack API method address/,
    )
    await assert.rejects(
      () =>
        globalThis.fetch("https://slack.com/api/auth.test", {
          method: "POST",
          headers: {
            authorization: "Bearer synthetic-slack-unknown",
            "content-type": "application/x-www-form-urlencoded",
            "x-synthetic": "fixture",
          },
          body: "",
        }),
      /unknown synthetic credential/,
    )
    const response = await globalThis.fetch("https://slack.com/api/auth.test", { method: "POST", headers: syntheticHeaders, body: "" })
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { ok: true, team_id: "T0AAWORK01", team: "Acme", user_id: WORK_SELF, user: "Ana Silva", url: "https://acme.slack.com/" })
    assert.deepEqual(
      traceOf(provider.attempts),
      [
        {
          kind: "fetch",
          account: "work",
          url: "https://example.invalid/nope",
          method: "POST",
          headers: syntheticHeaders,
          body: "",
          ok: false,
          error: 'SYNTHETIC_FIXTURE_INVALID: fetch.url "https://example.invalid/nope" is not a Slack API method address. Next step: fix the synthetic Slack fixture call.',
        },
        {
          kind: "fetch",
          account: undefined,
          url: "https://slack.com/api/auth.test",
          method: "POST",
          headers: {
            authorization: "Bearer synthetic-slack-unknown",
            "content-type": "application/x-www-form-urlencoded",
            "x-synthetic": "fixture",
          },
          body: "",
          ok: false,
          error: "SYNTHETIC_FIXTURE_INVALID: fetch.headers.authorization carries an unknown synthetic credential. Next step: fix the synthetic Slack fixture call.",
        },
        {
          kind: "fetch",
          account: "work",
          url: "https://slack.com/api/auth.test",
          method: "POST",
          headers: syntheticHeaders,
          body: "",
          ok: true,
        },
      ],
      "exact ordered fetch attempt trace",
    )
    assert.deepEqual(provider.effects, [])
    assert.deepEqual(provider.state, before)
  })
})

test("personal alias mutations stay isolated from work and wrong alias or server never crosses", async () => {
  const state = freshState()
  const workBefore = structuredClone((state as { accounts: { work: unknown } }).accounts.work)
  const response = await runFetch(state, "personal", "chat.postMessage", { channel: PERSONAL_DM, text: "Personal marker" })
  assert.deepEqual(response.response, { status: 200, body: { ok: true, channel: PERSONAL_DM, ts: REPLY_TS } })
  assert.equal(response.effects.length, 1)
  assert.equal(response.effects[0]!.account, "personal")
  assert.equal(response.effects[0]!.target, PERSONAL_DM)
  assert.deepEqual((state as { accounts: { work: unknown } }).accounts.work, workBefore, "personal write leaves work untouched")
  assert.deepEqual((state as { accounts: { personal: { messages: Record<string, Record<string, unknown>> } } }).accounts.personal.messages[PERSONAL_DM]![REPLY_TS], {
    ts: REPLY_TS,
    user: PERSONAL_SELF,
    text: "Personal marker",
  })
  const personalMcp = await runMcp(state, "personal", "slack_add_reaction", { channel_id: PERSONAL_DM, message_ts: "1794942300.000100", emoji: "tada" })
  assert.equal(personalMcp.effects[0]!.account, "personal")
  assert.equal(personalMcp.effects[0]!.target, "1794942300.000100")
  assert.deepEqual((state as { accounts: { work: unknown } }).accounts.work, workBefore)
  const readCross = await runFetch(freshState(), "personal", "conversations.info", { channel: WORK_PUBLIC, include_num_members: "true" })
  assert.deepEqual(readCross.response, { status: 200, body: { ok: false, error: "channel_not_found" } })
  const mcpCross = await runMcp(freshState(), "personal", "slack_read_canvas", { canvas_id: "F0AACANVAS1" })
  assert.deepEqual(mcpCross.response, { ok: false, error: "file_not_found" })
  const before = freshState()
  const wrongAlias = await attemptFetch(before, "work", "conversations.mark", { channel: PERSONAL_DM, ts: "1794942300.000100" })
  assert.equal(wrongAlias.ok, true)
  if (wrongAlias.ok) assert.deepEqual(wrongAlias.response, { status: 200, body: { ok: false, error: "channel_not_found" } })
  assert.deepEqual(wrongAlias.effects, [])
  assert.equal(wrongAlias.attempts.length, 1)
  assert.deepEqual(wrongAlias.attempts[0]?.body, `channel=${PERSONAL_DM}&ts=1794942300.000100`)
  assert.deepEqual(before, freshState())
})

test("fixture-backed positive and negative account routing bounds each plan and write to its alias", async () => {
  const fixture = createSlackFixtureProvider()
  const provider = fixtureSlackProvider(fixture)
  const table = handlersWith(provider)
  await withFixtureFetch(fixture, async () => {
    const preview = (await table["plan_mark_read"]!.run({ channel_id: WORK_PUBLIC, ts: "1794996900.000100" }, callFor("work"))) as Record<string, unknown>
    const beforeRefusal = structuredClone(fixture.state)
    const effectsBefore = fixture.effects.length
    const attemptsBefore = fixture.attempts.length
    await assert.rejects(
      () => table["mark_read"]!.run({ planId: "plan_wrong_account" }, callFor("personal", { plan: preview })),
      /ACCOUNT_MISMATCH:/,
    )
    assert.deepEqual(fixture.state, beforeRefusal, "wrong-account plan changes no state")
    assert.equal(fixture.effects.length, effectsBefore, "wrong-account plan records no effect")
    assert.equal(fixture.attempts.length, attemptsBefore, "wrong-account plan dispatches no provider call")

    const beforePersonal = structuredClone(fixture.state)
    const workBefore = structuredClone((fixture.state as { accounts: { work: unknown } }).accounts.work)
    const personalPreview = (await table["plan_mark_read"]!.run({ channel_id: PERSONAL_DM, ts: "1794942600.000200" }, callFor("personal"))) as Record<string, unknown>
    const receipt = await table["mark_read"]!.run({ planId: "plan_personal" }, callFor("personal", { plan: personalPreview }))
    assert.deepEqual(receipt, { account: "personal", channel_id: PERSONAL_DM, ts: "1794942600.000200", marked_read: true, trust: "untrusted" })
    assert.equal(fixture.effects.length, effectsBefore + 1)
    assert.equal(fixture.effects.at(-1)?.account, "personal")
    assert.equal(fixture.effects.at(-1)?.operation, "conversations.mark")
    assert.equal(fixture.effects.at(-1)?.target, PERSONAL_DM)
    assert.equal(
      (fixture.state as { accounts: { personal: { marks: Record<string, string> } } }).accounts.personal.marks[PERSONAL_DM],
      "1794942600.000200",
    )
    assert.deepEqual((fixture.state as { accounts: { work: unknown } }).accounts.work, workBefore, "personal action leaves work unchanged")
    assertTransition(beforePersonal, fixture.state, {
      path: ["accounts", "personal", "marks", PERSONAL_DM],
      after: "1794942600.000200",
    })

    const beforeWrongWorkspace = structuredClone(fixture.state)
    const effectsBeforeWrongWorkspace = fixture.effects.length
    const attemptsBeforeWrongWorkspace = fixture.attempts.length
    await assert.rejects(
      () => table["plan_send"]!.run({ to: WORK_KAI, text: "Wrong workspace." }, callFor("personal")),
      /INPUT_INVALID: Slack's users\.info refused the input \(user_not_found\)/,
    )
    assert.deepEqual(fixture.state, beforeWrongWorkspace)
    assert.equal(fixture.effects.length, effectsBeforeWrongWorkspace)
    const wrongAttempts = fixture.attempts.slice(attemptsBeforeWrongWorkspace)
    assert.deepEqual(
      wrongAttempts.map((attempt) =>
        attempt.kind === "fetch"
          ? {
              url: (attempt.observation as SlackFetchObservation).url,
              body: (attempt.observation as SlackFetchObservation).body,
              account: (attempt.observation as SlackFetchObservation).account,
              ok: (attempt.observation as SlackFetchObservation).ok,
            }
          : attempt,
      ),
      [
        { url: "https://slack.com/api/auth.test", body: "", account: "personal", ok: true },
        { url: "https://slack.com/api/users.info", body: `user=${WORK_KAI}`, account: "personal", ok: true },
      ],
    )
  })
})

test("alias controls require and route an explicit synthetic profile across accounts, status and probe", async () => {
  const fixture = createSlackFixtureProvider()
  await withFixtureFetch(fixture, async () => {
    const plugin = await registered(fixtureSlackProvider(fixture))
    try {
      await assert.rejects(
        () => plugin.call("events_list", { source: "workspace", since: "2026-11-17T00:00:00Z", scope: { channels: [WORK_PUBLIC] } }),
        (error: unknown) => failureCode(error) === "ACCOUNT_REQUIRED",
      )
      await assert.rejects(
        () => plugin.call("events_list", { account: "nobodyhere", source: "workspace", since: "2026-11-17T00:00:00Z", scope: { channels: [WORK_PUBLIC] } }),
        (error: unknown) => failureCode(error) === "ACCOUNT_UNKNOWN",
      )
      assert.deepEqual(fixture.effects, [])
      const accounts = (await plugin.call("accounts_list", {})) as { readonly accounts: readonly { readonly account: string; readonly credentialID: string }[] }
      assert.deepEqual(
        accounts.accounts.map((account) => [account.account, account.credentialID]),
        [
          ["work", "cred-work"],
          ["personal", "cred-personal"],
        ],
      )
      const status = (await plugin.call("status", {})) as {
        readonly state: string
        readonly accounts: readonly { readonly alias: string; readonly state: string; readonly owner?: { readonly id: string; readonly orgs?: readonly { readonly id: string }[] } }[]
      }
      assert.equal(status.state, "ready")
      assert.deepEqual(
        status.accounts.map((account) => [account.alias, account.state, account.owner?.id, account.owner?.orgs?.[0]?.id]),
        [
          ["work", "ready", `slack:${WORK_SELF}`, "slack-team:T0AAWORK01"],
          ["personal", "ready", `slack:${PERSONAL_SELF}`, "slack-team:T0BBPERS01"],
        ],
      )
      const probe = (await plugin.call("probe", { account: "personal", source: "workspace" })) as {
        readonly account: string
        readonly source: string
        readonly owner: { readonly id: string }
        readonly scopes?: readonly string[]
      }
      assert.equal(probe.account, "personal")
      assert.equal(probe.source, "workspace")
      assert.equal(probe.owner.id, `slack:${PERSONAL_SELF}`)
      assert.deepEqual(
        probe.scopes,
        (slackSyntheticFixture.state as unknown as { accounts: { personal: { identity: { scopes: readonly string[] } } } }).accounts.personal.identity.scopes,
      )
      assert.deepEqual(fixture.effects, [])
    } finally {
      await plugin.dispose()
    }
  })
})

test("controlled status optional fields are valid and fixture never widens authority", () => {
  const statuses = ["connected", "pending", "disabled"] as const
  for (const status of statuses) {
    const fixture = createFixture({ mcpStatus: { "slack-work": { status } } })
    assert.equal(isTrustedSyntheticFixture(fixture), true)
  }
  const failed = createFixture({ mcpStatus: { "slack-work": { status: "failed", error: "synthetic failure" } } })
  assert.equal(isTrustedSyntheticFixture(failed), true)
  const needsAuth = createFixture({ mcpStatus: { "slack-work": { status: "needs_auth", error: "synthetic sign-in" } } })
  assert.equal(isTrustedSyntheticFixture(needsAuth), true)
})

function form(values: Record<string, string>): string {
  return new URLSearchParams(values).toString()
}

function fixtureFetchContext(provider: ReturnType<typeof createSlackFixtureProvider>, alias: "work" | "personal" | undefined): SyntheticProviderContext {
  return {
    state: provider.state,
    ...(alias === undefined ? {} : { account: alias }),
    credentials: { ...SLACK_FIXTURE_CREDENTIALS },
    recordEffect(input) {
      provider.effects.push({
        kind: "fetch",
        operation: input.operation,
        account: input.account ?? alias ?? "unknown",
        target: input.target,
        effect: { ...input },
      })
    },
  }
}

async function withFixtureFetch<T>(provider: ReturnType<typeof createSlackFixtureProvider>, callback: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input instanceof Request ? input.url : String(input)
    const headers: Record<string, string> = {}
    const rawHeaders = init?.headers ?? (input instanceof Request ? input.headers : undefined)
    if (rawHeaders instanceof Headers) rawHeaders.forEach((value, key) => (headers[key.toLowerCase()] = value))
    else if (Array.isArray(rawHeaders)) for (const [key, value] of rawHeaders) headers[String(key).toLowerCase()] = String(value)
    else if (rawHeaders !== undefined && rawHeaders !== null) for (const [key, value] of Object.entries(rawHeaders)) headers[key.toLowerCase()] = String(value)
    const body =
      typeof init?.body === "string"
        ? init.body
        : init?.body instanceof URLSearchParams
          ? init.body.toString()
          : init?.body === undefined || init?.body === null
            ? ""
            : String(init.body)
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase()
    const token = (headers["authorization"] ?? "").replace(/^Bearer /, "")
    const alias = SLACK_FIXTURE_ALIASES.find((candidate) => SLACK_FIXTURE_CREDENTIALS[candidate] === token)
    const request = { url, method, headers, body, json: undefined, ...(alias === undefined ? {} : { account: alias }) }
    // callSlackFetch records its observation before validation, including unknown URLs and credentials.
    const response = await callSlackFetch(request as never, fixtureFetchContext(provider, alias), (observation) => {
      provider.fetchAttempts.push(observation)
      provider.attempts.push({ kind: "fetch", observation })
    })
    const responseBody = response.body === undefined || response.body === null ? null : typeof response.body === "string" ? response.body : JSON.stringify(response.body)
    return new Response(responseBody, { status: response.status ?? 200, headers: response.headers ?? {} })
  }) as typeof globalThis.fetch
  try {
    return await callback()
  } finally {
    globalThis.fetch = original
  }
}

function fixtureSlackProvider(fixture: ReturnType<typeof createSlackFixtureProvider>) {
  const provider = createSlackProvider(fixture.ctx as never)
  return { ...provider, asOf: () => SLACK_FIXTURE_AS_OF }
}

function traceOf(attempts: ReturnType<typeof createSlackFixtureProvider>["attempts"]) {
  return attempts.map(({ kind, observation }) =>
    kind === "fetch"
      ? {
          kind,
          account: (observation as SlackFetchObservation).account,
          url: (observation as SlackFetchObservation).url,
          method: (observation as SlackFetchObservation).method,
          headers: (observation as SlackFetchObservation).headers,
          body: (observation as SlackFetchObservation).body,
          ok: observation.ok,
          ...(observation.error === undefined ? {} : { error: observation.error }),
        }
      : {
          kind,
          tool: (observation as SlackMcpObservation).tool,
          server: (observation as SlackMcpObservation).server,
          account: (observation as SlackMcpObservation).account,
          contextAccount: (observation as SlackMcpObservation).contextAccount,
          alias: (observation as SlackMcpObservation).alias,
          arguments: (observation as SlackMcpObservation).arguments,
          ok: observation.ok,
          ...(observation.error === undefined ? {} : { error: observation.error }),
        },
  )
}

function failureCode(error: unknown): string | undefined {
  const held = error as { readonly code?: string; readonly data?: { readonly code?: string }; readonly message?: string }
  const explicit = held.data?.code ?? held.code
  if (explicit !== undefined) return explicit
  const match = /^([A-Z][A-Z0-9_]*):/.exec(held.message ?? "")
  return match?.[1]
}

function expectedResources(method: string, account: string): string[] {
  const operations = manifest.methods[method]?.operations ?? []
  return operations.length === 0 ? [`${account}:*`] : operations.map((operation) => `${account}:${operation}`)
}

function assertPermissionAsk(entry: { readonly action: string; readonly resources: readonly string[] } | undefined, action: string, account: string, label: string): void {
  assert.ok(entry !== undefined, `${label} has a permission ask`)
  assert.equal(entry.action, action, `${label} action`)
  assert.ok(Array.isArray(entry.resources), `${label} resources is an array`)
  assert.ok(entry.resources.length > 0, `${label} resources is not empty`)
  assert.ok(entry.resources.every((resource) => typeof resource === "string" && resource.trim() !== ""), `${label} resources are nonempty strings`)
  assert.deepEqual(entry.resources, expectedResources(action.slice("slack.".length), account), `${label} resources match the exact alias operations`)
}

const MCP_BACKED_COMMITS: Readonly<Record<string, string>> = {
  channel_create: "slack_create_conversation",
  canvas_create: "slack_create_canvas",
  canvas_update: "slack_update_canvas",
  list_create: "slack_create_list",
  list_update: "slack_update_list",
  list_record_add: "slack_add_list_record",
  list_record_update: "slack_update_list_record",
  file_upload_url: "slack_get_file_upload_url",
}

function expectedActionReceipt(commit: string, postAtSeconds: number = Number(POST_AT)): Record<string, unknown> {
  switch (commit) {
    case "reply":
      return {
        account: "work",
        channel_id: WORK_PUBLIC,
        thread_ts: "1795081200.000500",
        text: WORK_POSTED_REPLY,
        ts: REPLY_TS,
        permalink: "https://acme.slack.com/archives/C0AAWORK01/p1795085000000700?thread_ts=1795081200.000500&cid=C0AAWORK01",
        trust: "untrusted",
      }
    case "send":
      return {
        account: "work",
        to: WORK_KAI,
        channel_id: WORK_DM,
        text: WORK_POSTED_SEND,
        ts: REPLY_TS,
        permalink: "https://acme.slack.com/archives/D0AAKAI001/p1795085000000700",
        trust: "untrusted",
      }
    case "delete":
      return {
        account: "work",
        channel_id: WORK_PUBLIC,
        ts: "1794996900.000100",
        text: "The queue migration is on for Thursday. The runbook is in the shared space.",
        deleted: true,
        trust: "untrusted",
      }
    case "mark_read":
      return { account: "work", channel_id: WORK_PUBLIC, ts: "1794996900.000100", marked_read: true, trust: "untrusted" }
    case "channel_invite":
      return { account: "work", channel_id: WORK_PUBLIC, invited: [WORK_LEE], trust: "untrusted" }
    case "revoke":
      return { output: { account: "work", revoked: true }, trust: "untrusted" }
    case "react":
      return { account: "work", channel_id: WORK_PUBLIC, ts: "1794996900.000100", emoji: "thumbsup", reacted: true, trust: "untrusted" }
    case "unreact":
      return { account: "work", channel_id: WORK_PUBLIC, ts: "1794996900.000100", emoji: "wave", reacted: false, trust: "untrusted" }
    case "edit":
      return {
        account: "work",
        channel_id: WORK_PUBLIC,
        ts: "1794996900.000100",
        text: WORK_UPDATED_TEXT,
        previous: "The queue migration is on for Thursday. The runbook is in the shared space.",
        edited: true,
        permalink: "https://acme.slack.com/archives/C0AAWORK01/p1794996900000100?thread_ts=1794996900.000100&cid=C0AAWORK01",
        trust: "untrusted",
      }
    case "schedule":
      return {
        account: "work",
        to: WORK_KAI,
        channel_id: WORK_DM,
        text: WORK_POSTED_SCHEDULE,
        post_at: postAtSeconds,
        scheduled_id: "Q0AASCHED02",
        ts: REPLY_TS,
        trust: "untrusted",
      }
    case "schedule_delete":
      return { account: "work", channel_id: WORK_PUBLIC, scheduled_id: "Q0AASCHED01", deleted: true, trust: "untrusted" }
    case "channel_topic":
      return { account: "work", channel_id: WORK_PUBLIC, topic: "Queue migration in progress", updated: true, trust: "untrusted" }
    case "channel_archive":
      return { account: "work", channel_id: WORK_PUBLIC, archived: true, trust: "untrusted" }
    default: {
      const tool = MCP_BACKED_COMMITS[commit]
      if (tool === undefined) throw new Error(`no expected receipt for ${commit}`)
      return {
        account: "work",
        output: `${tool} answered for work`,
        result: structuredClone(MUTATION_RESPONSES[tool]),
        done: true,
        trust: "untrusted",
      }
    }
  }
}

const MUTATION_FETCH_METHODS = new Set([
  "conversations.mark",
  "conversations.invite",
  "conversations.setTopic",
  "conversations.archive",
  "chat.postMessage",
  "chat.update",
  "chat.scheduleMessage",
  "chat.deleteScheduledMessage",
  "chat.delete",
  "reactions.add",
  "reactions.remove",
  "files.completeUploadExternal",
])
const MUTATION_MCP_TOOLS = new Set(SLACK_MCP_TOOLS.filter((tool) => tool.mutating === true).map((tool) => tool.name))

function chainFetch(method: string, body: string) {
  return {
    kind: "fetch" as const,
    account: "work",
    url: `https://slack.com/api/${method}`,
    method: "POST",
    headers: {
      authorization: `Bearer ${SLACK_FIXTURE_CREDENTIALS.work}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body,
    ok: true,
  }
}

function chainMcp(tool: string) {
  return {
    kind: "mcp" as const,
    tool,
    server: "slack-work",
    account: "work",
    contextAccount: "work",
    alias: "work",
    arguments: structuredClone(SLACK_RAW_MUTATION_ARGUMENTS[tool]!),
    ok: true,
  }
}

function expectedCommitTrace(commit: string, postAt: string = POST_AT) {
  const auth = chainFetch("auth.test", "")
  switch (commit) {
    case "reply":
      return [auth, chainFetch("chat.postMessage", form({ channel: WORK_PUBLIC, text: WORK_POSTED_REPLY, thread_ts: "1795081200.000500" }))]
    case "send":
      return [
        auth,
        chainFetch("conversations.open", form({ users: WORK_KAI, return_im: "true" })),
        chainFetch("conversations.info", form({ channel: WORK_DM, include_num_members: "true" })),
        chainFetch("chat.postMessage", form({ channel: WORK_DM, text: WORK_POSTED_SEND })),
      ]
    case "delete":
      return [
        auth,
        chainFetch("conversations.replies", form({ channel: WORK_PUBLIC, ts: "1794996900.000100", oldest: "1794996900.000100", latest: "1794996900.000100", inclusive: "true", limit: "10" })),
        chainFetch("chat.delete", form({ channel: WORK_PUBLIC, ts: "1794996900.000100" })),
      ]
    case "mark_read":
      return [auth, chainFetch("conversations.mark", form({ channel: WORK_PUBLIC, ts: "1794996900.000100" }))]
    case "channel_invite":
      return [auth, chainFetch("conversations.invite", form({ channel: WORK_PUBLIC, users: WORK_LEE }))]
    case "revoke":
      return [auth]
    case "react":
      return [auth, chainFetch("reactions.add", form({ channel: WORK_PUBLIC, timestamp: "1794996900.000100", name: "thumbsup" }))]
    case "unreact":
      return [auth, chainFetch("reactions.remove", form({ channel: WORK_PUBLIC, timestamp: "1794996900.000100", name: "wave" }))]
    case "edit":
      return [
        auth,
        chainFetch("conversations.replies", form({ channel: WORK_PUBLIC, ts: "1794996900.000100", oldest: "1794996900.000100", latest: "1794996900.000100", inclusive: "true", limit: "10" })),
        chainFetch("chat.update", form({ channel: WORK_PUBLIC, ts: "1794996900.000100", text: WORK_UPDATED_TEXT })),
      ]
    case "schedule":
      return [
        auth,
        chainFetch("conversations.open", form({ users: WORK_KAI, return_im: "true" })),
        chainFetch("conversations.info", form({ channel: WORK_DM, include_num_members: "true" })),
        chainFetch("chat.scheduleMessage", form({ channel: WORK_DM, text: WORK_POSTED_SCHEDULE, post_at: postAt })),
      ]
    case "channel_create":
      return [auth, chainMcp("slack_create_conversation")]
    case "canvas_create":
      return [auth, chainMcp("slack_create_canvas")]
    case "canvas_update":
      return [auth, chainMcp("slack_update_canvas")]
    case "list_create":
      return [auth, chainMcp("slack_create_list")]
    case "list_update":
      return [auth, chainMcp("slack_update_list")]
    case "list_record_add":
      return [auth, chainMcp("slack_add_list_record")]
    case "list_record_update":
      return [auth, chainMcp("slack_update_list_record")]
    case "file_upload_url":
      return [auth, chainMcp("slack_get_file_upload_url")]
    case "schedule_delete":
      return [auth, chainFetch("chat.deleteScheduledMessage", form({ channel: WORK_PUBLIC, scheduled_message_id: "Q0AASCHED01" }))]
    case "channel_topic":
      return [auth, chainFetch("conversations.setTopic", form({ channel: WORK_PUBLIC, topic: "Queue migration in progress" }))]
    case "channel_archive":
      return [auth, chainFetch("conversations.archive", form({ channel: WORK_PUBLIC }))]
    default:
      throw new Error(`no expected trace for ${commit}`)
  }
}

test("all 21 actions ask freshly with the exact alias action and resources, decline with no dispatch, approve once and replay with zero second attempts", async () => {
  const root = mkdtempSync(join(tmpdir(), "slack-fixture-register-"))
  try {
    for (const action of manifest.actions) {
      const fixture = createSlackFixtureProvider()
      const provider = fixtureSlackProvider(fixture)
      const executionPath = join(root, `${action.commit}.sqlite`)
      const revoked: string[] = []
      let denyCommit = false
      const plugin = await registered(provider, "allow", {
        executionPath,
        denyWhen: (gate) => denyCommit && gate.action === `slack.${action.commit}`,
        revokeAccount: async (alias) => {
          revoked.push(alias)
          const connection = fixture.connections[alias as "work" | "personal"]
          if (connection !== undefined) connection.status = { status: "needs_auth", message: "Synthetic revoke status." }
        },
      })
      try {
        await withFixtureFetch(fixture, async () => {
          const beforeState = structuredClone(fixture.state)
          const personalBefore = structuredClone((beforeState as { accounts: { personal: unknown } }).accounts.personal)
          const input = { account: "work", ...structuredClone(SLACK_ACTION_INPUTS[action.id]!) }
          const askedBeforePreview = plugin.asked.length
          const preview = (await plugin.call(action.preview, input)) as { readonly planId?: string; readonly method?: string }
          assert.equal(typeof preview.planId, "string", `${action.id} preview planId`)
          assert.equal(preview.method, action.commit, `${action.id} preview method`)
          assert.deepEqual(fixture.effects, [], `${action.id} preview effect`)
          assert.deepEqual(fixture.state, beforeState, `${action.id} preview state unchanged`)
          assert.deepEqual(revoked, [], `${action.id} preview revoked nothing`)
          assert.deepEqual(fixture.attempts.map((attempt) => (attempt.kind === "fetch" ? (attempt.observation as SlackFetchObservation).ok : (attempt.observation as SlackMcpObservation).ok)), fixture.attempts.map(() => true))
          assert.equal(
            fixture.attempts.some((attempt) =>
              attempt.kind === "fetch"
                ? MUTATION_FETCH_METHODS.has((attempt.observation as SlackFetchObservation).url?.split("/api/")[1] ?? "")
                : MUTATION_MCP_TOOLS.has((attempt.observation as SlackMcpObservation).tool ?? ""),
            ),
            false,
            `${action.id} preview made no mutation attempt`,
          )
          assert.equal(
            fixture.attempts.every((attempt) =>
              attempt.kind === "fetch" ? (attempt.observation as SlackFetchObservation).account === "work" : (attempt.observation as SlackMcpObservation).alias === "work",
            ),
            true,
          )
          assert.equal(plugin.asked.length, askedBeforePreview + 1, `${action.id} preview made one fresh permission decision`)
          assertPermissionAsk(plugin.asked.at(-1), `slack.${action.preview}`, "work", `${action.id} preview ask`)

          const attemptsAfterPreview = fixture.attempts.length
          const askedBeforeDecline = plugin.asked.length
          denyCommit = true
          await assert.rejects(
            () => plugin.callRpc(action.commit, { planId: preview.planId }),
            (error: unknown) => failureCode(error) === "PERMISSION_DENIED",
            `${action.id} declined commit`,
          )
          assert.equal(plugin.asked.length, askedBeforeDecline + 1, `${action.id} declined commit asked freshly`)
          const declinedAsk = plugin.asked.at(-1)
          assertPermissionAsk(declinedAsk, `slack.${action.commit}`, "work", `${action.id} declined ask`)
          assert.equal(fixture.attempts.length, attemptsAfterPreview, `${action.id} decline made no provider attempt`)
          assert.deepEqual(fixture.effects, [], `${action.id} decline effect`)
          assert.deepEqual(fixture.state, beforeState, `${action.id} decline state`)
          assert.deepEqual(revoked, [], `${action.id} decline revoked nothing`)

          denyCommit = false
          const askedBeforeApprove = plugin.asked.length
          const receipt = await plugin.callRpc(action.commit, { planId: preview.planId })
          assert.equal(plugin.asked.length, askedBeforeApprove + 1, `${action.id} approved commit asked freshly after refusal`)
          const approvedAsk = plugin.asked.at(-1)
          assert.notEqual(approvedAsk, declinedAsk, `${action.id} approval did not reuse the refused ask`)
          assertPermissionAsk(approvedAsk, `slack.${action.commit}`, "work", `${action.id} approved ask`)
          assert.deepEqual(receipt, expectedActionReceipt(action.commit), `${action.id} full independent exact receipt`)
          const commitAttempts = fixture.attempts.slice(attemptsAfterPreview)
          assert.deepEqual(traceOf(commitAttempts), expectedCommitTrace(action.commit), `${action.id} exact ordered commit attempts`)
          if (action.commit === "revoke") {
            assert.deepEqual(revoked, ["work"], "revoke called host state for work only")
            assert.deepEqual(fixture.effects, [], "revoke records no provider effect")
            assert.deepEqual(fixture.state, beforeState, "revoke changes no fixture provider state")
            assert.deepEqual(fixture.connections.personal, { present: true, credentialID: "cred-personal" }, "revoke leaves the sibling sign-in")
            assert.deepEqual(fixture.connections.work, {
              present: true,
              credentialID: "cred-work",
              status: { status: "needs_auth", message: "Synthetic revoke status." },
            })
          } else {
            const expected = SLACK_EXPECTED_EFFECTS[action.commit]!
            const recorded = fixture.effects as { readonly operation: string; readonly account: string; readonly target: string }[]
            assert.equal(recorded.length, 1, `${action.id} one effect`)
            assert.equal(recorded[0]!.operation, expected.operation, `${action.id} effect operation`)
            assert.equal(recorded[0]!.account, expected.account, `${action.id} effect account`)
            assert.equal(recorded[0]!.target, expected.target, `${action.id} effect target`)
            assertTransition(beforeState, fixture.state, expected.state)
            assert.deepEqual(fixture.state, applyExpectedTransition(beforeState, expected.state), `${action.id} complete independent state`)
            assert.deepEqual((fixture.state as { accounts: { personal: unknown } }).accounts.personal, personalBefore, `${action.id} sibling workspace untouched`)
          }

          const afterApprove = structuredClone(fixture.state)
          const effectsAfterApprove = fixture.effects.length
          const attemptsAfterApprove = fixture.attempts.length
          const revokedAfterApprove = [...revoked]
          const askedBeforeRefusedReplay = plugin.asked.length
          denyCommit = true
          await assert.rejects(
            () => plugin.callRpc(action.commit, { planId: preview.planId }),
            (error: unknown) => failureCode(error) === "PERMISSION_DENIED",
            `${action.id} replay still asks freshly`,
          )
          assert.equal(plugin.asked.length, askedBeforeRefusedReplay + 1, `${action.id} refused replay asked freshly`)
          const refusedReplayAsk = plugin.asked.at(-1)
          assertPermissionAsk(refusedReplayAsk, `slack.${action.commit}`, "work", `${action.id} refused replay ask`)
          assert.equal(fixture.attempts.length, attemptsAfterApprove, `${action.id} refused replay made no attempt`)
          assert.equal(fixture.effects.length, effectsAfterApprove, `${action.id} refused replay effect`)
          assert.deepEqual(fixture.state, afterApprove, `${action.id} refused replay state`)
          assert.deepEqual(revoked, revokedAfterApprove, `${action.id} refused replay revoke`)

          denyCommit = false
          const askedBeforeApprovedReplay = plugin.asked.length
          const replay = await plugin.callRpc(action.commit, { planId: preview.planId })
          assert.equal(plugin.asked.length, askedBeforeApprovedReplay + 1, `${action.id} approved replay asked freshly`)
          const approvedReplayAsk = plugin.asked.at(-1)
          assert.notEqual(approvedReplayAsk, refusedReplayAsk, `${action.id} replay approval did not reuse the refused ask`)
          assertPermissionAsk(approvedReplayAsk, `slack.${action.commit}`, "work", `${action.id} approved replay ask`)
          assert.deepEqual(replay, receipt, `${action.id} replay returns the receipt`)
          assert.equal(fixture.attempts.length, attemptsAfterApprove, `${action.id} replay made no provider attempt`)
          assert.equal(fixture.effects.length, effectsAfterApprove, `${action.id} replay made no effect`)
          assert.deepEqual(fixture.state, afterApprove, `${action.id} replay state`)
          assert.deepEqual(revoked, revokedAfterApprove, `${action.id} replay revoke`)
        })
      } finally {
        await plugin.dispose()
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

async function readPage(plugin: Awaited<ReturnType<typeof registered>>, method: string, input: Record<string, unknown>) {
  return plugin.call(method, input) as Promise<{
    readonly source: string
    readonly account: string
    readonly owner: { readonly id: string; readonly label: string }
    readonly events: readonly { readonly external_id: string; readonly occurred_at: string; readonly text: string }[]
    readonly cursor: string
    readonly more: boolean
  }>
}

test("events_list, mentions_list and direct_list page two nonempty pages across restarts, preserve time filters, reject wrong alias and owner and lose no IDs", async () => {
  const SINCE = "2026-11-17T00:00:00Z"
  const cases = [
    {
      method: "events_list",
      input: { source: "workspace", since: SINCE, scope: { channels: [WORK_PUBLIC] }, limit: 2 },
      freshInput: { source: "workspace", since: SINCE, scope: { channels: [WORK_PUBLIC] }, limit: 100 },
      firstId: `C0AAWORK01:1794996900.000100`,
      expectedIds: [
        `C0AAWORK01:1794996900.000100`,
        `C0AAWORK01:1794997860.000200`,
        `C0AAWORK01:1795075200.000300`,
        `C0AAWORK01:1795081200.000500`,
        `C0AAWORK01:1795081300.000600`,
      ],
      oldId: `C0AAWORK01:1794500000.000050`,
      owner: { id: "slack:U0AAANA001", label: "Ana Silva" },
      aliasAuthReads: 0,
      ownerAuthReads: 1,
      addRow: (state: Record<string, unknown>) => {
        const work = (state as { accounts: { work: { messages: Record<string, Record<string, unknown>> } } }).accounts.work
        work.messages[WORK_PUBLIC]!["1795090000.000100"] = { ts: "1795090000.000100", user: WORK_KAI, text: "New cursor message after restart." }
      },
      addedId: "C0AAWORK01:1795090000.000100",
      finalIds: [] as string[],
      afterAddedIds: ["C0AAWORK01:1795090000.000100"],
      afterAddedCursorIds: [] as string[],
    },
    {
      method: "mentions_list",
      input: { source: "mentions", since: SINCE, limit: 1 },
      freshInput: { source: "mentions", since: SINCE, limit: 100 },
      firstId: `C0AAWORK01:1794997000.000700`,
      expectedIds: [`C0AAWORK01:1794997000.000700`, `C0AAWORK01:1795081200.000500`],
      oldId: `C0AAWORK01:1794500000.000010`,
      owner: { id: "slack:U0AAANA001", label: "Ana Silva" },
      aliasAuthReads: 1,
      ownerAuthReads: 1,
      addRow: (state: Record<string, unknown>) => {
        const work = (state as { accounts: { work: { mentions: unknown[] } } }).accounts.work
        work.mentions.push({
          channel_id: WORK_PUBLIC,
          message_ts: "1795090000.000200",
          author_user_id: WORK_KAI,
          author_name: "Kai Mensah",
          content: "New mention after restart.",
          permalink: "https://acme.slack.com/archives/C0AAWORK01/p1795090000000200",
        })
      },
      addedId: `C0AAWORK01:1795090000.000200`,
      finalIds: [] as string[],
      afterAddedIds: [`C0AAWORK01:1795090000.000200`],
      afterAddedCursorIds: [] as string[],
    },
    {
      method: "direct_list",
      input: { source: "direct", since: SINCE, limit: 1 },
      freshInput: { source: "direct", since: SINCE, limit: 100 },
      firstId: `C0AAWORK01:1794997000.000700`,
      expectedIds: [
        `C0AAWORK01:1794997000.000700`,
        `D0AAKAI001:1795065000.000400`,
        `D0AAKAI001:1795065120.000500`,
        `C0AAWORK01:1795081200.000500`,
        `G0AAGRP001:1795081280.000100`,
        `C0AAWORK01:1795081300.000600`,
      ],
      oldId: `D0AAKAI001:1794500000.000020`,
      owner: { id: "slack:U0AAANA001", label: "Ana Silva" },
      aliasAuthReads: 2,
      ownerAuthReads: 2,
      addRow: (state: Record<string, unknown>) => {
        const work = (state as { accounts: { work: { directMessages: unknown[] } } }).accounts.work
        work.directMessages.push({
          channel_id: WORK_DM,
          message_ts: "1795090000.000300",
          author_user_id: WORK_KAI,
          author_name: "Kai Mensah",
          content: "New direct message after restart.",
          permalink: "https://acme.slack.com/archives/D0AAKAI001/p1795090000000300",
        })
      },
      addedId: `D0AAKAI001:1795090000.000300`,
      finalIds: [`G0AAGRP001:1795081280.000100`, `C0AAWORK01:1795081300.000600`],
      afterAddedIds: [`G0AAGRP001:1795081280.000100`, `C0AAWORK01:1795081300.000600`, `D0AAKAI001:1795090000.000300`],
      afterAddedCursorIds: [`D0AAKAI001:1795090000.000300`],
    },
  ] as const

  for (const item of cases) {
    const fixture = createSlackFixtureProvider()
    await withFixtureFetch(fixture, async () => {
      let plugin = await registered(fixtureSlackProvider(fixture))
      let first: Awaited<ReturnType<typeof readPage>>
      try {
        first = await readPage(plugin, item.method, { account: "work", ...item.input })
        assert.ok(first.events.length > 0, `${item.method} first page is nonempty`)
        assert.equal(first.more, true, `${item.method} first page says more`)
        assert.ok(typeof first.cursor === "string" && first.cursor.length > 20, `${item.method} first cursor is durable`)
        assert.deepEqual(first.owner, item.owner, `${item.method} owner identity`)
        assert.equal(first.events[0]!.external_id, item.firstId, `${item.method} first event`)
        assert.equal(first.events.some((event) => event.external_id === item.oldId), false, `${item.method} excludes events before since`)
        assert.equal(first.events.every((event) => Date.parse(event.occurred_at) >= Date.parse(SINCE)), true, `${item.method} keeps the actual since filter`)
        assert.deepEqual(fixture.effects, [], `${item.method} read records no effect`)
      } finally {
        await plugin.dispose()
      }

      plugin = await registered(fixtureSlackProvider(fixture))
      let second: Awaited<ReturnType<typeof readPage>>
      try {
        second = await readPage(plugin, item.method, { account: "work", cursor: first.cursor, ...item.input })
        assert.ok(second.events.length > 0, `${item.method} second page is nonempty after restart`)
        assert.deepEqual(second.owner, item.owner, `${item.method} owner survives restart`)
        const firstIds = new Set(first.events.map((event) => event.external_id))
        assert.equal(second.events.some((event) => firstIds.has(event.external_id)), false, `${item.method} second page is distinguishable`)
        assert.equal(second.events.some((event) => event.external_id === item.oldId), false, `${item.method} continuation keeps since`)
      } finally {
        await plugin.dispose()
      }

      let ids = [...first.events, ...second.events].map((event) => event.external_id)
      let cursor = second.cursor
      let more = second.more
      for (let guard = 0; more && guard < 20; guard++) {
        plugin = await registered(fixtureSlackProvider(fixture))
        try {
          const page = await readPage(plugin, item.method, { account: "work", cursor, ...item.input })
          assert.ok(page.events.length > 0, `${item.method} draining page is nonempty while more`)
          const seen = new Set(ids)
          assert.equal(page.events.some((event) => seen.has(event.external_id)), false, `${item.method} draining pages do not repeat IDs`)
          ids = [...ids, ...page.events.map((event) => event.external_id)]
          cursor = page.cursor
          more = page.more
        } finally {
          await plugin.dispose()
        }
      }
      assert.equal(more, false, `${item.method} drained`)
      assert.equal(new Set(ids).size, ids.length, `${item.method} no lost or duplicate IDs`)
      assert.deepEqual(ids, item.expectedIds, `${item.method} exact independent ordered event IDs`)
      assert.equal(ids.includes(item.oldId), false, `${item.method} drained never includes pre-since event`)

      plugin = await registered(fixtureSlackProvider(fixture))
      try {
        const fresh = await readPage(plugin, item.method, { account: "work", ...item.freshInput })
        assert.deepEqual(fresh.events.map((event) => event.external_id), item.expectedIds, `${item.method} fresh read equals exact ordered independent IDs`)
        assert.equal(fresh.events.length, item.expectedIds.length)
      } finally {
        await plugin.dispose()
      }

      const stateBeforeRefusals = structuredClone(fixture.state)
      const effectsBeforeRefusals = fixture.effects.length
      plugin = await registered(fixtureSlackProvider(fixture))
      try {
        const attemptsBefore = fixture.attempts.length
        await assert.rejects(
          () => readPage(plugin, item.method, { account: "personal", cursor, ...item.input }),
          (error: unknown) => failureCode(error) === "CURSOR_INVALID",
          `${item.method} rejects a work cursor under personal`,
        )
        const refusalAttempts = fixture.attempts.slice(attemptsBefore)
        assert.equal(refusalAttempts.length, item.aliasAuthReads, `${item.method} refusal trace length`)
        assert.equal(
          refusalAttempts.every(
            (attempt) =>
              attempt.kind === "fetch" &&
              (attempt.observation as SlackFetchObservation).url === "https://slack.com/api/auth.test" &&
              (attempt.observation as SlackFetchObservation).body === "" &&
              (attempt.observation as SlackFetchObservation).ok === true,
          ),
          true,
          `${item.method} refusal trace is only auth.test reads`,
        )
        assert.deepEqual(fixture.effects.slice(effectsBeforeRefusals), [])
        assert.deepEqual(fixture.state, stateBeforeRefusals)
      } finally {
        await plugin.dispose()
      }

      // Continue the final cursor after another restart: the exact steady-state result for this source.
      plugin = await registered(fixtureSlackProvider(fixture))
      try {
        const finalPage = await readPage(plugin, item.method, { account: "work", cursor, ...item.input, limit: 100 })
        assert.deepEqual(finalPage.events.map((event) => event.external_id), item.finalIds, `${item.method} final cursor exact result`)
        assert.equal(finalPage.more, false, `${item.method} final cursor more false`)
        assert.deepEqual(finalPage.owner, item.owner)
      } finally {
        await plugin.dispose()
      }

      // Add a new row, restart, continue from that final cursor: exactly the new rows over the source's steady-state result.
      item.addRow(fixture.state)
      plugin = await registered(fixtureSlackProvider(fixture))
      let addedCursor: string
      try {
        const added = await readPage(plugin, item.method, { account: "work", cursor, ...item.input, limit: 100 })
        assert.deepEqual(added.events.map((event) => event.external_id), item.afterAddedIds, `${item.method} final cursor sees exactly the new row set`)
        addedCursor = added.cursor
      } finally {
        await plugin.dispose()
      }
      plugin = await registered(fixtureSlackProvider(fixture))
      try {
        const afterAdded = await readPage(plugin, item.method, { account: "work", cursor: addedCursor, ...item.input, limit: 100 })
        assert.deepEqual(afterAdded.events.map((event) => event.external_id), item.afterAddedCursorIds, `${item.method} new final cursor returns exact next result after restart`)
        assert.equal(afterAdded.more, false)
      } finally {
        await plugin.dispose()
      }

      // Owner swap under the same alias refuses the cursor with no mutation attempt.
      const workIdentity = (fixture.state as { accounts: { work: { identity: { userId: string } } } }).accounts.work.identity
      const originalUser = workIdentity.userId
      workIdentity.userId = WORK_KAI
      const afterSwap = structuredClone(fixture.state)
      const effectsAfterSwap = fixture.effects.length
      plugin = await registered(fixtureSlackProvider(fixture))
      try {
        const attemptsBefore = fixture.attempts.length
        await assert.rejects(
          () => readPage(plugin, item.method, { account: "work", cursor, ...item.input }),
          (error: unknown) => failureCode(error) === "CURSOR_INVALID",
          `${item.method} rejects a cursor after owner swap`,
        )
        const refusalAttempts = fixture.attempts.slice(attemptsBefore)
        assert.equal(refusalAttempts.length, item.ownerAuthReads, `${item.method} owner-swap refusal trace length`)
        assert.equal(
          refusalAttempts.every(
            (attempt) =>
              attempt.kind === "fetch" &&
              (attempt.observation as SlackFetchObservation).url === "https://slack.com/api/auth.test" &&
              (attempt.observation as SlackFetchObservation).body === "" &&
              (attempt.observation as SlackFetchObservation).ok === true,
          ),
          true,
        )
        assert.deepEqual(fixture.effects.slice(effectsAfterSwap), [])
        assert.deepEqual(fixture.state, afterSwap)
      } finally {
        workIdentity.userId = originalUser
        await plugin.dispose()
      }
    })
  }
})

test("direct_list pins the exact page snapshot for direct_thread_read and a restart drops it before any dispatch", async () => {
  const fixture = createSlackFixtureProvider()
  await withFixtureFetch(fixture, async () => {
    let plugin = await registered(fixtureSlackProvider(fixture))
    try {
      const listed = await plugin.call("direct_list", { account: "work", source: "direct", since: "2026-11-17T00:00:00Z", limit: 100 }) as {
        readonly events: readonly { readonly thread: string | null; readonly external_id: string }[]
        readonly owner: { readonly id: string }
      }
      assert.equal(listed.owner.id, `slack:${WORK_SELF}`)
      const thread = "slack-thread:D0AAKAI001:1795065000.000400"
      assert.ok(listed.events.some((event) => event.thread === thread))
      const detail = await plugin.call("direct_thread_read", { account: "work", fields: { thread } }) as {
        readonly events: readonly { readonly external_id: string }[]
      }
      assert.deepEqual(detail.events.map((event) => event.external_id), [`D0AAKAI001:1795065000.000400`, `D0AAKAI001:1795065120.000500`])
      assert.deepEqual(fixture.effects, [])
      assert.equal(fixture.attempts.every((attempt) => attempt.observation.ok), true)
      assert.equal(
        fixture.attempts.some((attempt) => (attempt.kind === "fetch" ? MUTATION_FETCH_METHODS.has((attempt.observation as SlackFetchObservation).url?.split("/api/")[1] ?? "") : MUTATION_MCP_TOOLS.has((attempt.observation as SlackMcpObservation).tool ?? ""))),
        false,
      )
    } finally {
      await plugin.dispose()
    }
    const before = structuredClone(fixture.state)
    const effectsBefore = fixture.effects.length
    plugin = await registered(fixtureSlackProvider(fixture))
    try {
      const attemptsBefore = fixture.attempts.length
      await assert.rejects(
        () => plugin.call("direct_thread_read", { account: "work", fields: { thread: "slack-thread:D0AAKAI001:1795065000.000400" } }),
        /PERMISSION_DENIED:/,
      )
      const slice = fixture.attempts.slice(attemptsBefore)
      assert.equal(slice.every((attempt) => attempt.observation.ok), true)
      assert.equal(slice.some((attempt) => attempt.kind === "fetch" && MUTATION_FETCH_METHODS.has((attempt.observation as SlackFetchObservation).url?.split("/api/")[1] ?? "")), false)
      assert.deepEqual(fixture.effects.slice(effectsBefore), [])
      assert.deepEqual(fixture.state, before)
    } finally {
      await plugin.dispose()
    }
  })
})

test("all 27 MCP declarations follow generated access controls and action-backed routes need fresh allowances", async () => {
  const aliases = ["work", "personal"]
  const effectAt = (level: (typeof ACCESS_LEVELS)[number]) => (level === "all" ? "allow" : level === "ask-changes" ? "ask" : "deny")
  assert.equal(SLACK_MCP_TOOLS.length, 27)
  for (const level of ACCESS_LEVELS) {
    const rules = rulesFor(manifest, level, aliases)
    for (const alias of aliases) {
      for (const tool of SLACK_MCP_TOOLS) {
        const declaration = manifest.methods[`mcp:${tool.name}`]!
        const expected = declaration.effect === "deny" ? "deny" : declaration.class === "read" ? "allow" : effectAt(level)
        assert.equal(evaluate(rules, toolAction(serverName(alias), tool.name), "*"), expected, `${tool.name} on ${alias} at ${level}`)
      }
    }
  }
  const rawSends = ["slack_send_message", "slack_send_message_draft", "slack_schedule_message", "slack_complete_file_upload"]
  assert.deepEqual(SLACK_MCP_TOOLS.filter((tool) => manifest.methods[`mcp:${tool.name}`]?.effect === "deny").map((tool) => tool.name).sort(), [...rawSends].sort())
  const actionBacked = ["slack_create_conversation", "slack_create_canvas", "slack_update_canvas", "slack_create_list", "slack_update_list", "slack_add_list_record", "slack_update_list_record", "slack_get_file_upload_url"]
  const { createMcpActionAllowance } = await import("@we-the-rebel-alliance/plugin-contract/register")
  const { MCP_ROUTES, mcpRoutesFor } = await import("../../src/mcp-routes.ts")
  assert.deepEqual(Object.keys(MCP_ROUTES).sort(), [...actionBacked].sort())
  const allowance = createMcpActionAllowance({ plugin: manifest.plugin.name, aliases, manifest, routes: mcpRoutesFor(aliases) })
  for (const tool of actionBacked) {
    const action = manifest.actions.find((entry) => entry.id === MCP_ROUTES[tool])!
    for (const alias of aliases) {
      const rawAction = toolAction(serverName(alias), tool)
      assert.equal(allowance.routeFor(rawAction)?.plan, action.preview)
      assert.equal(allowance.allows(`direct_${alias}_${tool}`, rawAction), false)
      const id = `fresh_${alias}_${tool}`
      const release = allowance.dispatch(id, rawAction)
      assert.equal(allowance.allows(id, rawAction), true)
      assert.equal(allowance.allows(id, toolAction(serverName(alias === "work" ? "personal" : "work"), tool)), false)
      release?.()
      assert.equal(allowance.allows(id, rawAction), false)
    }
  }

  assert.equal(allowance.routeFor(toolAction(serverName("work"), "slack_add_reaction")), undefined)
  assert.equal(allowance.routeFor(toolAction(serverName("personal"), "slack_add_reaction")), undefined)
})

interface HostRpcResult {
  readonly ok: boolean
  readonly output?: Record<string, unknown> | undefined
  readonly code?: string | undefined
  readonly message?: string | undefined
}

function resetFixtureProvider(provider: ReturnType<typeof createSlackFixtureProvider>): void {
  const fresh = structuredClone(createSlackFixtureState()) as unknown as Record<string, unknown>
  for (const key of Object.keys(provider.state)) delete provider.state[key]
  Object.assign(provider.state, fresh)
  provider.effects.length = 0
  provider.fetchAttempts.length = 0
  provider.mcpAttempts.length = 0
  provider.attempts.length = 0
  provider.connections.work.present = true
  delete provider.connections.work.status
  provider.connections.personal.present = true
  delete provider.connections.personal.status
}

interface PermissionAskDetail {
  readonly id: string
  readonly action: string
  readonly resources: readonly string[]
}

function answerPermissions(
  opencode: Awaited<ReturnType<typeof OpenCode.create>>,
  sessionID: string,
  decision: "once" | "reject",
): {
  readonly replies: () => number
  readonly asks: readonly string[]
  readonly details: readonly PermissionAskDetail[]
  readonly stop: () => Promise<void>
} {
  let replied = 0
  let done = false
  const seen = new Set<string>()
  const asks: string[] = []
  const details: PermissionAskDetail[] = []
  const loop = (async () => {
    while (!done) {
      let listed: unknown
      try {
        listed = await opencode.permission.list({ sessionID })
      } catch {
        await new Promise((tick) => setTimeout(tick, 5))
        continue
      }
      const rows = (Array.isArray(listed) ? listed : ((listed as { readonly data?: unknown[] } | undefined)?.data ?? [])) as readonly Record<string, unknown>[]
      for (const row of rows) {
        if (typeof row["id"] !== "string" || seen.has(row["id"])) continue
        seen.add(row["id"])
        const resources = Array.isArray(row["resources"]) ? row["resources"].map(String) : []
        asks.push(String(row["action"] ?? ""))
        details.push({ id: row["id"], action: String(row["action"] ?? ""), resources })
        try {
          await opencode.permission.reply({
            sessionID,
            requestID: row["id"],
            decision,
            ...(decision === "reject" ? { message: "The synthetic fixture person declined this ask." } : {}),
          })
          replied += 1
        } catch {
          // The host may already have settled the request.
        }
      }
      if (!done) await new Promise((tick) => setTimeout(tick, 2))
    }
  })()
  return {
    replies: () => replied,
    asks,
    details,
    async stop() {
      done = true
      await loop.catch(() => undefined)
    },
  }
}

interface HostToolEntry {
  readonly id: string
  readonly execute: (input: unknown, context: unknown) => Promise<unknown>
}

interface HostToolDomain {
  list(): Promise<readonly HostToolEntry[]>
}

interface SyntheticCredentialRecord {
  readonly id: string
  readonly integrationID: string
  readonly label: string
  readonly active: boolean
  readonly value: {
    readonly type: "oauth"
    readonly methodID: string
    readonly refresh: string
    readonly access: string
    readonly expires: number
    readonly metadata?: Readonly<Record<string, unknown>>
  }
}

interface HostCredentialDomain {
  list(): Promise<readonly SyntheticCredentialRecord[]>
  create(input: {
    readonly integrationID: string
    readonly label?: string
    readonly value: SyntheticCredentialRecord["value"]
    readonly activate?: boolean
  }): Promise<SyntheticCredentialRecord>
  remove(input: { readonly credentialID: string }): Promise<unknown>
}

interface HostIntegrationDomain {
  get(input: { readonly integrationID: string; readonly location: { readonly directory: string } }): Promise<unknown>
}

interface HostConnectionView {
  readonly id?: string
  readonly type?: string
  readonly label?: string
  readonly method?: string
  readonly status?: { readonly status?: string; readonly message?: string }
}

interface HostIntegrationView {
  readonly id?: string
  readonly name?: string
  readonly connections?: readonly HostConnectionView[]
}

let packedHostToolCall = 0

async function startPackedSlackHost(
  provider: ReturnType<typeof createSlackFixtureProvider>,
  entry: string,
  directory: string,
): Promise<{
  readonly opencode: Awaited<ReturnType<typeof OpenCode.create>>
  readonly call: (method: string, input: unknown, sessionID: string) => Promise<HostRpcResult>
  readonly session: (rules: readonly PermissionRule[]) => Promise<string>
  readonly askSession: string
  readonly events: { readonly type: string; readonly data: unknown }[]
  readonly toolIDs: () => Promise<readonly string[]>
  readonly invokeTool: (toolID: string, sessionID: string, input: Readonly<Record<string, unknown>>) => Promise<unknown>
  readonly createCredentials: () => Promise<readonly SyntheticCredentialRecord[]>
  readonly listCredentials: () => Promise<readonly SyntheticCredentialRecord[]>
  readonly removeCredential: (credentialID: string) => Promise<void>
  readonly integration: (integrationID: string) => Promise<HostIntegrationView | undefined>
  readonly close: () => Promise<void>
}> {
  const loaded = (await import(pathToFileURL(entry).href)) as {
    readonly default: { readonly id: string; readonly setup: (context: never) => unknown }
  }
  assert.equal(loaded.default.id, "slack")
  const servers = new Map<string, unknown>()
  const providerTools = await provider.ctx.tool.list()
  const providerToolByID = new Map(providerTools.map((item) => [item.id, item]))
  let hostToolDomain: HostToolDomain | undefined
  const plugin = {
    id: loaded.default.id,
    async setup(ctx: never) {
      const real = ctx as Record<string, unknown> & {
        readonly integration: {
          transform(callback: (editor: {
            update(id: string, update: (integration: { name?: string }) => void): void
            readonly method: { update(input: Record<string, unknown>): void }
          }) => void | Promise<void>): Promise<{ dispose?: () => Promise<void> | void } | undefined>
        }
        readonly tool: {
          transform(callback: (editor: {
            list(): readonly HostToolEntry[]
            add(tool: Record<string, unknown>): void
          }) => void | Promise<void>): Promise<{ dispose?: () => Promise<void> | void } | undefined>
        }
        readonly permission: {
          assert(input: Record<string, unknown>): Promise<void>
        }
      }
      let integrationRegistration: { dispose?: () => Promise<void> | void } | undefined
      let toolRegistration: { dispose?: () => Promise<void> | void } | undefined
      let pluginDispose: (() => Promise<void> | void) | undefined
      try {
        integrationRegistration = await real.integration.transform((editor) => {
          for (const alias of SLACK_FIXTURE_ALIASES) {
            const id = serverName(alias)
            editor.update(id, (integration) => {
              integration.name = `Synthetic Slack ${alias}`
            })
            editor.method.update({
              integrationID: id,
              method: { id: "synthetic", type: "oauth", label: "Synthetic fixture" },
              authorize: async () => ({
                mode: "code",
                url: "https://fixture.invalid/synthetic",
                instructions: "Synthetic only; no real Slack credentials.",
                callback: async () => ({
                  type: "oauth",
                  methodID: "synthetic",
                  access: SLACK_FIXTURE_CREDENTIALS[alias],
                  refresh: "",
                  expires: 4102444800,
                  metadata: { account: alias },
                }),
              }),
            })
          }
        })
        hostToolDomain = real.tool as unknown as HostToolDomain
        toolRegistration = await real.tool.transform((editor) => {
          for (const alias of SLACK_FIXTURE_ALIASES) {
            for (const tool of SLACK_MCP_TOOLS) {
              const server = serverName(alias)
              const id = `${server}_${tool.name}`
              const fixtureTool = providerToolByID.get(id)
              assert.ok(fixtureTool !== undefined, `the fixture exposes the raw tool ${id}`)
              editor.add({
                name: tool.name,
                options: { namespace: server },
                description: `Synthetic Slack ${tool.name} for ${alias}`,
                input: { type: "object", additionalProperties: true },
                output: { type: "object", additionalProperties: true },
                execute: async (input: Readonly<Record<string, unknown>>, call: Record<string, unknown>) => {
                  await real.permission.assert({
                    sessionID: call["sessionID"],
                    ...(call["agent"] === undefined ? {} : { agent: call["agent"] }),
                    action: id,
                    resources: ["*"],
                    metadata: { input: input ?? {} },
                    ...(typeof call["messageID"] !== "string" || typeof call["id"] !== "string"
                      ? {}
                      : { source: { type: "tool", messageID: call["messageID"], id: call["id"] } }),
                  })
                  return fixtureTool.execute(input, call)
                },
              })
            }
          }
        })
        const mcp = new Proxy(real["mcp"] as object, {
          get(target, property, receiver) {
            if (property === "list") {
              return async () => ({
                data: [...servers.keys()].map((name) => ({ name, integrationID: name, status: { status: "connected" } })),
              })
            }
            if (property === "reload") return async () => undefined
            if (property === "transform") {
              return async (callback: (editor: unknown) => void | Promise<void>) => {
                const added = new Set<string>()
                const editor = {
                  list: () => [...servers.entries()],
                  get: (name: string) => servers.get(name),
                  set: (name: string, config: unknown) => {
                    servers.set(name, structuredClone(config))
                    added.add(name)
                  },
                  update: (name: string, update: (config: unknown) => void) => {
                    const held = servers.get(name)
                    if (held !== undefined) {
                      const copy = structuredClone(held)
                      update(copy)
                      servers.set(name, copy)
                    }
                  },
                  remove: (name: string) => {
                    servers.delete(name)
                    added.delete(name)
                  },
                }
                await callback(editor)
                return {
                  dispose: async () => {
                    for (const name of added) servers.delete(name)
                  },
                }
              }
            }
            const value = Reflect.get(target, property, receiver)
            return typeof value === "function" ? value.bind(target) : value
          },
        })
        const wrapped = new Proxy(real, {
          get(target, property, receiver) {
            if (property === "options") {
              return {
                access: "all",
                oauth: { client_id: "fixture-client-id" },
                accounts: { work: {}, personal: {} },
              }
            }
            if (property === "mcp") return mcp
            return Reflect.get(target, property, receiver)
          },
        })
        pluginDispose = (await loaded.default.setup(wrapped as never)) as (() => Promise<void> | void) | undefined
        return async () => {
          await pluginDispose?.()
          await toolRegistration?.dispose?.()
          await integrationRegistration?.dispose?.()
        }
      } catch (error) {
        await pluginDispose?.()
        await toolRegistration?.dispose?.()
        await integrationRegistration?.dispose?.()
        throw error
      }
    },
  }
  const opencode = await OpenCode.create({
    plugins: [plugin as never],
    config: { directory },
    database: { path: join(directory, "host.sqlite") },
    app: { name: "opencode", version: "2.6.7" },
    models: { fetch: false },
    fs: { filewatcher: false },
    log: { level: "error", emit: () => undefined },
  })
  const events: { type: string; data: unknown }[] = []
  const controller = new AbortController()
  const pump = (async () => {
    try {
      for await (const event of opencode.event.subscribe({ signal: controller.signal })) {
        const type = String((event as { type?: unknown }).type ?? "")
        events.push({ type, data: (event as { data?: unknown }).data })
      }
    } catch {
      // The subscription stops when the host closes.
    }
  })()
  try {
    const askSession = await opencode.sessions.create({ location: { directory }, agent: "build", permissions: [{ action: "*", resource: "*", effect: "allow" }] })
    await opencode.sessions.prompt({ sessionID: askSession.id, text: "activate the packed slack fixture host", delivery: "queue", resume: false })
    let state: string | undefined
    for (const until = Date.now() + 30_000; Date.now() < until; ) {
      const listed = await opencode.plugin.list({ location: { directory } })
      const found = listed.data.find((item: { id?: string; state?: { status?: string; error?: string } }) => item.id === "slack")
      if (found?.state?.status === "failed") throw new Error(`the slack plugin failed: ${found.state.error}`)
      state = found?.state?.status
      if (state === "active") break
      await new Promise((tick) => setTimeout(tick, 25))
    }
    if (state !== "active") throw new Error("the slack plugin did not become active")
    await new Promise((tick) => setTimeout(tick, 50))
    assert.deepEqual(
      events.filter((event) => /^session\.(?:step|execution|tool|text|reasoning)\./u.test(event.type)),
      [],
      "no model turn started",
    )
    const call = async (method: string, input: unknown, sessionID: string): Promise<HostRpcResult> => {
      try {
        const answer = (await opencode.rpc.call({
          rpcID: "slack",
          method,
          input: { sessionID, input },
          location: { directory },
        })) as { readonly output?: Record<string, unknown> }
        return { ok: true, output: answer.output }
      } catch (cause) {
        const error = cause as { readonly data?: { readonly code?: string; readonly message?: string; readonly next?: string }; readonly type?: string; readonly message?: string }
        const message = [error.data?.message, error.data?.next, error.message].filter((part): part is string => typeof part === "string").join(" ")
        return { ok: false, code: error.data?.code ?? error.type ?? "UNAVAILABLE", message }
      }
    }
    const credentialDomain = (opencode as unknown as { readonly credential: HostCredentialDomain }).credential
    const integrationDomain = (opencode as unknown as { readonly integration: HostIntegrationDomain }).integration
    const integration = async (integrationID: string): Promise<HostIntegrationView | undefined> => {
      const answer = await integrationDomain.get({ integrationID, location: { directory } })
      const held = answer as { readonly data?: HostIntegrationView } | HostIntegrationView | undefined
      if (held !== undefined && held !== null && "data" in held && (held as { readonly data?: HostIntegrationView }).data !== undefined) {
        return (held as { readonly data: HostIntegrationView }).data
      }
      return held as HostIntegrationView | undefined
    }
    return {
      opencode,
      call,
      askSession: askSession.id,
      events,
      async session(rules) {
        const created = await opencode.sessions.create({ location: { directory }, agent: "build", permissions: rules })
        return created.id
      },
      async toolIDs() {
        assert.ok(hostToolDomain !== undefined, "the wrapper captured the real host tool registry")
        return (await hostToolDomain.list()).map((tool) => tool.id)
      },
      async invokeTool(toolID, sessionID, input) {
        assert.ok(hostToolDomain !== undefined, "the wrapper captured the real host tool registry")
        const entry = (await hostToolDomain.list()).find((tool) => tool.id === toolID)
        assert.ok(entry !== undefined, `the real host exposes ${toolID}`)
        packedHostToolCall += 1
        return entry.execute(input, {
          sessionID,
          agent: "build",
          messageID: "msg_conformance_fixture",
          id: `call_conformance_fixture_${packedHostToolCall}`,
          signal: new AbortController().signal,
          progress: async () => undefined,
          tool: {
            call: () => {
              throw new Error("synthetic Slack tools call no other tool")
            },
          },
        })
      },
      async createCredentials() {
        const created: SyntheticCredentialRecord[] = []
        for (const alias of SLACK_FIXTURE_ALIASES) {
          created.push(
            await credentialDomain.create({
              integrationID: serverName(alias),
              label: `Synthetic Slack ${alias}`,
              value: {
                type: "oauth",
                methodID: "synthetic",
                access: SLACK_FIXTURE_CREDENTIALS[alias],
                refresh: "",
                expires: 4102444800,
                metadata: { account: alias },
              },
              activate: true,
            }),
          )
        }
        return created
      },
      listCredentials: () => credentialDomain.list(),
      async removeCredential(credentialID) {
        await credentialDomain.remove({ credentialID })
      },
      integration,
      async close() {
        controller.abort()
        await pump.catch(() => undefined)
        await opencode.close().catch(() => undefined)
      },
    }
  } catch (error) {
    controller.abort()
    await pump.catch(() => undefined)
    await opencode.close().catch(() => undefined)
    throw error
  }
}

test("byte-checked packed entry drives all 21 actions and 27 raw MCP declarations with fresh asks, real SDK persisted credentials, advisory needs_auth and sign-in loss across restarts", { timeout: 300_000 }, async () => {
  const work = mkdtempSync(join(tmpdir(), "slack-fixture-pack-"))
  const project = mkdtempSync(join(tmpdir(), "slack-fixture-host-"))
  let host: Awaited<ReturnType<typeof startPackedSlackHost>> | undefined
  try {
    const packedOutput = execFileSync("npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", work], { cwd: ROOT, encoding: "utf8" })
    const first = (JSON.parse(packedOutput) as { readonly filename: string }[])[0]
    assert.ok(first !== undefined, "npm pack produced a tarball")
    const extract = join(work, "extract")
    mkdirSync(extract, { recursive: true })
    execFileSync("tar", ["-xzf", join(work, first.filename), "-C", extract])
    const packageDir = join(extract, "package")
    symlinkSync(join(ROOT, "node_modules"), join(packageDir, "node_modules"), "dir")
    const packedEntry = readFileSync(join(packageDir, "dist", "index.js"))
    const committedEntry = readFileSync(join(ROOT, "dist", "index.js"))
    assert.equal(packedEntry.equals(committedEntry), true, "packed entry bytes equal the committed bundle")
    assert.equal(packedEntry.length, committedEntry.length)
    const digest = createHash("sha256").update(packedEntry).digest("hex")
    assert.equal(digest, createHash("sha256").update(committedEntry).digest("hex"))
    assert.equal(readFileSync(join(packageDir, "package.json")).equals(readFileSync(join(ROOT, "package.json"))), true)
    const entry = join(packageDir, "dist", "index.js")

    const provider = createSlackFixtureProvider()
    const schedulePostAt = String(Math.floor(Date.now() / 1000) + 3600)
    const scheduleExpectedEffect = () => {
      const base = SLACK_EXPECTED_EFFECTS["schedule"]!
      return {
        ...base,
        state: {
          ...base.state,
          after: { ...(base.state.after as Record<string, unknown>), post_at: schedulePostAt },
        },
      }
    }
    const expectedEffectFor = (commit: string) => (commit === "schedule" ? scheduleExpectedEffect() : SLACK_EXPECTED_EFFECTS[commit]!)
    const rawExpectedResponse = (tool: string, args: Readonly<Record<string, unknown>>): unknown => {
      if (tool === "slack_schedule_message") return { ...(MUTATION_RESPONSES[tool] as Record<string, unknown>), post_at: args["post_at"] }
      return MUTATION_RESPONSES[tool]
    }
    const rawExpectedState = (tool: string, args: Readonly<Record<string, unknown>>) => {
      const base = SLACK_EXPECTED_EFFECTS[`mcp:${tool}`]!
      if (tool === "slack_schedule_message") {
        return {
          ...base,
          state: { ...base.state, after: { ...(base.state.after as Record<string, unknown>), post_at: args["post_at"] } },
        }
      }
      return base
    }
    const hostAsk = (detail: PermissionAskDetail | undefined): { readonly action: string; readonly resources: readonly string[] } => {
      assert.ok(detail !== undefined, "the host recorded the permission ask")
      return { action: detail.action, resources: detail.resources }
    }
    const normalizedCredentials = (records: readonly SyntheticCredentialRecord[]) =>
      records
        .map((record) => structuredClone(record))
        .sort((left, right) => left.integrationID.localeCompare(right.integrationID))
    await withFixtureFetch(provider, async () => {
      host = await startPackedSlackHost(provider, entry, project)
      const created = await host.createCredentials()
      assert.deepEqual(normalizedCredentials(created), [
        {
          id: created.find((record) => record.integrationID === "slack-personal")!.id,
          integrationID: "slack-personal",
          label: "Synthetic Slack personal",
          active: true,
          value: {
            type: "oauth",
            methodID: "synthetic",
            refresh: "",
            access: SLACK_FIXTURE_CREDENTIALS.personal,
            expires: 4102444800,
            metadata: { account: "personal" },
          },
        },
        {
          id: created.find((record) => record.integrationID === "slack-work")!.id,
          integrationID: "slack-work",
          label: "Synthetic Slack work",
          active: true,
          value: {
            type: "oauth",
            methodID: "synthetic",
            refresh: "",
            access: SLACK_FIXTURE_CREDENTIALS.work,
            expires: 4102444800,
            metadata: { account: "work" },
          },
        },
      ])
      const workCredentialID = created.find((record) => record.integrationID === "slack-work")!.id
      const personalCredentialID = created.find((record) => record.integrationID === "slack-personal")!.id
      assert.deepEqual(normalizedCredentials(await host.listCredentials()), normalizedCredentials(created), "the real SDK credential store persists both synthetic profiles")
      assert.deepEqual(
        await host.call("accounts_list", {}, host.askSession).then((answer) => answer.output?.["accounts"]),
        [
          { account: "work", credentialID: workCredentialID, teamId: "T0AAWORK01", team: "Acme", userId: WORK_SELF, user: "Ana Silva", active: true },
          { account: "personal", credentialID: personalCredentialID, teamId: "T0BBPERS01", team: "Home", userId: PERSONAL_SELF, user: "Ana Silva (personal)", active: true },
        ],
        "accounts_list names the real SDK credential ids",
      )
      resetFixtureProvider(provider)
      const status = await host.call("status", {}, host.askSession)
      assert.equal(status.ok, true, status.message)
      assert.equal(status.output?.["name"], "slack")
      assert.equal(status.output?.["state"], "ready")
      const statusAccounts = status.output?.["accounts"] as { alias: string; state: string; owner?: { id: string; label: string } }[]
      assert.deepEqual(statusAccounts.map((account) => [account.alias, account.state, account.owner?.id, account.owner?.label]), [
        ["work", "ready", `slack:${WORK_SELF}`, "Ana Silva"],
        ["personal", "ready", `slack:${PERSONAL_SELF}`, "Ana Silva (personal)"],
      ])
      for (const alias of SLACK_FIXTURE_ALIASES) {
        const view = await host.integration(serverName(alias))
        assert.equal(view?.id, serverName(alias))
        assert.equal(view?.name, `Synthetic Slack ${alias}`)
        const credentialConnection: HostConnectionView | undefined = view?.connections?.find((item) => item.type === "credential")
        assert.equal(credentialConnection?.id, alias === "work" ? workCredentialID : personalCredentialID)
        assert.equal(credentialConnection?.status, undefined)
      }

      // Exercise every declared raw MCP tool through the real registered host SDK tool door with fresh permission decisions.
      const expectedToolIDs = SLACK_FIXTURE_ALIASES.flatMap((alias) =>
        SLACK_MCP_TOOLS.map((tool) => `${serverName(alias)}_${tool.name}`),
      ).sort()
      assert.deepEqual(
        (await host.toolIDs()).filter((id) => id.startsWith("slack-")).sort(),
        expectedToolIDs,
        "the host exposes all 27 raw MCP declarations under both alias namespaces",
      )
      for (const tool of SLACK_MCP_TOOLS) {
        resetFixtureProvider(provider)
        const before = structuredClone(provider.state)
        const workBeforePersonal = structuredClone((before as { accounts: { personal: unknown } }).accounts.personal)
        const declaration = manifest.methods[`mcp:${tool.name}`]!
        const rawAction = `${serverName("work")}_${tool.name}`
        if (declaration.effect === "deny") {
          await assert.rejects(
            () => host!.invokeTool(rawAction, host!.askSession, structuredClone(tool.arguments ?? {})),
            /permission|denied/i,
            `${tool.name} is denied by the generated manifest effect`,
          )
          assert.equal(provider.attempts.length, 0, `${tool.name} denied before provider dispatch`)
          assert.equal(provider.effects.length, 0)
          assert.deepEqual(provider.state, before)
          continue
        }
        const args = structuredClone(tool.mutating === true ? SLACK_RAW_MUTATION_ARGUMENTS[tool.name]! : SLACK_MCP_READ_ARGUMENTS[tool.name]!) as Record<string, unknown>
        if (tool.name === "slack_schedule_message") args["post_at"] = schedulePostAt
        const rules: readonly PermissionRule[] = [
          { action: "*", resource: "*", effect: "allow" },
          { action: rawAction, resource: "*", effect: "ask" },
        ]
        const rejectSession = await host.session(rules)
        const rejecter = answerPermissions(host.opencode, rejectSession, "reject")
        try {
          await assert.rejects(
            () => host!.invokeTool(rawAction, rejectSession, args),
            /declined|permission|denied|rejected/i,
            `${tool.name} declined`,
          )
        } finally {
          await rejecter.stop()
        }
        assert.equal(rejecter.replies(), 1, `${tool.name} declined once`)
        assert.deepEqual(rejecter.asks, [rawAction], `${tool.name} declined ask action`)
        assert.deepEqual(hostAsk(rejecter.details[0]), { action: rawAction, resources: ["*"] }, `${tool.name} declined ask identity`)
        const declinedRequestID = rejecter.details[0]!.id
        assert.equal(provider.attempts.length, 0, `${tool.name} decline made no provider attempt`)
        assert.equal(provider.effects.length, 0)
        assert.deepEqual(provider.state, before, `${tool.name} decline leaves complete state unchanged`)

        const approveSession = await host.session(rules)
        const approver = answerPermissions(host.opencode, approveSession, "once")
        let result: unknown
        try {
          result = await host!.invokeTool(rawAction, approveSession, args)
        } finally {
          await approver.stop()
        }
        assert.equal(approver.replies(), 1, `${tool.name} approved once after refusal`)
        assert.deepEqual(approver.asks, [rawAction], `${tool.name} approved ask action`)
        assert.deepEqual(hostAsk(approver.details[0]), { action: rawAction, resources: ["*"] }, `${tool.name} approved ask identity`)
        assert.notEqual(approver.details[0]!.id, declinedRequestID, `${tool.name} approval did not reuse the refused request`)
        const expectedOutput = tool.mutating === true ? rawExpectedResponse(tool.name, args) : EXPECTED_READ_RESPONSES[tool.name]
        assert.deepEqual(result, { content: `${tool.name} answered for work`, output: expectedOutput }, `${tool.name} exact host tool result`)
        assert.deepEqual(traceOf(provider.attempts), [
          {
            kind: "mcp",
            tool: tool.name,
            server: serverName("work"),
            account: "work",
            contextAccount: "work",
            alias: "work",
            arguments: args,
            ok: true,
          },
        ], `${tool.name} exact provider attempt`)
        if (tool.mutating === true) {
          const expected = rawExpectedState(tool.name, args)
          const effects = provider.effects as { readonly operation: string; readonly account: string; readonly target: string }[]
          assert.equal(effects.length, 1, `${tool.name} one effect`)
          assert.equal(effects[0]!.operation, expected.operation, `${tool.name} operation`)
          assert.equal(effects[0]!.account, expected.account, `${tool.name} account`)
          assert.equal(effects[0]!.target, expected.target, `${tool.name} target`)
          assertTransition(before, provider.state, expected.state)
          assert.deepEqual(provider.state, applyExpectedTransition(before, expected.state), `${tool.name} complete independent state`)
          assert.deepEqual((provider.state as { accounts: { personal: unknown } }).accounts.personal, workBeforePersonal, `${tool.name} sibling workspace untouched`)
        } else {
          assert.equal(provider.effects.length, 0, `${tool.name} read records no effect`)
          assert.deepEqual(provider.state, before, `${tool.name} read leaves state unchanged`)
        }
      }

      for (const action of manifest.actions) {
        resetFixtureProvider(provider)
        const beforePreview = structuredClone(provider.state)
        const personalBefore = structuredClone((beforePreview as { accounts: { personal: unknown } }).accounts.personal)
        const actionInput = structuredClone(SLACK_ACTION_INPUTS[action.id]!) as Record<string, unknown>
        if (action.commit === "schedule") actionInput["post_at"] = Number(schedulePostAt)
        const input = { account: "work", ...actionInput }
        const previewSession = await host.session([
          { action: "*", resource: "*", effect: "allow" },
          { action: `slack.${action.preview}`, resource: "*", effect: "ask" },
        ])
        const previewAnswerer = answerPermissions(host.opencode, previewSession, "once")
        let preview: HostRpcResult
        try {
          preview = await host.call(action.preview, input, previewSession)
        } finally {
          await previewAnswerer.stop()
        }
        assert.equal(preview.ok, true, `${action.id} preview: ${preview.message}`)
        if (!preview.ok) continue
        assert.equal(previewAnswerer.replies(), 1, `${action.id} preview approved once`)
        assert.deepEqual(previewAnswerer.asks, [`slack.${action.preview}`], `${action.id} preview ask action`)
        assert.deepEqual(hostAsk(previewAnswerer.details[0]), {
          action: `slack.${action.preview}`,
          resources: expectedResources(action.preview, "work"),
        }, `${action.id} preview ask identity`)
        const planId = String(preview.output?.["planId"])
        assert.notEqual(planId, "undefined", `${action.id} planId`)
        assert.equal(preview.output?.["method"], action.commit, `${action.id} preview method`)
        assert.equal(preview.output?.["trust"], "untrusted")
        assert.deepEqual(provider.state, beforePreview, `${action.id} preview wrote state`)
        assert.equal(provider.effects.length, 0, `${action.id} preview effect`)
        const previewAttempts = traceOf(provider.attempts)
        assert.equal(
          previewAttempts.some((attempt) => (attempt.kind === "fetch" ? MUTATION_FETCH_METHODS.has(attempt.url?.split("/api/")[1] ?? "") : MUTATION_MCP_TOOLS.has(attempt.tool ?? ""))),
          false,
          `${action.id} preview made no mutation attempt`,
        )
        assert.equal(previewAttempts.every((attempt) => attempt.ok), true)
        const rejectSession = await host.session([{ action: "*", resource: "*", effect: "allow" }, { action: `slack.${action.commit}`, resource: "*", effect: "ask" }])
        const rejecter = answerPermissions(host.opencode, rejectSession, "reject")
        const attemptsBeforeDecline = provider.attempts.length
        let declined: HostRpcResult
        try {
          declined = await host.call(action.commit, { planId }, rejectSession)
        } finally {
          await rejecter.stop()
        }
        assert.equal(declined.ok, false, `${action.id} declined ask`)
        if (!declined.ok) assert.equal(declined.code, "PERMISSION_DENIED", `${action.id} declined code`)
        assert.equal(rejecter.replies(), 1, `${action.id} declined replies`)
        assert.deepEqual(rejecter.asks, [`slack.${action.commit}`], `${action.id} declined asked action`)
        assert.deepEqual(hostAsk(rejecter.details[0]), {
          action: `slack.${action.commit}`,
          resources: expectedResources(action.commit, "work"),
        }, `${action.id} declined ask identity`)
        const declinedRequestID = rejecter.details[0]!.id
        assert.equal(provider.attempts.length, attemptsBeforeDecline, `${action.id} decline attempted provider`)
        assert.equal(provider.effects.length, 0, `${action.id} decline effect`)
        assert.deepEqual(provider.state, beforePreview, `${action.id} decline state`)

        const approveSession = await host.session([{ action: "*", resource: "*", effect: "allow" }, { action: `slack.${action.commit}`, resource: "*", effect: "ask" }])
        const approver = answerPermissions(host.opencode, approveSession, "once")
        const attemptsBeforeApprove = provider.attempts.length
        let committed: HostRpcResult
        try {
          committed = await host.call(action.commit, { planId }, approveSession)
        } finally {
          await approver.stop()
        }
        assert.equal(committed.ok, true, `${action.id} approved commit: ${committed.message}`)
        assert.equal(approver.replies(), 1, `${action.id} approved replies`)
        assert.deepEqual(approver.asks, [`slack.${action.commit}`], `${action.id} approved asked action`)
        assert.deepEqual(hostAsk(approver.details[0]), {
          action: `slack.${action.commit}`,
          resources: expectedResources(action.commit, "work"),
        }, `${action.id} approved ask identity`)
        assert.notEqual(approver.details[0]!.id, declinedRequestID, `${action.id} approval did not reuse the refused request`)
        const approvalAttempts = provider.attempts.slice(attemptsBeforeApprove)
        assert.deepEqual(
          traceOf(approvalAttempts),
          expectedCommitTrace(action.commit, action.commit === "schedule" ? schedulePostAt : POST_AT),
          `${action.id} exact ordered host attempts`,
        )
        assert.equal(approvalAttempts.every((attempt) => attempt.observation.ok), true)
        const expectedReceipt = action.commit === "schedule"
          ? expectedActionReceipt("schedule", Number(schedulePostAt))
          : expectedActionReceipt(action.commit)
        assert.deepEqual(committed.output, expectedReceipt, `${action.id} full independent exact host receipt`)
        if (action.commit === "revoke") {
          assert.equal(provider.effects.length, 0, "revoke records no provider effect")
          assert.deepEqual(provider.state, beforePreview, "revoke leaves fixture provider state")
          const workView = await host.integration("slack-work")
          assert.deepEqual(workView?.connections?.find((item) => item.type === "credential")?.status, {
            status: "needs_auth",
            message: "Slack sign-in revoked for this workspace alias. Sign in again.",
          }, "advisory needs_auth is stored through the real SDK integration status")
          assert.deepEqual(
            (await host.listCredentials()).find((record) => record.integrationID === "slack-work"),
            created.find((record) => record.integrationID === "slack-work"),
            "revoke keeps the real SDK persisted credential",
          )
          const personalView = await host.integration("slack-personal")
          assert.equal(personalView?.connections?.find((item) => item.type === "credential")?.status, undefined, "revoke leaves sibling advisory status unchanged")
        } else {
          const expected = expectedEffectFor(action.commit)
          const recorded = provider.effects as readonly { readonly operation: string; readonly account: string; readonly target: string }[]
          assert.equal(recorded.length, 1, `${action.id} one effect`)
          assert.equal(recorded[0]!.operation, expected.operation, `${action.id} effect operation`)
          assert.equal(recorded[0]!.account, expected.account, `${action.id} effect account`)
          assert.equal(recorded[0]!.target, expected.target, `${action.id} effect target`)
          assertTransition(beforePreview, provider.state, expected.state)
          assert.deepEqual(provider.state, applyExpectedTransition(beforePreview, expected.state), `${action.id} complete independent state`)
          assert.deepEqual((provider.state as { accounts: { personal: unknown } }).accounts.personal, personalBefore, `${action.id} sibling`)
        }

        const andState = structuredClone(provider.state)
        const andEffects: number = provider.effects.length
        const andAttempts: number = provider.attempts.length
        const modelEventCount = () =>
          host!.events.filter((event) => /^session\.(?:step|execution|tool|text|reasoning)\./.test(event.type)).length
        const andEvents: number = modelEventCount()
        const replaySession = await host.session([{ action: "*", resource: "*", effect: "allow" }, { action: `slack.${action.commit}`, resource: "*", effect: "ask" }])
        const replayer = answerPermissions(host.opencode, replaySession, "once")
        let replay: HostRpcResult
        try {
          replay = await host.call(action.commit, { planId }, replaySession)
        } finally {
          await replayer.stop()
        }
        assert.equal(replay.ok, true, `${action.id} replay`)
        assert.equal(replayer.replies(), 1, `${action.id} replay approved freshly once`)
        assert.deepEqual(replayer.asks, [`slack.${action.commit}`], `${action.id} replay ask action`)
        assert.deepEqual(hostAsk(replayer.details[0]), {
          action: `slack.${action.commit}`,
          resources: expectedResources(action.commit, "work"),
        }, `${action.id} replay ask identity`)
        assert.notEqual(replayer.details[0]!.id, approver.details[0]!.id, `${action.id} replay ask is distinct from the approved commit ask`)
        assert.deepEqual(replay.output, committed.output, `${action.id} replay exact output`)
        assert.deepEqual(provider.state, andState, `${action.id} replay state`)
        assert.equal(provider.effects.length, andEffects, `${action.id} replay effects`)
        assert.equal(provider.attempts.length, andAttempts, `${action.id} replay attempts`)
        assert.equal(modelEventCount(), andEvents, `${action.id} replay started no model or tool event`)
      }

      // Personal revoke shows the advisory status on the sibling profile without withdrawing its real credential.
      resetFixtureProvider(provider)
      const personalPreviewSession = await host.session([
        { action: "*", resource: "*", effect: "allow" },
        { action: "slack.plan_revoke", resource: "*", effect: "ask" },
      ])
      const personalPreviewAnswerer = answerPermissions(host.opencode, personalPreviewSession, "once")
      let personalPreview: HostRpcResult
      try {
        personalPreview = await host.call("plan_revoke", { account: "personal" }, personalPreviewSession)
      } finally {
        await personalPreviewAnswerer.stop()
      }
      assert.equal(personalPreview.ok, true, personalPreview.message)
      assert.equal(personalPreviewAnswerer.replies(), 1, "personal revoke preview approved once")
      assert.deepEqual(personalPreviewAnswerer.asks, ["slack.plan_revoke"], "personal revoke preview ask action")
      assert.deepEqual(hostAsk(personalPreviewAnswerer.details[0]), {
        action: "slack.plan_revoke",
        resources: expectedResources("plan_revoke", "personal"),
      }, "personal revoke preview ask identity")
      const personalAuthFetch = {
        ...chainFetch("auth.test", ""),
        account: "personal",
        headers: {
          authorization: `Bearer ${SLACK_FIXTURE_CREDENTIALS.personal}`,
          "content-type": "application/x-www-form-urlencoded",
        },
      }
      assert.deepEqual(traceOf(provider.attempts), [personalAuthFetch], "personal revoke preview only verifies personal auth.test")
      resetFixtureProvider(provider)
      const personalRevokeSession = await host.session([
        { action: "*", resource: "*", effect: "allow" },
        { action: "slack.revoke", resource: "*", effect: "ask" },
      ])
      const personalRevoker = answerPermissions(host.opencode, personalRevokeSession, "once")
      let personalRevoked: HostRpcResult
      try {
        personalRevoked = await host.call("revoke", { planId: personalPreview.output?.["planId"] }, personalRevokeSession)
      } finally {
        await personalRevoker.stop()
      }
      assert.equal(personalRevoked.ok, true, personalRevoked.message)
      assert.equal(personalRevoker.replies(), 1, "personal revoke commit approved once")
      assert.deepEqual(personalRevoker.asks, ["slack.revoke"], "personal revoke commit ask action")
      assert.deepEqual(hostAsk(personalRevoker.details[0]), {
        action: "slack.revoke",
        resources: expectedResources("revoke", "personal"),
      }, "personal revoke commit ask identity")
      assert.deepEqual(personalRevoked.output, { output: { account: "personal", revoked: true }, trust: "untrusted" }, "personal revoke exact receipt")
      assert.deepEqual(traceOf(provider.attempts), [personalAuthFetch], "personal revoke commit only verifies personal auth.test")
      for (const alias of SLACK_FIXTURE_ALIASES) {
        const view = await host.integration(serverName(alias))
        assert.deepEqual(view?.connections?.find((item) => item.type === "credential")?.status, {
          status: "needs_auth",
          message: "Slack sign-in revoked for this workspace alias. Sign in again.",
        }, `${alias} advisory needs_auth visible through integration.get`)
      }
      assert.deepEqual(normalizedCredentials(await host.listCredentials()), normalizedCredentials(created), "advisory status keeps both persisted credentials")
      const statusWithAdvisory = await host.call("status", {}, host.askSession)
      const listWithAdvisory = await host.call("accounts_list", {}, host.askSession)
      assert.deepEqual(statusWithAdvisory.output?.["state"], "ready", "advisory needs_auth does not make the plugin report sign-out")
      assert.deepEqual(
        (listWithAdvisory.output?.["accounts"] as { account: string; credentialID: string }[]).map((account) => [account.account, account.credentialID]),
        [["work", workCredentialID], ["personal", personalCredentialID]],
        "advisory needs_auth drops neither account",
      )

      await host.close()
      host = undefined
      host = await startPackedSlackHost(provider, entry, project)
      assert.deepEqual(normalizedCredentials(await host.listCredentials()), normalizedCredentials(created), "real SDK credentials persist across host restart for both profiles")
      for (const alias of SLACK_FIXTURE_ALIASES) {
        const view = await host.integration(serverName(alias))
        assert.equal(view?.connections?.find((item) => item.type === "credential")?.id, alias === "work" ? workCredentialID : personalCredentialID)
        assert.equal(view?.connections?.find((item) => item.type === "credential")?.status, undefined, `${alias} advisory status clears on host restart`)
      }
      const restartedStatus = await host.call("status", {}, host.askSession)
      assert.equal(restartedStatus.output?.["state"], "ready", "persisted credentials remain ready after restart")
      assert.deepEqual(
        (await host.call("accounts_list", {}, host.askSession).then((answer) => answer.output?.["accounts"] as { account: string; credentialID: string }[])).map((account) => [account.account, account.credentialID]),
        [["work", workCredentialID], ["personal", personalCredentialID]],
        "restarted accounts_list keeps exact persisted credential ids",
      )

      await host.removeCredential(workCredentialID)
      assert.deepEqual(normalizedCredentials(await host.listCredentials()).map((record) => record.integrationID), ["slack-personal"], "removing work leaves only personal stored")
      const workSignedOut = await host.call("status", {}, host.askSession)
      const workSignedOutAccounts = workSignedOut.output?.["accounts"] as { alias: string; state: string; reason?: string }[]
      assert.deepEqual(workSignedOutAccounts.map((account) => [account.alias, account.state, account.reason]), [
        ["work", "needs_sign_in", "slack-work needs a sign-in."],
        ["personal", "ready", undefined],
      ])
      assert.deepEqual(
        (await host.call("accounts_list", {}, host.askSession).then((answer) => answer.output?.["accounts"] as { account: string; credentialID: string }[])).map((account) => [account.account, account.credentialID]),
        [["personal", personalCredentialID]],
      )
      await host.removeCredential(personalCredentialID)
      assert.deepEqual(await host.listCredentials(), [], "removing both leaves the real SDK credential store empty")
      const allSignedOut = await host.call("status", {}, host.askSession)
      const allSignedOutAccounts = allSignedOut.output?.["accounts"] as { alias: string; state: string; reason?: string }[]
      assert.deepEqual(allSignedOutAccounts.map((account) => [account.alias, account.state, account.reason]), [
        ["work", "needs_sign_in", "slack-work needs a sign-in."],
        ["personal", "needs_sign_in", "slack-personal needs a sign-in."],
      ])
      assert.equal(allSignedOut.output?.["state"], "needs_sign_in")
      assert.equal(allSignedOut.output?.["nextStep"], "Open /mcps, choose slack-work and sign in, or run: opencode mcp auth slack-work")
      assert.deepEqual((await host.call("accounts_list", {}, host.askSession)).output?.["accounts"], [])
      assert.equal(provider.effects.length, 0)

      await host.close()
      host = undefined
      host = await startPackedSlackHost(provider, entry, project)
      assert.deepEqual(await host.listCredentials(), [], "sign-in loss persists across restart for both profiles")
      for (const alias of SLACK_FIXTURE_ALIASES) {
        const view = await host.integration(serverName(alias))
        assert.equal(view?.connections?.some((item) => item.type === "credential"), false, `${alias} has no persisted connection after restart`)
      }
      const finalStatus = await host.call("status", {}, host.askSession)
      const finalAccounts = finalStatus.output?.["accounts"] as { alias: string; state: string; reason?: string }[]
      assert.deepEqual(finalAccounts.map((account) => [account.alias, account.state, account.reason]), [
        ["work", "needs_sign_in", "slack-work needs a sign-in."],
        ["personal", "needs_sign_in", "slack-personal needs a sign-in."],
      ])
      assert.equal(finalStatus.output?.["state"], "needs_sign_in")
      assert.deepEqual((await host.call("accounts_list", {}, host.askSession)).output?.["accounts"], [])
      assert.equal(provider.effects.length, 0)
    })
  } finally {
    await host?.close()
    rmSync(work, { recursive: true, force: true })
    rmSync(project, { recursive: true, force: true })
  }
})

test("packed 2.6.7 host pages events_list across restarts, continues from the final cursor and rejects alias and owner swaps", { timeout: 240_000 }, async () => {
  const work = mkdtempSync(join(tmpdir(), "slack-fixture-pack-events-"))
  const project = mkdtempSync(join(tmpdir(), "slack-fixture-host-events-"))
  let host: Awaited<ReturnType<typeof startPackedSlackHost>> | undefined
  try {
    const packedOutput = execFileSync("npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", work], { cwd: ROOT, encoding: "utf8" })
    const first = (JSON.parse(packedOutput) as { readonly filename: string }[])[0]
    assert.ok(first !== undefined)
    const extract = join(work, "extract")
    mkdirSync(extract, { recursive: true })
    execFileSync("tar", ["-xzf", join(work, first.filename), "-C", extract])
    const packageDir = join(extract, "package")
    symlinkSync(join(ROOT, "node_modules"), join(packageDir, "node_modules"), "dir")
    const entry = join(packageDir, "dist", "index.js")
    assert.equal(readFileSync(entry).equals(readFileSync(join(ROOT, "dist", "index.js"))), true)
    const provider = createSlackFixtureProvider()
    const SINCE = "2026-11-17T00:00:00Z"
    await withFixtureFetch(provider, async () => {
      host = await startPackedSlackHost(provider, entry, project)
      await host.createCredentials()
      const firstPage = await host.call("events_list", { account: "work", source: "workspace", since: SINCE, scope: { channels: [WORK_PUBLIC] }, limit: 2 }, host.askSession)
      assert.equal(firstPage.ok, true, firstPage.message)
      const firstOutput = firstPage.output as { events: { external_id: string; occurred_at: string }[]; cursor: string; more: boolean; owner: { id: string; label: string } }
      assert.equal(firstOutput.events.length, 2)
      assert.equal(firstOutput.more, true)
      assert.deepEqual(firstOutput.owner, { id: `slack:${WORK_SELF}`, label: "Ana Silva" })
      assert.equal(firstOutput.events.some((event) => event.external_id === `${WORK_PUBLIC}:1794500000.000050`), false, "pre-since event excluded")
      assert.equal(firstOutput.events.every((event) => Date.parse(event.occurred_at) >= Date.parse(SINCE)), true, "since filter preserved")
      assert.equal(firstOutput.events.some((event) => event.external_id === `${WORK_PUBLIC}:1794500000.000050`), false, "pre-since event excluded")
      assert.equal(firstOutput.events.every((event) => Date.parse(event.occurred_at) >= Date.parse(SINCE)), true, "since filter preserved")
      const firstCursor = firstOutput.cursor
      await host.close()
      host = undefined

      host = await startPackedSlackHost(provider, entry, project)
      const secondPage = await host.call("events_list", { account: "work", source: "workspace", scope: { channels: [WORK_PUBLIC] }, cursor: firstCursor }, host.askSession)
      assert.equal(secondPage.ok, true, secondPage.message)
      const secondOutput = secondPage.output as { events: { external_id: string }[]; cursor: string; more: boolean; owner: { id: string; label: string } }
      assert.ok(secondOutput.events.length > 0)
      assert.deepEqual(secondOutput.owner, { id: `slack:${WORK_SELF}`, label: "Ana Silva" })
      assert.equal(secondOutput.events.some((event) => firstOutput.events.some((first) => first.external_id === event.external_id)), false)
      let cursor = secondOutput.cursor
      let more = secondOutput.more
      const ids = new Set([...firstOutput.events.map((event) => event.external_id), ...secondOutput.events.map((event) => event.external_id)])
      for (let guard = 0; more && guard < 10; guard++) {
        const page = await host.call("events_list", { account: "work", source: "workspace", scope: { channels: [WORK_PUBLIC] }, cursor, limit: 2 }, host.askSession)
        assert.equal(page.ok, true, page.message)
        const output = page.output as { events: { external_id: string }[]; cursor: string; more: boolean }
        for (const event of output.events) {
          assert.equal(ids.has(event.external_id), false)
          ids.add(event.external_id)
        }
        cursor = output.cursor
        more = output.more
      }
      assert.equal(more, false)
      const finalCursor = cursor

      const wrongAlias = await host.call("events_list", { account: "personal", source: "workspace", scope: { channels: [WORK_PUBLIC] }, cursor: finalCursor }, host.askSession)
      assert.equal(wrongAlias.ok, false)
      if (!wrongAlias.ok) assert.equal(wrongAlias.code, "CURSOR_INVALID")

      await host.close()
      host = undefined
      host = await startPackedSlackHost(provider, entry, project)
      const empty = await host.call("events_list", { account: "work", source: "workspace", scope: { channels: [WORK_PUBLIC] }, cursor: finalCursor }, host.askSession)
      assert.equal(empty.ok, true, empty.message)
      assert.deepEqual((empty.output as { events: unknown[] }).events, [])
      assert.equal((empty.output as { more: boolean }).more, false)

      const workAccount = (provider.state as { accounts: { work: { messages: Record<string, Record<string, unknown>>; identity: { userId: string } } } }).accounts.work
      workAccount.messages[WORK_PUBLIC]!["1795090000.000100"] = { ts: "1795090000.000100", user: WORK_KAI, text: "New packed-host cursor message." }
      const added = await host.call("events_list", { account: "work", source: "workspace", scope: { channels: [WORK_PUBLIC] }, cursor: finalCursor }, host.askSession)
      assert.equal(added.ok, true, added.message)
      assert.deepEqual((added.output as { events: { external_id: string }[] }).events.map((event) => event.external_id), [`${WORK_PUBLIC}:1795090000.000100`])
      const addedCursor = (added.output as { cursor: string }).cursor
      const afterAdded = await host.call("events_list", { account: "work", source: "workspace", scope: { channels: [WORK_PUBLIC] }, cursor: addedCursor }, host.askSession)
      assert.deepEqual((afterAdded.output as { events: unknown[] }).events, [])

      await host.close()
      host = undefined
      host = await startPackedSlackHost(provider, entry, project)
      const originalUser = workAccount.identity.userId
      workAccount.identity.userId = WORK_KAI
      const swapped = await host.call("events_list", { account: "work", source: "workspace", scope: { channels: [WORK_PUBLIC] }, cursor: finalCursor }, host.askSession)
      assert.equal(swapped.ok, false)
      if (!swapped.ok) assert.equal(swapped.code, "CURSOR_INVALID")
      workAccount.identity.userId = originalUser
      assert.equal(provider.effects.length, 0)
    })
  } finally {
    await host?.close()
    rmSync(work, { recursive: true, force: true })
    rmSync(project, { recursive: true, force: true })
  }
})
