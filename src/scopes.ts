/**
 * The person's sign-in choice, what it asks Slack for, and what a sign-in cannot do yet.
 *
 * The profile's `access` is the person's choice: `read` asks only the read scopes, and `write` asks the read and write
 * scopes. The plugin's `oauth.scopes` and the alias's own `scopes` are the ceiling, never the grant: a sign-in asks only
 * for what the choice and the ceiling both allow. A write scope outside `oauth.scopes` is one the Slack app does not
 * offer, so its shortfall's fix is `provider_admin`; a scope outside the alias's own list is one the host narrowed, so
 * its fix is `settings`; a scope the sign-in was asked for but does not hold is `sign_in`, with the choice that would
 * allow it.
 */
import type { Shortfall } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { ACCESS_SCOPES, DEFAULT_SCOPES, SIGN_IN_ACCESS, WRITE_SCOPES, type SlackAccess } from "./defaults.ts"
import { scopeListProblem } from "./options.ts"

/** One alias's scope policy: the person's choice, what the app offers, and the alias's own ceiling. */
export interface ScopePolicy {
  readonly access: SlackAccess
  readonly offered: readonly string[]
  readonly ceiling: readonly string[]
}

/** What each scope lets a person do, in their words, for a shortfall. */
const SCOPE_NEEDS: Readonly<Record<string, string>> = {
  "channels:history": "read public channel messages",
  "channels:read": "list public channels",
  "channels:write": "create a public channel and invite people",
  "chat:write": "post, reply and delete messages",
  "files:write": "share files",
  "groups:history": "read private channel messages",
  "groups:read": "list private channels",
  "groups:write": "create a private channel and invite people",
  "im:history": "read direct messages",
  "im:read": "list direct messages",
  "im:write": "open direct messages and mark them read",
  "mpim:history": "read group messages",
  "mpim:read": "list group messages",
  "mpim:write": "mark group messages read",
  "reactions:write": "add and remove reactions",
  "search:read.public": "search public channels",
  "search:read.private": "search private channels",
  "search:read.im": "search direct messages",
  "search:read.mpim": "search group messages",
  "users:read": "look up people",
}

/** The person's choice for one alias: `write` when the profile names none. */
function accessOf(profile: Readonly<Record<string, unknown>> | undefined): SlackAccess {
  const value = profile?.["access"]
  if (value === undefined) return "write"
  if (typeof value === "string" && (SIGN_IN_ACCESS as readonly string[]).includes(value)) return value as SlackAccess
  throw new Error(`options.accounts.access must be one of ${SIGN_IN_ACCESS.join(", ")}`)
}

/** The alias's own ceiling: its `scopes` list when it has one, otherwise the app's offer. */
function ceilingOf(profile: Readonly<Record<string, unknown>> | undefined, offered: readonly string[]): readonly string[] {
  const listed = profile?.["scopes"]
  if (listed === undefined) return offered
  const problem = scopeListProblem(listed)
  if (problem !== undefined) throw new Error(`options.accounts.scopes ${problem}`)
  return listed as readonly string[]
}

/** One alias's scope policy from its profile and the app's offer. */
export function policyOf(profile: Readonly<Record<string, unknown>> | undefined, offered: readonly string[]): ScopePolicy {
  return { access: accessOf(profile), offered, ceiling: ceilingOf(profile, offered) }
}

/** The scopes a sign-in with this policy asks for: the choice's set, inside both ceilings. */
export function requestedScopes(policy: ScopePolicy): readonly string[] {
  const scopes = ACCESS_SCOPES[policy.access].filter((scope) => policy.offered.includes(scope) && policy.ceiling.includes(scope))
  if (scopes.length === 0) throw new Error(`options.accounts.scopes leaves no ${policy.access} scope this sign-in can ask for`)
  return scopes
}

/**
 * What one missing scope is, and what allows it. `what` is in the person's words; `what` never repeats a scope name,
 * which the refusal's own sentence carries.
 */
export function shortfallFor(scope: string, policy: ScopePolicy): Shortfall {
  const what = `Slack: ${SCOPE_NEEDS[scope] ?? "use a capability this sign-in does not allow"}`
  if (!policy.offered.includes(scope)) return { what, fix: "provider_admin" }
  if (!policy.ceiling.includes(scope)) return { what, fix: "settings" }
  const access: SlackAccess = WRITE_SCOPES.includes(scope) ? "write" : policy.access
  return { what, fix: "sign_in", signIn: { access } }
}

/** Every default scope the sign-in does not hold, as a shortfall, in the default order. */
export function shortfallsFor(policy: ScopePolicy, granted: readonly string[]): readonly Shortfall[] {
  const held = new Set(granted)
  return DEFAULT_SCOPES.filter((scope) => !held.has(scope)).map((scope) => shortfallFor(scope, policy))
}
