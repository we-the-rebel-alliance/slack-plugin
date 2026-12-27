/**
 * Every write plan binds the exact verified Slack workspace and signed-in Slack user that previewed it.
 *
 * A preview reads `auth.test` and stores the workspace id and user id in its private plan fields. The commit reads
 * `auth.test` again and refuses unless both still match, so signing in again on the same alias as another user in the
 * same workspace cannot execute the earlier plan.
 */
import { createHash } from "node:crypto"
import type { MethodCall } from "@we-the-rebel-alliance/plugin-contract/register"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { failure } from "../errors.ts"
import type { SlackIdentity } from "../provider/types.ts"
import type { HandlerContext } from "./index.ts"

/** A workspace id, `T…`, or a grid organisation's `E…`. */
const TEAM_ID = /^[TE][A-Z0-9]{2,20}$/
/** A Slack user id, `U…` or `W…`. */
const USER_ID = /^[UW][A-Z0-9]{2,20}$/

/** The plan fields that bind an action to the verified workspace and Slack user. */
export const PLAN_BINDING_PROPERTIES: Readonly<Record<string, JsonSchema>> = {
  team: { type: "string", description: "The verified Slack workspace the plan is bound to; the commit checks the account is still signed in there" },
  author: { type: "string", description: "The verified Slack user the plan is bound to; the commit checks the account is still signed in as that user" },
}

/** The workspace id and user id a plan binds. */
export interface PlanPrincipal {
  readonly team: string
  readonly author: string
}

/** A short hash binding cursors to both the verified Slack workspace (`teamId`) and user (`userId`). */
export function ownerDigest(identity: Pick<SlackIdentity, "teamId" | "userId">): string {
  if (!TEAM_ID.test(identity.teamId) || !USER_ID.test(identity.userId)) {
    throw failure("UNAVAILABLE", "Slack auth.test returned malformed teamId or userId", "Sign in again and retry.")
  }
  return createHash("sha256").update(`${identity.teamId}:${identity.userId}`).digest("hex").slice(0, 16)
}

/** The verified workspace and user of `identity`, or a refusal when Slack did not give usable ids. */
export function principalOf(identity: SlackIdentity, account: string): PlanPrincipal {
  if (!TEAM_ID.test(identity.teamId) || !USER_ID.test(identity.userId)) {
    throw failure(
      "UNAVAILABLE",
      `Slack's auth.test did not return a workspace and signed-in user for the account "${account}"`,
      "Read the plugin's status and sign in again.",
    )
  }
  return { team: identity.teamId, author: identity.userId }
}

/** Read Slack's verified identity and bind its exact workspace and user to a write preview. */
export async function planBinding(context: HandlerContext, call: MethodCall): Promise<PlanPrincipal> {
  const identity = await context.provider.identity(call.account, call.signal, call.sessionID)
  return principalOf(identity, call.account)
}

/** Require an already-fetched identity to match the exact workspace and user bound in `plan`. */
export function checkPlanPrincipal(
  identity: SlackIdentity,
  plan: Readonly<Record<string, unknown>>,
  method: string,
  call: MethodCall,
  subject: string = "change",
): void {
  const team = plan["team"]
  const author = plan["author"]
  if (typeof team !== "string" || !TEAM_ID.test(team) || typeof author !== "string" || !USER_ID.test(author)) {
    throw failure(
      "PLAN_INVALID",
      `the stored plan is not the preview plan_${method} answered for this account: it carries no verified Slack workspace and user`,
      "Plan the change again, then commit the new planId.",
    )
  }
  const current = principalOf(identity, call.account)
  if (current.team !== team) {
    throw failure(
      "ACCOUNT_MISMATCH",
      `the ${subject} was planned in the Slack workspace ${team}, and the account "${call.account}" is signed in to ${current.team}`,
      "Plan it again from the account that should make it.",
    )
  }
  if (current.author !== author) {
    throw failure(
      "PERMISSION_DENIED",
      "the account is now signed in as another Slack user than the one who made the plan",
      "Sign in again as the Slack user who made the plan, or plan the change again.",
    )
  }
}

/** Re-read Slack's identity at commit and require the same exact workspace and user as the preview. */
export async function verifyPlanPrincipal(
  context: HandlerContext,
  call: MethodCall,
  plan: Readonly<Record<string, unknown>>,
  method: string,
  subject: string = "change",
): Promise<SlackIdentity> {
  const identity = await context.provider.identity(call.account, call.signal, call.sessionID)
  checkPlanPrincipal(identity, plan, method, call, subject)
  return identity
}
