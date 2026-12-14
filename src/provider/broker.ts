/**
 * Host-neutral connector-token broker client for `mode: "broker"` accounts.
 *
 * Keeps OAuth client secrets and refresh tokens outside the VM: when an alias uses `mode: "broker"`, the host supplies
 * short-lived Slack access tokens through either an HTTP broker endpoint (`accounts.<alias>.broker.endpoint`,
 * `options.connectorTokenEndpoint`, or `OPENCODE_CONNECTOR_TOKEN_URL`) or a host-injected `globalThis` symbol bridge
 * (`opencode.plugin.connectorToken`). Tokens are kept only in memory until `expiresAt - 30s` and never logged.
 */
import { accountName } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { secretKinds } from "@we-the-rebel-alliance/plugin-contract/events"
import { failure, needsSignIn } from "../errors.ts"

/** Host-neutral `globalThis` symbol a managed host bridge may register under. */
export const CONNECTOR_TOKEN_SYMBOL = "opencode.plugin.connectorToken"
/** Host-neutral environment variable naming the local connector-token broker HTTP endpoint. */
export const CONNECTOR_TOKEN_URL_ENV = "OPENCODE_CONNECTOR_TOKEN_URL"
/** Host-neutral environment variable carrying an optional local bearer token for the broker endpoint. */
export const CONNECTOR_TOKEN_AUTH_ENV = "OPENCODE_CONNECTOR_TOKEN_AUTH"

const TIMEOUT_MS = 10_000
const REFRESH_MARGIN_MS = 30_000
const MAX_DETAIL = 160

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)

interface HostConnectorBridge {
  connectorToken?(
    connector: string,
    options?: {
      readonly account?: string | undefined
      readonly scopes?: readonly string[] | undefined
    },
  ): Promise<unknown>
  token?(
    connector: string,
    options?: {
      readonly account?: string | undefined
      readonly scopes?: readonly string[] | undefined
    },
  ): Promise<unknown>
}

export interface BrokerToken {
  readonly token: string
  readonly expiresAtMs?: number
}

export interface BrokerResolverOptions {
  readonly endpoint?: string
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly fetch?: typeof globalThis.fetch
  readonly now?: () => number
  readonly scopes?: readonly string[]
}

function safeDetail(raw: unknown): string {
  const text = typeof raw === "string" ? raw : raw instanceof Error ? raw.message : ""
  const line = text.replace(/[\u0000-\u001f\u007f]+/gu, " ").replace(/\s+/gu, " ").trim()
  if (line === "") return ""
  const secrets = secretKinds(line)
  if (secrets.length > 0) return `(redacted ${secrets.join(", ")})`
  return line.length <= MAX_DETAIL ? line : `${line.slice(0, MAX_DETAIL - 1)}…`
}

function parseTokenPayload(payload: unknown, nowMs: number): BrokerToken | undefined {
  if (typeof payload === "string") {
    const token = payload.trim()
    return token === "" ? undefined : { token }
  }
  if (!isRecord(payload)) return undefined
  const raw =
    typeof payload["accessToken"] === "string"
      ? payload["accessToken"]
      : typeof payload["access_token"] === "string"
        ? payload["access_token"]
        : typeof payload["token"] === "string"
          ? payload["token"]
          : undefined
  const token = raw?.trim()
  if (token === undefined || token === "") return undefined
  let expiresAtMs: number | undefined
  if (typeof payload["expiresAt"] === "number" && Number.isFinite(payload["expiresAt"])) {
    expiresAtMs = payload["expiresAt"] > 1e12 ? payload["expiresAt"] : payload["expiresAt"] * 1000
  } else if (typeof payload["expires_at"] === "number" && Number.isFinite(payload["expires_at"])) {
    expiresAtMs = payload["expires_at"] > 1e12 ? payload["expires_at"] : payload["expires_at"] * 1000
  } else if (typeof payload["expires_in"] === "number" && Number.isFinite(payload["expires_in"])) {
    expiresAtMs = nowMs + Math.max(0, Math.floor(payload["expires_in"])) * 1000
  }
  return expiresAtMs === undefined ? { token } : { token, expiresAtMs }
}

function readBridge(): HostConnectorBridge | undefined {
  try {
    const found = (globalThis as unknown as Record<symbol, unknown>)[Symbol.for(CONNECTOR_TOKEN_SYMBOL)]
    if (!isRecord(found)) return undefined
    if (typeof found["connectorToken"] !== "function" && typeof found["token"] !== "function") return undefined
    return found as unknown as HostConnectorBridge
  } catch {
    return undefined
  }
}

/** Resolve a short-lived Slack access token for `alias` from the host broker. */
export async function resolveBrokerToken(
  alias: string,
  method: string,
  options: BrokerResolverOptions = {},
  signal?: AbortSignal,
): Promise<BrokerToken> {
  const env = options.env ?? process.env
  const now = options.now ?? Date.now
  const server = accountName("slack", alias)
  const endpoint = options.endpoint ?? env[CONNECTOR_TOKEN_URL_ENV]?.trim()

  if (endpoint !== undefined && endpoint !== "") {
    let url: URL
    try {
      url = new URL(endpoint)
    } catch {
      throw failure("UNAVAILABLE", `The host connector-token endpoint for "${alias}" is not a valid URL`, "Configure a valid http:// or https:// connector-token URL.")
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw failure("UNAVAILABLE", `The host connector-token endpoint uses unsupported scheme ${url.protocol}`, "Use http:// or https:// for the connector-token endpoint.")
    }
    const fetchImpl = options.fetch ?? globalThis.fetch
    const timeout = AbortSignal.timeout(TIMEOUT_MS)
    const stop = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
    const brokerAuth = env[CONNECTOR_TOKEN_AUTH_ENV]?.trim()
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json",
      ...(brokerAuth ? { authorization: `Bearer ${brokerAuth}` } : {}),
    }
    let response: Response
    try {
      response = await fetchImpl(url.toString(), {
        method: "POST",
        headers,
        body: JSON.stringify({
          connector: "slack",
          account: alias,
          ...(options.scopes === undefined ? {} : { scopes: options.scopes }),
        }),
        redirect: "error",
        signal: stop,
      })
    } catch {
      throw failure("UNAVAILABLE", `The host connector-token broker could not be reached for "${alias}"`, "Check that the host connector-token service is running, then try again.")
    }
    const text = await response.text().catch(() => "")
    let body: unknown
    if (text.trim() !== "") {
      try {
        body = JSON.parse(text) as unknown
      } catch {
        body = text
      }
    }
    if (response.status === 401) throw needsSignIn(alias, server, method)
    if (response.status === 403) {
      throw failure("PERMISSION_DENIED", `The host denied a Slack connector token for "${alias}"`, "Ask your workspace or host administrator to grant Slack access.")
    }
    if (response.status < 200 || response.status >= 300) {
      const detail = safeDetail(isRecord(body) ? body["message"] ?? body["error"] : body)
      throw failure(
        "UNAVAILABLE",
        detail === "" ? `The host connector-token broker answered ${response.status}` : `The host connector-token broker answered ${response.status}: ${detail}`,
        "Check the host connector-token service and try again.",
      )
    }
    const parsed = parseTokenPayload(body, now())
    if (parsed === undefined) {
      throw failure("UNAVAILABLE", `The host connector-token broker returned no access token for "${alias}"`, "Check the host connector-token response and try again.")
    }
    return parsed
  }

  const bridge = readBridge()
  if (bridge !== undefined) {
    try {
      const raw =
        typeof bridge.connectorToken === "function"
          ? await bridge.connectorToken("slack", { account: alias, scopes: options.scopes })
          : await bridge.token!("slack", { account: alias, scopes: options.scopes })
      const parsed = parseTokenPayload(raw, now())
      if (parsed !== undefined) return parsed
    } catch {
      throw needsSignIn(alias, server, method)
    }
    throw needsSignIn(alias, server, method)
  }

  throw needsSignIn(alias, server, method)
}

export interface BrokerTokenCache {
  resolve(alias: string, method: string, signal?: AbortSignal): Promise<string>
  invalidate(alias: string): void
}

/** In-memory cache of short-lived broker tokens per alias, bounded by `expiresAtMs - 30s`. */
export function createBrokerTokenCache(options: {
  readonly endpointFor?: (alias: string) => string | undefined
  readonly scopesFor?: (alias: string) => readonly string[] | undefined
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly fetch?: typeof globalThis.fetch
  readonly now?: () => number
} = {}): BrokerTokenCache {
  const cache = new Map<string, BrokerToken>()
  const now = options.now ?? Date.now
  return {
    async resolve(alias, method, signal) {
      const cached = cache.get(alias)
      if (cached !== undefined && (cached.expiresAtMs === undefined || now() + REFRESH_MARGIN_MS < cached.expiresAtMs)) {
        return cached.token
      }
      const endpoint = options.endpointFor?.(alias)
      const scopes = options.scopesFor?.(alias)
      const fresh = await resolveBrokerToken(
        alias,
        method,
        {
          ...(endpoint === undefined ? {} : { endpoint }),
          ...(options.env === undefined ? {} : { env: options.env }),
          ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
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
    },
  }
}
