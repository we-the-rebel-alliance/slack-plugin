/**
 * `status` (contract §11): the plugin's identity, its host range, every account's state and owner, the agents whose
 * rules no longer match what the plugin generated, and one next step.
 *
 * `statusAnswer` builds the whole answer from what the handler already knows, so no state is kept between `register`
 * and this call. The same builder serves the `status` method and the `/slack` command, so the two cannot disagree.
 * An account whose sign-in lacks a default scope is an error with the scopes it lacks, because the write those scopes
 * carry is a capability the agent looks for and finds absent. Every answer's account list also goes to the contract's
 * account recorder, which writes one event for each alias whose state changed since the last read (contract §19).
 */
import { accountStatuses, redactReason, STATUS_SCHEMA, statusAnswer, type AccountSignal, type StatusAnswer } from "@we-the-rebel-alliance/plugin-contract/accounts"
import type { UnguardedAgentsResult } from "@we-the-rebel-alliance/plugin-contract/access"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import type { MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import { scopesOf } from "../accounts.ts"
import { DEFAULT_SCOPES } from "../defaults.ts"
import type { SlackIdentity } from "../provider/types.ts"
import type { HandlerContext } from "./index.ts"

/** The contract's owner for a Slack sign-in: the user, with the workspace and grid as organizations. */
export function ownerOf(identity: SlackIdentity): {
  readonly id: string
  readonly label: string
  readonly orgs: readonly { readonly id: string; readonly label: string }[]
} {
  return {
    id: `slack:${identity.userId}`,
    label: identity.userName ?? identity.userId,
    orgs: [
      { id: `slack-team:${identity.teamId}`, label: identity.teamName ?? identity.teamId },
      ...(identity.enterpriseId === undefined ? [] : [{ id: `slack-enterprise:${identity.enterpriseId}`, label: identity.enterpriseName ?? identity.enterpriseId }]),
    ],
  }
}

/** The status answer from the context and the unguarded-agent result, for the method and the command. */
export async function statusOf(context: HandlerContext, unguardedAgents: UnguardedAgentsResult, signal?: AbortSignal): Promise<StatusAnswer> {
  const signals: Record<string, AccountSignal> = {}
  const missingAnywhere: string[] = []
  for (const profile of context.profiles) {
    try {
      const identity = await context.provider.identity(profile.alias, signal)
      const missing = missingScopes(scopesOf(profile.profile, context.options.oauth.scopes), identity.scopes)
      if (missing.length === 0) {
        signals[profile.alias] = { state: "ready", owner: ownerOf(identity) }
      } else {
        missingAnywhere.push(...missing)
        const what = missing.length === 1 ? `the default scope ${missing[0]}` : `the default scopes ${missing.join(", ")}`
        signals[profile.alias] = { state: "error", owner: ownerOf(identity), reason: `The sign-in lacks ${what}.` }
      }
    } catch (error) {
      if (error instanceof SourceError && error.code === "NEEDS_SIGN_IN") signals[profile.alias] = { state: "needs_sign_in" }
      else signals[profile.alias] = { state: "error", reason: redactReason(error instanceof Error ? error.message : String(error)) }
    }
  }
  const accounts = accountStatuses(context.profiles, signals)
  context.accountEvents.record(accounts)
  return statusAnswer({
    manifest: context.manifest,
    version: context.version,
    hostVersion: context.hostVersion,
    accounts,
    problems: [...context.problems, ...(missingAnywhere.length === 0 ? [] : [scopeStep(missingAnywhere)])],
    unguardedAgents,
  })
}

/** The default scopes a sign-in was asked for and does not hold; none when Slack named no scopes in its answer. */
export function missingScopes(requested: readonly string[], granted: readonly string[] | undefined): readonly string[] {
  if (granted === undefined) return []
  const held = new Set(granted)
  return DEFAULT_SCOPES.filter((scope) => requested.includes(scope) && !held.has(scope))
}

/** The one step for the default scopes a sign-in lacks: they were asked for, so signing in again grants them. */
function scopeStep(missing: readonly string[]): string {
  const creates = missing.includes("channels:write") || missing.includes("groups:write")
  return creates
    ? "Sign in again to let the agent create channels and invite people. If they stay missing, the app's administrator adds them from docs/slack-app-manifest.json."
    : "Sign in again so the agent has every scope this plugin asks for. If one stays missing, the app's administrator adds it from docs/slack-app-manifest.json."
}

/** The status answer as one message for `/slack`: the state, every alias and owner, and the next step. */
export function statusText(answer: StatusAnswer): string {
  const lines = [`Slack ${answer.version} on OpenCode ${answer.host.version}: ${answer.state}.`]
  for (const account of answer.accounts) {
    const names = account.owner === undefined ? [] : [account.owner.label, ...(account.owner.orgs ?? []).map((org) => org.label)]
    const owner = names.length === 0 ? "" : ` (${[...new Set(names)].join(", ")})`
    const reason = account.reason === undefined ? "" : ` — ${account.reason}`
    lines.push(`- ${account.alias}: ${account.state}${owner}${reason}`)
  }
  if (answer.unguardedAgents.length > 0) lines.push(`Agents without the generated rules: ${answer.unguardedAgents.join(", ")}.`)
  if (answer.nextStep !== null) lines.push(`Next step: ${answer.nextStep}`)
  return lines.join("\n")
}

const EMPTY_INPUT = { type: "object", properties: {}, additionalProperties: false } as const

/** The status handler: one probe-like `auth.test` per alias, then the contract's answer. */
export function statusHandler(context: HandlerContext): MethodHandler {
  return {
    description: "Read the Slack plugin's state: its host range, every account alias with its owner and any default scopes its sign-in lacks, and the next step when one is not ready.",
    input: EMPTY_INPUT,
    output: STATUS_SCHEMA,
    async run(_input, call) {
      return statusOf(context, await call.unguardedAgents(), call.signal)
    },
  }
}
