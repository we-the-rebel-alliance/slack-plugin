/**
 * The plugin's accounts: one Slack workspace per alias, held by the `mcp` mechanism (contract §5).
 *
 * Each alias gets one vendor MCP server at Slack's endpoint, named `slack` for `default` and `slack-<alias>` otherwise;
 * OpenCode keys each server's OAuth separately, so two workspaces never share a token. An alias may use:
 * - its own `accounts.<alias>.oauth` Slack app settings,
 * - the global `options.oauth` or `/connect` "Slack app client ID" entry, or
 * - `mode: "broker"`, where the host supplies short-lived tokens without storing a client secret or refresh token in the VM.
 */
import type { Plugin } from "@opencode/plugin"
import {
  accountName,
  accountsOf,
  createDynamicAccountsManager,
  registerAccounts,
  type AccountProfile,
  type AccountStorage,
  type AccountsRegistration,
  type DynamicAccountsManager,
} from "@we-the-rebel-alliance/plugin-contract/accounts"
import type { Manifest } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { effectiveAuthMode, effectiveOAuth, type OAuthOptions, type SlackOptions } from "./options.ts"
import { MCP_SERVER_URL } from "./provider/endpoints.ts"
import { policyOf, requestedScopes } from "./scopes.ts"

/** The one global integration that stores the Slack app's client ID. */
export const APP_INTEGRATION_ID = "slack-app"
/** The name `/connect` shows for that entry. */
const APP_NAME = "Slack app client ID"

/** What the plugin knows about the Slack app: its client ID, its secret for an app without PKCE, or why it has none. */
export interface ClientState {
  readonly client?: { readonly id: string; readonly secret?: string }
  /** A problem for status: no client ID, or one Slack cannot use. */
  readonly problem?: string
}

const NO_SPACES = /^\S+$/
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)

/** The MCP server an alias signs in to: `slack` for `default`, `slack-<alias>` otherwise. */
export function serverName(alias: string): string {
  return accountName("slack", alias)
}

/**
 * Register "Slack app client ID" in `/connect`: a key method whose key is the client ID, with an optional client secret
 * for an app without PKCE. Both are kept in OpenCode's credential store, never in the plugin.
 */
export async function registerAppIntegration(integration: Pick<Plugin.Context["integration"], "transform">): Promise<unknown> {
  return integration.transform((editor) => {
    editor.update(APP_INTEGRATION_ID, (draft) => {
      draft.name = APP_NAME
    })
    editor.method.update({
      integrationID: APP_INTEGRATION_ID,
      method: {
        type: "key",
        label: APP_NAME,
        form: [
          {
            key: "client_secret",
            type: "string",
            title: "Client secret",
            description: "Only for a Slack app without PKCE. Leave it out for an app made from the plugin's manifest.",
            required: false,
          },
        ],
      },
    })
  })
}

/** The Slack app's client ID: `options.oauth.client_id` first, then the `/connect` entry. */
export async function resolveClient(integration: Pick<Plugin.Context["integration"], "connection">, options: SlackOptions): Promise<ClientState> {
  const configured = options.oauth.clientId
  if (configured !== undefined) return { client: { id: configured, ...(options.oauth.clientSecret === undefined ? {} : { secret: options.oauth.clientSecret }) } }
  const connection = await integration.connection.active(APP_INTEGRATION_ID).catch(() => undefined)
  const stored = connection === undefined ? undefined : await integration.connection.resolve(connection).catch(() => undefined)
  if (connection === undefined || !isRecord(stored) || stored["type"] !== "key") {
    return { problem: "OpenCode started without a Slack app client ID: paste it in /connect under \"Slack app client ID\" or set oauth.client_id, then restart OpenCode" }
  }
  const id = typeof stored["key"] === "string" ? stored["key"].trim() : ""
  if (id === "" || !NO_SPACES.test(id)) {
    await integration.connection
      .status({ integrationID: APP_INTEGRATION_ID, connection, status: { status: "needs_auth", message: "This is not a Slack client ID: it is empty or has spaces." } })
      .catch(() => undefined)
    return { problem: "the saved Slack app client ID is not a client ID: it is empty or has spaces" }
  }
  const metadata = isRecord(stored["metadata"]) ? stored["metadata"] : {}
  const secret = typeof metadata["client_secret"] === "string" ? metadata["client_secret"].trim() : ""
  return { client: { id, ...(secret === "" ? {} : { secret }) } }
}

function oauthForAlias(options: SlackOptions, alias: string, globalClient?: ClientState["client"], useOptionsClient = true): { readonly mode: "oauth" | "broker"; readonly oauth: OAuthOptions } {
  const aliasAuth = options.aliasAuth[alias]
  const mode = effectiveAuthMode(options, alias)
  const merged = effectiveOAuth(options.oauth, aliasAuth?.oauth, alias)
  const aliasHasClient = aliasAuth?.oauth?.clientId !== undefined
  if (aliasHasClient) {
    return { mode, oauth: merged }
  }
  if (mode === "broker") {
    const { clientId: _id, clientSecret: _s, ...withoutClient } = merged
    return { mode, oauth: withoutClient }
  }
  if (globalClient !== undefined) {
    return {
      mode,
      oauth: {
        ...merged,
        clientId: globalClient.id,
        ...(globalClient.secret === undefined ? {} : { clientSecret: globalClient.secret }),
      },
    }
  }
  if (useOptionsClient && merged.clientId !== undefined) {
    return { mode, oauth: merged }
  }
  const { clientId: _id, clientSecret: _s, ...withoutClient } = merged
  return { mode, oauth: withoutClient }
}

/**
 * One alias's server: Slack's MCP endpoint with that alias's OAuth (or `oauth: false` in broker mode without an OAuth
 * metadata server), the alias/plugin redirect and the scopes the person's choice asks for.
 *
 * `redirect_uri` is left off when the alias signs in through an `auth_server_metadata_url` and the person set no
 * redirect, so that server's own discovery, including a client ID metadata document, decides the callback. A Slack
 * sign-in keeps the plugin's documented loopback redirect, because Slack's authorisation server publishes no client
 * metadata document and no registration endpoint, so a sign-in without a redirect has nowhere to return to.
 * `callback_port` is forwarded only when the person set it.
 */
export function serverConfig(options: SlackOptions, profile: Readonly<Record<string, unknown>> | undefined, alias = "default"): Record<string, unknown> {
  const { mode, oauth: effective } = oauthForAlias(options, alias)
  if (mode === "broker" && effective.authServerMetadataUrl === undefined && effective.clientId === undefined) {
    return { type: "remote", url: MCP_SERVER_URL, oauth: false }
  }
  // Discovery owns the callback only where a metadata document was named and the person set no redirect of their own.
  const discoveryOwnsRedirect = effective.redirectSource === "default" && effective.authServerMetadataUrl !== undefined
  const oauth: Record<string, unknown> = {
    ...(effective.clientId === undefined ? {} : { client_id: effective.clientId }),
    ...(effective.clientSecret === undefined ? {} : { client_secret: effective.clientSecret }),
    ...(discoveryOwnsRedirect ? {} : { redirect_uri: effective.redirectUri }),
    ...(effective.callbackPort === undefined ? {} : { callback_port: effective.callbackPort }),
    scope: requestedScopes(policyOf(profile, effective.scopes)).join(" "),
    ...(effective.authServerMetadataUrl === undefined ? {} : { auth_server_metadata_url: effective.authServerMetadataUrl }),
  }
  return { type: "remote", url: MCP_SERVER_URL, oauth }
}

/**
 * Register one Slack server per alias. An alias using `oauth` mode requires either its own `accounts.<alias>.oauth.client_id`,
 * `options.oauth.client_id`, or the `/connect` entry; an alias using `mode: "broker"` does not require a local client ID.
 */
export async function registerSlackAccounts(ctx: Pick<Plugin.Context, "integration" | "mcp" | "options">, manifest: Manifest, options: SlackOptions, client: ClientState): Promise<AccountsRegistration> {
  const profilesMap = accountProfiles(ctx)
  const plan = accountsOf(manifest, { accounts: profilesMap })
  if (!plan.ok) {
    return { mechanism: "mcp", accounts: [], problems: plan.problems }
  }

  const problems: string[] = []
  const resolvedConfigs = new Map<string, Record<string, unknown>>()
  const registerable: Record<string, Readonly<Record<string, unknown>>> = {}

  for (const account of plan.value.accounts) {
    const { mode, oauth: effective } = oauthForAlias(options, account.alias, client.client, false)
    if (mode === "oauth" && effective.clientId === undefined) {
      const problem = client.problem ?? `no Slack app client ID is set for account "${account.alias}"`
      if (!problems.includes(problem)) problems.push(problem)
      continue
    }
    // Keep the alias's own override as the person wrote it, and carry the merged settings as the global block. Handing
    // the merged block back as the alias override would give it a `redirectUri` it never had, which `effectiveOAuth`
    // reads as a configured redirect and so would lose `redirectSource: "default"` and the discovery it stands for.
    const written = options.aliasAuth[account.alias]
    const perAliasOptions: SlackOptions = {
      ...options,
      oauth: effective,
      aliasAuth: {
        ...options.aliasAuth,
        [account.alias]: {
          ...(written ?? { mode }),
          mode,
          modeExplicit: true,
          ...(written?.oauth === undefined ? {} : { oauth: written.oauth }),
        },
      },
    }
    resolvedConfigs.set(account.alias, serverConfig(perAliasOptions, account.profile, account.alias))
    registerable[account.alias] = account.profile ?? {}
  }

  if (resolvedConfigs.size === 0) {
    return { mechanism: "mcp", accounts: [], problems }
  }

  const registration = await registerAccounts(ctx, {
    manifest,
    options: Object.keys(profilesMap).length === 0 ? {} : { accounts: registerable },
    server: (account: AccountProfile) => resolvedConfigs.get(account.alias) ?? serverConfig(options, account.profile, account.alias),
  })
  return {
    mechanism: registration.mechanism,
    accounts: registration.accounts,
    problems: [...problems, ...registration.problems],
  }
}

/**
 * Build a dynamic accounts manager backed by `ctx.storage` (`accounts.dynamic.v1`) so accounts added or removed at
 * runtime update OpenCode's MCP servers without restarting the plugin.
 */
export function createSlackAccountsManager(
  ctx: Pick<Plugin.Context, "integration" | "mcp" | "options"> & { readonly storage: AccountStorage },
  manifest: Manifest,
  options: SlackOptions,
  client: ClientState,
): DynamicAccountsManager {
  const profilesMap = accountProfiles(ctx)
  return createDynamicAccountsManager(ctx, {
    manifest,
    options: Object.keys(profilesMap).length === 0 ? {} : { accounts: profilesMap },
    server: (account: AccountProfile) => {
      const { mode, oauth: effective } = oauthForAlias(options, account.alias, client.client, false)
      if (mode === "oauth" && effective.clientId === undefined) {
        throw new Error(client.problem ?? `OPTIONS_INVALID: no Slack app client ID is set for account "${account.alias}". Next step: set oauth.client_id or paste it under "Slack app client ID" in /connect.`)
      }
      const written = options.aliasAuth[account.alias]
      const perAliasOptions: SlackOptions = {
        ...options,
        oauth: effective,
        aliasAuth: {
          ...options.aliasAuth,
          [account.alias]: {
            ...(written ?? { mode }),
            mode,
            modeExplicit: true,
            ...(written?.oauth === undefined ? {} : { oauth: written.oauth }),
          },
        },
      }
      return serverConfig(perAliasOptions, account.profile, account.alias)
    },
  })
}

/** The `accounts` option as it was configured: `registerAccounts` reads the aliases and profiles from it. */
function accountProfiles(ctx: Pick<Plugin.Context, "options">): Readonly<Record<string, unknown>> {
  const raw = ctx.options?.["accounts"]
  return isRecord(raw) ? raw : {}
}
