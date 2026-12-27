/**
 * `accounts_list`: every signed-in Slack account, keyed by its OpenCode credential id.
 *
 * A plugin cannot name an MCP server's OAuth credential itself: OpenCode labels it, and the contract's `status` entry
 * has no field for its id. This read names each credential the alias's server holds, with the workspace and user names
 * Slack's `auth.test` returns, and marks the credential OpenCode uses for that server. A credential is resolved on its
 * own, so naming it never makes it active; an alias with no usable sign-in is left out and its state stays in `status`.
 */
import type { MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import { effectiveAuthMode } from "../options.ts"
import type { SignedInAccount } from "../provider/types.ts"
import type { HandlerContext } from "./index.ts"

const EMPTY_INPUT = { type: "object", properties: {}, additionalProperties: false } as const

const ACCOUNTS_SCHEMA = {
  type: "object",
  properties: {
    accounts: {
      type: "array",
      items: {
        type: "object",
        properties: {
          account: { type: "string", minLength: 1 },
          credentialID: { type: "string", minLength: 1 },
          teamId: { type: "string", minLength: 1 },
          team: { type: "string", minLength: 1 },
          userId: { type: "string", minLength: 1 },
          user: { type: "string", minLength: 1 },
          enterpriseId: { type: "string", minLength: 1 },
          active: { type: "boolean" },
        },
        required: ["account", "credentialID", "teamId", "userId", "active"],
        additionalProperties: false,
      },
    },
  },
  required: ["accounts"],
  additionalProperties: false,
} as const

/** The accounts handler: one `auth.test` per credential, without changing which one is active. */
export function accountsHandler(context: HandlerContext): MethodHandler {
  return {
    description: "Slack: list every signed-in account by alias, OpenCode credential id, workspace, user and active credential.",
    input: EMPTY_INPUT,
    output: ACCOUNTS_SCHEMA,
    async run(_input, call) {
      const accounts = []
      for (const profile of context.profiles) {
        const broker = effectiveAuthMode(context.options, profile.alias) === "broker"
        if (!broker && (await context.serverStatus?.(profile.alias).catch(() => undefined)) === "pending") continue
        let signedIn: readonly SignedInAccount[]
        try {
          signedIn = await context.provider.accounts(profile.alias, call.signal, call.sessionID)
        } catch {
          // An alias without a usable sign-in is `status`'s to report, not this list's to refuse.
          continue
        }
        for (const account of signedIn) {
          accounts.push({
            account: profile.alias,
            credentialID: account.credentialID,
            teamId: account.identity.teamId,
            ...(account.identity.teamName === undefined ? {} : { team: account.identity.teamName }),
            userId: account.identity.userId,
            ...(account.identity.userName === undefined ? {} : { user: account.identity.userName }),
            ...(account.identity.enterpriseId === undefined ? {} : { enterpriseId: account.identity.enterpriseId }),
            active: account.active,
          })
        }
      }
      return { accounts }
    },
  }
}
