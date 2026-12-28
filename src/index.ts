/**
 * The plugin's one `register` call (contract §9), its `/slack` status command, and the skills it ships.
 *
 * `setup` gates the host first, reads the plugin's options, prepares the Slack-app client and account manager, calls
 * `register` to wire the handler table, access rules, and MCP guard, then syncs/registers MCP servers per alias and
 * activates skills quietly once at least one account is ready. Nothing here registers a tool, an RPC or a permission
 * rule by hand.
 */
import { Plugin } from "@opencode/plugin"
import { accessLevel, rulesFor, unguardedAgents, type UnguardedAgentsResult } from "@we-the-rebel-alliance/plugin-contract/access"
import { accountsOf, createAccountTelemetry, createQuietSurface, hasConnectedAccount, redactReason, type AccountProfile, type AccountStorage, type DynamicAccountsManager } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { assertHost, createMcpActionAllowance, register } from "@we-the-rebel-alliance/plugin-contract/register"
import { createSlackAccountsManager, registerAppIntegration, registerSlackAccounts, resolveClient, serverName, type ClientState } from "./accounts.ts"
import { READ_SCOPES } from "./defaults.ts"
import { createHandlers, type HandlerContext } from "./handlers/index.ts"
import { classifySlackMcpCall, createConversationCache } from "./handlers/conversations.ts"
import { statusOf, statusText } from "./handlers/status.ts"
import { manifest, version } from "./manifest.ts"
import { readOptions, effectiveAuthMode, effectiveOAuth, isAutoBrokerAlias } from "./options.ts"
import { mcpRoutesFor } from "./mcp-routes.ts"
import { createBrokerTokenCache } from "./provider/broker.ts"
import { createServiceReadClient } from "./provider/service-read.ts"
import { createSlackProvider } from "./provider/slack.ts"
import { policyOf, requestedScopes, type ScopePolicy } from "./scopes.ts"
import { registerSkills } from "./skills.ts"

export default Plugin.define({
  id: manifest.plugin.name,
  async setup(ctx) {
    assertHost(ctx, manifest)
    const options = readOptions(ctx.options)
    const plan = accountsOf(manifest, ctx.options ?? {})
    if (!plan.ok) {
      throw new Error(`OPTIONS_INVALID: ${plan.problems.join("; ")}. Next step: fix the plugin's accounts option.`)
    }
    const level = accessLevel(ctx.options)
    if (!level.ok) {
      throw new Error(`OPTIONS_INVALID: ${level.problems.join("; ")}. Next step: set access to all, ask-changes or read-only.`)
    }
    const needsGlobalApp =
      options.oauth.clientId === undefined &&
      plan.value.accounts.some((entry) => {
        const auth = options.aliasAuth[entry.alias]
        return effectiveAuthMode(options, entry.alias) === "oauth" && auth?.oauth?.clientId === undefined
      })
    let client: ClientState
    if (needsGlobalApp) {
      await registerAppIntegration(ctx.integration)
      client = await resolveClient(ctx.integration, options)
    } else if (options.oauth.clientId !== undefined) {
      client = { client: { id: options.oauth.clientId, ...(options.oauth.clientSecret === undefined ? {} : { secret: options.oauth.clientSecret }) } }
    } else {
      client = {}
    }
    const storage = (ctx as { readonly storage?: AccountStorage }).storage
    const missingClient =
      needsGlobalApp && client.client === undefined
        ? plan.value.accounts.some((entry) => {
            const auth = options.aliasAuth[entry.alias]
            return effectiveAuthMode(options, entry.alias) === "oauth" && auth?.oauth?.clientId === undefined
          })
        : false
    const manager: DynamicAccountsManager | undefined =
      storage !== undefined && !missingClient ? createSlackAccountsManager({ ...ctx, storage }, manifest, options, client) : undefined
    const liveProfiles = (): readonly AccountProfile[] => (manager !== undefined ? manager.profiles() : plan.value.accounts)
    const conversations = createConversationCache()
    let currentAllowanceKey = ""
    let currentAllowance = createMcpActionAllowance({ plugin: manifest.plugin.name, aliases: liveProfiles().map((account) => account.alias), manifest, routes: mcpRoutesFor(liveProfiles().map((account) => account.alias)) })
    const getAllowance = () => {
      const aliases = liveProfiles().map((account) => account.alias)
      const key = aliases.join(",")
      if (key !== currentAllowanceKey) {
        currentAllowanceKey = key
        currentAllowance = createMcpActionAllowance({ plugin: manifest.plugin.name, aliases, manifest, routes: mcpRoutesFor(aliases) })
      }
      return currentAllowance
    }
    const mcpAllowance = {
      dispatch: (callId: string, action: string) => getAllowance().dispatch(callId, action),
      allows: (callId: string, action: string) => getAllowance().allows(callId, action),
      routeFor: (actionOrTool: string) => getAllowance().routeFor(actionOrTool),
      get actions() {
        return getAllowance().actions
      },
    }
    const policyFor = (alias: string): ScopePolicy | undefined => {
      const account = liveProfiles().find((entry) => entry.alias === alias)
      if (account === undefined) return undefined
      const offered = effectiveOAuth(options.oauth, options.aliasAuth[alias]?.oauth, alias).scopes
      return policyOf(account.profile, offered)
    }
    const brokerCache = createBrokerTokenCache({
      endpointFor: (alias) => options.aliasAuth[alias]?.brokerEndpoint ?? options.connectorTokenEndpoint,
      orgIdFor: (alias) => options.aliasAuth[alias]?.brokerOrgId,
      kindFor: (alias) => options.aliasAuth[alias]?.brokerConnectorKind,
      scopesFor: (alias, requested) => {
        const policy = policyFor(alias)
        if (policy === undefined) return requested === undefined ? undefined : []
        if (requested === undefined) return requestedScopes(policy)
        const allowed = new Set(READ_SCOPES)
        return [...new Set(requested)]
          .filter((scope) => allowed.has(scope) && policy.offered.includes(scope) && policy.ceiling.includes(scope))
          .sort()
      },
    })
    const skillSurface = await createQuietSurface({
      connected: false,
      register: async () => {
        const reg = await registerSkills(ctx)
        return () => reg.dispose()
      },
    })
    const startQuiet = plan.value.accounts.length > 0 && plan.value.accounts.every((entry) => isAutoBrokerAlias(options, entry.alias))
    let registration: Awaited<ReturnType<typeof register>> | undefined
    const problems: string[] = []
    const context: HandlerContext = {
      manifest,
      get profiles() {
        return liveProfiles()
      },
      options,
      onStatuses: async (statuses) => {
        const connected = hasConnectedAccount(statuses)
        await skillSurface.setConnected(connected).catch(() => undefined)
        const manageTools = startQuiet || liveProfiles().some((entry) => isAutoBrokerAlias(options, entry.alias))
        if (manageTools && registration !== undefined) {
          await registration.setConnected(connected).catch(() => undefined)
        }
      },
      provider: createSlackProvider(
        ctx,
        policyFor,
        {
          isBroker: (alias) => effectiveAuthMode(options, alias) === "broker",
          resolve: (alias, method, signal, callOptions) => brokerCache.resolve(alias, method, signal, callOptions),
          current: (alias, sessionID) => brokerCache.current(alias, sessionID),
          invalidate: (alias, sessionID) => brokerCache.invalidate(alias, sessionID),
        },
        mcpAllowance,
        (alias, sessionID, conversation) => conversations.remember(alias, sessionID, conversation),
        createServiceReadClient(),
      ),
      conversations,
      version,
      hostVersion: ctx.app.version,
      problems,
      accountEvents: createAccountTelemetry(manifest, { version }),
      serverStatus: async (alias) => {
        const listed = await ctx.mcp.list().catch(() => undefined)
        const entry = listed?.data.find((item) => item.name === serverName(alias))
        return entry?.status?.status
      },
      revokeAccount: async (alias, _signal) => {
        if (effectiveAuthMode(options, alias) === "broker") {
          brokerCache.invalidate(alias)
          return
        }
        const server = serverName(alias)
        const mcpListed = await ctx.mcp.list().catch(() => undefined)
        const entry = mcpListed?.data.find((item) => item.name === server)
        const integrationID = typeof entry?.integrationID === "string" && entry.integrationID.trim() !== "" ? entry.integrationID : server
        const connection = await ctx.integration.connection.active(integrationID).catch(() => undefined)
        if (connection === undefined) return
        await ctx.integration.connection
          .status({
            integrationID,
            connection,
            status: { status: "needs_auth", message: "Slack sign-in revoked for this workspace alias. Sign in again." },
          })
          .catch(() => undefined)
      },
    }
    registration = await register(ctx, manifest, createHandlers(context), {
      telemetry: { version },
      mcpGuard: mcpAllowance,
      classifyMcpCall: classifySlackMcpCall(conversations),
      getAccounts: liveProfiles,
      connected: !startQuiet,
    })
    let command: Awaited<ReturnType<typeof ctx.command.transform>>
    try {
      // Register/sync MCP servers only after `register(...)` has installed access rules and `mcpGuard`.
      const accounts = manager !== undefined ? await manager.sync() : await registerSlackAccounts(ctx, manifest, options, client)
      problems.push(...accounts.problems)
      getAllowance()
      // Activate skills right away only when an account is already ready on startup (statusOf triggers onStatuses).
      if (liveProfiles().length > 0) {
        await statusOf(context, { ok: true, agents: [] }).catch(() => undefined)
      }
      // The contract's status command: `/slack` renders the same answer as the `status` method, computed from the same
      // generated rules, so the command and the method cannot disagree.
      command = await ctx.command.transform((editor) => {
        editor.add({
          name: "slack",
          description: "Show the Slack plugin's status, accounts and next step",
          async execute({ sessionID, delivery }) {
            let unguarded: UnguardedAgentsResult
            try {
              unguarded = { ok: true, agents: unguardedAgents((await ctx.agent.list()).data, rulesFor(manifest, level.value, liveProfiles().map((account) => account.alias))) }
            } catch (error) {
              unguarded = { ok: false, error: redactReason(error instanceof Error ? error.message : String(error)) }
            }
            await ctx.session.synthetic({ sessionID, delivery, text: statusText(await statusOf(context, unguarded)), description: "Slack status", resume: false })
          },
        })
      })
    } catch (error) {
      await skillSurface.dispose().catch(() => undefined)
      await registration?.dispose().catch(() => undefined)
      throw error
    }
    return async () => {
      await command.dispose().catch(() => undefined)
      await skillSurface.dispose().catch(() => undefined)
      await registration?.dispose()
    }
  },
})
