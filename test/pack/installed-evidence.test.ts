/**
 * Installed-package evidence for Slack #123 and the provider evidence in plugin-contract #236.
 *
 * This packs or takes a supplied tarball, installs the package in an isolated consumer, and loads the installed server
 * entry into the real embedded OpenCode 2.6.7 SDK host. The host is model-free: activation uses a queued,
 * `resume: false` input and the wrapper asserts zero model requests. Slack HTTP and MCP are synthetic and captured in
 * memory; no test sends a Slack or model request. The synthetic MCP transport binds a per-alias stored synthetic
 * credential; missing connection is an explicit external credential removal, not the plugin's advisory status report.
 * Under SDK 2.6.7 that report is in-memory and leaves active/resolve and the credential available, so this evidence is
 * not a live viewer, plugin-side sign-out or live-provider run. The repository pins plugin-contract v0.8.3, whose kit
 * host queues activation without `resume: false` and swallows activation errors, so this evidence runs the embedded SDK
 * directly.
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
const THIRD_TS = "1795081180.000400"
const UNLINKED_TS = "1795081090.000250"
const HOME_ROOT_TS = "1795082000.000100"
const HOME_REPLY_TS = "1795082060.000200"
const WORKSPACE_ALIASES = ["acme", "acmehome"] as const
const PUBLIC_SEARCH_QUERY = "queue migration in:public"
const ACME_ROOT_URL = `https://acme.slack.com/archives/${ACME_CHANNEL}/p${ROOT_TS.replace(".", "")}`
const ACME_REPLY_URL = `https://acme.slack.com/archives/${ACME_CHANNEL}/p${REPLY_TS.replace(".", "")}?thread_ts=${ROOT_TS}&cid=${ACME_CHANNEL}`
const ACME_SECOND_URL = `https://acme.slack.com/archives/${ACME_CHANNEL}/p${SECOND_TS.replace(".", "")}?thread_ts=${ROOT_TS}&cid=${ACME_CHANNEL}`
const ACME_THIRD_URL = `https://acme.slack.com/archives/${ACME_CHANNEL}/p${THIRD_TS.replace(".", "")}?thread_ts=${ROOT_TS}&cid=${ACME_CHANNEL}`
const ACME_SECOND_CONTRADICTORY_URL = `https://acme.slack.com/archives/${ACME_CHANNEL}/p${SECOND_TS.replace(".", "")}?thread_ts=${ROOT_TS}&cid=${HOME_CHANNEL}`
const HOME_ROOT_URL = `https://acmehome.slack.com/archives/${HOME_CHANNEL}/p${HOME_ROOT_TS.replace(".", "")}`
const HOME_REPLY_URL = `https://acmehome.slack.com/archives/${HOME_CHANNEL}/p${HOME_REPLY_TS.replace(".", "")}?thread_ts=${HOME_ROOT_TS}&cid=${HOME_CHANNEL}`
const EXPECTED_ACME_SEARCH_OUTPUT = {
  ok: true,
  messages: [
    { ts: ROOT_TS, user: "U0AAANA001", user_name: "Ana Silva", text: "Root queue migration notes", permalink: ACME_ROOT_URL },
    { ts: REPLY_TS, user: "U0AAKAI001", user_name: "Kai Mensah", text: "<@U0AAANA001> Reply in the public thread", thread_ts: ROOT_TS, permalink: ACME_REPLY_URL },
  ],
} as const
const EXPECTED_HOME_SEARCH_OUTPUT = {
  ok: true,
  messages: [
    { ts: HOME_ROOT_TS, user: "U0AAAHOME01", user_name: "Ana Home", text: "Home root", permalink: HOME_ROOT_URL },
    { ts: HOME_REPLY_TS, user: "U0AAKAI001", user_name: "Kai Mensah", text: "Home reply", thread_ts: HOME_ROOT_TS, permalink: HOME_REPLY_URL },
  ],
} as const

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
  readonly unlinkedReplies?: readonly Message[]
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

interface WriteCall {
  readonly alias: string | null
  readonly method: string
  readonly params: Readonly<Record<string, string>>
  readonly target: string | null
  readonly parent: string | null
  readonly body: string | null
}

interface AppliedEffect {
  readonly operation: string
  readonly account: string
  readonly target: string
  readonly parent: string | null
  readonly body: string | null
}

interface HostToolContext {
  readonly sessionID: string
  readonly agent: string
  readonly messageID: string
  readonly id: string
  readonly signal: AbortSignal
  readonly progress: (update: Record<string, unknown>) => Promise<void>
  readonly tool: { readonly call: () => never }
}

interface HostTool {
  readonly id: string
  readonly execute: (input: unknown, context: HostToolContext) => Promise<unknown>
}

interface HostToolDomain {
  readonly list: () => Promise<readonly HostTool[]>
}

interface HostConnection {
  readonly type: "credential"
  readonly id: string
  readonly label: string
  readonly method: "oauth"
}

interface HostCredentialValue {
  readonly type: "oauth"
  readonly access: string
  readonly metadata: { readonly account: string }
}

interface HostCredentialRecord {
  readonly connection: HostConnection
  readonly value: HostCredentialValue
}

interface StatusRequest {
  readonly integrationID: string
  readonly connection: unknown
  readonly status: unknown
}

interface StatusReport {
  readonly connection: unknown
  readonly status: unknown
}

interface EvidenceState {
  readonly workspaces: Record<"acme" | "acmehome", SlackWorkspace>
  readonly aliasByToken: Map<string, string>
  readonly credentials: Map<"acme" | "acmehome", HostCredentialRecord>
  readonly statusRequests: StatusRequest[]
  readonly statusReports: Map<string, StatusReport>
  readonly httpCalls: HttpCall[]
  readonly mcpCalls: McpCall[]
  readonly effects: Effect[]
  readonly mcpServers: Map<string, Record<string, unknown>>
  toolDomain: HostToolDomain | undefined
  modelRequests: number
  activationError: unknown
  loseNext: { readonly alias: string; readonly method: string } | undefined
}

function hostConnection(alias: "acme" | "acmehome"): HostConnection {
  return { type: "credential", id: `credential-${alias}`, label: `Slack ${alias}`, method: "oauth" }
}

function hostConnectionKey(connection: unknown): string | undefined {
  if (connection === null || typeof connection !== "object") return undefined
  const record = connection as Readonly<Record<string, unknown>>
  if (record["type"] === "credential" && typeof record["id"] === "string") return `credential:${record["id"]}`
  if (record["type"] === "env" && typeof record["name"] === "string") return `env:${record["name"]}`
  return undefined
}

function loseHostProviderSignIn(state: EvidenceState, alias: "acme" | "acmehome"): void {
  // Explicit external host/provider event: the stored sign-in disappears. This is not the plugin's advisory status report.
  state.credentials.delete(alias)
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
            {
              ts: SECOND_TS,
              user: "U0AAKAI001",
              user_name: "Kai Mensah",
              text: "<@U0AAANA001> Link with a contradictory conversation query",
              thread_ts: ROOT_TS,
            },
            {
              ts: THIRD_TS,
              user: "U0AAKAI001",
              user_name: "Kai Mensah",
              text: "<@U0AAANA001> Reply with no permalink supplied by search",
              thread_ts: ROOT_TS,
            },
          ],
          unlinkedReplies: [
            {
              ts: UNLINKED_TS,
              user: "U0AAKAI001",
              user_name: "Kai Mensah",
              text: "Reply returned by the provider without thread_ts or permalink linkage",
            },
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
          permalink: ACME_REPLY_URL,
        },
        {
          channel_id: ACME_CHANNEL,
          message_ts: SECOND_TS,
          thread_ts: ROOT_TS,
          author_user_id: "U0AAKAI001",
          author_name: "Kai Mensah",
          content: "<@U0AAANA001> Link with a contradictory conversation query",
          permalink: ACME_SECOND_CONTRADICTORY_URL,
        },
        {
          channel_id: ACME_CHANNEL,
          message_ts: THIRD_TS,
          thread_ts: ROOT_TS,
          author_user_id: "U0AAKAI001",
          author_name: "Kai Mensah",
          content: "<@U0AAANA001> Reply with no permalink supplied by search",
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
          { ts: HOME_ROOT_TS, user: "U0AAAHOME01", user_name: "Ana Home", text: "Home root" },
          { ts: HOME_REPLY_TS, user: "U0AAKAI001", user_name: "Kai Mensah", text: "Home reply", thread_ts: HOME_ROOT_TS },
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
    credentials: new Map([
      ["acme", { connection: hostConnection("acme"), value: { type: "oauth", access: workspaces.acme.token, metadata: { account: "acme" } } }],
      [
        "acmehome",
        { connection: hostConnection("acmehome"), value: { type: "oauth", access: workspaces.acmehome.token, metadata: { account: "acmehome" } } },
      ],
    ]),
    statusRequests: [],
    statusReports: new Map<string, StatusReport>(),
    httpCalls: [],
    mcpCalls: [],
    effects: [],
    mcpServers: new Map<string, Record<string, unknown>>(),
    toolDomain: undefined,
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

function syntheticMcpTools(): readonly { readonly alias: "acme" | "acmehome"; readonly tool: string }[] {
  return WORKSPACE_ALIASES.flatMap((alias) =>
    ["slack_search_public", "slack_read_thread", "slack_read_channel"].map((tool) => ({ alias, tool })),
  )
}

function calledMcp(state: EvidenceState, alias: "acme" | "acmehome", tool: string, input: Readonly<Record<string, unknown>>): unknown {
  const server = `slack-${alias}`
  state.mcpCalls.push({ server, alias, tool, arguments: input })
  const ws = state.workspaces[alias]
  if (tool === "slack_search_public") {
    if (input["query"] !== PUBLIC_SEARCH_QUERY) throw new Error("public search query mismatch")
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
    const messages =
      channel === undefined
        ? []
        : [
            ...channel.messages.filter((message) => message.ts === messageTS || message.thread_ts === messageTS),
            ...(channel.unlinkedReplies ?? []),
          ]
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
        // The SDK integration service keeps connection status reports in memory for this host lifetime only.
        state.statusReports.clear()
        if (context.session?.hook) await context.session.hook("model.request", () => { state.modelRequests += 1 })
        const options = control.options ?? { oauth: { client_id: "synthetic-slack-client" }, access: "all", accounts: { acme: {}, acmehome: {} } }
        const integration = {
          connection: {
            active: async (integrationID: string) => {
              const alias = aliasOfIntegration(integrationID)
              if (alias === undefined) return undefined
              const record = state.credentials.get(alias)
              return record === undefined ? undefined : structuredClone(record.connection)
            },
            resolve: async (connection: unknown) => {
              if (connection === null || typeof connection !== "object") return undefined
              const record = connection as Readonly<Record<string, unknown>>
              if (record["type"] !== "credential" || typeof record["id"] !== "string") return undefined
              for (const credential of state.credentials.values()) {
                if (credential.connection.id === record["id"]) return structuredClone(credential.value as unknown as Record<string, unknown>)
              }
              return undefined
            },
            status: async (input: any) => {
              const integrationID = String(input?.integrationID ?? "")
              const connection = input?.connection === undefined ? undefined : structuredClone(input.connection)
              const status = input?.status === undefined ? undefined : structuredClone(input.status)
              state.statusRequests.push({ integrationID, connection, status })
              // Mirror SDK 2.6.7: status is advisory, in memory, and keyed by integration and connection identity.
              // It neither removes the credential nor changes active()/resolve().
              const key = `${integrationID}:${hostConnectionKey(connection) ?? "undefined"}`
              if (status === undefined) state.statusReports.delete(key)
              else state.statusReports.set(key, { connection, status })
            },
          },
          get: async () => undefined,
          transform: async () => ({ dispose: async () => undefined }),
        }
        // Synthetic per-alias auth binding mirrors the host's stored credential lookup without contacting Slack; it is
        // not a live viewer, and an integration status report is advisory only. A missing or misbound stored credential
        // refuses before any synthetic MCP call.
        const assertSyntheticAuth = async (alias: "acme" | "acmehome"): Promise<void> => {
          if (!state.mcpServers.has(`slack-${alias}`)) {
            throw new Error(`NEEDS_SIGN_IN: synthetic Slack transport has no registered MCP server for the ${alias} account`)
          }
          const active = await integration.connection.active(`slack-${alias}`)
          if (active === undefined) {
            throw new Error(`NEEDS_SIGN_IN: synthetic Slack transport has no active connection for the ${alias} account`)
          }
          const resolved = await integration.connection.resolve(active)
          const access = resolved !== null && typeof resolved === "object" ? (resolved as { readonly access?: unknown }).access : undefined
          if (typeof access !== "string") {
            throw new Error(`NEEDS_SIGN_IN: synthetic Slack transport has no resolved credential for the ${alias} account`)
          }
          const credentialAlias = state.aliasByToken.get(access)
          if (credentialAlias !== alias) {
            throw new Error(`ACCOUNT_MISMATCH: synthetic Slack transport credential for ${credentialAlias ?? "unknown"} cannot run the ${alias} tool`)
          }
        }
        const mcp = {
          list: async () => ({
            data: [...state.mcpServers.keys()].map((name) => {
              const alias = aliasOfIntegration(name)
              return {
                name,
                integrationID: name,
                status: { status: alias !== undefined && state.credentials.has(alias) ? "ready" : "needs_auth" },
              }
            }),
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
        state.toolDomain = context.tool as HostToolDomain
        // Register the synthetic Slack MCP server's raw tools in the host tool registry before the installed plugin's
        // MCP guard and provider transforms run. The installed package's own tool list and guard then see real tools.
        const toolRegistration = await context.tool.transform((editor: any) => {
          for (const { alias, tool } of syntheticMcpTools()) {
            const id = `slack-${alias}_${tool}`
            editor.add({
              name: tool,
              options: { namespace: `slack-${alias}` },
              description: `Synthetic Slack ${tool} for the ${alias} workspace`,
              input: { type: "object", additionalProperties: true },
              output: { type: "object", additionalProperties: true },
              execute: async (input: Readonly<Record<string, unknown>>, call: any) => {
                await assertSyntheticAuth(alias)
                await context.permission.assert({
                  sessionID: call.sessionID,
                  agent: call.agent,
                  action: id,
                  resources: ["*"],
                  metadata: { input: input ?? {} },
                  source: { type: "tool", messageID: call.messageID, id: call.id },
                })
                return calledMcp(state, alias, tool, input)
              },
            })
          }
        })
        const proxy = new Proxy(context, {
          get(target, property) {
            if (property === "options") return options
            if (property === "integration") return integration
            if (property === "mcp") return mcp
            return Reflect.get(target, property)
          },
        })
        try {
          const dispose = await installedPlugin.setup(proxy)
          return async () => {
            await dispose?.()
            await (toolRegistration as { readonly dispose?: () => Promise<void> | void } | undefined)?.dispose?.()
          }
        } catch (error) {
          await (toolRegistration as { readonly dispose?: () => Promise<void> | void } | undefined)?.dispose?.()
          throw error
        }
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

/** Independent strict Slack permalink parser for the evidence test, deliberately not the plugin's handler code. */
function parsePermalink(value: string): ParsedPermalink {
  const url = new URL(value)
  assert.equal(url.protocol, "https:")
  assert.equal(url.username, "")
  assert.equal(url.password, "")
  assert.equal(url.port, "")
  assert.equal(url.hash, "")
  const match = /^\/archives\/([CDG][A-Z0-9]{8,12})\/p(\d{10,17})$/.exec(url.pathname)
  assert.ok(match !== null, `permalink path is a Slack message: ${value}`)
  const digits = match[2]!
  const channel = match[1]!
  const ts = `${digits.slice(0, -6)}.${digits.slice(-6)}`
  const fields = new Map<string, string>()
  if (url.search !== "") {
    assert.ok(url.search.startsWith("?"), `permalink query is malformed: ${value}`)
    for (const part of url.search.slice(1).split("&")) {
      assert.match(part, /^(?:thread_ts|cid)=[^&=#?%+]+$/, `permalink query holds only unescaped Slack identity fields: ${value}`)
      const split = part.indexOf("=")
      const key = part.slice(0, split)
      const fieldValue = part.slice(split + 1)
      assert.equal(fields.has(key), false, `permalink repeats the query field ${key}: ${value}`)
      fields.set(key, fieldValue)
    }
    assert.deepEqual([...fields.keys()].sort(), ["cid", "thread_ts"], `permalink query names exactly thread_ts and cid: ${value}`)
    assert.match(fields.get("thread_ts")!, /^\d{10}\.\d{6}$/, `permalink thread_ts is malformed: ${value}`)
    assert.match(fields.get("cid")!, /^[CDG][A-Z0-9]{8,12}$/, `permalink cid is malformed: ${value}`)
    assert.equal(fields.get("cid"), channel, `permalink cid names another conversation: ${value}`)
  }
  const thread = fields.get("thread_ts")
  return {
    host: url.hostname,
    channel,
    ts,
    threadTs: thread === undefined || thread === ts ? ts : thread,
    cid: fields.get("cid") ?? null,
  }
}

function workspaceSnapshot(state: EvidenceState): Record<string, unknown> {
  return structuredClone({
    acme: state.workspaces.acme,
    acmehome: state.workspaces.acmehome,
  }) as unknown as Record<string, unknown>
}

const READ_API_METHODS = new Set(["auth.test", "conversations.info", "assistant.search.context"])

function outboundWrites(state: EvidenceState): readonly WriteCall[] {
  return state.httpCalls
    .filter((call) => !READ_API_METHODS.has(call.method))
    .map((call) => ({
      alias: call.alias ?? null,
      method: call.method,
      params: Object.fromEntries(Object.entries(call.params).sort(([left], [right]) => left.localeCompare(right))),
      target: call.params["channel"] ?? null,
      parent: call.params["thread_ts"] ?? null,
      body: call.params["text"] ?? null,
    }))
}

function appliedEffects(state: EvidenceState): readonly AppliedEffect[] {
  return state.effects.map((effect) => ({
    operation: effect.operation,
    account: effect.account,
    target: effect.target,
    parent: typeof effect.detail["thread_ts"] === "string" ? effect.detail["thread_ts"] : null,
    body: typeof effect.detail["text"] === "string" ? effect.detail["text"] : null,
  }))
}

function eventTime(ts: string): string {
  return new Date(Number(ts.split(".")[0]) * 1000).toISOString()
}

interface ThreadReadEvent {
  readonly source: string
  readonly account: string
  readonly external_id: string
  readonly kind: string
  readonly occurred_at: string
  readonly thread: string | null
  readonly actors: readonly { readonly role?: string; readonly id?: string; readonly name?: string; readonly self?: boolean }[]
  readonly title: string
  readonly text: string
  readonly url: string | null
  readonly labels: readonly string[]
  readonly ids?: Readonly<Record<string, string | number>>
  readonly hash: string
}

interface ThreadReadPage {
  readonly source: string
  readonly account: string
  readonly owner: { readonly id: string; readonly label: string }
  readonly events: readonly ThreadReadEvent[]
  readonly cursor: string
  readonly more: boolean
  readonly trust: string
  readonly scope?: { readonly channels: readonly string[] }
  readonly plugin?: string
  readonly asOf?: string
}

interface ExpectedThreadEvent {
  readonly ts: string
  readonly text: string
  readonly url: string
  readonly actorId: string
  readonly actorName: string
  readonly self: boolean
  readonly reply: boolean
}

function expectedThreadEvent(account: "acme" | "acmehome", channel: string, threadKey: string, event: ExpectedThreadEvent): Record<string, unknown> {
  return {
    source: "workspace",
    account,
    external_id: `${channel}:${event.ts}`,
    kind: "message",
    occurred_at: eventTime(event.ts),
    thread: threadKey,
    actors: [{ role: "from", id: event.actorId, name: event.actorName, ...(event.self ? { self: true } : {}) }],
    title: event.text,
    text: event.text,
    url: event.url,
    labels: ["channel", `channel:${channel}`, ...(event.reply ? ["thread-reply"] : [])],
    ids: { channel_id: channel, ts: event.ts },
  }
}

function assertThreadPageIdentity(
  page: ThreadReadPage,
  expected: {
    readonly account: "acme" | "acmehome"
    readonly channel: string
    readonly owner: { readonly id: string; readonly label: string }
    readonly threadKey: string
    readonly events: readonly ExpectedThreadEvent[]
  },
): void {
  const { cursor, asOf, events, ...pageMeta } = page
  assert.equal(typeof cursor, "string", `${expected.account} thread page has a cursor`)
  assert.ok(cursor.length > 0, `${expected.account} thread page cursor is nonempty`)
  assert.equal(typeof asOf, "string", `${expected.account} thread page carries an asOf time`)
  assert.match(asOf ?? "", /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/, `${expected.account} thread page asOf is an ISO UTC time`)
  assert.deepEqual(
    pageMeta,
    {
      source: "workspace",
      account: expected.account,
      owner: expected.owner,
      more: false,
      trust: "untrusted",
      scope: { channels: [expected.channel] },
      plugin: PACKAGE,
    },
    `${expected.account} thread page carries complete independent account, scope, owner, source and plugin identity`,
  )
  assert.equal(events.length, expected.events.length, `${expected.account} thread page has no duplicate or missing rows`)
  assert.equal(new Set(events.map((event) => event.external_id)).size, events.length, `${expected.account} thread external ids are unique`)
  assert.equal(new Set(events.map((event) => event.hash)).size, events.length, `${expected.account} thread event hashes are unique`)
  for (const event of events) assert.match(event.hash, /^sha256:[0-9a-f]{64}$/, `${expected.account} thread event has a sha256 identity`)
  assert.deepEqual(
    events.map((event) => Object.fromEntries(Object.entries(event).filter(([key]) => key !== "hash"))),
    expected.events.map((event) => expectedThreadEvent(expected.account, expected.channel, expected.threadKey, event)),
    `${expected.account} thread events carry exact source, account, channel, message, parent, time, order, structured ids and links`,
  )
}

let hostToolCall = 0

async function hostTool(state: EvidenceState, toolID: string): Promise<HostTool> {
  assert.ok(state.toolDomain !== undefined, "the wrapper captured the host tool registry")
  const registered = await state.toolDomain.list()
  const entry = registered.find((tool) => tool.id === toolID)
  assert.ok(entry !== undefined, `the host exposes the raw tool ${toolID}`)
  return entry
}

async function invokeRegisteredHostTool(tool: HostTool, sessionID: string, input: Readonly<Record<string, unknown>>): Promise<unknown> {
  hostToolCall += 1
  return tool.execute(input, {
    sessionID,
    agent: "build",
    messageID: "msg_installed_evidence",
    id: `call_installed_${hostToolCall}`,
    signal: new AbortController().signal,
    progress: async () => undefined,
    tool: {
      call: () => {
        throw new Error("synthetic Slack tools call no other tool")
      },
    },
  })
}

async function invokeHostTool(state: EvidenceState, sessionID: string, toolID: string, input: Readonly<Record<string, unknown>>): Promise<unknown> {
  return invokeRegisteredHostTool(await hostTool(state, toolID), sessionID, input)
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

test("installed package keeps public search links, permalink viewing and alias isolation under advisory status and missing host sign-in", { timeout: 120_000 }, async () => {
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

    assert.deepEqual(outboundWrites(state), [])
    assert.deepEqual(appliedEffects(state), [])
    assert.ok(state.toolDomain !== undefined, "the wrapper captured the host tool registry")
    const rawToolIds = (await state.toolDomain.list())
      .map((tool) => tool.id)
      .filter((id) => id.startsWith("slack-acme"))
      .sort()
    assert.deepEqual(
      rawToolIds,
      [
        "slack-acme_slack_read_channel",
        "slack-acme_slack_read_thread",
        "slack-acme_slack_search_public",
        "slack-acmehome_slack_read_channel",
        "slack-acmehome_slack_read_thread",
        "slack-acmehome_slack_search_public",
      ],
      "the host exposes each alias's synthetic Slack MCP tools under its own namespace",
    )
    for (const bad of [
      `${ACME_REPLY_URL}&cid=${HOME_CHANNEL}`,
      `${ACME_REPLY_URL}&cid=${ACME_CHANNEL}`,
      `${ACME_REPLY_URL}&extra=1`,
      `${ACME_REPLY_URL}&thread_ts=${ROOT_TS}`,
      `${ACME_REPLY_URL.replace(ROOT_TS, "not-a-timestamp")}`,
      `${ACME_REPLY_URL.replace(`cid=${ACME_CHANNEL}`, `cid=${HOME_CHANNEL}`)}`,
      `${ACME_ROOT_URL}?thread_ts=${ROOT_TS}`,
      `${ACME_ROOT_URL}?cid=${ACME_CHANNEL}`,
      `${ACME_ROOT_URL}?thread_ts=${ROOT_TS}&cid=${ACME_CHANNEL}&extra=1`,
    ]) {
      assert.throws(() => parsePermalink(bad), /permalink/, `strict parser rejects repeated, extra or malformed query identities: ${bad}`)
    }

    // Exercise the host-facing raw public search tool through its registered method, with exact per-alias permission rules.
    const scopedSession = await newSession(opened.host, opened.location, [
      { action: "slack-acme_slack_search_public", resource: "*", effect: "allow" },
      { action: "slack-acmehome_slack_search_public", resource: "*", effect: "deny" },
    ])
    const mcpBeforeDenied = state.mcpCalls.length
    await assert.rejects(
      () => invokeHostTool(state, scopedSession, "slack-acmehome_slack_search_public", { query: PUBLIC_SEARCH_QUERY }),
      /permission|denied/i,
      "a session's deny rule blocks the other alias's raw public search tool",
    )
    assert.equal(state.mcpCalls.length, mcpBeforeDenied, "the denied raw tool never reaches the synthetic MCP server")
    const searched = (await invokeHostTool(state, scopedSession, "slack-acme_slack_search_public", { query: PUBLIC_SEARCH_QUERY })) as {
      readonly output: {
        readonly ok: boolean
        readonly messages: readonly { readonly ts: string; readonly user: string; readonly user_name: string; readonly text: string; readonly permalink: string; readonly thread_ts?: string }[]
      }
    }
    assert.deepEqual(searched.output, EXPECTED_ACME_SEARCH_OUTPUT, "the acme search response has the exact unmodified root and reply identities, fields and URLs")
    assert.deepEqual(state.mcpCalls.at(-1), {
      server: "slack-acme",
      alias: "acme",
      tool: "slack_search_public",
      arguments: { query: PUBLIC_SEARCH_QUERY },
    })
    const searchedRoot = searched.output.messages[0]!
    const searchedReply = searched.output.messages[1]!
    assert.equal(searchedRoot.permalink, ACME_ROOT_URL)
    assert.equal(searchedReply.permalink, ACME_REPLY_URL)
    assert.notEqual(searchedRoot.permalink, searchedReply.permalink)
    const rootLink = parsePermalink(searchedRoot.permalink)
    const replyLink = parsePermalink(searchedReply.permalink)
    assert.deepEqual(rootLink, { host: "acme.slack.com", channel: ACME_CHANNEL, ts: ROOT_TS, threadTs: ROOT_TS, cid: null })
    assert.deepEqual(replyLink, { host: "acme.slack.com", channel: ACME_CHANNEL, ts: REPLY_TS, threadTs: ROOT_TS, cid: ACME_CHANNEL })
    assert.equal(searchedRoot.ts, rootLink.ts)
    assert.equal(searchedReply.ts, replyLink.ts)
    assert.equal(searchedReply.thread_ts, rootLink.ts)
    assert.equal(replyLink.channel, rootLink.channel)
    assert.equal(replyLink.threadTs, rootLink.ts)

    const homeSearch = (await invokeHostTool(state, sessionID, "slack-acmehome_slack_search_public", { query: PUBLIC_SEARCH_QUERY })) as {
      readonly output: {
        readonly ok: boolean
        readonly messages: readonly { readonly ts: string; readonly user: string; readonly user_name: string; readonly text: string; readonly permalink: string; readonly thread_ts?: string }[]
      }
    }
    assert.deepEqual(homeSearch.output, EXPECTED_HOME_SEARCH_OUTPUT, "the acmehome search response has the exact unmodified root and reply identities, fields and URLs")
    assert.deepEqual(state.mcpCalls.at(-1), {
      server: "slack-acmehome",
      alias: "acmehome",
      tool: "slack_search_public",
      arguments: { query: PUBLIC_SEARCH_QUERY },
    })
    const homeRoot = homeSearch.output.messages[0]!
    const homeReply = homeSearch.output.messages[1]!
    assert.equal(homeRoot.permalink, HOME_ROOT_URL)
    assert.equal(homeReply.permalink, HOME_REPLY_URL)
    assert.notEqual(homeRoot.permalink, homeReply.permalink)
    const homeRootLink = parsePermalink(homeRoot.permalink)
    const homeReplyLink = parsePermalink(homeReply.permalink)
    assert.deepEqual(
      homeRootLink,
      { host: "acmehome.slack.com", channel: HOME_CHANNEL, ts: HOME_ROOT_TS, threadTs: HOME_ROOT_TS, cid: null },
      "the other alias's registered search tool resolves its own root",
    )
    assert.deepEqual(
      homeReplyLink,
      { host: "acmehome.slack.com", channel: HOME_CHANNEL, ts: HOME_REPLY_TS, threadTs: HOME_ROOT_TS, cid: HOME_CHANNEL },
      "the other alias's registered search reply links to its own root",
    )
    assert.equal(homeRoot.ts, homeRootLink.ts)
    assert.equal(homeReply.ts, homeReplyLink.ts)
    assert.equal(homeReply.thread_ts, homeRootLink.ts)
    const staleHomeSearch = await hostTool(state, "slack-acmehome_slack_search_public")
    const staleAcmeSearch = await hostTool(state, "slack-acme_slack_search_public")

    // Derive the intended viewer's thread identity from the exact link returned by the host-facing search tool.
    const threadKey = `slack-thread:${replyLink.channel}:${replyLink.threadTs}`
    const rawThread = (await invokeHostTool(state, sessionID, "slack-acme_slack_read_thread", {
      channel_id: replyLink.channel,
      message_ts: replyLink.threadTs,
      limit: 100,
    })) as {
      readonly output: {
        readonly messages: readonly { readonly ts: string; readonly thread_ts?: string; readonly permalink?: string; readonly text: string }[]
      }
    }
    assert.ok(
      rawThread.output.messages.some((message) => message.ts === UNLINKED_TS && message.thread_ts === undefined && message.permalink === undefined),
      "the provider thread result contains a genuine unlinked reply",
    )
    const thread = okOutput<ThreadReadPage>(
      await rpc(opened.host, opened.location, sessionID, "thread_read", {
        account: "acme",
        scope: { channels: [replyLink.channel] },
        fields: { thread: threadKey },
      }),
      "installed thread_read",
    )
    assertThreadPageIdentity(thread, {
      account: "acme",
      channel: replyLink.channel,
      owner: { id: "slack:U0AAANA001", label: "Ana Silva" },
      threadKey,
      events: [
        { ts: ROOT_TS, text: "Root queue migration notes", url: ACME_ROOT_URL, actorId: "slack:U0AAANA001", actorName: "Ana Silva", self: true, reply: false },
        { ts: REPLY_TS, text: "<@U0AAANA001> Reply in the public thread", url: ACME_REPLY_URL, actorId: "slack:U0AAKAI001", actorName: "Kai Mensah", self: false, reply: true },
        {
          ts: SECOND_TS,
          text: "<@U0AAANA001> Link with a contradictory conversation query",
          url: ACME_SECOND_URL,
          actorId: "slack:U0AAKAI001",
          actorName: "Kai Mensah",
          self: false,
          reply: true,
        },
        {
          ts: THIRD_TS,
          text: "<@U0AAANA001> Reply with no permalink supplied by search",
          url: ACME_THIRD_URL,
          actorId: "slack:U0AAKAI001",
          actorName: "Kai Mensah",
          self: false,
          reply: true,
        },
      ],
    })
    assert.equal(thread.events.some((event) => event.external_id === `${replyLink.channel}:${UNLINKED_TS}`), false)
    assert.deepEqual(state.mcpCalls.at(-1), {
      server: "slack-acme",
      alias: "acme",
      tool: "slack_read_thread",
      arguments: { channel_id: replyLink.channel, message_ts: replyLink.threadTs, limit: 100 },
    })

    // Exercise the other alias through the installed reader too, deriving its thread from its authoritative search reply URL.
    const homeThreadKey = `slack-thread:${homeReplyLink.channel}:${homeReplyLink.threadTs}`
    const rawHomeThread = (await invokeHostTool(state, sessionID, "slack-acmehome_slack_read_thread", {
      channel_id: homeReplyLink.channel,
      message_ts: homeReplyLink.threadTs,
      limit: 100,
    })) as {
      readonly output: {
        readonly messages: readonly {
          readonly ts: string
          readonly user: string
          readonly user_name: string
          readonly text: string
          readonly thread_ts?: string
          readonly permalink?: string
        }[]
      }
    }
    assert.deepEqual(
      rawHomeThread.output.messages,
      [
        { ts: HOME_ROOT_TS, user: "U0AAAHOME01", user_name: "Ana Home", text: "Home root" },
        { ts: HOME_REPLY_TS, user: "U0AAKAI001", user_name: "Kai Mensah", text: "Home reply", thread_ts: HOME_ROOT_TS },
      ],
      "the acmehome provider thread result contains the exact readable root and reply",
    )
    const homeThread = okOutput<ThreadReadPage>(
      await rpc(opened.host, opened.location, sessionID, "thread_read", {
        account: "acmehome",
        scope: { channels: [homeReplyLink.channel] },
        fields: { thread: homeThreadKey },
      }),
      "installed acmehome thread_read",
    )
    assertThreadPageIdentity(homeThread, {
      account: "acmehome",
      channel: HOME_CHANNEL,
      owner: { id: "slack:U0AAAHOME01", label: "Ana Home" },
      threadKey: homeThreadKey,
      events: [
        { ts: HOME_ROOT_TS, text: "Home root", url: HOME_ROOT_URL, actorId: "slack:U0AAAHOME01", actorName: "Ana Home", self: true, reply: false },
        { ts: HOME_REPLY_TS, text: "Home reply", url: HOME_REPLY_URL, actorId: "slack:U0AAKAI001", actorName: "Kai Mensah", self: false, reply: true },
      ],
    })
    assert.deepEqual(state.mcpCalls.at(-1), {
      server: "slack-acmehome",
      alias: "acmehome",
      tool: "slack_read_thread",
      arguments: { channel_id: HOME_CHANNEL, message_ts: HOME_ROOT_TS, limit: 100 },
    })

    // mentions_list is separate: it reads the viewer's mentions and repairs the contradictory cid on the second reply.
    const mentions = okOutput<{
      readonly owner: { readonly id: string; readonly label: string }
      readonly events: readonly {
        readonly source: string
        readonly account: string
        readonly external_id: string
        readonly kind: string
        readonly occurred_at: string
        readonly thread: string | null
        readonly actors: readonly { readonly role: string; readonly id: string; readonly name?: string; readonly self?: boolean }[]
        readonly title: string
        readonly text: string
        readonly url: string | null
        readonly labels: readonly string[]
        readonly ids?: Readonly<Record<string, string | number>>
        readonly hash: string
      }[]
    }>(
      await rpc(opened.host, opened.location, sessionID, "mentions_list", { account: "acme", source: "mentions", since: SINCE }),
      "installed mentions_list",
    )
    assert.deepEqual(mentions.owner, { id: "slack:U0AAANA001", label: "Ana Silva" }, "the mentions read runs as the intended workspace viewer")
    const searchCall = state.httpCalls.find((call) => call.alias === "acme" && call.method === "assistant.search.context")
    assert.ok(searchCall !== undefined)
    assert.equal(searchCall.params["query"], "<@U0AAANA001>", "the mentions query is the intended viewer's user id")
    assert.equal(mentions.events.length, 3)
    const mentionFields = (event: (typeof mentions.events)[number]) => ({
      source: event.source,
      account: event.account,
      external_id: event.external_id,
      kind: event.kind,
      occurred_at: event.occurred_at,
      thread: event.thread,
      actors: event.actors,
      title: event.title,
      text: event.text,
      url: event.url,
      labels: event.labels,
      ids: event.ids,
    })
    const expectedMentions = [
      {
        source: "mentions",
        account: "acme",
        external_id: `${ACME_CHANNEL}:${REPLY_TS}`,
        kind: "message",
        occurred_at: eventTime(REPLY_TS),
        thread: threadKey,
        actors: [{ role: "from", id: "slack:U0AAKAI001", name: "Kai Mensah" }],
        title: "<@U0AAANA001> Reply in the public thread",
        text: "<@U0AAANA001> Reply in the public thread",
        url: ACME_REPLY_URL,
        labels: ["mention", "channel", `channel:${ACME_CHANNEL}`, "thread-reply"],
        ids: { channel_id: ACME_CHANNEL, ts: REPLY_TS },
      },
      {
        source: "mentions",
        account: "acme",
        external_id: `${ACME_CHANNEL}:${SECOND_TS}`,
        kind: "message",
        occurred_at: eventTime(SECOND_TS),
        thread: threadKey,
        actors: [{ role: "from", id: "slack:U0AAKAI001", name: "Kai Mensah" }],
        title: "<@U0AAANA001> Link with a contradictory conversation query",
        text: "<@U0AAANA001> Link with a contradictory conversation query",
        url: ACME_SECOND_URL,
        labels: ["mention", "channel", `channel:${ACME_CHANNEL}`, "thread-reply"],
        ids: { channel_id: ACME_CHANNEL, ts: SECOND_TS },
      },
      {
        source: "mentions",
        account: "acme",
        external_id: `${ACME_CHANNEL}:${THIRD_TS}`,
        kind: "message",
        occurred_at: eventTime(THIRD_TS),
        thread: threadKey,
        actors: [{ role: "from", id: "slack:U0AAKAI001", name: "Kai Mensah" }],
        title: "<@U0AAANA001> Reply with no permalink supplied by search",
        text: "<@U0AAANA001> Reply with no permalink supplied by search",
        url: ACME_THIRD_URL,
        labels: ["mention", "channel", `channel:${ACME_CHANNEL}`, "thread-reply"],
        ids: { channel_id: ACME_CHANNEL, ts: THIRD_TS },
      },
    ] as const
    assert.deepEqual(
      mentions.events.map(mentionFields),
      expectedMentions,
      "valid links keep exact identities and fields, a contradictory cid is repaired and an absent link gets the verified workspace/channel/thread canonical link",
    )
    for (const event of mentions.events) assert.match(event.hash, /^sha256:[0-9a-f]{64}$/)
    const correctedLink = mentions.events[1]!.url
    const fallbackLink = mentions.events[2]!.url
    assert.equal(correctedLink, ACME_SECOND_URL)
    assert.equal(fallbackLink, ACME_THIRD_URL)
    const readableByUrl = new Map(thread.events.map((event) => [event.url, event]))
    assert.equal(readableByUrl.get(correctedLink)?.external_id, `${ACME_CHANNEL}:${SECOND_TS}`, "the corrected returned link opens its readable referenced reply")
    assert.equal(readableByUrl.get(fallbackLink)?.external_id, `${ACME_CHANNEL}:${THIRD_TS}`, "the absent-link fallback opens its readable referenced reply")

    const before = workspaceSnapshot(state)
    const writesBeforeControls = outboundWrites(state)
    assert.deepEqual(writesBeforeControls, [])
    const preview = okOutput<{ readonly planId: string; readonly output: { readonly account: string; readonly channel_id: string; readonly thread_ts: string } }>(
      await rpc(opened.host, opened.location, sessionID, "plan_reply", {
        account: "acme",
        permalink: searched.output.messages[1]!.permalink,
        text: "Open the searched public thread.",
      }),
      "installed plan_reply",
    )
    assert.equal(preview.output.account, "acme")
    assert.equal(preview.output.channel_id, replyLink.channel)
    assert.equal(preview.output.thread_ts, replyLink.threadTs)
    assert.deepEqual(workspaceSnapshot(state), before, "opening a permalink preview changes no workspace state")
    assert.deepEqual(outboundWrites(state), writesBeforeControls, "a reply preview sends no outbound write")
    assert.deepEqual(appliedEffects(state), [])

    const correctedPreview = okOutput<{ readonly planId: string; readonly output: { readonly account: string; readonly channel_id: string; readonly thread_ts: string } }>(
      await rpc(opened.host, opened.location, sessionID, "plan_reply", {
        account: "acme",
        permalink: correctedLink,
        text: "Open the corrected contradictory link as the intended viewer.",
      }),
      "installed plan_reply from the corrected mention link",
    )
    assert.equal(correctedPreview.output.account, "acme")
    assert.equal(correctedPreview.output.channel_id, ACME_CHANNEL)
    assert.equal(correctedPreview.output.thread_ts, ROOT_TS)
    assert.deepEqual(workspaceSnapshot(state), before, "the corrected link preview changes no workspace state")
    assert.deepEqual(outboundWrites(state), writesBeforeControls, "the corrected link preview sends no outbound write")
    assert.deepEqual(appliedEffects(state), [])

    const fallbackPreview = okOutput<{ readonly planId: string; readonly output: { readonly account: string; readonly channel_id: string; readonly thread_ts: string } }>(
      await rpc(opened.host, opened.location, sessionID, "plan_reply", {
        account: "acme",
        permalink: fallbackLink,
        text: "Open the absent-link fallback as the intended viewer.",
      }),
      "installed plan_reply from the absent-link fallback",
    )
    assert.equal(fallbackPreview.output.account, "acme")
    assert.equal(fallbackPreview.output.channel_id, ACME_CHANNEL)
    assert.equal(fallbackPreview.output.thread_ts, ROOT_TS)
    assert.deepEqual(workspaceSnapshot(state), before, "the absent-link fallback preview changes no workspace state")
    assert.deepEqual(outboundWrites(state), writesBeforeControls, "the absent-link fallback preview sends no outbound write")
    assert.deepEqual(appliedEffects(state), [])

    // Wrong alias, malformed URL, contradictory cid and another alias's thread are refused before any write or redirect.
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
    assert.deepEqual(outboundWrites(state), writesBeforeControls, "refused permalink openings send no outbound write")
    assert.deepEqual(appliedEffects(state), [])

    // The plugin's revoke commit reports advisory needs_auth status; under SDK 2.6.7 semantics that is an in-memory
    // report keyed by integration and connection identity. It does not withdraw the stored credential or make it unavailable.
    const expectedHomeConnection = hostConnection("acmehome")
    const expectedAcmeConnection = hostConnection("acme")
    const statusRequestsBefore = state.statusRequests.length
    const statusReportsBefore = state.statusReports.size
    const revokePreview = okOutput<{ readonly planId: string }>(
      await rpc(opened.host, opened.location, sessionID, "plan_revoke", { account: "acmehome" }),
      "installed plan_revoke",
    )
    const revokeResult = okOutput<{ readonly output: { readonly account: string; readonly revoked: boolean } }>(
      await rpc(opened.host, opened.location, sessionID, "revoke", { planId: revokePreview.planId }),
      "installed revoke",
    )
    assert.deepEqual(revokeResult.output, { account: "acmehome", revoked: true })
    assert.equal(state.statusRequests.length, statusRequestsBefore + 1)
    const expectedStatusReport = { status: "needs_auth", message: "Slack sign-in revoked for this workspace alias. Sign in again." }
    assert.deepEqual(
      state.statusRequests.at(-1),
      { integrationID: "slack-acmehome", connection: expectedHomeConnection, status: expectedStatusReport },
      "the plugin's status report names the exact integration and connection identity",
    )
    assert.equal(state.statusReports.size, statusReportsBefore + 1)
    assert.deepEqual(
      state.statusReports.get("slack-acmehome:credential:credential-acmehome"),
      { connection: expectedHomeConnection, status: expectedStatusReport },
      "the advisory status is stored under the exact integration and connection identity",
    )
    assert.equal(state.statusReports.has("slack-acmehome:credential:credential-acme"), false)
    assert.deepEqual(state.credentials.get("acmehome")?.connection, expectedHomeConnection)
    assert.deepEqual(state.credentials.get("acme")?.connection, expectedAcmeConnection)
    assert.equal(state.credentials.has("acmehome"), true, "an advisory report does not withdraw the stored credential")

    const writesBeforeAdvisory = outboundWrites(state)
    const effectsBeforeAdvisory = appliedEffects(state)
    const stateBeforeAdvisory = workspaceSnapshot(state)
    const advisoryHomeSearch = (await invokeHostTool(state, sessionID, "slack-acmehome_slack_search_public", { query: PUBLIC_SEARCH_QUERY })) as typeof homeSearch
    assert.deepEqual(advisoryHomeSearch.output, EXPECTED_HOME_SEARCH_OUTPUT, "advisory status alone leaves direct public search available")
    assert.deepEqual(state.mcpCalls.at(-1), {
      server: "slack-acmehome",
      alias: "acmehome",
      tool: "slack_search_public",
      arguments: { query: PUBLIC_SEARCH_QUERY },
    })
    const advisoryReplyPreview = okOutput<{ readonly planId: string; readonly output: { readonly account: string; readonly channel_id: string; readonly thread_ts: string } }>(
      await rpc(opened.host, opened.location, sessionID, "plan_reply", {
        account: "acmehome",
        permalink: HOME_REPLY_URL,
        text: "Advisory status only.",
      }),
      "installed plan_reply after advisory status",
    )
    assert.equal(advisoryReplyPreview.output.account, "acmehome")
    assert.equal(advisoryReplyPreview.output.channel_id, HOME_CHANNEL)
    assert.equal(advisoryReplyPreview.output.thread_ts, HOME_ROOT_TS)
    const advisoryHomeMentions = okOutput<{ readonly owner: { readonly id: string; readonly label: string }; readonly events: readonly unknown[] }>(
      await rpc(opened.host, opened.location, sessionID, "mentions_list", { account: "acmehome", source: "mentions", since: SINCE }),
      "installed mentions_list after advisory status",
    )
    assert.deepEqual(advisoryHomeMentions.owner, { id: "slack:U0AAAHOME01", label: "Ana Home" })
    assert.equal(advisoryHomeMentions.events.length, 0)
    assert.deepEqual(outboundWrites(state), writesBeforeAdvisory, "advisory status and available previews send no outbound write")
    assert.deepEqual(appliedEffects(state), effectsBeforeAdvisory)
    assert.deepEqual(workspaceSnapshot(state), stateBeforeAdvisory)

    // Distinct explicit external event: the host/provider sign-in disappears. This removes the synthetic stored credential;
    // it is not caused by, nor equivalent to, the plugin's advisory status report.
    const callsBeforeLoss = state.httpCalls.length
    const writesBeforeLoss = outboundWrites(state)
    const effectsBeforeLoss = appliedEffects(state)
    const stateBeforeLoss = workspaceSnapshot(state)
    loseHostProviderSignIn(state, "acmehome")
    assert.equal(state.credentials.has("acmehome"), false)
    assert.equal(state.credentials.has("acme"), true)
    assert.equal(state.statusReports.has("slack-acmehome:credential:credential-acmehome"), true, "the advisory report remains distinct from the external credential loss")
    const assertMissingHomeSignInRefused = async (tool: HostTool, activeSession: string, label: string): Promise<void> => {
      const mcpBefore = state.mcpCalls.length
      const httpBefore = state.httpCalls.length
      const effectsBefore = appliedEffects(state)
      const writesBefore = outboundWrites(state)
      await assert.rejects(
        () => invokeRegisteredHostTool(tool, activeSession, { query: PUBLIC_SEARCH_QUERY }),
        /NEEDS_SIGN_IN: synthetic Slack transport has no active connection for the acmehome account/,
        label,
      )
      assert.equal(state.mcpCalls.length, mcpBefore, `${label}: no synthetic MCP call`)
      assert.equal(state.httpCalls.length, httpBefore, `${label}: no Slack HTTP call or redirect`)
      assert.deepEqual(appliedEffects(state), effectsBefore)
      assert.deepEqual(outboundWrites(state), writesBefore)
    }
    await assertMissingHomeSignInRefused(staleHomeSearch, sessionID, "missing acmehome host sign-in stale raw search handle")
    await assertMissingHomeSignInRefused(await hostTool(state, "slack-acmehome_slack_search_public"), sessionID, "missing acmehome host sign-in fresh raw search handle")
    const missingReply = await rpc(opened.host, opened.location, sessionID, "plan_reply", {
      account: "acmehome",
      permalink: HOME_REPLY_URL,
      text: "Missing host sign-in.",
    })
    assert.equal(refusalCode(missingReply, "missing host sign-in plan_reply"), "NEEDS_SIGN_IN")
    assert.equal(state.httpCalls.length, callsBeforeLoss, "the missing-sign-in reply attempt makes no Slack request and does not redirect")
    const missingMentions = await rpc(opened.host, opened.location, sessionID, "mentions_list", {
      account: "acmehome",
      source: "mentions",
      since: SINCE,
    })
    assert.equal(refusalCode(missingMentions, "missing host sign-in mentions_list"), "NEEDS_SIGN_IN")
    assert.equal(state.httpCalls.length, callsBeforeLoss, "the missing-sign-in mentions attempt makes no Slack request and does not redirect")
    const staleAcmeSearchResult = (await invokeRegisteredHostTool(staleAcmeSearch, sessionID, { query: PUBLIC_SEARCH_QUERY })) as typeof searched
    assert.deepEqual(staleAcmeSearchResult.output, EXPECTED_ACME_SEARCH_OUTPUT, "the surviving alias's stale raw search handle returns its exact unmodified results")
    const liveMentions = okOutput<typeof mentions>(
      await rpc(opened.host, opened.location, sessionID, "mentions_list", { account: "acme", source: "mentions", since: SINCE }),
      "live sibling alias after missing acmehome host sign-in",
    )
    assert.deepEqual(liveMentions.owner, mentions.owner)
    assert.equal(liveMentions.events.length, 3, "the surviving sibling alias returns its exact nonempty results")
    assert.deepEqual(liveMentions.events, mentions.events, "every surviving sibling mention result is exact and unchanged")
    assert.deepEqual(liveMentions.events.map(mentionFields), expectedMentions)
    const liveSearch = (await invokeHostTool(state, sessionID, "slack-acme_slack_search_public", { query: PUBLIC_SEARCH_QUERY })) as typeof searched
    assert.deepEqual(liveSearch.output, EXPECTED_ACME_SEARCH_OUTPUT, "the surviving sibling alias's host-facing public search tool returns its exact unmodified root and reply results")
    assert.deepEqual(liveSearch.output, searched.output)
    assert.deepEqual(state.mcpCalls.at(-1), {
      server: "slack-acme",
      alias: "acme",
      tool: "slack_search_public",
      arguments: { query: PUBLIC_SEARCH_QUERY },
    })
    const callsAfterLoss = state.httpCalls.slice(callsBeforeLoss)
    assert.ok(callsAfterLoss.length > 0)
    assert.equal(callsAfterLoss.every((call) => call.alias === "acme"), true, "no request after missing sign-in uses or redirects to acmehome")
    assert.deepEqual(outboundWrites(state), writesBeforeLoss, "missing sign-in refusal and surviving reads send no outbound write")
    assert.deepEqual(appliedEffects(state), effectsBeforeLoss)
    assert.deepEqual(workspaceSnapshot(state), stateBeforeLoss, "missing sign-in refusal and surviving reads change no workspace state")

    // Reopen the real host over the same durable database and retained synthetic host store: the external credential
    // loss persists, in-memory advisory status clears, and the sibling alias stays isolated.
    await opened.host.close()
    opened = await openHost(work, state)
    const restartSession = await newSession(opened.host, opened.location, allow)
    await activate({ host: opened.host, sessionID: restartSession, state })
    assert.equal(state.activationError, undefined, "restart activation succeeds")
    assert.equal(state.credentials.has("acmehome"), false)
    assert.equal(state.credentials.has("acme"), true)
    assert.equal(state.statusReports.size, 0, "in-memory advisory status does not survive the host restart")
    const callsBeforeRestart = state.httpCalls.length
    await assertMissingHomeSignInRefused(staleHomeSearch, restartSession, "restarted missing acmehome host sign-in stale raw search handle")
    await assertMissingHomeSignInRefused(await hostTool(state, "slack-acmehome_slack_search_public"), restartSession, "restarted missing acmehome host sign-in fresh raw search handle")
    const restartedMissingReply = await rpc(opened.host, opened.location, restartSession, "plan_reply", {
      account: "acmehome",
      permalink: HOME_REPLY_URL,
      text: "Still missing host sign-in after restart.",
    })
    assert.equal(refusalCode(restartedMissingReply, "restarted missing host sign-in plan_reply"), "NEEDS_SIGN_IN")
    assert.equal(state.httpCalls.length, callsBeforeRestart, "the restarted missing-sign-in reply attempt makes no Slack request and does not redirect")
    const restartedMissingMentions = await rpc(opened.host, opened.location, restartSession, "mentions_list", {
      account: "acmehome",
      source: "mentions",
      since: SINCE,
    })
    assert.equal(refusalCode(restartedMissingMentions, "restarted missing host sign-in mentions_list"), "NEEDS_SIGN_IN")
    assert.equal(state.httpCalls.length, callsBeforeRestart, "the restarted missing-sign-in mentions attempt makes no Slack request and does not redirect")
    assert.equal(state.statusReports.size, 0, "refusal after restart does not rely on an advisory status report")
    const restartedLiveMentions = okOutput<typeof mentions>(
      await rpc(opened.host, opened.location, restartSession, "mentions_list", { account: "acme", source: "mentions", since: SINCE }),
      "live sibling alias after restarting with acmehome host sign-in missing",
    )
    assert.deepEqual(restartedLiveMentions.owner, mentions.owner)
    assert.equal(restartedLiveMentions.events.length, 3, "the restarted surviving sibling alias returns its exact nonempty results")
    assert.deepEqual(restartedLiveMentions.events, mentions.events, "every restarted surviving sibling mention result is exact and unchanged")
    assert.deepEqual(restartedLiveMentions.events.map(mentionFields), expectedMentions)
    const restartedLiveSearch = (await invokeHostTool(state, restartSession, "slack-acme_slack_search_public", { query: PUBLIC_SEARCH_QUERY })) as typeof searched
    assert.deepEqual(restartedLiveSearch.output, EXPECTED_ACME_SEARCH_OUTPUT, "the restarted surviving sibling alias's host-facing public search tool returns its exact unmodified root and reply results")
    assert.deepEqual(restartedLiveSearch.output, searched.output)
    assert.deepEqual(state.mcpCalls.at(-1), {
      server: "slack-acme",
      alias: "acme",
      tool: "slack_search_public",
      arguments: { query: PUBLIC_SEARCH_QUERY },
    })
    const callsAfterRestart = state.httpCalls.slice(callsBeforeRestart)
    assert.ok(callsAfterRestart.length > 0)
    assert.equal(callsAfterRestart.every((call) => call.alias === "acme"), true, "no request after restart uses or redirects to acmehome")
    assert.deepEqual(outboundWrites(state), writesBeforeLoss, "restart missing sign-in refusal and surviving reads send no outbound write")
    assert.deepEqual(appliedEffects(state), effectsBeforeLoss)
    assert.deepEqual(workspaceSnapshot(state), stateBeforeLoss, "restart missing sign-in refusal and surviving reads change no workspace state")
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
    const replyPermalink = ACME_REPLY_URL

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
    const writeFor = (entry: (typeof actionCases)[number]): WriteCall => ({
      alias: "acme",
      method: "chat.postMessage",
      params:
        entry.expectedThread === undefined
          ? { channel: ACME_CHANNEL, text: entry.expectedText }
          : { channel: ACME_CHANNEL, text: entry.expectedText, thread_ts: entry.expectedThread },
      target: ACME_CHANNEL,
      parent: entry.expectedThread ?? null,
      body: entry.expectedText,
    })
    const receiptFor = (entry: (typeof actionCases)[number], ts: string): Record<string, unknown> =>
      entry.name === "send"
        ? {
            account: "acme",
            to: ACME_CHANNEL,
            channel_id: ACME_CHANNEL,
            text: entry.expectedText,
            ts,
            permalink: `https://acme.slack.com/archives/${ACME_CHANNEL}/p${ts.replace(".", "")}`,
            trust: "untrusted",
          }
        : {
            account: "acme",
            channel_id: ACME_CHANNEL,
            thread_ts: ROOT_TS,
            text: entry.expectedText,
            ts,
            permalink: `https://acme.slack.com/archives/${ACME_CHANNEL}/p${ts.replace(".", "")}?thread_ts=${ROOT_TS}&cid=${ACME_CHANNEL}`,
            trust: "untrusted",
          }
    const effectFor = (entry: (typeof actionCases)[number]): AppliedEffect => ({
      operation: "chat.postMessage",
      account: "acme",
      target: ACME_CHANNEL,
      parent: entry.expectedThread ?? null,
      body: entry.expectedText,
    })

    for (const entry of actionCases) {
      const beforePreview = workspaceSnapshot(state)
      const writesBeforePreview = outboundWrites(state)
      const effectsBeforePreview = appliedEffects(state)
      const effectsLengthBeforePreview = state.effects.length
      const previewResult = await rpc(opened.host, opened.location, allowSession, entry.plan, entry.planInput)
      const preview = okOutput<{ readonly planId: string; readonly output: { readonly text: string } }>(previewResult, `${entry.plan} preview`)
      assert.equal(preview.output.text, entry.expectedText)
      assert.deepEqual(workspaceSnapshot(state), beforePreview, `${entry.name} preview changes no state`)
      assert.equal(state.effects.length, effectsLengthBeforePreview, `${entry.name} preview has no effect`)
      assert.deepEqual(appliedEffects(state), effectsBeforePreview)
      assert.deepEqual(outboundWrites(state), writesBeforePreview, `${entry.name} preview sends no outbound write`)

      // Decline the real host permission ask; zero outbound write and zero effect.
      const declinedSession = await newSession(opened.host, opened.location, askRules(entry.commit))
      const declinedPromise = rpc(opened.host, opened.location, declinedSession, entry.commit, { planId: preview.planId })
      const declinedRequest = await waitPermission(opened.host, opened.location, declinedSession, `slack.${entry.commit}`)
      await opened.host.permission.reply({ sessionID: declinedSession, requestID: declinedRequest.id, decision: "reject", message: "declined by installed evidence" })
      const declined = await declinedPromise
      assert.equal(refusalCode(declined, `${entry.name} declined ask`), "PERMISSION_DENIED")
      assert.equal(state.effects.length, effectsLengthBeforePreview, `${entry.name} decline writes nothing`)
      assert.deepEqual(appliedEffects(state), effectsBeforePreview)
      assert.deepEqual(outboundWrites(state), writesBeforePreview, `${entry.name} decline sends no outbound write`)
      assert.deepEqual(workspaceSnapshot(state), beforePreview)

      // Cancel while the real host permission ask is pending; zero outbound write and zero effect.
      const cancelledPreview = okOutput<{ readonly planId: string }>(
        await rpc(opened.host, opened.location, allowSession, entry.plan, entry.planInput),
        `${entry.plan} preview for cancellation`,
      )
      assert.deepEqual(outboundWrites(state), writesBeforePreview, `${entry.name} cancellation preview sends no outbound write`)
      assert.deepEqual(workspaceSnapshot(state), beforePreview)
      const cancelledSession = await newSession(opened.host, opened.location, askRules(entry.commit))
      const controller = new AbortController()
      const cancelledPromise = rpc(opened.host, opened.location, cancelledSession, entry.commit, { planId: cancelledPreview.planId }, { signal: controller.signal })
      const cancelledRequest = await waitPermission(opened.host, opened.location, cancelledSession, `slack.${entry.commit}`)
      assert.equal(cancelledRequest.action, `slack.${entry.commit}`)
      controller.abort()
      const cancelled = await cancelledPromise
      assert.equal(cancelled.ok, false, `${entry.name} cancellation refuses`)
      await new Promise((resolve) => setTimeout(resolve, 25))
      assert.equal(state.effects.length, effectsLengthBeforePreview, `${entry.name} cancellation writes nothing`)
      assert.deepEqual(appliedEffects(state), effectsBeforePreview)
      assert.deepEqual(outboundWrites(state), writesBeforePreview, `${entry.name} cancellation sends no outbound write`)
      assert.deepEqual(workspaceSnapshot(state), beforePreview)

      // Approved ask executes one exact outbound write and one exact applied effect.
      const approvedSession = await newSession(opened.host, opened.location, askRules(entry.commit))
      const beforeApproved = structuredClone(state.workspaces)
      const approvedPromise = rpc(opened.host, opened.location, approvedSession, entry.commit, { planId: preview.planId })
      const approvedRequest = await waitPermission(opened.host, opened.location, approvedSession, `slack.${entry.commit}`)
      await opened.host.permission.reply({ sessionID: approvedSession, requestID: approvedRequest.id, decision: "once" })
      const approved = okOutput<Record<string, unknown>>(await approvedPromise, `${entry.name} approved commit`)
      const expectedWritesAfterApproved = [...writesBeforePreview, writeFor(entry)]
      const expectedEffectsAfterApproved = [...effectsBeforePreview, effectFor(entry)]
      assert.deepEqual(outboundWrites(state), expectedWritesAfterApproved, `${entry.name} approved commit sends exactly one intended outbound write`)
      assert.equal(outboundWrites(state).length, writesBeforePreview.length + 1)
      assert.equal(state.effects.length, effectsLengthBeforePreview + 1, `${entry.name} approved commit has one effect`)
      assert.deepEqual(appliedEffects(state), expectedEffectsAfterApproved)
      const approvedEffect = state.effects.at(-1)!
      assert.equal(typeof approved["ts"], "string", `${entry.name} receipt carries its own timestamp`)
      if (typeof approved["ts"] !== "string") throw new Error(`${entry.name} receipt timestamp is missing`)
      const postedTs = approved["ts"]
      assert.match(postedTs, /^\d{10}\.\d{6}$/, `${entry.name} receipt timestamp is a Slack ts`)
      const expectedReceipt = receiptFor(entry, postedTs)
      assert.deepEqual(approved, expectedReceipt, `${entry.name} receipt is the exact independent response`)
      assert.deepEqual(approvedEffect, {
        operation: "chat.postMessage",
        account: "acme",
        target: ACME_CHANNEL,
        detail: { ts: postedTs, thread_ts: entry.expectedThread ?? null, text: entry.expectedText },
      })
      assert.deepEqual(
        state.workspaces.acme,
        expectedPostWorkspace(beforeApproved.acme, ACME_CHANNEL, entry.expectedText, postedTs, entry.expectedThread),
        `${entry.name} state delta is exactly the one intended message`,
      )
      assert.deepEqual(state.workspaces.acmehome, initialHome, `${entry.name} never redirects to the other workspace`)
      assert.equal(outboundWrites(state).some((write) => write.alias === "acmehome" || write.target === HOME_CHANNEL), false)

      const replayResult = await rpc(opened.host, opened.location, allowSession, entry.commit, { planId: preview.planId })
      const replay = okOutput<Record<string, unknown>>(replayResult, `${entry.name} replay`)
      assert.deepEqual(replay, expectedReceipt, `${entry.name} replay returns the full correct receipt`)
      assert.deepEqual(outboundWrites(state), expectedWritesAfterApproved, `${entry.name} replay sends no outbound write`)
      assert.equal(state.effects.length, effectsLengthBeforePreview + 1, `${entry.name} replay adds no effect`)
      assert.deepEqual(appliedEffects(state), expectedEffectsAfterApproved)
      assert.deepEqual(state.workspaces.acmehome, initialHome)
      approvedPlans.push({ name: entry.name, planId: preview.planId, receipt: expectedReceipt })

      // Lost provider response: Slack applies the write then the response is lost. Exact outbound write and effect, used once.
      const lostPreviewResult = await rpc(opened.host, opened.location, allowSession, entry.plan, entry.planInput)
      const lostPreview = okOutput<{ readonly planId: string; readonly output: { readonly text: string } }>(lostPreviewResult, `${entry.plan} preview for lost response`)
      assert.equal(lostPreview.output.text, entry.expectedText)
      assert.deepEqual(outboundWrites(state), expectedWritesAfterApproved, `${entry.name} lost-response preview sends no outbound write`)
      assert.deepEqual(appliedEffects(state), expectedEffectsAfterApproved)
      const beforeLost = structuredClone(state.workspaces)
      state.loseNext = { alias: "acme", method: "chat.postMessage" }
      const lostSession = await newSession(opened.host, opened.location, askRules(entry.commit))
      const lostPromise = rpc(opened.host, opened.location, lostSession, entry.commit, { planId: lostPreview.planId })
      const lostRequest = await waitPermission(opened.host, opened.location, lostSession, `slack.${entry.commit}`)
      await opened.host.permission.reply({ sessionID: lostSession, requestID: lostRequest.id, decision: "once" })
      const lost = await lostPromise
      assert.equal(refusalCode(lost, `${entry.name} lost response`), "UNAVAILABLE")
      const expectedWritesAfterLost = [...expectedWritesAfterApproved, writeFor(entry)]
      const expectedEffectsAfterLost = [...expectedEffectsAfterApproved, effectFor(entry)]
      assert.deepEqual(outboundWrites(state), expectedWritesAfterLost, `${entry.name} lost response sends exactly one attempted outbound write`)
      assert.equal(outboundWrites(state).length, writesBeforePreview.length + 2)
      assert.equal(state.effects.length, effectsLengthBeforePreview + 2, `${entry.name} lost response applied one effect`)
      assert.deepEqual(appliedEffects(state), expectedEffectsAfterLost)
      const lostEffect = state.effects.at(-1)!
      const lostTs = String(lostEffect.detail["ts"])
      assert.match(lostTs, /^\d{10}\.\d{6}$/, `${entry.name} lost response effect timestamp is a Slack ts`)
      assert.deepEqual(lostEffect, {
        operation: "chat.postMessage",
        account: "acme",
        target: ACME_CHANNEL,
        detail: { ts: lostTs, thread_ts: entry.expectedThread ?? null, text: lostPreview.output.text },
      })
      assert.deepEqual(
        state.workspaces.acme,
        expectedPostWorkspace(beforeLost.acme, ACME_CHANNEL, lostPreview.output.text, lostTs, entry.expectedThread),
        `${entry.name} lost response left exactly one applied message`,
      )
      assert.deepEqual(state.workspaces.acmehome, initialHome)
      const afterLost = workspaceSnapshot(state)
      const lostRetry = await rpc(opened.host, opened.location, allowSession, entry.commit, { planId: lostPreview.planId })
      assert.equal(refusalCode(lostRetry, `${entry.name} lost plan retry`), "PLAN_USED")
      assert.deepEqual(outboundWrites(state), expectedWritesAfterLost, `${entry.name} failed retry sends no outbound write`)
      assert.equal(state.effects.length, effectsLengthBeforePreview + 2, `${entry.name} retry does not duplicate the write`)
      assert.deepEqual(appliedEffects(state), expectedEffectsAfterLost)
      assert.deepEqual(workspaceSnapshot(state), afterLost)
      lostPlans.push({ name: entry.name, planId: lostPreview.planId })
    }

    const expectedFinalWrites = actionCases.flatMap((entry) => [writeFor(entry), writeFor(entry)])
    const expectedFinalEffects = actionCases.flatMap((entry) => [effectFor(entry), effectFor(entry)])
    assert.deepEqual(outboundWrites(state), expectedFinalWrites, "all previews, declines, cancellations, approvals, replays and lost responses produced exactly the four intended acme posts")
    assert.equal(outboundWrites(state).length, 4)
    assert.deepEqual(appliedEffects(state), expectedFinalEffects, "exactly four acme effects applied across send and reply")
    assert.equal(state.effects.length, 4)
    assert.deepEqual(state.workspaces.acmehome, initialHome)

    // Wrong alias write cannot redirect to the other workspace or the intended channel, and sends no outbound write.
    const writesBeforeWrong = outboundWrites(state)
    const effectsBeforeWrong = appliedEffects(state)
    const stateBeforeWrong = workspaceSnapshot(state)
    const wrongSend = await rpc(opened.host, opened.location, allowSession, "plan_send", {
      account: "acmehome",
      to: ACME_CHANNEL,
      text: "Wrong workspace target.",
    })
    assert.equal(refusalCode(wrongSend, "wrong alias plan_send"), "INPUT_INVALID")
    assert.deepEqual(outboundWrites(state), writesBeforeWrong, "the wrong alias write attempt sends no outbound write")
    assert.equal(outboundWrites(state).length, 4)
    assert.deepEqual(appliedEffects(state), effectsBeforeWrong)
    assert.equal(state.effects.length, 4)
    assert.deepEqual(workspaceSnapshot(state), stateBeforeWrong)
    assert.deepEqual(state.workspaces.acmehome, initialHome)
    assert.equal(outboundWrites(state).some((write) => write.alias === "acmehome" || write.target === HOME_CHANNEL), false)

    // Reopen the real host over the same durable database and execution journal: receipts replay and uncertain plans stay used.
    await opened.host.close()
    opened = await openHost(work, state)
    const reopenedSession = await newSession(opened.host, opened.location, allow)
    await activate({ host: opened.host, sessionID: reopenedSession, state })
    assert.equal(state.activationError, undefined, "reopen activation succeeds")
    const writesBeforeReopenReplay = outboundWrites(state)
    const effectsBeforeReopenReplay = appliedEffects(state)
    const stateBeforeReopenReplay = workspaceSnapshot(state)
    for (const entry of approvedPlans) {
      const replayResult = await rpc(opened.host, opened.location, reopenedSession, entry.name === "send" ? "send" : "reply", { planId: entry.planId })
      const replay = okOutput<Record<string, unknown>>(replayResult, `${entry.name} replay after reopen`)
      assert.deepEqual(replay, entry.receipt, `${entry.name} receipt survives reopening`)
    }
    for (const entry of lostPlans) {
      const retry = await rpc(opened.host, opened.location, reopenedSession, entry.name === "send" ? "send" : "reply", { planId: entry.planId })
      assert.equal(refusalCode(retry, `${entry.name} lost plan after reopen`), "PLAN_USED")
    }
    assert.deepEqual(outboundWrites(state), writesBeforeReopenReplay, "reopen replays and refusals send no outbound write")
    assert.deepEqual(outboundWrites(state), expectedFinalWrites)
    assert.equal(state.effects.length, 4, "reopen replay adds no effect")
    assert.deepEqual(appliedEffects(state), effectsBeforeReopenReplay)
    assert.deepEqual(workspaceSnapshot(state), stateBeforeReopenReplay)
    assert.deepEqual(state.workspaces.acmehome, initialHome, "reopen replay never redirects to the other workspace")
    assert.equal(outboundWrites(state).some((write) => write.alias === "acmehome" || write.target === HOME_CHANNEL), false)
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
    assert.deepEqual(state.httpCalls, [])
    assert.deepEqual(outboundWrites(state), [])
    assert.deepEqual(appliedEffects(state), [])
  } finally {
    if (opened !== undefined) await opened.host.close()
    if (previousXdg === undefined) delete process.env["XDG_DATA_HOME"]
    else process.env["XDG_DATA_HOME"] = previousXdg
    rmSync(work, { recursive: true, force: true })
  }
})
