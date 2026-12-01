/**
 * The handler table wired through the contract's own `register`, over a fake host context, so a test calls a method
 * the way an agent does: through its tool, with the register's input check, its plan store and the permission gate.
 *
 * The gate answers as the test says: `allow` stands for the person approving an ask. Nothing here talks to a network.
 */
import { register, type RegisterContext } from "@we-the-rebel-alliance/plugin-contract/register"
import { manifest } from "../../src/manifest.ts"
import type { SlackProvider } from "../../src/provider/types.ts"
import { handlersWith } from "./context.ts"

/** One tool as the register adds it. */
interface Tool {
  readonly name: string
  execute(input: unknown, context: unknown): Promise<{ readonly output: unknown; readonly content: string }>
}

/** A registered plugin whose tools a test calls by method name. */
export interface Registered {
  /** Call one method's tool, as an agent would; a refusal rejects with the contract's message. */
  call(method: string, input: Readonly<Record<string, unknown>>): Promise<unknown>
  /** Every permission the gate was asked for. */
  readonly asked: { readonly action: string; readonly resources: readonly string[] }[]
  dispose(): Promise<void>
}

/** Register the plugin's table over `provider`, with the gate answering `decision`. */
export async function registered(provider: SlackProvider, decision: "allow" | "deny" = "allow"): Promise<Registered> {
  const tools = new Map<string, Tool>()
  const asked: { action: string; resources: readonly string[] }[] = []
  const context = {
    options: { accounts: { work: {}, personal: {} } },
    agent: {
      transform: async () => ({ dispose: async () => undefined }),
      list: async () => ({ data: [] }),
      get: async () => ({ data: { permissions: [] } }),
    },
    tool: {
      transform: async (callback: (editor: unknown) => void) => {
        callback({ namespace: () => undefined, add: (tool: Tool) => void tools.set(tool.name, tool) })
        return { dispose: async () => undefined }
      },
    },
    session: { get: async () => ({ agent: "build", permissions: [] }) },
    permission: {
      assert: async (input: { readonly action: string; readonly resources: readonly string[] }) => {
        asked.push({ action: input.action, resources: input.resources })
        if (decision === "deny") throw new Error("the person rejected the call")
      },
      hook: async () => ({ dispose: async () => undefined }),
    },
    rpc: {
      register: async () => ({ events: { emit: async () => undefined }, dispose: async () => undefined }),
    },
  } as unknown as RegisterContext
  const registration = await register(context, manifest, handlersWith(provider))
  return {
    asked,
    async call(method, input) {
      const tool = tools.get(method)
      if (tool === undefined) throw new Error(`no tool ${method}: ${[...tools.keys()].join(", ")}`)
      const answer = await tool.execute(input, {
        sessionID: "ses_unit",
        agent: "build",
        messageID: "msg_unit",
        id: `call_${method}`,
        signal: new AbortController().signal,
        progress: async () => undefined,
      })
      return answer.output
    },
    dispose: () => registration.dispose(),
  }
}
