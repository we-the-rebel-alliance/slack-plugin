/**
 * `plan_revoke` and `revoke`: per-alias revocation of cached broker tokens and MCP OAuth connection state,
 * without touching `slack-app` or any other workspace alias.
 */
import { COMMIT_INPUT, type MethodCall, type MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import { failure } from "../errors.ts"
import type { HandlerContext } from "./index.ts"
import { PLAN_BINDING_PROPERTIES, planBinding, verifyPlanPrincipal } from "./principal.ts"

const EMPTY_INPUT = { type: "object", properties: {}, additionalProperties: false } as const

const REVOKE_RESULT = {
  type: "object",
  properties: {
    account: { type: "string" },
    revoked: { type: "boolean" },
  },
  required: ["account", "revoked"],
  additionalProperties: false,
} as const

const REVOKE_OUTPUT = {
  type: "object",
  properties: {
    output: REVOKE_RESULT,
    trust: { type: "string", enum: ["untrusted"] },
  },
  required: ["output", "trust"],
  additionalProperties: false,
} as const

const PLAN_ANSWER = {
  type: "object",
  properties: {
    method: { type: "string", enum: ["revoke"] },
    output: REVOKE_RESULT,
    changes: { type: "array", maxItems: 20, items: { type: "string", minLength: 1, maxLength: 500 } },
    cost: { type: "string" },
    trust: { type: "string", enum: ["untrusted"] },
    ...PLAN_BINDING_PROPERTIES,
  },
  required: ["method", "output", "changes", "cost", "trust", "team", "author"],
  additionalProperties: false,
} as const

/** Preview revoking one Slack workspace alias. */
export function planRevokeHandler(context: HandlerContext): MethodHandler {
  return {
    description: "Slack: preview revoking the sign-in state for one alias after verifying its workspace and Slack user.",
    input: EMPTY_INPUT,
    output: PLAN_ANSWER,
    async run(_input, call: MethodCall) {
      const principal = await planBinding(context, call)
      return {
        method: "revoke",
        output: { account: call.account, revoked: true },
        changes: [`Revoke the Slack sign-in state for account "${call.account}" only.`],
        cost: "Revoking local sign-in state is free.",
        trust: "untrusted" as const,
        team: principal.team,
        author: principal.author,
      }
    },
  }
}

/** Commit revoking one Slack workspace alias: clears broker token cache and marks that alias's connection as needing sign-in. */
export function revokeHandler(context: HandlerContext): MethodHandler {
  return {
    description: "Slack: commit a plan_revoke to revoke the sign-in state for one alias, using only its planId.",
    input: COMMIT_INPUT,
    output: REVOKE_OUTPUT,
    async run(_input, call: MethodCall) {
      const plan = typeof call.plan === "object" && call.plan !== null && !Array.isArray(call.plan) ? (call.plan as Record<string, unknown>) : {}
      const output = typeof plan["output"] === "object" && plan["output"] !== null && !Array.isArray(plan["output"]) ? (plan["output"] as Record<string, unknown>) : {}
      if (plan["method"] !== "revoke" || output["account"] !== call.account) {
        throw failure("PLAN_INVALID", "the stored plan is not the preview plan_revoke answered", "Plan the revoke again, then commit the new planId.")
      }
      await verifyPlanPrincipal(context, call, plan, "revoke", "revoke")
      await context.revokeAccount?.(call.account, call.signal)
      return { output: { account: call.account, revoked: true }, trust: "untrusted" as const }
    },
  }
}
