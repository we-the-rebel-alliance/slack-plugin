/**
 * The handler table wired through the contract's own `register`, over a fake host context, so a test calls a method
 * the way an agent does: through its tool or the typed RPC, with the register's input check, its plan store and the
 * permission gate.
 *
 * The gate answers as the test says: `allow` stands for the person approving an ask. Nothing here talks to a network.
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createMcpActionAllowance, register, type McpActionAllowance, type RegisterContext } from "@we-the-rebel-alliance/plugin-contract/register"
import { evaluate, type PermissionRule } from "@we-the-rebel-alliance/plugin-contract/access"
import { manifest } from "../../src/manifest.ts"
import { createConversationCache, type ConversationCache } from "../../src/handlers/conversations.ts"
import type { SlackProvider } from "../../src/provider/types.ts"
import { mcpRoutesFor } from "../../src/mcp-routes.ts"
import { handlersWith } from "./context.ts"

/** One tool as the register adds it. */
interface Tool {
  readonly name: string
  execute(input: unknown, context: unknown): Promise<{ readonly output: unknown; readonly content: string }>
}

type RpcHandler = (input: unknown, context: unknown) => Promise<unknown>

/** What a test can vary about the fake host it registers against. */
export interface RegisterOptions {
  /** Agent and session rules the RPC door evaluates. Omitted: the contract's default `ask`. */
  readonly rules?: readonly PermissionRule[]
  /** Return true to reject the host permission gate for that action, as a person declining an ask does. */
  readonly denyWhen?: (input: { readonly action: string; readonly resources: readonly string[] }) => boolean
  /** A durable execution journal path, so a test can register again over the same journal as a restart. */
  readonly executionPath?: string
  /** Optional per-alias revoke hook, passed to the handlers. */
  readonly revokeAccount?: (alias: string, signal?: AbortSignal) => Promise<void>
  /** Optional per-alias MCP server status, passed to the handlers. */
  readonly serverStatus?: (alias: string) => Promise<string | undefined>
}

interface GuardEvent {
  readonly sessionID?: string | undefined
  readonly agent?: string | undefined
  readonly action: string
  readonly resources?: readonly string[] | undefined
  readonly metadata?: Record<string, unknown> | undefined
  readonly source?: { readonly type: "tool"; readonly messageID: string; readonly id: string } | undefined
  effect: "allow" | "deny" | "ask"
  message?: string | undefined
}

/** A registered plugin whose tools and RPC a test calls by method name. */
export interface Registered {
  /** Call one method's tool, as an agent would; a refusal rejects with the contract's message. */
  call(method: string, input: Readonly<Record<string, unknown>>, callOptions?: { readonly signal?: AbortSignal }): Promise<unknown>
  /** Call one method over RPC, as an app or script does; a refusal rejects with the contract's data. */
  callRpc(
    method: string,
    input: Readonly<Record<string, unknown>>,
    envelope?: Readonly<Record<string, unknown>>,
    callOptions?: { readonly signal?: AbortSignal },
  ): Promise<unknown>
  /** Every permission the gate was asked for, with its metadata and save offer when present. */
  readonly asked: { readonly action: string; readonly resources: readonly string[]; readonly metadata?: unknown; readonly save?: unknown }[]
  readonly allowance: McpActionAllowance
  readonly conversations: ConversationCache
  evaluate(event: GuardEvent): Promise<void>
  dispose(): Promise<void>
}

/** Register the plugin's table over `provider`, with the gate answering `decision`. */
export async function registered(provider: SlackProvider, decision: "allow" | "deny" = "allow", options: RegisterOptions = {}): Promise<Registered> {
  const tools = new Map<string, Tool>()
  let rpcHandlers: Record<string, RpcHandler> = {}
  const asked: { readonly action: string; readonly resources: readonly string[]; readonly metadata?: unknown; readonly save?: unknown }[] = []
  const evaluateHooks: ((event: GuardEvent) => void | Promise<void>)[] = []
  const allowance = createMcpActionAllowance({ plugin: manifest.plugin.name, aliases: ["work", "personal"], manifest, routes: mcpRoutesFor(["work", "personal"]) })
  const rules = options.rules ?? []
  const context = {
    options: { accounts: { work: {}, personal: {} } },
    agent: {
      transform: async () => ({ dispose: async () => undefined }),
      list: async () => ({ data: [] }),
      get: async () => ({ data: { permissions: rules } }),
    },
    tool: {
      transform: async (callback: (editor: unknown) => void) => {
        callback({ namespace: () => undefined, add: (tool: Tool) => void tools.set(tool.name, tool), list: () => [], update: () => undefined })
        return { dispose: async () => undefined }
      },
    },
    session: { get: async () => ({ agent: "build", permissions: rules }) },
    permission: {
      assert: async (input: { readonly action: string; readonly resources: readonly string[]; readonly metadata?: unknown; readonly save?: unknown }) => {
        asked.push({
          action: input.action,
          resources: input.resources,
          ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
          ...(input.save === undefined ? {} : { save: input.save }),
        })
        if (decision === "deny") throw new Error("the person rejected the call")
        if (options.denyWhen?.(input) === true) throw new Error("the person rejected the call")
        if (rules.length > 0 && input.resources.some((resource) => evaluate(rules, input.action, resource) === "deny")) {
          throw new Error("the host denied the call")
        }
      },
      hook: async (name: "evaluate", callback: (event: GuardEvent) => void | Promise<void>) => {
        if (name === "evaluate") evaluateHooks.push(callback)
        return { dispose: async () => undefined }
      },
    },
    rpc: {
      register: async (_definition: unknown, handlers: Record<string, RpcHandler>) => {
        rpcHandlers = handlers
        return { events: { emit: async () => undefined }, dispose: async () => undefined }
      },
    },
  } as unknown as RegisterContext
  const conversations = createConversationCache()
  const wrappedProvider: SlackProvider = {
    ...provider,
    async conversation(alias, id, signal, sessionID) {
      const found = await provider.conversation(alias, id, signal, sessionID)
      conversations.remember(alias, sessionID, found)
      return found
    },
  }
  const directory = options.executionPath === undefined ? mkdtempSync(join(tmpdir(), "slack-register-")) : undefined
  const executionPath = options.executionPath ?? join(directory!, "execution.sqlite")
  const registration = await register(
    context,
    manifest,
    handlersWith(wrappedProvider, [], undefined, undefined, undefined, options.revokeAccount, undefined, conversations, options.serverStatus),
    {
      execution: { path: executionPath },
      mcpGuard: allowance,
    },
  )
  const toolContext = (id: string, signal?: AbortSignal) => ({
    sessionID: "ses_unit",
    agent: "build",
    messageID: "msg_unit",
    id,
    signal: signal ?? new AbortController().signal,
    progress: async () => undefined,
  })
  return {
    asked,
    allowance,
    conversations,
    async evaluate(event) {
      for (const hook of evaluateHooks) await hook(event)
    },
    async call(method, input, callOptions = {}) {
      const tool = tools.get(method)
      if (tool === undefined) throw new Error(`no tool ${method}: ${[...tools.keys()].join(", ")}`)
      const answer = await tool.execute(input, toolContext(`call_${method}`, callOptions.signal))
      return answer.output
    },
    async callRpc(method, input, envelope = {}, callOptions = {}) {
      const handler = rpcHandlers[method]
      if (handler === undefined) throw new Error(`no RPC method ${method}: ${Object.keys(rpcHandlers).join(", ")}`)
      return handler({ sessionID: "ses_unit", input, ...envelope }, {
        signal: callOptions.signal ?? new AbortController().signal,
        error: (_type: "failed", message: string, data: unknown) => {
          const failure = new Error(message)
          Object.assign(failure, { data })
          throw failure
        },
      })
    },
    dispose: async () => {
      await registration.dispose()
      if (directory !== undefined) rmSync(directory, { recursive: true, force: true })
    },
  }
}
