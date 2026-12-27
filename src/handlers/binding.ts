/**
 * The current authenticated binding for a read: account, workspace, user, session and the active credential
 * generation. A current binding is re-read after async provider work before a page is delivered.
 */
import type { MethodCall } from "@we-the-rebel-alliance/plugin-contract/register"
import { failure, RefusalError } from "../errors.ts"
import type { SlackIdentity } from "../provider/types.ts"
import { isSupportedDirectBinding, sameDirectBinding, type DirectBinding } from "./direct-pages.ts"
import type { HandlerContext } from "./index.ts"

/** Re-read the verified identity and active credential generation for this account and session. */
export async function currentBinding(context: HandlerContext, call: MethodCall, identity: SlackIdentity): Promise<DirectBinding> {
  if (call.sessionID === undefined || call.sessionID === "") {
    throw failure(
      "PERMISSION_DENIED",
      "the read has no session identity to bind its Slack credential generation",
      "Read the direct source through a session-bound tool call.",
    )
  }
  let accounts: Awaited<ReturnType<HandlerContext["provider"]["accounts"]>>
  try {
    accounts = await context.provider.accounts(call.account, call.signal, call.sessionID)
  } catch (error) {
    if (error instanceof RefusalError) throw error
    throw failure(
      "UNAVAILABLE",
      "the account credential generation could not be checked for this read",
      "Read the plugin's status and try again; do not use a stale direct page snapshot.",
    )
  }
  const active = accounts.filter((entry) => entry.active)
  if (active.length === 0) {
    throw failure(
      "NEEDS_SIGN_IN",
      `the account "${call.account}" has no active credential generation for this read`,
      `Sign in to the account "${call.account}" again, then read again.`,
    )
  }
  if (active.length > 1) {
    throw failure(
      "UNAVAILABLE",
      `the account "${call.account}" reports more than one active credential generation`,
      "Read the plugin's status and resolve the duplicate sign-in before reading again.",
    )
  }
  const credential = active[0]!
  if (credential.credentialID === "") {
    throw failure(
      "UNAVAILABLE",
      `the account "${call.account}" has no credential id for its active sign-in`,
      "Read the plugin's status and sign in again before reading again.",
    )
  }
  if (credential.identity.teamId !== identity.teamId || credential.identity.userId !== identity.userId) {
    throw failure(
      "PERMISSION_DENIED",
      `the active credential for the account "${call.account}" does not match the verified Slack sign-in`,
      "Read status and sign in again as the account that should make this read.",
    )
  }
  const activeRevision = credential.credentialRevision ?? credential.identity.credentialRevision
  if (activeRevision === undefined || activeRevision === "") {
    throw failure(
      "UNAVAILABLE",
      `the account "${call.account}" sign-in path cannot establish a trusted credential revision for direct_list and direct_thread_read`,
      "Use a sign-in path that provides a trusted credential revision; direct_list and direct_thread_read are unavailable on this path.",
    )
  }
  if (
    (identity.credentialRevision !== undefined && identity.credentialRevision !== activeRevision) ||
    (credential.identity.credentialRevision !== undefined && credential.identity.credentialRevision !== activeRevision)
  ) {
    throw failure(
      "PERMISSION_DENIED",
      `the credential generation for the account "${call.account}" changed while it was being verified`,
      "Read status and try again; the earlier snapshot is not used after a credential change.",
    )
  }
  const binding: DirectBinding = {
    account: call.account,
    teamId: identity.teamId,
    userId: identity.userId,
    sessionID: call.sessionID,
    credentialID: credential.credentialID,
    credentialRevision: activeRevision,
    scopes: [...(identity.scopes ?? [])].sort().join(","),
  }
  if (!isSupportedDirectBinding(binding)) {
    throw failure(
      "UNAVAILABLE",
      `the account "${call.account}" did not give a complete authenticated read binding`,
      "Read the plugin's status and sign in again before reading again.",
    )
  }
  return binding
}

/** Require the binding to be unchanged after an async operation and return it. */
export function requireSameBinding(before: DirectBinding, after: DirectBinding, what: string): DirectBinding {
  if (!sameDirectBinding(before, after)) {
    throw failure(
      "PERMISSION_DENIED",
      `the Slack sign-in, session or credential generation changed during the ${what}`,
      "Read status and try again; the earlier snapshot is not used after a sign-in change.",
    )
  }
  return after
}
