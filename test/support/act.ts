/**
 * The contract's `act` door over the plugin's handlers: a host whose RPC call runs the handler and answers what the
 * register's plan door answers, so a test proves a declared action's preview keeps the contract's checks (its input
 * schema, its output schema and the confirm screen's `reaches` and `changes`).
 */
import { act, type ActHost, type ActOutcome } from "@we-the-rebel-alliance/plugin-contract/act"
import { manifestHash } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { manifest, packageName, version } from "../../src/manifest.ts"
import type { SlackProvider } from "../../src/provider/types.ts"
import { callFor, handlersWith } from "./context.ts"

/** The public plan fields the register answers, beside the planId it mints. */
const PLAN_FIELDS = ["method", "output", "reaches", "changes", "cost", "trust"] as const

/** Preview one declared action through `act`, as `account`, with the host calling the handlers over `provider`. */
export async function actPreview(provider: SlackProvider, action: string, input: Readonly<Record<string, unknown>>, account = "work"): Promise<ActOutcome & { readonly called: readonly string[] }> {
  const table = handlersWith(provider)
  const called: string[] = []
  const host: ActHost = {
    openSession: async () => ({ sessionID: "ses_act", close: async () => undefined }),
    status: async () => table["status"]!.run({}, callFor("default")),
    call: async (request: { readonly method: string; readonly input: Readonly<Record<string, unknown>> }) => {
      called.push(request.method)
      const { account: alias, ...rest } = request.input
      const answer = (await table[request.method]!.run(rest, callFor(typeof alias === "string" ? alias : account))) as Record<string, unknown>
      return { planId: "plan_act_1", ...Object.fromEntries(PLAN_FIELDS.filter((field) => Object.hasOwn(answer, field)).map((field) => [field, answer[field]])) }
    },
  } as unknown as ActHost
  const hash = manifestHash(manifest)
  const outcome = await act(host, {
    installed: { package: packageName, version, directory: ".", manifest, hash },
    action,
    grant: { consumer: "consumer:test", action, account, manifestHash: hash },
    consumer: "consumer:test",
    phase: "preview",
    input,
  })
  return { ...outcome, called }
}
