/**
 * The plugin's refusals, in the contract's one form (contract §12): `CODE: What happened. Next step: What to do.`
 *
 * Every code is one the contract's table holds; the register maps a thrown `SourceError` to it and redacts both lines.
 * A failure never carries a credential: Slack's own error code is allowed, its answer is not.
 */
import type { Shortfall } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { SourceError, type ErrorCode } from "@we-the-rebel-alliance/plugin-contract/events"

/** What a refusal carries beside its sentence: a rate limit, and on `SCOPE_MISSING` the account and its shortfall. */
export interface FailureDetails {
  readonly retryAfterSec?: number
  readonly account?: string
  readonly shortfall?: Shortfall
  readonly needed?: string
  readonly providerCode?: string
}

/** A refusal with the contract's extra fields, which `refusalOf` and a host's read failure both read. */
export class RefusalError extends SourceError {
  readonly account?: string
  readonly shortfall?: Shortfall
  readonly needed?: string
  readonly providerCode?: string

  constructor(code: ErrorCode, what: string, next: string, details: FailureDetails = {}) {
    super({ code, what, next, ...(details.retryAfterSec === undefined ? {} : { retryAfterSec: details.retryAfterSec }) })
    if (details.account !== undefined) this.account = details.account
    if (details.shortfall !== undefined) this.shortfall = details.shortfall
    if (details.needed !== undefined) this.needed = details.needed
    if (details.providerCode !== undefined) this.providerCode = details.providerCode
  }
}

/** One refusal, from a contract code and two one-line sentences. */
export function failure(code: ErrorCode, what: string, next: string, extra: FailureDetails = {}): SourceError {
  return new RefusalError(code, what, next, extra)
}

/** The next step for an alias whose server has no usable sign-in. */
function signInNext(server: string): string {
  return `Open /mcps, choose ${server} and sign in, or run: opencode mcp auth ${server}`
}

/** An alias the plugin cannot act as: no server, no sign-in, or a sign-in OpenCode cannot resolve. */
export function needsSignIn(alias: string, server: string, action: string): SourceError {
  return failure("NEEDS_SIGN_IN", `${action} has no usable Slack sign-in for the account "${alias}" (${server})`, signInNext(server))
}

/** Slack asked the caller to slow down. */
export function rateLimited(action: string, retryAfterSec?: number): SourceError {
  return failure(
    "RATE_LIMITED",
    `Slack asked ${action} to slow down`,
    "Wait the time the failure names; retry a read only, and reconcile a write with Slack before any new plan.",
    retryAfterSec === undefined ? {} : { retryAfterSec },
  )
}

/** The next step for a missing scope, by who can allow it. */
function scopeNext(alias: string, scope: string, shortfall: Shortfall): string {
  switch (shortfall.fix) {
    case "sign_in":
      return `Sign in again${shortfall.signIn?.["access"] === "write" ? " with Read and write" : ""} and allow ${scope}.`
    case "settings":
      return `The plugin's options for the account "${alias}" do not ask for ${scope}: add it to accounts.${alias}.scopes and oauth.scopes, then sign in again.`
    case "provider_admin":
      return `The Slack app's administrator adds ${scope} from docs/slack-app-manifest.json, then sign in again.`
    case "none":
      return `Nothing allows ${scope} for the account "${alias}".`
  }
}

/** Slack refused a call for a scope the sign-in does not hold, with the account and the shortfall beside it. */
export function scopeMissing(alias: string, scope: string, shortfall: Shortfall): RefusalError {
  return new RefusalError("SCOPE_MISSING", `Slack refused the call: the sign-in lacks the scope ${scope}`, scopeNext(alias, scope, shortfall), {
    account: alias,
    shortfall,
    needed: scope,
    providerCode: "missing_scope",
  })
}
