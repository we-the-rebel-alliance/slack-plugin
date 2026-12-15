/**
 * Host-neutral connector-token broker client for `mode: "broker"` accounts.
 *
 * Delegates token resolution to `@we-the-rebel-alliance/plugin-contract/credentials`'s `connectorToken(kind, options)`,
 * keeping OAuth client secrets and refresh tokens strictly outside the VM (`Symbol.for("opencode.plugin.connectorToken")`
 * or `OPENCODE_CONNECTOR_TOKEN_URL`). Never passes standalone `ctx.integration`, so broker mode refuses cleanly when the
 * host connector bridge is absent and never falls back to `opencode.db`. Tokens are kept only in memory until
 * `expiresAt - 30s` and evicted immediately on `NEEDS_SIGN_IN`.
 */
import {
  CONNECTOR_TOKEN_AUTH_ENV,
  CONNECTOR_TOKEN_URL_ENV,
  connectorToken,
  DEFAULT_CONNECTOR_TOKEN_SYMBOL,
} from "@we-the-rebel-alliance/plugin-contract/credentials"
import { failure } from "../errors.ts"

export const CONNECTOR_TOKEN_SYMBOL = DEFAULT_CONNECTOR_TOKEN_SYMBOL
export { CONNECTOR_TOKEN_AUTH_ENV, CONNECTOR_TOKEN_URL_ENV }

const REFRESH_MARGIN_MS = 30_000

export interface BrokerToken {
  readonly token: string
  readonly expiresAtMs?: number
}

export interface BrokerResolverOptions {
  readonly kind?: string
  readonly orgId?: string
  readonly endpoint?: string
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly fetch?: typeof globalThis.fetch
  readonly now?: () => number
  readonly scopes?: readonly string[]
  readonly forceRefresh?: boolean
}

function normalizeExpiryMs(expiresAt: number | undefined, expiresIn: number | undefined, nowMs: number): number | undefined {
  if (expiresAt !== undefined && Number.isFinite(expiresAt)) {
    return expiresAt > 1e12 ? expiresAt : expiresAt * 1000
  }
  if (expiresIn !== undefined && Number.isFinite(expiresIn)) {
    return nowMs + Math.max(0, Math.floor(expiresIn)) * 1000
  }
  return undefined
}

/** Resolve a short-lived Slack access token for `alias` through `plugin-contract`'s `connectorToken`. */
export async function resolveBrokerToken(
  alias: string,
  method: string,
  options: BrokerResolverOptions = {},
  signal?: AbortSignal,
): Promise<BrokerToken> {
  const now = options.now ?? Date.now
  const kind = options.kind ?? "slack"
  const scope = options.scopes !== undefined && options.scopes.length > 0 ? options.scopes.join(" ") : undefined

  const result = await connectorToken(kind, {
    account: alias,
    ...(options.orgId === undefined ? {} : { orgId: options.orgId }),
    ...(scope === undefined ? {} : { scope }),
    ...(options.scopes === undefined ? {} : { scopes: options.scopes }),
    ...(options.endpoint === undefined ? {} : { endpoint: options.endpoint }),
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    ...(options.forceRefresh === true ? { forceRefresh: true } : {}),
    ...(signal === undefined ? {} : { signal }),
  })

  if (!result.ok) {
    if (result.code === "NEEDS_SIGN_IN") {
      const what = result.what.trim() !== "" ? result.what : `${method} has no usable Slack sign-in for the account "${alias}"`
      const next =
        result.next.trim() !== ""
          ? result.next
          : `Authorise Slack for the account "${alias}" in your workspace connector settings, then try again.`
      throw failure(result.code, what, next)
    }
    throw failure(result.code, result.what, result.next)
  }

  const expiresAtMs = normalizeExpiryMs(result.value.expiresAt, result.value.expiresIn, now())
  return expiresAtMs === undefined
    ? { token: result.value.accessToken }
    : { token: result.value.accessToken, expiresAtMs }
}

export interface BrokerTokenCache {
  resolve(alias: string, method: string, signal?: AbortSignal, options?: { readonly forceRefresh?: boolean }): Promise<string>
  invalidate(alias: string): void
}

/** In-memory cache of short-lived broker tokens per alias, bounded by `expiresAtMs - 30s`. */
export function createBrokerTokenCache(options: {
  readonly endpointFor?: (alias: string) => string | undefined
  readonly orgIdFor?: (alias: string) => string | undefined
  readonly kindFor?: (alias: string) => string | undefined
  readonly scopesFor?: (alias: string) => readonly string[] | undefined
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly fetch?: typeof globalThis.fetch
  readonly now?: () => number
} = {}): BrokerTokenCache {
  const cache = new Map<string, BrokerToken>()
  const invalidated = new Set<string>()
  const now = options.now ?? Date.now
  return {
    async resolve(alias, method, signal, callOptions) {
      const forceRefresh = callOptions?.forceRefresh === true || invalidated.has(alias)
      if (forceRefresh) {
        cache.delete(alias)
        invalidated.delete(alias)
      } else {
        const cached = cache.get(alias)
        if (cached !== undefined && (cached.expiresAtMs === undefined || now() + REFRESH_MARGIN_MS < cached.expiresAtMs)) {
          return cached.token
        }
      }
      const endpoint = options.endpointFor?.(alias)
      const orgId = options.orgIdFor?.(alias)
      const kind = options.kindFor?.(alias)
      const scopes = options.scopesFor?.(alias)
      const fresh = await resolveBrokerToken(
        alias,
        method,
        {
          ...(kind === undefined ? {} : { kind }),
          ...(orgId === undefined ? {} : { orgId }),
          ...(endpoint === undefined ? {} : { endpoint }),
          ...(options.env === undefined ? {} : { env: options.env }),
          ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
          ...(forceRefresh ? { forceRefresh: true } : {}),
          now,
          ...(scopes === undefined ? {} : { scopes }),
        },
        signal,
      )
      if (fresh.expiresAtMs !== undefined && now() + REFRESH_MARGIN_MS < fresh.expiresAtMs) {
        cache.set(alias, fresh)
      } else {
        cache.delete(alias)
      }
      return fresh.token
    },
    invalidate(alias) {
      cache.delete(alias)
      invalidated.add(alias)
    },
  }
}
