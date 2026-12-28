/**
 * The plugin's own options, checked once at setup.
 *
 * `access`, `accounts` and `allowUntestedHost` are the contract's: the register applies the first, `accounts` reads
 * the second and `assertHost` the third. This module reads what only Slack knows: the app's OAuth settings (global and
 * per-alias), optional broker settings, and the channel ids a read may use when a call names none. A bad value refuses
 * setup with `OPTIONS_INVALID` and a next step.
 */
import { DEFAULT_REDIRECT_URI, DEFAULT_SCOPES, MAX_DISCOVERED_CHANNELS, CHANNEL_ID } from "./defaults.ts"
import { hasHostConnectorToken } from "./provider/broker.ts"
import { hasHostServiceRead } from "./provider/service-read.ts"

/** The Slack app an alias signs in with. */
export interface OAuthOptions {
  /** The app's client ID; `/connect`'s "Slack app client ID" entry sets it otherwise. */
  readonly clientId?: string
  /** Only for an app without PKCE. */
  readonly clientSecret?: string
  readonly redirectUri: string
  /**
   * Where the redirect came from: the install's own settings (`oauth`, an alias's `oauth`, or the environment), or the
   * plugin's default loopback address. A default redirect is left off an OAuth metadata sign-in, so OpenCode can use
   * the server's client ID metadata document instead.
   */
  readonly redirectSource: "configured" | "default"
  /** The local port a proxy forwards an `https:` redirect to. */
  readonly callbackPort?: number
  /** The most user scopes a sign-in may ask for unless the alias's profile names its own ceiling. */
  readonly scopes: readonly string[]
  /** An authorisation-server metadata document to read instead of Slack's. */
  readonly authServerMetadataUrl?: string
}

/** Per-alias OAuth overrides (`accounts.<alias>.oauth`). */
export interface OAuthOverride {
  readonly clientId?: string
  readonly clientSecret?: string
  readonly redirectUri?: string
  readonly callbackPort?: number
  readonly scopes?: readonly string[]
  readonly authServerMetadataUrl?: string
}

/** How one alias authenticates: OpenCode OAuth or host connector-token broker. */
export type AccountAuthMode = "oauth" | "broker"

/** Parsed per-alias auth settings from `accounts.<alias>`. */
export interface AliasAuthSettings {
  readonly mode: AccountAuthMode
  /** True when `accounts.<alias>.mode` was explicitly configured by the user. */
  readonly modeExplicit?: boolean
  readonly oauth?: OAuthOverride
  readonly brokerEndpoint?: string
  readonly brokerOrgId?: string
  readonly brokerConnectorKind?: string
}

/** The options the plugin reads itself. */
export interface SlackOptions {
  readonly oauth: OAuthOptions
  /** The channel and direct-message ids a read uses when its call names none. */
  readonly channels: readonly string[]
  /** Channel ids to exclude when auto-discovering all joined channels. */
  readonly excludeChannels: readonly string[]
  readonly connectorTokenEndpoint?: string
  /** True when a host connector-token bridge is available and may be used automatically for unconfigured aliases. */
  readonly autoBroker?: boolean
  readonly aliasAuth: Readonly<Record<string, AliasAuthSettings>>
}

/** Effective auth mode for an alias: explicit mode wins, then any configured OAuth client or metadata URL, then auto-detected host broker. */
export function effectiveAuthMode(options: SlackOptions, alias: string): AccountAuthMode {
  const auth = options.aliasAuth[alias]
  if (auth?.modeExplicit === true) return auth.mode
  if (
    auth?.oauth?.clientId !== undefined ||
    auth?.oauth?.authServerMetadataUrl !== undefined ||
    options.oauth.clientId !== undefined ||
    options.oauth.authServerMetadataUrl !== undefined
  ) {
    return "oauth"
  }
  if (auth?.mode === "broker") return "broker"
  if (options.autoBroker === true) return "broker"
  return "oauth"
}

/** True when an alias uses host connector-token broker mode automatically without explicit mode or OAuth configuration. */
export function isAutoBrokerAlias(options: SlackOptions, alias: string): boolean {
  const auth = options.aliasAuth[alias]
  return (
    auth?.modeExplicit !== true &&
    auth?.oauth?.clientId === undefined &&
    auth?.oauth?.authServerMetadataUrl === undefined &&
    options.oauth.clientId === undefined &&
    options.oauth.authServerMetadataUrl === undefined &&
    effectiveAuthMode(options, alias) === "broker"
  )
}

const NO_SPACES = /^\S+$/
const SCOPE = /^[a-z][a-z0-9:._-]{0,63}$/
const CONNECTOR_KIND = /^[a-z0-9][a-z0-9_-]{0,63}$/
/** Longer than any metadata address a host serves, and short enough to refuse a pasted document. */
const MAX_METADATA_URL_LENGTH = 2048
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"])
const TOP_KEYS = ["oauth", "allowUntestedHost", "access", "accounts", "events", "connectorTokenEndpoint"]
const OAUTH_KEYS = ["client_id", "redirect_uri", "callback_port", "scopes", "client_secret", "auth_server_metadata_url"]
const BROKER_KEYS = ["endpoint", "orgId", "connectorKind"]
const EVENTS_KEYS = ["channels", "excludeChannels"]

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)

/** A refusal in the contract's form; setup throws it, so a bad option leaves nothing half-registered. */
function invalid(field: string, message: string, next: string): Error {
  return new Error(`OPTIONS_INVALID: options.${field} ${message}. Next step: ${next}`)
}

/**
 * A loopback `http:` redirect, where OpenCode listens on the URL's own port, or an `https:` one that a proxy forwards
 * to OpenCode's listener on `callback_port`. The path is the one the listener matches, so a redirect without one is
 * refused; a bare host with a `callback_port` is allowed, because a reverse proxy that strips the path still forwards
 * the callback to the listener.
 */
function redirectProblem(value: string, callbackPort?: number): string | undefined {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return "must be a valid URL"
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "must use http: or https:"
  if (url.protocol === "http:" && !LOOPBACK_HOSTS.has(url.hostname)) return "must use the host localhost, 127.0.0.1 or [::1] with http:"
  if (url.protocol === "http:" && url.port === "") return "must include an explicit port with http:"
  if (url.username !== "" || url.password !== "") return "must not include credentials"
  if (value.includes("?") || value.includes("#")) return "must not include a query or fragment"
  if (url.pathname === "/" && callbackPort === undefined) return "must include a path, such as /callback, or a callback_port with a proxy that strips it"
  return undefined
}

/** An `https:` address with a host, and no user name, password or fragment. The query is the server's own. */
function metadataUrlProblem(value: string): string | undefined {
  if (value.length > MAX_METADATA_URL_LENGTH) return `must be at most ${MAX_METADATA_URL_LENGTH} characters`
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return "must be a valid URL"
  }
  if (url.protocol !== "https:") return "must use https:"
  if (url.username !== "" || url.password !== "") return "must not include credentials"
  if (value.includes("#")) return "must not include a fragment"
  return undefined
}

/** A host broker endpoint: `http:` or `https:`, with no credentials or fragment. */
function brokerUrlProblem(value: string): string | undefined {
  if (value.length > MAX_METADATA_URL_LENGTH) return `must be at most ${MAX_METADATA_URL_LENGTH} characters`
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return "must be a valid URL"
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "must use http: or https:"
  if (url.username !== "" || url.password !== "") return "must not include credentials"
  if (value.includes("#")) return "must not include a fragment"
  return undefined
}

const isPort = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 65535

/** The user scopes a list names, or the problem with it. */
export function scopeListProblem(value: unknown): string | undefined {
  if (!Array.isArray(value) || value.length === 0) return "must be a non-empty list of scope names"
  if (!value.every((scope): scope is string => typeof scope === "string" && NO_SPACES.test(scope) && SCOPE.test(scope))) return "must list Slack user scopes such as channels:read"
  if (new Set(value).size !== value.length) return "must not list a scope twice"
  return undefined
}

function parseOAuthBlock(raw: unknown, prefix: string, checkConsistency: boolean): OAuthOverride {
  if (!isRecord(raw)) throw invalid(prefix, "is not an object", `Set ${prefix} to an object such as { "client_id": "…" }.`)
  const unknown = Object.keys(raw).find((key) => !OAUTH_KEYS.includes(key))
  if (unknown !== undefined) throw invalid(`${prefix}.${unknown}`, "is not an oauth option", `Remove it. Supported oauth options are ${OAUTH_KEYS.join(", ")}.`)

  const clientId = raw["client_id"]
  if (clientId !== undefined && (typeof clientId !== "string" || !NO_SPACES.test(clientId))) {
    throw invalid(`${prefix}.client_id`, "must be a non-empty string without spaces", "Copy the client ID from the Basic Information page of the Slack app.")
  }
  const rawPort = raw["callback_port"]
  if (rawPort !== undefined && !isPort(rawPort)) {
    throw invalid(`${prefix}.callback_port`, "must be a whole number from 1 to 65535", "Set it to the local port that receives the forwarded callback.")
  }
  const port = rawPort as number | undefined
  const redirectUri = raw["redirect_uri"]
  if (redirectUri !== undefined) {
    const redirectError = typeof redirectUri === "string" ? redirectProblem(redirectUri, port) : "must be a string"
    if (typeof redirectUri !== "string" || redirectError !== undefined) {
      throw invalid(`${prefix}.redirect_uri`, redirectError ?? "must be a string", `Use a URL registered on the Slack app, such as ${DEFAULT_REDIRECT_URI}.`)
    }
  }
  if (checkConsistency && redirectUri !== undefined) {
    checkRedirectPair(redirectUri as string, port, prefix)
  }

  const scopes = raw["scopes"]
  if (scopes !== undefined) {
    const problem = scopeListProblem(scopes)
    if (problem !== undefined) throw invalid(`${prefix}.scopes`, problem, `List Slack user scopes, for example ${JSON.stringify(DEFAULT_SCOPES)}.`)
  }
  const clientSecret = raw["client_secret"]
  if (clientSecret !== undefined && (typeof clientSecret !== "string" || clientSecret === "")) {
    throw invalid(`${prefix}.client_secret`, "must be a non-empty string", "Set it to {env:SLACK_CLIENT_SECRET} and export that variable, or remove it to use PKCE.")
  }
  const metadataUrl = raw["auth_server_metadata_url"]
  const metadataProblem = metadataUrl === undefined ? undefined : typeof metadataUrl === "string" ? metadataUrlProblem(metadataUrl) : "must be a string"
  if (metadataProblem !== undefined) {
    throw invalid(`${prefix}.auth_server_metadata_url`, metadataProblem, "Set it to the https: address of your host's own OAuth metadata document, or remove it to use Slack's.")
  }

  const cs = clientSecret
  return {
    ...(clientId === undefined ? {} : { clientId: clientId as string }),
    ...(cs === undefined ? {} : { clientSecret: cs as string }),
    ...(redirectUri === undefined ? {} : { redirectUri: redirectUri as string }),
    ...(port === undefined ? {} : { callbackPort: port }),
    ...(scopes === undefined ? {} : { scopes: [...(scopes as readonly string[])] }),
    ...(metadataUrl === undefined ? {} : { authServerMetadataUrl: metadataUrl as string }),
  }
}

function checkRedirectPair(redirectUri: string, callbackPort: number | undefined, prefix: string): void {
  const hosted = new URL(redirectUri).protocol === "https:"
  if (callbackPort !== undefined && !hosted) {
    throw invalid(`${prefix}.callback_port`, "applies only to an https: redirect_uri", "Remove it: with a loopback redirect, OpenCode listens on that URL's port.")
  }
  if (callbackPort === undefined && hosted) {
    throw invalid(`${prefix}.callback_port`, "must be set with an https: redirect_uri", "Set it to the local port your proxy forwards the redirect to.")
  }
}

/** The environment variables a host sets instead of writing `oauth.redirect_uri` and `oauth.callback_port` in a file. */
export const OAUTH_REDIRECT_ENV = "SLACK_OAUTH_REDIRECT_URI"
export const OAUTH_PORT_ENV = "SLACK_OAUTH_CALLBACK_PORT"

/**
 * The redirect an environment pair names, or undefined when neither variable is set. Both must be set together: a URI
 * without the local port, or a port without the URI that a proxy forwards, is half a redirect, so it is refused rather
 * than half-applied.
 *
 * The pair exists for a hosted deployment: an `https:` address a reverse proxy serves, and the local port that address
 * forwards to. A loopback `http:` redirect already carries its own port in the URI and needs no pair, so it is refused
 * here with that reason rather than a generic one.
 */
function redirectFromEnv(env: Readonly<Record<string, string | undefined>>): { readonly redirectUri: string; readonly callbackPort: number } | undefined {
  const uri = env[OAUTH_REDIRECT_ENV]?.trim() ?? ""
  const portText = env[OAUTH_PORT_ENV]?.trim() ?? ""
  if (uri === "" && portText === "") return undefined
  const next = `Set both ${OAUTH_REDIRECT_ENV} and ${OAUTH_PORT_ENV}, or unset both.`
  if (uri === "") throw invalid("", `is not a usable redirect: ${OAUTH_REDIRECT_ENV} is empty while ${OAUTH_PORT_ENV} is set`, next)
  if (portText === "") throw invalid("", `is not a usable redirect: ${OAUTH_PORT_ENV} is empty while ${OAUTH_REDIRECT_ENV} is set`, next)
  const port = /^\d{1,5}$/u.test(portText) ? Number(portText) : undefined
  if (port === undefined || !isPort(port)) throw invalid("", `is not a usable redirect: ${OAUTH_PORT_ENV} must be a port from 1 to 65535`, next)
  const problem = redirectProblem(uri, port)
  if (problem !== undefined) {
    throw invalid("", `is not a usable redirect: ${OAUTH_REDIRECT_ENV} ${problem}`, next)
  }
  if (new URL(uri).protocol !== "https:") {
    throw invalid(
      "",
      `is not a usable redirect: ${OAUTH_REDIRECT_ENV} must be an https: address, because the pair names a proxy's public address and the local port it forwards to`,
      `Set ${OAUTH_REDIRECT_ENV} to the https: address your proxy serves, or unset both variables and set oauth.redirect_uri to your loopback http: address, which carries its own port.`,
    )
  }
  return { redirectUri: uri, callbackPort: port }
}

/** Merge global `options.oauth` with an alias's `accounts.<alias>.oauth` override and check redirect consistency. */
export function effectiveOAuth(globalOAuth: OAuthOptions, aliasOAuth: OAuthOverride | undefined, alias: string): OAuthOptions {
  if (aliasOAuth === undefined) return globalOAuth
  const redirectUri = aliasOAuth.redirectUri ?? globalOAuth.redirectUri
  let callbackPort: number | undefined
  if (aliasOAuth.callbackPort !== undefined) {
    callbackPort = aliasOAuth.callbackPort
  } else if (aliasOAuth.redirectUri !== undefined && new URL(aliasOAuth.redirectUri).protocol === "http:") {
    callbackPort = undefined
  } else {
    callbackPort = globalOAuth.callbackPort
  }
  checkRedirectPair(redirectUri, callbackPort, `accounts.${alias}.oauth`)
  const clientId = aliasOAuth.clientId ?? globalOAuth.clientId
  const clientSecret = aliasOAuth.clientSecret ?? (aliasOAuth.clientId !== undefined ? undefined : globalOAuth.clientSecret)
  const authServerMetadataUrl = aliasOAuth.authServerMetadataUrl ?? globalOAuth.authServerMetadataUrl
  return {
    ...(clientId === undefined ? {} : { clientId }),
    ...(clientSecret === undefined ? {} : { clientSecret }),
    redirectUri,
    redirectSource: aliasOAuth.redirectUri === undefined && aliasOAuth.callbackPort === undefined ? globalOAuth.redirectSource : "configured",
    ...(callbackPort === undefined ? {} : { callbackPort }),
    scopes: aliasOAuth.scopes ?? globalOAuth.scopes,
    ...(authServerMetadataUrl === undefined ? {} : { authServerMetadataUrl }),
  }
}

function parseAliasAuth(profile: unknown, alias: string, globalOAuth: OAuthOptions): AliasAuthSettings {
  if (!isRecord(profile)) return { mode: "oauth" }
  const modeRaw = profile["mode"]
  let mode: AccountAuthMode = "oauth"
  let modeExplicit = false
  if (modeRaw !== undefined) {
    if (modeRaw !== "oauth" && modeRaw !== "broker") {
      throw invalid(`accounts.${alias}.mode`, 'must be "oauth" or "broker"', 'Set mode to "oauth" or "broker".')
    }
    mode = modeRaw
    modeExplicit = true
  }
  let oauth: OAuthOverride | undefined
  if (profile["oauth"] !== undefined) {
    oauth = parseOAuthBlock(profile["oauth"], `accounts.${alias}.oauth`, false)
    effectiveOAuth(globalOAuth, oauth, alias)
  }
  let brokerEndpoint: string | undefined
  let brokerOrgId: string | undefined
  let brokerConnectorKind: string | undefined
  if (profile["broker"] !== undefined) {
    if (mode !== "broker") {
      throw invalid(`accounts.${alias}.broker`, 'applies only when mode is "broker"', 'Set mode to "broker" or remove broker.')
    }
    const rawBroker = profile["broker"]
    if (!isRecord(rawBroker)) {
      throw invalid(`accounts.${alias}.broker`, "is not an object", `Set accounts.${alias}.broker to { "endpoint": "https://..." }.`)
    }
    const unknown = Object.keys(rawBroker).find((key) => !BROKER_KEYS.includes(key))
    if (unknown !== undefined) {
      throw invalid(`accounts.${alias}.broker.${unknown}`, "is not a broker option", `Remove it. Supported keys are ${BROKER_KEYS.join(", ")}.`)
    }
    const endpoint = rawBroker["endpoint"]
    if (endpoint !== undefined) {
      const problem = typeof endpoint === "string" ? brokerUrlProblem(endpoint) : "must be a string"
      if (typeof endpoint !== "string" || problem !== undefined) {
        throw invalid(`accounts.${alias}.broker.endpoint`, problem ?? "must be a string", "Set endpoint to a valid http: or https: broker URL.")
      }
      brokerEndpoint = endpoint.trim()
    }
    const orgIdRaw = rawBroker["orgId"]
    if (orgIdRaw !== undefined) {
      if (typeof orgIdRaw !== "string" || orgIdRaw.trim() === "") {
        throw invalid(`accounts.${alias}.broker.orgId`, "must be a non-empty string", "Set orgId to the organisation identifier or remove it.")
      }
      brokerOrgId = orgIdRaw.trim()
    }
    const kindRaw = rawBroker["connectorKind"]
    if (kindRaw !== undefined) {
      if (typeof kindRaw !== "string" || !CONNECTOR_KIND.test(kindRaw)) {
        throw invalid(`accounts.${alias}.broker.connectorKind`, "must be a lowercase connector kind such as slack", "Set connectorKind to slack or remove it.")
      }
      brokerConnectorKind = kindRaw
    }
  }
  return {
    mode,
    ...(modeExplicit ? { modeExplicit: true } : {}),
    ...(oauth === undefined ? {} : { oauth }),
    ...(brokerEndpoint === undefined ? {} : { brokerEndpoint }),
    ...(brokerOrgId === undefined ? {} : { brokerOrgId }),
    ...(brokerConnectorKind === undefined ? {} : { brokerConnectorKind }),
  }
}

/** Read and check the plugin's own options; a problem is an `OPTIONS_INVALID` error with a next step. */
export function readOptions(raw: unknown, env: Readonly<Record<string, string | undefined>> = process.env): SlackOptions {
  const options = raw ?? {}
  if (!isRecord(options)) throw invalid("", "is not an object", "Set the plugin's options to an object, or remove them.")
  const unknown = Object.keys(options).find((key) => !TOP_KEYS.includes(key))
  if (unknown !== undefined) throw invalid(unknown, "is not an option this plugin declares", `Remove it. The plugin's options are ${TOP_KEYS.join(", ")}.`)

  const oauthRaw = parseOAuthBlock(options["oauth"] ?? {}, "oauth", false)
  // The redirect order: this install's `oauth`, then the environment pair, then the plugin's loopback default.
  const configuredRedirect =
    oauthRaw.redirectUri === undefined && oauthRaw.callbackPort === undefined ? redirectFromEnv(env) : undefined
  const redirectUri = oauthRaw.redirectUri ?? configuredRedirect?.redirectUri ?? DEFAULT_REDIRECT_URI
  const callbackPort = oauthRaw.callbackPort ?? configuredRedirect?.callbackPort
  checkRedirectPair(redirectUri, callbackPort, "oauth")
  const globalOAuth: OAuthOptions = {
    ...(oauthRaw.clientId === undefined ? {} : { clientId: oauthRaw.clientId }),
    ...(oauthRaw.clientSecret === undefined ? {} : { clientSecret: oauthRaw.clientSecret }),
    redirectUri,
    redirectSource: oauthRaw.redirectUri === undefined && configuredRedirect === undefined ? "default" : "configured",
    ...(callbackPort === undefined ? {} : { callbackPort }),
    scopes: oauthRaw.scopes ?? DEFAULT_SCOPES,
    ...(oauthRaw.authServerMetadataUrl === undefined ? {} : { authServerMetadataUrl: oauthRaw.authServerMetadataUrl }),
  }

  let connectorTokenEndpoint: string | undefined
  if (options["connectorTokenEndpoint"] !== undefined) {
    const rawEndpoint = options["connectorTokenEndpoint"]
    const problem = typeof rawEndpoint === "string" ? brokerUrlProblem(rawEndpoint) : "must be a string"
    if (typeof rawEndpoint !== "string" || problem !== undefined) {
      throw invalid("connectorTokenEndpoint", problem ?? "must be a string", "Set connectorTokenEndpoint to a valid http: or https: host broker URL.")
    }
    connectorTokenEndpoint = rawEndpoint.trim()
  }

  const aliasAuth: Record<string, AliasAuthSettings> = {}
  const rawAccounts = options["accounts"]
  if (rawAccounts !== undefined) {
    if (!isRecord(rawAccounts)) throw invalid("accounts", "is not an object", "Set accounts to a map of alias to profile.")
    for (const [alias, profile] of Object.entries(rawAccounts)) {
      aliasAuth[alias] = parseAliasAuth(profile, alias, globalOAuth)
    }
  }

  const events = options["events"] ?? {}
  if (!isRecord(events)) throw invalid("events", "is not an object", 'Set events to an object such as { "channels": ["C…"] }.')
  const unknownEvents = Object.keys(events).find((key) => !EVENTS_KEYS.includes(key))
  if (unknownEvents !== undefined) throw invalid(`events.${unknownEvents}`, "is not an events option", `Remove it. Supported events options are ${EVENTS_KEYS.join(", ")}.`)
  const channels = events["channels"] ?? []
  if (!Array.isArray(channels) || !channels.every((id) => typeof id === "string" && CHANNEL_ID.test(id))) {
    throw invalid("events.channels", "must be a list of channel ids", "List ids such as C0123ABCD45, or leave the option out and pass scope.channels with each read. Direct and group direct messages are refused by events_list (use direct_list).")
  }
  if (new Set(channels).size !== channels.length) throw invalid("events.channels", "lists an id twice", "Remove the duplicate id.")
  if (channels.length > MAX_DISCOVERED_CHANNELS) throw invalid("events.channels", `lists more than ${MAX_DISCOVERED_CHANNELS} ids`, `Keep at most ${MAX_DISCOVERED_CHANNELS} channel ids.`)
  const excludeChannels = events["excludeChannels"] ?? []
  if (!Array.isArray(excludeChannels) || !excludeChannels.every((id) => typeof id === "string" && CHANNEL_ID.test(id))) {
    throw invalid("events.excludeChannels", "must be a list of channel ids", "List ids such as C0123ABCD45 to omit from automatic discovery.")
  }
  if (new Set(excludeChannels).size !== excludeChannels.length) throw invalid("events.excludeChannels", "lists an id twice", "Remove the duplicate id.")
  if (excludeChannels.length > MAX_DISCOVERED_CHANNELS) throw invalid("events.excludeChannels", `lists more than ${MAX_DISCOVERED_CHANNELS} ids`, `Keep at most ${MAX_DISCOVERED_CHANNELS} channel ids.`)

  const autoBroker = connectorTokenEndpoint !== undefined || hasHostConnectorToken(env) || hasHostServiceRead(env)

  return {
    oauth: globalOAuth,
    channels: [...(channels as readonly string[])],
    excludeChannels: [...(excludeChannels as readonly string[])],
    ...(connectorTokenEndpoint === undefined ? {} : { connectorTokenEndpoint }),
    ...(autoBroker ? { autoBroker: true } : {}),
    aliasAuth,
  }
}
