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

/** True when the host exposes a connector-token bridge via `OPENCODE_CONNECTOR_TOKEN_URL` or `Symbol.for("opencode.plugin.connectorToken")`. */
export function hasHostConnectorToken(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  const envUrl = env[CONNECTOR_TOKEN_URL_ENV]
  if (typeof envUrl === "string" && envUrl.trim() !== "") return true
  try {
    const found = (globalThis as unknown as Record<symbol, unknown>)[Symbol.for(CONNECTOR_TOKEN_SYMBOL)]
    if (typeof found === "function") return true
    if (typeof found === "object" && found !== null && !Array.isArray(found)) {
      const bridge = found as Record<string, unknown>
      return typeof bridge["connectorToken"] === "function" || typeof bridge["token"] === "function"
    }
  } catch {
    return false
  }
  return false
}

const REFRESH_MARGIN_MS = 30_000

export interface BrokerToken {
  readonly token: string
  readonly expiresAtMs?: number
}

export interface BrokerResolverOptions {
  readonly kind?: string
  readonly orgId?: string
  readonly sessionID?: string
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
    ...(options.sessionID === undefined || options.sessionID === "" ? {} : { sessionID: options.sessionID }),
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
  resolve(
    alias: string,
    method: string,
    signal?: AbortSignal,
    options?: { readonly forceRefresh?: boolean; readonly sessionID?: string },
  ): Promise<string>
  /** The last token resolved for this alias/session while still current, without triggering a refresh. */
  current(alias: string, sessionID?: string): string | undefined
  invalidate(alias: string, sessionID?: string): void
}

function brokerCacheKey(alias: string, sessionID: string | undefined): string {
  return `${alias}\0${sessionID ?? ""}`
}

/** In-memory cache of short-lived broker tokens per `(alias, sessionID)`, bounded by `expiresAtMs - 30s`. */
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
  const last = new Map<string, string>()
  const invalidated = new Set<string>()
  const invalidatedAliases = new Set<string>()
  const generations = new Map<string, number>()
  const aliasGenerations = new Map<string, number>()
  const now = options.now ?? Date.now
  const generationOf = (key: string) => generations.get(key) ?? 0
  const aliasGenerationOf = (alias: string) => aliasGenerations.get(alias) ?? 0
  const bumpGeneration = (key: string) => generations.set(key, generationOf(key) + 1)
  return {
    current(alias, sessionID) {
      const key = brokerCacheKey(alias, sessionID)
      const cached = cache.get(key)
      if (cached !== undefined && (cached.expiresAtMs === undefined || now() + REFRESH_MARGIN_MS < cached.expiresAtMs)) return cached.token
      return last.get(key)
    },
    async resolve(alias, method, signal, callOptions) {
      const sessionID = callOptions?.sessionID !== undefined && callOptions.sessionID !== "" ? callOptions.sessionID : undefined
      const key = brokerCacheKey(alias, sessionID)
      const generation = generationOf(key)
      const aliasGeneration = aliasGenerationOf(alias)
      const forceRefresh = callOptions?.forceRefresh === true || invalidated.has(key) || invalidatedAliases.has(alias)
      if (forceRefresh) {
        cache.delete(key)
        invalidated.delete(key)
        invalidatedAliases.delete(alias)
      } else {
        const cached = cache.get(key)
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
          ...(sessionID === undefined ? {} : { sessionID }),
          ...(endpoint === undefined ? {} : { endpoint }),
          ...(options.env === undefined ? {} : { env: options.env }),
          ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
          ...(forceRefresh ? { forceRefresh: true } : {}),
          now,
          ...(scopes === undefined ? {} : { scopes }),
        },
        signal,
      )
      if (generationOf(key) !== generation || aliasGenerationOf(alias) !== aliasGeneration) return fresh.token
      if (fresh.expiresAtMs !== undefined && now() + REFRESH_MARGIN_MS < fresh.expiresAtMs) {
        cache.set(key, fresh)
      } else {
        cache.delete(key)
      }
      last.set(key, fresh.token)
      return fresh.token
    },
    invalidate(alias, sessionID) {
      if (sessionID !== undefined && sessionID !== "") {
        const key = brokerCacheKey(alias, sessionID)
        cache.delete(key)
        last.delete(key)
        bumpGeneration(key)
        invalidated.add(key)
        return
      }
      const prefix = `${alias}\0`
      aliasGenerations.set(alias, aliasGenerationOf(alias) + 1)
      for (const existing of [...cache.keys()]) {
        if (existing.startsWith(prefix)) {
          cache.delete(existing)
          last.delete(existing)
        }
      }
      for (const existing of [...last.keys()]) {
        if (existing.startsWith(prefix)) last.delete(existing)
      }
      for (const existing of [...invalidated]) {
        if (existing.startsWith(prefix)) invalidated.delete(existing)
      }
      invalidatedAliases.add(alias)
    },
  }
}
