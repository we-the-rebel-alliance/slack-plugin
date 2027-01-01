/**
 * Installed-package evidence for Slack #123 and the provider evidence in plugin-contract #236.
 *
 * This packs or takes a supplied tarball, installs the package in an isolated consumer, and loads the installed server
 * entry into the real embedded OpenCode 2.6.7 SDK host. The host is model-free: activation uses a queued,
 * `resume: false` input and the wrapper asserts zero model requests. Slack HTTP and MCP are synthetic and captured in
 * memory; no test sends a Slack or model request. The repository pins plugin-contract v0.8.3, whose kit host queues
 * activation without `resume: false` and swallows activation errors, so this evidence runs the embedded SDK directly.
 * The model-backed conformance path in `pack.test.ts` stays as it is, including its warnings and failures.
 *
 * Supply an already built tarball with `SLACK_PLUGIN_TGZ=/path/to/slack-plugin-0.0.17.tgz`; otherwise it packs an
 * isolated snapshot from the working tree.
 */
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { after, before, test } from "node:test"
import { OpenCode } from "@opencode/sdk"
import { build } from "esbuild"

const REPO = new URL("../..", import.meta.url).pathname
const PACKAGE = "@we-the-rebel-alliance/slack-plugin"
const VERSION = (JSON.parse(readFileSync(join(REPO, "package.json"), "utf8")) as { readonly version: string }).version
const SINCE = "2026-11-17T00:00:00Z"
const AGENT_LINE = "_Sent by an agent on your behalf._"
const ACME_CHANNEL = "C0ACME00001"
const HOME_CHANNEL = "C0ACMEHOME1"
const ROOT_TS = "1795081000.000100"
const REPLY_TS = "1795081060.000200"
const SECOND_TS = "1795081120.000300"

function run(command: string, args: readonly string[], cwd: string): string {
  return execFileSync(command, [...args], { cwd, encoding: "utf8", env: { ...process.env, npm_config_update_notifier: "false" } })
}

/**
 * Pack an isolated snapshot of the package from the working tree. Building the snapshot's own `dist` avoids racing
 * `pack.test.ts`, which rebuilds the repository's `dist` in another test process, and keeps the committed bundle
 * check in `pack.test.ts` as the single owner of that file.
 */
async function packSnapshot(root: string): Promise<string> {
  const source = join(root, "package-source")
  mkdirSync(source, { recursive: true })
  const manifest = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8")) as {
    readonly files: readonly string[]
    readonly name: string
    readonly version: string
  }
  cpSync(join(REPO, "package.json"), join(source, "package.json"))
  for (const entry of manifest.files) {
    if (entry === "dist") continue
    cpSync(join(REPO, entry), join(source, entry), { recursive: true })
  }
  await build({
    entryPoints: [{ in: join(REPO, "src", "index.ts"), out: "index" }],
    outdir: join(source, "dist"),
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node24",
    external: ["@opencode/*"],
    legalComments: "none",
    logLevel: "warning",
    banner: { js: `import { createRequire } from "node:module";\nconst require = createRequire(import.meta.url);\n// ${manifest.name} ${manifest.version}. Built by scripts/build.mjs; do not edit.` },
  })
  const packed = JSON.parse(run("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", root], source)) as { filename: string }[]
  return join(root, packed[0]!.filename)
}

let packedRoot = ""
let installedDir = ""
let installedPlugin: { readonly id: string; readonly setup: (context: unknown) => Promise<(() => Promise<void> | void) | void> }

before(async () => {
  packedRoot = mkdtempSync(join(tmpdir(), "slack-installed-pack-"))
  const supplied = process.env["SLACK_PLUGIN_TGZ"]
  const tarball = supplied === undefined || supplied === "" ? await packSnapshot(packedRoot) : resolve(supplied)
  assert.equal(existsSync(tarball), true, `the supplied tarball exists: ${tarball}`)
  const consumer = join(packedRoot, "consumer")
  mkdirSync(consumer, { recursive: true })
  writeFileSync(join(consumer, "package.json"), JSON.stringify({ name: "slack-installed-evidence", private: true, type: "module" }))
  run("npm", ["install", tarball, "@opencode/plugin@2.6.7", "--ignore-scripts", "--no-audit", "--no-fund", "--prefer-offline"], consumer)
  installedDir = join(consumer, "node_modules", ...PACKAGE.split("/"))
  const manifest = JSON.parse(readFileSync(join(installedDir, "package.json"), "utf8")) as { readonly name: string; readonly version: string }
  assert.equal(manifest.name, PACKAGE)
  assert.equal(manifest.version, VERSION)
  const loaded = (await import(`${pathToFileURL(join(installedDir, "dist", "index.js")).href}?t=${Date.now()}`)) as {
    readonly default: { readonly id: string; readonly setup: (context: unknown) => Promise<(() => Promise<void> | void) | void> }
  }
  installedPlugin = loaded.default
}, { timeout: 300_000 })

after(() => {
  if (packedRoot !== "") rmSync(packedRoot, { recursive: true, force: true })
})

interface Message {
  readonly ts: string
  readonly user: string
  readonly user_name: string
  readonly text: string
  readonly thread_ts?: string
}

interface ChannelState {
  readonly id: string
  readonly name: string
  messages: Message[]
}

interface SlackWorkspace {
  readonly alias: string
  readonly teamId: string
  readonly team: string
  readonly userId: string
  readonly user: string
  readonly host: string
  readonly token: string
  readonly channels: Record<string, ChannelState>
  nextTs: number
  readonly mentions: readonly Record<string, unknown>[]
}

interface HttpCall {
  readonly alias: string | undefined
  readonly method: string
  readonly params: Record<string, string>
}

interface McpCall {
  readonly server: string
  readonly alias: string
  readonly tool: string
  readonly arguments: Readonly<Record<string, unknown>>
}

interface Effect {
  readonly operation: string
  readonly account: string
  readonly target: string
  readonly detail: Readonly<Record<string, unknown>>
}

interface EvidenceState {
  readonly workspaces: Record<"acme" | "acmehome", SlackWorkspace>
  readonly aliasByToken: Map<string, string>
  readonly revoked: Set<string>
  readonly httpCalls: HttpCall[]
  readonly mcpCalls: McpCall[]
  readonly effects: Effect[]
  readonly mcpServers: Map<string, Record<string, unknown>>
  modelRequests: number
  activationError: unknown
  loseNext: { readonly alias: string; readonly method: string } | undefined
}

function workspaceState(alias: "acme" | "acmehome"): SlackWorkspace {
  if (alias === "acme") {
    return {
      alias,
      teamId: "T0AAACME01",
      team: "Acme",
      userId: "U0AAANA001",
      user: "Ana Silva",
      host: "acme.slack.com",
      token: "fixture-example-acme-access",
      channels: {
        [ACME_CHANNEL]: {
          id: ACME_CHANNEL,
          name: "research",
          messages: [
            { ts: ROOT_TS, user: "U0AAANA001", user_name: "Ana Silva", text: "Root queue migration notes" },
            { ts: REPLY_TS, user: "U0AAKAI001", user_name: "Kai Mensah", text: "<@U0AAANA001> Reply in the public thread", thread_ts: ROOT_TS },
          ],
        },
      },
      nextTs: 1795085000,
      mentions: [
        {
          channel_id: ACME_CHANNEL,
          message_ts: REPLY_TS,
          thread_ts: ROOT_TS,
          author_user_id: "U0AAKAI001",
          author_name: "Kai Mensah",
          content: "<@U0AAANA001> Reply in the public thread",
          permalink: `https://acme.slack.com/archives/${ACME_CHANNEL}/p${REPLY_TS.replace(".", "")}?thread_ts=${ROOT_TS}&cid=${ACME_CHANNEL}`,
        },
        {
          channel_id: ACME_CHANNEL,
          message_ts: SECOND_TS,
          thread_ts: ROOT_TS,
          author_user_id: "U0AAKAI001",
          author_name: "Kai Mensah",
          content: "<@U0AAANA001> Link with a contradictory conversation query",
          permalink: `https://acme.slack.com/archives/${ACME_CHANNEL}/p${SECOND_TS.replace(".", "")}?thread_ts=${ROOT_TS}&cid=${HOME_CHANNEL}`,
        },
      ],
    }
  }
  return {
    alias,
    teamId: "T0AAAHOME01",
    team: "Acme Home",
    userId: "U0AAAHOME01",
    user: "Ana Home",
    host: "acmehome.slack.com",
    token: "fixture-example-acmehome-access",
    channels: {
      [HOME_CHANNEL]: {
        id: HOME_CHANNEL,
        name: "home",
        messages: [
          { ts: "1795082000.000100", user: "U0AAAHOME01", user_name: "Ana Home", text: "Home root" },
          { ts: "1795082060.000200", user: "U0AAKAI001", user_name: "Kai Mensah", text: "Home reply", thread_ts: "1795082000.000100" },
        ],
      },
    },
    nextTs: 1795086000,
    mentions: [],
  }
}

function freshState(): EvidenceState {
  const workspaces = { acme: workspaceState("acme"), acmehome: workspaceState("acmehome") }
  return {
    workspaces,
    aliasByToken: new Map([
      [workspaces.acme.token, "acme"],
      [workspaces.acmehome.token, "acmehome"],
    ]),
    revoked: new Set<string>(),
    httpCalls: [],
    mcpCalls: [],
    effects: [],
    mcpServers: new Map<string, Record<string, unknown>>(),
    modelRequests: 0,
    activationError: undefined,
    loseNext: undefined,
  }
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })
}

function aliasOfIntegration(id: string): "acme" | "acmehome" | undefined {
  return id === "slack-acme" ? "acme" : id === "slack-acmehome" ? "acmehome" : undefined
}

function syntheticFetch(state: EvidenceState): typeof fetch {
  return (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    if (!url.startsWith("https://slack.com/api/")) throw new Error(`network fetch blocked: ${url}`)
    const method = url.slice("https://slack.com/api/".length)
    const headers = (init.headers ?? {}) as Record<string, string>
    const authorization = headers["authorization"] ?? headers["Authorization"] ?? ""
    const alias = state.aliasByToken.get(String(authorization).replace(/^Bearer /, ""))
    const params = Object.fromEntries(new URLSearchParams(String(init.body ?? "")))
    state.httpCalls.push({ alias, method, params })
    if (alias === undefined) return jsonResponse({ ok: false, error: "invalid_auth" })
    const ws = state.workspaces[alias as "acme" | "acmehome"]
    if (method === "auth.test") {
      return jsonResponse({ ok: true, team_id: ws.teamId, team: ws.team, user_id: ws.userId, user: ws.user, url: `https://${ws.host}/` })
    }
    if (method === "conversations.info") {
      const channel = ws.channels[params["channel"] ?? ""]
      if (channel === undefined) return jsonResponse({ ok: false, error: "channel_not_found" })
      return jsonResponse({
        ok: true,
        channel: { id: channel.id, name: channel.name, is_private: false, is_im: false, is_mpim: false, is_archived: false, num_members: 3 },
      })
    }
    if (method === "assistant.search.context") {
      if (params["query"] !== `<@${ws.userId}>`) return jsonResponse({ ok: false, error: "invalid_arguments" })
      const after = params["after"] === undefined ? undefined : Number(params["after"])
      const items = ws.mentions.filter((item) => after === undefined || !Number.isFinite(after) || Number(item["message_ts"]) >= after)
      return jsonResponse({ ok: true, results: { messages: items }, response_metadata: { next_cursor: "" } })
    }
    if (method === "chat.postMessage") {
      const channel = ws.channels[params["channel"] ?? ""]
      if (channel === undefined) return jsonResponse({ ok: false, error: "channel_not_found" })
      const ts = `${ws.nextTs++}.000100`
      const message: Message = {
        ts,
        user: ws.userId,
        user_name: ws.user,
        text: params["text"] ?? "",
        ...(params["thread_ts"] === undefined ? {} : { thread_ts: params["thread_ts"] }),
      }
      channel.messages.push(message)
      state.effects.push({ operation: method, account: alias, target: channel.id, detail: { ts, thread_ts: params["thread_ts"] ?? null, text: message.text } })
      if (state.loseNext?.alias === alias && state.loseNext.method === method) {
        state.loseNext = undefined
        throw new Error("synthetic connection lost after Slack applied the write")
      }
      return jsonResponse({ ok: true, channel: channel.id, ts, message: { text: message.text } })
    }
    return jsonResponse({ ok: false, error: "unknown_method" })
  }) as typeof fetch
}

function calledMcp(state: EvidenceState, alias: "acme" | "acmehome", tool: string, input: Readonly<Record<string, unknown>>): unknown {
  const server = `slack-${alias}`
  state.mcpCalls.push({ server, alias, tool, arguments: input })
  const ws = state.workspaces[alias]
  if (tool === "slack_search_public") {
    if (input["query"] !== "queue migration in:public") throw new Error("public search query mismatch")
    const channel = Object.values(ws.channels)[0]!
    const root = channel.messages[0]!
    const reply = channel.messages.find((message) => message.thread_ts === root.ts)!
    return {
      output: {
        ok: true,
        messages: [
          {
            ts: root.ts,
            user: root.user,
            user_name: root.user_name,
            text: root.text,
            permalink: `https://${ws.host}/archives/${channel.id}/p${root.ts.replace(".", "")}`,
          },
          {
            ts: reply.ts,
            user: reply.user,
            user_name: reply.user_name,
            text: reply.text,
            thread_ts: root.ts,
            permalink: `https://${ws.host}/archives/${channel.id}/p${reply.ts.replace(".", "")}?thread_ts=${root.ts}&cid=${channel.id}`,
          },
        ],
      },
      content: "",
    }
  }
  if (tool === "slack_read_thread") {
    const channel = ws.channels[String(input["channel_id"] ?? "")]
    const messageTS = String(input["message_ts"] ?? "")
    const messages = channel === undefined ? [] : channel.messages.filter((message) => message.ts === messageTS || message.thread_ts === messageTS)
    return { output: { messages, response_metadata: { next_cursor: "" } }, content: "" }
  }
  if (tool === "slack_read_channel") {
    const channel = ws.channels[String(input["channel_id"] ?? "")]
    const oldest = input["oldest"] === undefined ? 0 : Number(input["oldest"])
    const messages = channel === undefined ? [] : channel.messages.filter((message) => Number(message.ts) > oldest)
    return { output: { messages, has_more: false, response_metadata: { next_cursor: "" } }, content: "" }
  }
  throw new Error(`unexpected synthetic MCP tool ${tool}`)
}

interface WrapperControl {
  readonly options?: Readonly<Record<string, unknown>>
}

function createWrapper(state: EvidenceState, control: WrapperControl = {}): unknown {
  return {
    id: installedPlugin.id,
    async setup(context: any) {
      try {
        if (context.session?.hook) await context.session.hook("model.request", () => { state.modelRequests += 1 })
        const options = control.options ?? { oauth: { client_id: "synthetic-slack-client" }, access: "all", accounts: { acme: {}, acmehome: {} } }
        const integration = {
          connection: {
            active: async (integrationID: string) => {
              const alias = aliasOfIntegration(integrationID)
              if (alias === undefined) return undefined
              return {
                type: "oauth",
                id: `connection-${alias}`,
                name: `Slack ${alias}`,
                ...(state.revoked.has(alias) ? { status: { status: "needs_auth", message: "revoked for installed evidence" } } : {}),
              }
            },
            resolve: async (connection: any) => {
              const id = typeof connection?.id === "string" ? connection.id : ""
              const alias = id.startsWith("connection-") ? id.slice("connection-".length) : undefined
              if (alias === undefined || state.revoked.has(alias)) return undefined
              const ws = state.workspaces[alias as "acme" | "acmehome"]
              if (ws === undefined) return undefined
              return { type: "oauth", access: ws.token, metadata: { account: alias } }
            },
            status: async (input: any) => {
              const alias = aliasOfIntegration(String(input?.integrationID ?? ""))
              if (alias === undefined) return
              if (input?.status?.status === "needs_auth") state.revoked.add(alias)
              else state.revoked.delete(alias)
            },
          },
          get: async () => undefined,
          transform: async () => ({ dispose: async () => undefined }),
        }
        const mcp = {
          list: async () => ({
            data: [...state.mcpServers.keys()].map((name) => ({
              name,
              integrationID: name,
              status: { status: state.revoked.has(aliasOfIntegration(name) ?? "") ? "needs_auth" : "ready" },
            })),
          }),
          transform: async (edit: (editor: any) => void) => {
            edit({
              list: () => [...state.mcpServers.entries()],
              get: (name: string) => state.mcpServers.get(name),
              set: (name: string, config: Record<string, unknown>) => { state.mcpServers.set(name, config) },
              update: (name: string, change: (config: Record<string, unknown>) => void) => {
                const working = structuredClone(state.mcpServers.get(name) ?? {})
                change(working)
                state.mcpServers.set(name, working)
              },
              remove: (name: string) => { state.mcpServers.delete(name) },
            })
            return { dispose: async () => undefined }
          },
          reload: async () => undefined,
        }
        const syntheticTools = (["acme", "acmehome"] as const).flatMap((alias) =>
          ["slack_search_public", "slack_read_thread", "slack_read_channel"].map((tool) => ({
            id: `slack-${alias}_${tool}`,
            execute: async (input: Readonly<Record<string, unknown>>) => calledMcp(state, alias, tool, input),
          })),
        )
        const tool = {
          transform: context.tool.transform.bind(context.tool),
          hook: context.tool.hook.bind(context.tool),
          reload: context.tool.reload.bind(context.tool),
          list: async () => [...(await context.tool.list().catch(() => [])), ...syntheticTools],
        }
        const proxy = new Proxy(context, {
          get(target, property) {
            if (property === "options") return options
            if (property === "integration") return integration
            if (property === "mcp") return mcp
            if (property === "tool") return tool
            return Reflect.get(target, property)
          },
        })
        return await installedPlugin.setup(proxy)
      } catch (error) {
        state.activationError = error
        throw error
      }
    },
  }
}

const blockedFetch = (async () => {
  throw new Error("host network disabled in installed evidence")
}) as typeof fetch

type HostWithLocation = { readonly host: Awaited<ReturnType<typeof OpenCode.create>>; readonly location: { readonly directory: string } }

async function openHost(directory: string, state: EvidenceState, control: WrapperControl = {}): Promise<HostWithLocation> {
  const host = await OpenCode.create({
    plugins: [createWrapper(state, control) as never],
    config: { directory },
    database: { path: join(directory, "host.sqlite") },
    models: { fetch: false },
    fetch: blockedFetch,
    app: { name: "opencode", version: "2.6.7" },
    log: { level: "error", emit: () => undefined },
  })
  return { host, location: { directory } }
}

async function activate(session: { readonly host: HostWithLocation["host"]; readonly sessionID: string; readonly state: EvidenceState }): Promise<void> {
  await session.host.sessions.prompt({
    sessionID: session.sessionID,
    text: "activate installed Slack plugin without a model turn",
    delivery: "queue",
    resume: false,
  })
  if (session.state.activationError !== undefined) throw session.state.activationError
  assert.equal(session.state.modelRequests, 0, "activation uses no model request")
}

async function newSession(host: HostWithLocation["host"], location: HostWithLocation["location"], permissions: readonly Record<string, unknown>[]): Promise<string> {
  const session = await host.sessions.create({ location, agent: "build", permissions: permissions as never })
  return session.id
}

interface RpcResult {
  readonly ok: boolean
  readonly output?: unknown
  readonly code?: string
  readonly message?: string
  readonly error?: unknown
  readonly data?: unknown
}

async function rpc(
  host: HostWithLocation["host"],
  location: HostWithLocation["location"],
  sessionID: string,
  method: string,
  input: Readonly<Record<string, unknown>>,
  requestOptions?: { readonly signal?: AbortSignal },
): Promise<RpcResult> {
  try {
    const answer = (await host.rpc.call({ rpcID: "slack", method, input: { sessionID, input }, location }, requestOptions)) as { readonly output?: unknown }
    return { ok: true, output: answer.output }
  } catch (error) {
    const data = (error as { readonly data?: { readonly code?: string } }).data
    return {
      ok: false,
      code: data?.code ?? (error as { readonly _tag?: string })._tag ?? "RPC_ERROR",
      message: error instanceof Error ? error.message : String(error),
      error,
      data,
    }
  }
}

function okOutput<T = Record<string, unknown>>(result: RpcResult, what: string): T {
  assert.equal(result.ok, true, `${what}: ${result.code ?? ""} ${result.message ?? ""}`)
  return result.output as T
}

function refusalCode(result: RpcResult, what: string): string {
  assert.equal(result.ok, false, `${what} must be refused`)
  if (result.code !== undefined) return result.code
  const data = result.data as { readonly code?: string } | undefined
  return data?.code ?? result.message ?? ""
}

async function waitPermission(
  host: HostWithLocation["host"],
  location: HostWithLocation["location"],
  sessionID: string,
  action: string,
): Promise<{ readonly id: string; readonly action: string }> {
  for (let attempt = 0; attempt < 200; attempt++) {
    const listed = (await host.permission.request.list({ location })) as { readonly data: readonly { readonly id: string; readonly sessionID: string; readonly action: string }[] }
    const found = listed.data.find((request) => request.sessionID === sessionID && request.action === action)
    if (found !== undefined) return found
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(`no permission request for ${action} in session ${sessionID}`)
}

interface ParsedPermalink {
  readonly host: string
  readonly channel: string
  readonly ts: string
  readonly threadTs: string
  readonly cid: string | null
}

/** Independent Slack permalink parser for the evidence test, deliberately not the plugin's handler code. */
function parsePermalink(value: string): ParsedPermalink {
  const url = new URL(value)
  assert.equal(url.protocol, "https:")
  const match = /^\/archives\/([CDG][A-Z0-9]{8,12})\/p(\d{10,17})$/.exec(url.pathname)
  assert.ok(match !== null, `permalink path is a Slack message: ${value}`)
  const digits = match[2]!
  const ts = `${digits.slice(0, -6)}.${digits.slice(-6)}`
  const thread = url.searchParams.get("thread_ts")
  return {
    host: url.hostname,
    channel: match[1]!,
    ts,
    threadTs: thread === null || thread === ts ? ts : thread,
    cid: url.searchParams.get("cid"),
  }
}

function workspaceSnapshot(state: EvidenceState): Record<string, unknown> {
  return structuredClone({
    acme: state.workspaces.acme,
    acmehome: state.workspaces.acmehome,
  }) as unknown as Record<string, unknown>
}

function expectedPostWorkspace(ws: SlackWorkspace, channelId: string, text: string, ts: string, threadTs?: string): SlackWorkspace {
  const copy = structuredClone(ws)
  copy.channels[channelId]!.messages.push({
    ts,
    user: ws.userId,
    user_name: ws.user,
    text,
    ...(threadTs === undefined ? {} : { thread_ts: threadTs }),
  })
  copy.nextTs = ws.nextTs + 1
  return copy
}

test("installed package keeps public search links, permalink viewing and alias revocation isolated", { timeout: 120_000 }, async () => {
  const work = mkdtempSync(join(tmpdir(), "slack-installed-search-"))
  const previousXdg = process.env["XDG_DATA_HOME"]
  process.env["XDG_DATA_HOME"] = join(work, "data")
  mkdirSync(process.env["XDG_DATA_HOME"], { recursive: true })
  const state = freshState()
  const originalFetch = globalThis.fetch
  globalThis.fetch = syntheticFetch(state)
  let opened: HostWithLocation | undefined
  try {
    opened = await openHost(work, state)
    const allow = [{ action: "*", resource: "*", effect: "allow" }]
    const sessionID = await newSession(opened.host, opened.location, allow)
    await activate({ host: opened.host, sessionID, state })
    assert.equal(state.activationError, undefined)
    const mcpNames = [...state.mcpServers.keys()].sort()
    assert.deepEqual(mcpNames, ["slack-acme", "slack-acmehome"], "the installed plugin registers one MCP server per similar alias")
    assert.equal((state.mcpServers.get("slack-acme") as { readonly url?: string }).url, "https://mcp.slack.com/mcp")
    assert.equal((state.mcpServers.get("slack-acmehome") as { readonly url?: string }).url, "https://mcp.slack.com/mcp")

    // The per-alias Slack MCP public-search fixture validates its query and returns a public root and threaded reply.
    const searched = calledMcp(state, "acme", "slack_search_public", { query: "queue migration in:public" }) as {
      readonly output: { readonly messages: readonly { readonly ts: string; readonly permalink: string; readonly thread_ts?: string }[] }
    }
    assert.deepEqual(state.mcpCalls.at(-1), {
      server: "slack-acme",
      alias: "acme",
      tool: "slack_search_public",
      arguments: { query: "queue migration in:public" },
    })
    const rootLink = parsePermalink(searched.output.messages[0]!.permalink)
    const replyLink = parsePermalink(searched.output.messages[1]!.permalink)
    assert.deepEqual(rootLink, { host: "acme.slack.com", channel: ACME_CHANNEL, ts: ROOT_TS, threadTs: ROOT_TS, cid: null })
    assert.deepEqual(replyLink, { host: "acme.slack.com", channel: ACME_CHANNEL, ts: REPLY_TS, threadTs: ROOT_TS, cid: ACME_CHANNEL })
    assert.equal(searched.output.messages[1]!.thread_ts, ROOT_TS)
    const homeSearch = calledMcp(state, "acmehome", "slack_search_public", { query: "queue migration in:public" }) as {
      readonly output: { readonly messages: readonly { readonly permalink: string }[] }
    }
    assert.deepEqual(parsePermalink(homeSearch.output.messages[0]!.permalink), {
      host: "acmehome.slack.com",
      channel: HOME_CHANNEL,
      ts: "1795082000.000100",
      threadTs: "1795082000.000100",
      cid: null,
    }, "the other alias's search tool resolves its own workspace")

    // Installed RPC search over the public thread forwards the viewer's query and repairs a contradictory permalink.
    const mentions = okOutput<{
      readonly owner: { readonly id: string }
      readonly events: readonly { readonly external_id: string; readonly url: string; readonly thread: string | null }[]
    }>(
      await rpc(opened.host, opened.location, sessionID, "mentions_list", { account: "acme", source: "mentions", since: SINCE }),
      "installed mentions_list",
    )
    assert.equal(mentions.owner.id, "slack:U0AAANA001", "the search runs as the intended workspace viewer")
    const searchCall = state.httpCalls.find((call) => call.alias === "acme" && call.method === "assistant.search.context")
    assert.ok(searchCall !== undefined)
    assert.equal(searchCall.params["query"], "<@U0AAANA001>", "the search query is the intended viewer's user id")
    assert.deepEqual(
      mentions.events.map((event) => [event.external_id, parsePermalink(event.url), event.thread]),
      [
        [ `${ACME_CHANNEL}:${REPLY_TS}`, { host: "acme.slack.com", channel: ACME_CHANNEL, ts: REPLY_TS, threadTs: ROOT_TS, cid: ACME_CHANNEL }, `slack-thread:${ACME_CHANNEL}:${ROOT_TS}` ],
        [ `${ACME_CHANNEL}:${SECOND_TS}`, { host: "acme.slack.com", channel: ACME_CHANNEL, ts: SECOND_TS, threadTs: ROOT_TS, cid: ACME_CHANNEL }, `slack-thread:${ACME_CHANNEL}:${ROOT_TS}` ],
      ],
      "valid links keep identity and a contradictory cid is replaced by the verified workspace/channel/thread link",
    )

    // Opening the returned public thread permalink as the intended viewer.
    const threadKey = `slack-thread:${ACME_CHANNEL}:${ROOT_TS}`
    const thread = okOutput<{
      readonly owner: { readonly id: string }
      readonly events: readonly {
        readonly external_id: string
        readonly url: string | null
        readonly thread: string | null
        readonly text: string
        readonly actors: readonly { readonly id?: string; readonly self?: boolean }[]
      }[]
    }>(
      await rpc(opened.host, opened.location, sessionID, "thread_read", {
        account: "acme",
        scope: { channels: [ACME_CHANNEL] },
        fields: { thread: threadKey },
      }),
      "installed thread_read",
    )
    assert.equal(thread.owner.id, "slack:U0AAANA001", "the thread is read as the intended workspace viewer")
    assert.deepEqual(
      thread.events.map((event) => [
        event.external_id,
        parsePermalink(event.url ?? ""),
        event.thread,
        event.text,
        event.actors.map((actor) => [actor.id, actor.self === true]),
      ]),
      [
        [
          `${ACME_CHANNEL}:${ROOT_TS}`,
          { host: "acme.slack.com", channel: ACME_CHANNEL, ts: ROOT_TS, threadTs: ROOT_TS, cid: null },
          threadKey,
          "Root queue migration notes",
          [["slack:U0AAANA001", true]],
        ],
        [
          `${ACME_CHANNEL}:${REPLY_TS}`,
          { host: "acme.slack.com", channel: ACME_CHANNEL, ts: REPLY_TS, threadTs: ROOT_TS, cid: ACME_CHANNEL },
          threadKey,
          "<@U0AAANA001> Reply in the public thread",
          [["slack:U0AAKAI001", false]],
        ],
      ],
      "thread_read opens the intended public root and reply with independent workspace/channel/message/parent/reply checks",
    )
    assert.deepEqual(state.mcpCalls.at(-1), {
      server: "slack-acme",
      alias: "acme",
      tool: "slack_read_thread",
      arguments: { channel_id: ACME_CHANNEL, message_ts: ROOT_TS, limit: 100 },
    })

    const before = workspaceSnapshot(state)
    const preview = okOutput<{ readonly planId: string; readonly output: { readonly account: string; readonly channel_id: string; readonly thread_ts: string } }>(
      await rpc(opened.host, opened.location, sessionID, "plan_reply", {
        account: "acme",
        permalink: searched.output.messages[1]!.permalink,
        text: "Open the searched public thread.",
      }),
      "installed plan_reply",
    )
    assert.equal(preview.output.account, "acme")
    assert.equal(preview.output.channel_id, ACME_CHANNEL)
    assert.equal(preview.output.thread_ts, ROOT_TS)
    assert.deepEqual(workspaceSnapshot(state), before, "opening a permalink preview changes no workspace state")
    assert.deepEqual(state.effects, [])

    // Wrong alias, unlinked permalink and contradictory cid are refused before any write or read redirect.
    const wrongAlias = await rpc(opened.host, opened.location, sessionID, "plan_reply", {
      account: "acmehome",
      permalink: searched.output.messages[1]!.permalink,
      text: "Wrong viewer.",
    })
    assert.equal(refusalCode(wrongAlias, "wrong alias plan_reply"), "ACCOUNT_MISMATCH")
    const unlinked = await rpc(opened.host, opened.location, sessionID, "plan_reply", {
      account: "acme",
      permalink: `https://acme.slack.com/channels/${ACME_CHANNEL}`,
      text: "Unlinked permalink.",
    })
    assert.equal(refusalCode(unlinked, "unlinked permalink plan_reply"), "INPUT_INVALID")
    const contradictory = await rpc(opened.host, opened.location, sessionID, "plan_reply", {
      account: "acme",
      permalink: `https://acme.slack.com/archives/${ACME_CHANNEL}/p${REPLY_TS.replace(".", "")}?thread_ts=${ROOT_TS}&cid=${HOME_CHANNEL}`,
      text: "Contradictory permalink.",
    })
    assert.equal(refusalCode(contradictory, "contradictory permalink plan_reply"), "INPUT_INVALID")
    const wrongThread = await rpc(opened.host, opened.location, sessionID, "thread_read", {
      account: "acmehome",
      scope: { channels: [ACME_CHANNEL] },
      fields: { thread: threadKey },
    })
    assert.equal(wrongThread.ok, false, "thread_read refuses another alias's channel")
    assert.deepEqual(workspaceSnapshot(state), before, "refused permalink openings change no workspace state")
    assert.deepEqual(state.effects, [])

    // Revocation of the similar alias leaves the intended alias live and never redirects its requests.
    const revokePreview = okOutput<{ readonly planId: string }>(
      await rpc(opened.host, opened.location, sessionID, "plan_revoke", { account: "acmehome" }),
      "installed plan_revoke",
    )
    const revoked = okOutput<{ readonly output: { readonly account: string; readonly revoked: boolean } }>(
      await rpc(opened.host, opened.location, sessionID, "revoke", { planId: revokePreview.planId }),
      "installed revoke",
    )
    assert.deepEqual(revoked.output, { account: "acmehome", revoked: true })
    assert.equal(state.revoked.has("acmehome"), true)
    assert.equal(state.revoked.has("acme"), false)
    const callsBeforeRevokedSearch = state.httpCalls.length
    const revokedReply = await rpc(opened.host, opened.location, sessionID, "plan_reply", {
      account: "acmehome",
      permalink: `https://acmehome.slack.com/archives/${HOME_CHANNEL}/p1795082060000200?thread_ts=1795082000.000100&cid=${HOME_CHANNEL}`,
      text: "Revoked viewer.",
    })
    assert.equal(refusalCode(revokedReply, "revoked alias plan_reply"), "NEEDS_SIGN_IN")
    assert.equal(
      state.httpCalls.slice(callsBeforeRevokedSearch).some((call) => call.alias === "acmehome" && call.method === "chat.postMessage"),
      false,
      "a revoked alias never posts",
    )
    const liveMentions = okOutput<{ readonly events: readonly { readonly url: string }[] }>(
      await rpc(opened.host, opened.location, sessionID, "mentions_list", { account: "acme", source: "mentions", since: SINCE }),
      "live alias after revoking the similar alias",
    )
    assert.equal(liveMentions.events.every((event) => parsePermalink(event.url).host === "acme.slack.com"), true)
  } finally {
    if (opened !== undefined) await opened.host.close()
    globalThis.fetch = originalFetch
    if (previousXdg === undefined) delete process.env["XDG_DATA_HOME"]
    else process.env["XDG_DATA_HOME"] = previousXdg
    rmSync(work, { recursive: true, force: true })
  }
})

test("installed package sends and replies once through RPC with decline, cancel, lost response and reopen replay", { timeout: 180_000 }, async () => {
  const work = mkdtempSync(join(tmpdir(), "slack-installed-writes-"))
  const previousXdg = process.env["XDG_DATA_HOME"]
  process.env["XDG_DATA_HOME"] = join(work, "data")
  mkdirSync(process.env["XDG_DATA_HOME"], { recursive: true })
  const state = freshState()
  const originalFetch = globalThis.fetch
  globalThis.fetch = syntheticFetch(state)
  let opened: HostWithLocation | undefined
  try {
    opened = await openHost(work, state)
    const allow = [{ action: "*", resource: "*", effect: "allow" }]
    const allowSession = await newSession(opened.host, opened.location, allow)
    await activate({ host: opened.host, sessionID: allowSession, state })
    const askRules = (commit: string) => [
      { action: "*", resource: "*", effect: "allow" },
      { action: `slack.${commit}`, resource: "*", effect: "ask" },
    ]
    const replyText = "Public thread evidence reply."
    const replyPermalink = `https://acme.slack.com/archives/${ACME_CHANNEL}/p${REPLY_TS.replace(".", "")}?thread_ts=${ROOT_TS}&cid=${ACME_CHANNEL}`

    const actionCases = [
      {
        name: "send",
        plan: "plan_send",
        commit: "send",
        planInput: { account: "acme", to: ACME_CHANNEL, text: "Installed send evidence." },
        expectedText: `Installed send evidence.\n\n${AGENT_LINE}`,
        expectedThread: undefined as string | undefined,
      },
      {
        name: "reply",
        plan: "plan_reply",
        commit: "reply",
        planInput: { account: "acme", permalink: replyPermalink, text: replyText },
        expectedText: `${replyText}\n\n${AGENT_LINE}`,
        expectedThread: ROOT_TS,
      },
    ] as const

    const approvedPlans: { readonly name: string; readonly planId: string; readonly receipt: unknown }[] = []
    const lostPlans: { readonly name: string; readonly planId: string }[] = []
    const initialHome = structuredClone(state.workspaces.acmehome)

    for (const entry of actionCases) {
      const beforePreview = workspaceSnapshot(state)
      const effectsBeforePreview = state.effects.length
      const previewResult = await rpc(opened.host, opened.location, allowSession, entry.plan, entry.planInput)
      const preview = okOutput<{ readonly planId: string; readonly output: { readonly text: string } }>(previewResult, `${entry.plan} preview`)
      assert.equal(preview.output.text, entry.expectedText)
      assert.deepEqual(workspaceSnapshot(state), beforePreview, `${entry.name} preview changes no state`)
      assert.equal(state.effects.length, effectsBeforePreview, `${entry.name} preview has no effect`)

      // Decline the real host permission ask; zero effect.
      const declinedSession = await newSession(opened.host, opened.location, askRules(entry.commit))
      const declinedPromise = rpc(opened.host, opened.location, declinedSession, entry.commit, { planId: preview.planId })
      const declinedRequest = await waitPermission(opened.host, opened.location, declinedSession, `slack.${entry.commit}`)
      await opened.host.permission.reply({ sessionID: declinedSession, requestID: declinedRequest.id, decision: "reject", message: "declined by installed evidence" })
      const declined = await declinedPromise
      assert.equal(refusalCode(declined, `${entry.name} declined ask`), "PERMISSION_DENIED")
      assert.equal(state.effects.length, effectsBeforePreview, `${entry.name} decline writes nothing`)
      assert.deepEqual(workspaceSnapshot(state), beforePreview)

      // Cancel while the real host permission ask is pending; zero effect.
      const cancelledPreview = okOutput<{ readonly planId: string }>(
        await rpc(opened.host, opened.location, allowSession, entry.plan, entry.planInput),
        `${entry.plan} preview for cancellation`,
      )
      const cancelledSession = await newSession(opened.host, opened.location, askRules(entry.commit))
      const controller = new AbortController()
      const cancelledPromise = rpc(opened.host, opened.location, cancelledSession, entry.commit, { planId: cancelledPreview.planId }, { signal: controller.signal })
      const cancelledRequest = await waitPermission(opened.host, opened.location, cancelledSession, `slack.${entry.commit}`)
      assert.equal(cancelledRequest.action, `slack.${entry.commit}`)
      controller.abort()
      const cancelled = await cancelledPromise
      assert.equal(cancelled.ok, false, `${entry.name} cancellation refuses`)
      assert.equal(state.effects.length, effectsBeforePreview, `${entry.name} cancellation writes nothing`)
      assert.deepEqual(workspaceSnapshot(state), beforePreview)

      // Approved ask executes one write with exact account, target and state delta.
      const approvedSession = await newSession(opened.host, opened.location, askRules(entry.commit))
      const beforeApproved = structuredClone(state.workspaces)
      const approvedPromise = rpc(opened.host, opened.location, approvedSession, entry.commit, { planId: preview.planId })
      const approvedRequest = await waitPermission(opened.host, opened.location, approvedSession, `slack.${entry.commit}`)
      await opened.host.permission.reply({ sessionID: approvedSession, requestID: approvedRequest.id, decision: "once" })
      const approved = okOutput<Record<string, unknown>>(await approvedPromise, `${entry.name} approved commit`)
      assert.equal(state.effects.length, effectsBeforePreview + 1, `${entry.name} approved commit has one effect`)
      const approvedEffect = state.effects.at(-1)!
      assert.deepEqual(approvedEffect.operation, "chat.postMessage")
      assert.equal(approvedEffect.account, "acme")
      assert.equal(approvedEffect.target, ACME_CHANNEL)
      assert.equal(approvedEffect.detail["thread_ts"], entry.expectedThread ?? null)
      assert.equal(approved["account"], "acme")
      assert.equal(approved["channel_id"], ACME_CHANNEL)
      assert.equal(approved["text"], entry.expectedText)
      assert.equal(approved["thread_ts"], entry.expectedThread ?? undefined)
      const postedTs = String(approved["ts"] ?? approvedEffect.detail["ts"])
      assert.deepEqual(
        state.workspaces.acme,
        expectedPostWorkspace(beforeApproved.acme, ACME_CHANNEL, entry.expectedText, postedTs, entry.expectedThread),
        `${entry.name} state delta is exactly the one intended message`,
      )
      assert.deepEqual(state.workspaces.acmehome, initialHome, `${entry.name} never redirects to the other workspace`)
      assert.equal(state.effects.some((effect) => effect.account === "acmehome"), false)

      const replayResult = await rpc(opened.host, opened.location, allowSession, entry.commit, { planId: preview.planId })
      const replay = okOutput<Record<string, unknown>>(replayResult, `${entry.name} replay`)
      assert.deepEqual(replay, approved, `${entry.name} replay returns the first receipt`)
      assert.equal(state.effects.length, effectsBeforePreview + 1, `${entry.name} replay adds no effect`)
      assert.deepEqual(state.workspaces.acmehome, initialHome)
      approvedPlans.push({ name: entry.name, planId: preview.planId, receipt: approved })

      // Lost provider response: Slack applies the write then the response is lost. One effect, uncertain plan used once.
      const lostPreviewResult = await rpc(opened.host, opened.location, allowSession, entry.plan, entry.planInput)
      const lostPreview = okOutput<{ readonly planId: string; readonly output: { readonly text: string } }>(lostPreviewResult, `${entry.plan} preview for lost response`)
      const beforeLost = structuredClone(state.workspaces)
      state.loseNext = { alias: "acme", method: "chat.postMessage" }
      const lostSession = await newSession(opened.host, opened.location, askRules(entry.commit))
      const lostPromise = rpc(opened.host, opened.location, lostSession, entry.commit, { planId: lostPreview.planId })
      const lostRequest = await waitPermission(opened.host, opened.location, lostSession, `slack.${entry.commit}`)
      await opened.host.permission.reply({ sessionID: lostSession, requestID: lostRequest.id, decision: "once" })
      const lost = await lostPromise
      assert.equal(refusalCode(lost, `${entry.name} lost response`), "UNAVAILABLE")
      assert.equal(state.effects.length, effectsBeforePreview + 2, `${entry.name} lost response applied one effect`)
      const lostEffect = state.effects.at(-1)!
      assert.equal(lostEffect.account, "acme")
      assert.equal(lostEffect.target, ACME_CHANNEL)
      assert.equal(lostEffect.detail["thread_ts"], entry.expectedThread ?? null)
      const lostTs = String(lostEffect.detail["ts"])
      assert.deepEqual(
        state.workspaces.acme,
        expectedPostWorkspace(beforeLost.acme, ACME_CHANNEL, lostPreview.output.text, lostTs, entry.expectedThread),
        `${entry.name} lost response left exactly one applied message`,
      )
      assert.deepEqual(state.workspaces.acmehome, initialHome)
      const lostRetry = await rpc(opened.host, opened.location, allowSession, entry.commit, { planId: lostPreview.planId })
      assert.equal(refusalCode(lostRetry, `${entry.name} lost plan retry`), "PLAN_USED")
      assert.equal(state.effects.length, effectsBeforePreview + 2, `${entry.name} retry does not duplicate the write`)
      lostPlans.push({ name: entry.name, planId: lostPreview.planId })
    }

    // Wrong alias write cannot redirect to the other workspace or the intended channel.
    const wrongSend = await rpc(opened.host, opened.location, allowSession, "plan_send", {
      account: "acmehome",
      to: ACME_CHANNEL,
      text: "Wrong workspace target.",
    })
    assert.equal(refusalCode(wrongSend, "wrong alias plan_send"), "INPUT_INVALID")
    assert.equal(state.effects.length, 4)
    assert.deepEqual(state.workspaces.acmehome, initialHome)

    // Reopen the real host over the same durable database and execution journal: receipts replay and uncertain plans stay used.
    await opened.host.close()
    opened = await openHost(work, state)
    const reopenedSession = await newSession(opened.host, opened.location, allow)
    await activate({ host: opened.host, sessionID: reopenedSession, state })
    assert.equal(state.activationError, undefined, "reopen activation succeeds")
    for (const entry of approvedPlans) {
      const replayResult = await rpc(opened.host, opened.location, reopenedSession, entry.name === "send" ? "send" : "reply", { planId: entry.planId })
      const replay = okOutput<Record<string, unknown>>(replayResult, `${entry.name} replay after reopen`)
      assert.deepEqual(replay, entry.receipt, `${entry.name} receipt survives reopening`)
    }
    for (const entry of lostPlans) {
      const retry = await rpc(opened.host, opened.location, reopenedSession, entry.name === "send" ? "send" : "reply", { planId: entry.planId })
      assert.equal(refusalCode(retry, `${entry.name} lost plan after reopen`), "PLAN_USED")
    }
    assert.equal(state.effects.length, 4, "reopen replay adds no effect")
    assert.deepEqual(state.workspaces.acmehome, initialHome, "reopen replay never redirects to the other workspace")
  } finally {
    if (opened !== undefined) await opened.host.close()
    globalThis.fetch = originalFetch
    if (previousXdg === undefined) delete process.env["XDG_DATA_HOME"]
    else process.env["XDG_DATA_HOME"] = previousXdg
    rmSync(work, { recursive: true, force: true })
  }
})

test("installed activation errors propagate with zero model requests", { timeout: 120_000 }, async () => {
  const work = mkdtempSync(join(tmpdir(), "slack-installed-activation-"))
  const previousXdg = process.env["XDG_DATA_HOME"]
  process.env["XDG_DATA_HOME"] = join(work, "data")
  mkdirSync(process.env["XDG_DATA_HOME"], { recursive: true })
  const state = freshState()
  let opened: HostWithLocation | undefined
  try {
    opened = await openHost(work, state, {
      options: { oauth: { client_id: "synthetic-slack-client" }, access: "not-a-setting", accounts: { acme: {} } },
    })
    const activeHost = opened.host
    const location = opened.location
    const sessionID = await newSession(activeHost, location, [{ action: "*", resource: "*", effect: "allow" }])
    await assert.rejects(
      () => activate({ host: activeHost, sessionID, state }),
      /OPTIONS_INVALID|access|synthetic activation failure/i,
      "plugin activation errors are surfaced, not swallowed",
    )
    assert.notEqual(state.activationError, undefined)
    assert.equal(state.modelRequests, 0)
  } finally {
    if (opened !== undefined) await opened.host.close()
    if (previousXdg === undefined) delete process.env["XDG_DATA_HOME"]
    else process.env["XDG_DATA_HOME"] = previousXdg
    rmSync(work, { recursive: true, force: true })
  }
})
