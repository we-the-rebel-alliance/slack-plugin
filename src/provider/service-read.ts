/**
 * Optional host-side read proxy client (`serviceRead`) for background reads and `status` on brokered accounts.
 *
 * When the host exposes no `serviceRead` capability (`OPENCODE_SERVICE_READ_URL`,
 * `Symbol.for("opencode.plugin.serviceRead")`, or `Symbol.for("opencode.plugin.resourceToken").serviceRead`),
 * `slack-plugin` keeps its existing path unchanged. Once present, every refusal or failure from `serviceRead`
 * is final and never falls back to raw credentials or connector tokens.
 */
import { AsyncLocalStorage } from "node:async_hooks"
import { createServiceReadAccessor, hasServiceRead } from "@we-the-rebel-alliance/plugin-contract/credentials"
import { failure, rateLimited } from "../errors.ts"
import type { ScopePolicy } from "../scopes.ts"
import { parseSlackWebAnswer, type SlackApiMethod, type WebAnswer, type WebCallOptions } from "./web.ts"

const serviceReadStorage = new AsyncLocalStorage<boolean>()

/** Run a background source or `status` call with host-side `serviceRead` routing enabled when available. */
export function withServiceRead<T>(run: () => Promise<T>): Promise<T> {
  return serviceReadStorage.run(true, run)
}

/** True while executing inside a background source or `status` call wrapped by `withServiceRead`. */
export function isServiceReadActive(): boolean {
  return serviceReadStorage.getStore() === true
}

/** The exact Slack Web API methods allowed through host-side `serviceRead`. */
export const SERVICE_READ_METHODS: ReadonlySet<SlackApiMethod> = new Set<SlackApiMethod>([
  "auth.test",
  "conversations.history",
  "conversations.replies",
  "conversations.info",
  "users.conversations",
  "users.list",
  "assistant.search.context",
])

/** True when the host exposes a `serviceRead` endpoint or bridge. */
export function hasHostServiceRead(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return hasServiceRead({ env })
}

export interface ServiceReadResultAnswer {
  readonly answer: WebAnswer
  readonly credentialID?: string
  readonly credentialRevision?: string
  readonly omittedCount?: number
}

export interface ServiceReadAccess {
  isAvailable(): boolean
  call(
    alias: string,
    method: SlackApiMethod,
    params: Readonly<Record<string, string>>,
    signal?: AbortSignal,
    options?: WebCallOptions,
    sessionID?: string,
    policy?: ScopePolicy,
  ): Promise<ServiceReadResultAnswer>
}

const nonEmpty = (value: string | undefined): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : undefined

/** Create a reusable host-side `serviceRead` client for Slack's allowlisted background read methods. */
export function createServiceReadClient(defaults: {
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly fetch?: typeof globalThis.fetch
} = {}): ServiceReadAccess {
  const env = defaults.env ?? process.env
  const accessor = createServiceReadAccessor({
    env,
    ...(defaults.fetch === undefined ? {} : { fetch: defaults.fetch }),
  })
  return {
    isAvailable: () => hasServiceRead({ env }),
    async call(alias, method, params, signal, options, sessionID, policy) {
      if (!SERVICE_READ_METHODS.has(method)) {
        throw failure(
          "PERMISSION_DENIED",
          `serviceRead does not allow Slack method ${method}`,
          "Run this operation interactively instead of through background read proxy.",
        )
      }
      const result = await accessor.read("slack", method, {
        params,
        account: alias,
        ...(sessionID !== undefined && sessionID !== "" ? { sessionID } : {}),
        ...(signal === undefined ? {} : { signal }),
      })
      if (!result.ok) {
        if (result.code === "RATE_LIMITED") {
          throw failure(
            "RATE_LIMITED",
            result.what,
            result.next || "Wait for the rate limit window to reset and try again.",
            result.retryAfterSeconds === undefined ? {} : { retryAfterSec: result.retryAfterSeconds },
          )
        }
        throw failure(result.code, result.what, result.next)
      }
      if (result.status === 429) {
        throw rateLimited(method, result.retryAfterSeconds)
      }
      if (result.status === 401) {
        throw failure(
          "NEEDS_SIGN_IN",
          `${method} was refused by Slack for the account "${alias}"`,
          `Authorise Slack for the account "${alias}" in your workspace connector settings, then try again.`,
        )
      }
      if (result.status === 403) {
        throw failure(
          "PERMISSION_DENIED",
          `host read proxy denied Slack ${method} for the account "${alias}"`,
          "Check the service read policy and allowed operations.",
        )
      }
      if (result.status < 200 || result.status >= 300) {
        throw failure(
          "UNAVAILABLE",
          `host read proxy answered ${result.status} for Slack ${method}`,
          "Try again; if it keeps failing, read the plugin's status.",
        )
      }
      const scopesHeader = method === "auth.test" ? (result.scopes ?? null) : null
      const answer = parseSlackWebAnswer(alias, method, result.body, scopesHeader, options, policy, result.retryAfterSeconds)
      const credentialID = nonEmpty(result.credentialID)
      const credentialRevision = nonEmpty(result.credentialRevision)
      return {
        answer,
        ...(credentialID === undefined ? {} : { credentialID }),
        ...(credentialRevision === undefined ? {} : { credentialRevision }),
        ...(result.omittedCount === undefined ? {} : { omittedCount: result.omittedCount }),
      }
    },
  }
}
