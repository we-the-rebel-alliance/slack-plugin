/**
 * Host-neutral connector-token broker client for `mode: "broker"` accounts.
 *
 * Delegates token resolution to `@we-the-rebel-alliance/plugin-contract/credentials`'s `connectorToken(kind, options)`,
 * keeping OAuth client secrets and refresh tokens strictly outside the VM (`Symbol.for("opencode.plugin.connectorToken")`
 * or `OPENCODE_CONNECTOR_TOKEN_URL`). Never passes standalone `ctx.integration`, so broker mode refuses cleanly when the
 * host connector bridge is absent and never falls back to `opencode.db`. Tokens are kept only in memory until
 * `expiresAt - 30s` and evicted immediately on `NEEDS_SIGN_IN`.
 */
import { AsyncLocalStorage } from "node:async_hooks"
import {
  CONNECTOR_TOKEN_AUTH_ENV,
  CONNECTOR_TOKEN_URL_ENV,
  connectorToken,
  DEFAULT_CONNECTOR_TOKEN_SYMBOL,
} from "@we-the-rebel-alliance/plugin-contract/credentials"
import { failure } from "../errors.ts"

const brokerScopeStorage = new AsyncLocalStorage<readonly string[]>()

/** Run one source or read handler with the exact read-only scopes it needs from the host broker. */
export function withBrokerScopes<T>(scopes: readonly string[], run: () => Promise<T>): Promise<T> {
  return brokerScopeStorage.run(scopes, run)
}

/** The narrow broker scope list active for the current async call, when inside `withBrokerScopes`. */
export function currentBrokerScopes(): readonly string[] | undefined {
  return brokerScopeStorage.getStore()
}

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

const BROKER_RATE_LIMIT_RE =
  /(?:\bHTTP\s*429\b|\banswered\s+429\b|\bstatus\s*[:=]?\s*429\b|\b429\s+too\s+many\s+requests\b|\btoo\s+many\s+requests\b|\brate[\s_-]*limit(?:ed|ing)?\b|\bslow[\s_-]*down\b|\boverloaded\b|\btoken\s+ceiling\s+reached\b|^\s*429\s*$)/i

function retryAfterFromResult(result: unknown): number | undefined {
  if (typeof result !== "object" || result === null) return undefined
  const raw = (result as { readonly retryAfterSec?: unknown }).retryAfterSec
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? raw : undefined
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
  if (options.scopes !== undefined && options.scopes.length === 0) {
    throw failure(
      "SCOPE_MISSING",
      `${method} has no allowed Slack read scope for the account "${alias}"`,
      `Allow at least one read scope required by ${method} in the account's scopes, then try again.`,
    )
  }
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
    const resultCode = result.code as string
    const isRateLimited =
      resultCode === "RATE_LIMITED" ||
      ((resultCode === "UNAVAILABLE" || resultCode === "NEEDS_SIGN_IN") && BROKER_RATE_LIMIT_RE.test(result.what))
    if (isRateLimited) {
      const what = result.what.trim() !== "" ? result.what : `The host rate-limited connector token requests for ${kind}`
      const retryAfterSec = retryAfterFromResult(result)
      throw failure(
        "RATE_LIMITED",
        what,
        "Wait for the rate limit window to reset and try again.",
        retryAfterSec === undefined ? {} : { retryAfterSec },
      )
    }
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

function scopeKeyOf(scopes: readonly string[] | undefined): string {
  return scopes === undefined ? "*" : [...new Set(scopes)].sort().join(" ")
}

function brokerSessionKey(alias: string, sessionID: string | undefined): string {
  return `${alias}\0${sessionID ?? ""}\0`
}

function brokerCacheKey(alias: string, sessionID: string | undefined, scopes: readonly string[] | undefined): string {
  return `${brokerSessionKey(alias, sessionID)}${scopeKeyOf(scopes)}`
}

/** In-memory cache of short-lived broker tokens per `(alias, sessionID, scopes)`, bounded by `expiresAtMs - 30s`. */
export function createBrokerTokenCache(options: {
  readonly endpointFor?: (alias: string) => string | undefined
  readonly orgIdFor?: (alias: string) => string | undefined
  readonly kindFor?: (alias: string) => string | undefined
  readonly scopesFor?: (alias: string, requested?: readonly string[]) => readonly string[] | undefined
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly fetch?: typeof globalThis.fetch
  readonly now?: () => number
} = {}): BrokerTokenCache {
  const cache = new Map<string, BrokerToken>()
  const last = new Map<string, string>()
  const invalidated = new Set<string>()
  const refreshedSessionGen = new Map<string, number>()
  const refreshedAliasGen = new Map<string, number>()
  const generations = new Map<string, number>()
  const sessionGenerations = new Map<string, number>()
  const aliasGenerations = new Map<string, number>()
  const now = options.now ?? Date.now
  const generationOf = (key: string) => generations.get(key) ?? 0
  const sessionGenerationOf = (sessionKey: string) => sessionGenerations.get(sessionKey) ?? 0
  const aliasGenerationOf = (alias: string) => aliasGenerations.get(alias) ?? 0
  const bumpGeneration = (key: string) => generations.set(key, generationOf(key) + 1)
  return {
    current(alias, sessionID) {
      const requested = currentBrokerScopes()
      const scopes = options.scopesFor !== undefined ? options.scopesFor(alias, requested) : requested
      const key = brokerCacheKey(alias, sessionID, scopes)
      const cached = cache.get(key)
      if (cached !== undefined && (cached.expiresAtMs === undefined || now() + REFRESH_MARGIN_MS < cached.expiresAtMs)) return cached.token
      return last.get(key)
    },
    async resolve(alias, method, signal, callOptions) {
      const sessionID = callOptions?.sessionID !== undefined && callOptions.sessionID !== "" ? callOptions.sessionID : undefined
      const requested = currentBrokerScopes()
      const scopes = options.scopesFor !== undefined ? options.scopesFor(alias, requested) : requested
      const sessionKey = brokerSessionKey(alias, sessionID)
      const key = brokerCacheKey(alias, sessionID, scopes)
      const generation = generationOf(key)
      const sessionGeneration = sessionGenerationOf(sessionKey)
      const aliasGeneration = aliasGenerationOf(alias)
      const forceRefresh =
        callOptions?.forceRefresh === true ||
        invalidated.has(key) ||
        (refreshedSessionGen.get(key) ?? 0) < sessionGeneration ||
        (refreshedAliasGen.get(key) ?? 0) < aliasGeneration
      if (forceRefresh) {
        cache.delete(key)
      } else {
        const cached = cache.get(key)
        if (cached !== undefined && (cached.expiresAtMs === undefined || now() + REFRESH_MARGIN_MS < cached.expiresAtMs)) {
          return cached.token
        }
      }
      const endpoint = options.endpointFor?.(alias)
      const orgId = options.orgIdFor?.(alias)
      const kind = options.kindFor?.(alias)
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
      if (generationOf(key) !== generation || sessionGenerationOf(sessionKey) !== sessionGeneration || aliasGenerationOf(alias) !== aliasGeneration) {
        return fresh.token
      }
      if (forceRefresh) {
        invalidated.delete(key)
        refreshedSessionGen.set(key, sessionGeneration)
        refreshedAliasGen.set(key, aliasGeneration)
      }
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
        const prefix = brokerSessionKey(alias, sessionID)
        sessionGenerations.set(prefix, sessionGenerationOf(prefix) + 1)
        for (const existing of [...cache.keys()]) {
          if (existing.startsWith(prefix)) {
            cache.delete(existing)
            bumpGeneration(existing)
          }
        }
        for (const existing of [...last.keys()]) {
          if (existing.startsWith(prefix)) {
            last.delete(existing)
            bumpGeneration(existing)
          }
        }
        for (const existing of [...invalidated]) {
          if (existing.startsWith(prefix)) invalidated.delete(existing)
        }
        for (const existing of [...refreshedSessionGen.keys()]) {
          if (existing.startsWith(prefix)) refreshedSessionGen.delete(existing)
        }
        return
      }
      const prefix = `${alias}\0`
      aliasGenerations.set(alias, aliasGenerationOf(alias) + 1)
      for (const existing of [...cache.keys()]) {
        if (existing.startsWith(prefix)) cache.delete(existing)
      }
      for (const existing of [...last.keys()]) {
        if (existing.startsWith(prefix)) last.delete(existing)
      }
      for (const existing of [...invalidated]) {
        if (existing.startsWith(prefix)) invalidated.delete(existing)
      }
      for (const existing of [...refreshedSessionGen.keys()]) {
        if (existing.startsWith(prefix)) refreshedSessionGen.delete(existing)
      }
      for (const existing of [...refreshedAliasGen.keys()]) {
        if (existing.startsWith(prefix)) refreshedAliasGen.delete(existing)
      }
    },
  }
}
