/**
 * `status` (contract §11): the plugin's identity, its host range, every account's state and owner, the agents whose
 * rules no longer match what the plugin generated, and one next step.
 *
 * `statusAnswer` builds the whole answer from what the handler already knows, so no state is kept between `register`
 * and this call. The same builder serves the `status` method and the `/slack` command, so the two cannot disagree.
 * A ready account carries a shortfall for each default scope its sign-in does not hold: the person's sign-in choice may
 * allow it (sign in again), this deployment's settings may not, or the Slack app's administrator must add it. Every
 * answer's account list also goes to the contract's account recorder, which writes one event for each alias whose
 * state changed since the last read (contract §19). The call's `traceparent` and `tracestate` travel with the record, so
 * an `account.*@1` event continues the host's trace instead of starting one.
 */
import { accountStatuses, redactReason, STATUS_SCHEMA, statusAnswer, type AccountSignal, type AccountTelemetryTrace, type Shortfall, type StatusAnswer } from "@we-the-rebel-alliance/plugin-contract/accounts"
import type { UnguardedAgentsResult } from "@we-the-rebel-alliance/plugin-contract/access"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import type { MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import type { SlackIdentity } from "../provider/types.ts"
import { effectiveOAuth } from "../options.ts"
import { policyOf, shortfallsFor } from "../scopes.ts"
import type { HandlerContext } from "./index.ts"

/** The contract's owner for a Slack sign-in: the user, with the workspace and grid as organisations. */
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

/** What a status read carries from its call: the abort signal, optional session id, and the W3C trace the account events continue. */
export interface StatusOptions {
  readonly signal?: AbortSignal
  readonly sessionID?: string
  readonly trace?: AccountTelemetryTrace
}

/** The status answer from the context and the unguarded-agent result, for the method and the command. */
export async function statusOf(context: HandlerContext, unguardedAgents: UnguardedAgentsResult, options: StatusOptions = {}): Promise<StatusAnswer> {
  const signals: Record<string, AccountSignal> = {}
  for (const profile of context.profiles) {
    try {
      const identity = await context.provider.identity(profile.alias, options.signal, options.sessionID)
      const offered = effectiveOAuth(context.options.oauth, context.options.aliasAuth[profile.alias]?.oauth, profile.alias).scopes
      const shortfalls = identity.scopes === undefined ? [] : [...shortfallsFor(policyOf(profile.profile, offered), identity.scopes)]
      if (identity.credentialRevision === undefined || identity.credentialRevision === "") {
        shortfalls.push({
          what: "Slack: use direct_list and direct_thread_read with a trusted credential revision (this sign-in path provides none)",
          fix: "none",
        })
      }
      signals[profile.alias] = {
        state: "ready",
        owner: ownerOf(identity),
        ...(shortfalls.length === 0 ? {} : { shortfalls }),
      }
    } catch (error) {
      if (error instanceof SourceError && error.code === "NEEDS_SIGN_IN") signals[profile.alias] = { state: "needs_sign_in" }
      else signals[profile.alias] = { state: "error", reason: redactReason(error instanceof Error ? error.message : String(error)) }
    }
  }
  const accounts = accountStatuses(context.profiles, signals)
  context.accountEvents.record(accounts, options.trace)
  return statusAnswer({
    manifest: context.manifest,
    version: context.version,
    hostVersion: context.hostVersion,
    accounts,
    problems: [...context.problems],
    unguardedAgents,
  })
}

/** What a shortfall's fix means for the `/slack` text. */
function fixText(shortfall: Shortfall): string {
  switch (shortfall.fix) {
    case "sign_in":
      return shortfall.signIn?.["access"] === "write" ? "sign in again with Read and write" : "sign in again"
    case "settings":
      return "this deployment's settings do not allow it"
    case "provider_admin":
      return "the Slack app's administrator can add it"
    case "none":
      return "nothing allows it for this account"
  }
}

/** The status answer as one message for `/slack`: the state, every alias and owner, and the next step. */
export function statusText(answer: StatusAnswer): string {
  const lines = [`Slack ${answer.version} on OpenCode ${answer.host.version}: ${answer.state}.`]
  for (const account of answer.accounts) {
    const names = account.owner === undefined ? [] : [account.owner.label, ...(account.owner.orgs ?? []).map((org) => org.label)]
    const owner = names.length === 0 ? "" : ` (${[...new Set(names)].join(", ")})`
    const reason = account.reason === undefined ? "" : `: ${account.reason}`
    lines.push(`- ${account.alias}: ${account.state}${owner}${reason}`)
    for (const shortfall of account.shortfalls ?? []) lines.push(`  - ${shortfall.what}: ${fixText(shortfall)}.`)
  }
  if (answer.unguardedAgents.length > 0) lines.push(`Agents without the generated rules: ${answer.unguardedAgents.join(", ")}.`)
  if (answer.nextStep !== null) lines.push(`Next step: ${answer.nextStep}`)
  return lines.join("\n")
}

const EMPTY_INPUT = { type: "object", properties: {}, additionalProperties: false } as const

/** The status handler: one probe-like `auth.test` per alias, then the contract's answer. */
export function statusHandler(context: HandlerContext): MethodHandler {
  return {
    description: "Slack: read plugin status, host range, each account alias with owner, shortfalls and next step.",
    input: EMPTY_INPUT,
    output: STATUS_SCHEMA,
    async run(_input, call) {
      return statusOf(context, await call.unguardedAgents(), {
        signal: call.signal,
        sessionID: call.sessionID,
        trace: { traceparent: call.traceparent, ...(call.tracestate === undefined ? {} : { tracestate: call.tracestate }) },
      })
    },
  }
}
