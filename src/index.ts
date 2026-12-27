/**
 * The plugin's one `register` call (contract §9), its `/slack` status command, and the skills it ships.
 *
 * `setup` gates the host first, registers the skills, reads the plugin's own options, registers the global Slack-app
 * sign-in and one MCP server per alias, then hands the handler table to `register`, which wires the agent tool, Code
 * Mode and the RPC from that one table and builds the bus. The account recorder is built here once, so status reads
 * from the method and the command write the same events. Nothing here registers a tool, an RPC or a permission rule
 * by hand.
 */
import { Plugin } from "@opencode/plugin"
import { accessLevel, rulesFor, unguardedAgents, type UnguardedAgentsResult } from "@we-the-rebel-alliance/plugin-contract/access"
import { accountsOf, createAccountTelemetry, redactReason } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { assertHost, createMcpActionAllowance, register } from "@we-the-rebel-alliance/plugin-contract/register"
import { registerAppIntegration, registerSlackAccounts, resolveClient, serverName, type ClientState } from "./accounts.ts"
import { createHandlers, type HandlerContext } from "./handlers/index.ts"
import { classifySlackMcpCall, createConversationCache } from "./handlers/conversations.ts"
import { statusOf, statusText } from "./handlers/status.ts"
import { manifest, version } from "./manifest.ts"
import { readOptions, effectiveOAuth } from "./options.ts"
import { mcpRoutesFor } from "./mcp-routes.ts"
import { createBrokerTokenCache } from "./provider/broker.ts"
import { createSlackProvider } from "./provider/slack.ts"
import { policyOf, requestedScopes, type ScopePolicy } from "./scopes.ts"
import { registerSkills } from "./skills.ts"

export default Plugin.define({
  id: manifest.plugin.name,
  async setup(ctx) {
    assertHost(ctx, manifest)
    const options = readOptions(ctx.options)
    const skills = await registerSkills(ctx)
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
        return (auth?.mode ?? "oauth") === "oauth" && auth?.oauth?.clientId === undefined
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
    const accounts = await registerSlackAccounts(ctx, manifest, options, client)
    const aliases = plan.value.accounts.map((account) => account.alias)
    const conversations = createConversationCache()
    const mcpAllowance = createMcpActionAllowance({ plugin: manifest.plugin.name, aliases, manifest, routes: mcpRoutesFor(aliases) })
    const policyFor = (alias: string): ScopePolicy | undefined => {
      const account = plan.value.accounts.find((entry) => entry.alias === alias)
      if (account === undefined) return undefined
      const offered = effectiveOAuth(options.oauth, options.aliasAuth[alias]?.oauth, alias).scopes
      return policyOf(account.profile, offered)
    }
    const brokerCache = createBrokerTokenCache({
      endpointFor: (alias) => options.aliasAuth[alias]?.brokerEndpoint ?? options.connectorTokenEndpoint,
      orgIdFor: (alias) => options.aliasAuth[alias]?.brokerOrgId,
      kindFor: (alias) => options.aliasAuth[alias]?.brokerConnectorKind,
      scopesFor: (alias) => {
        const policy = policyFor(alias)
        return policy === undefined ? undefined : requestedScopes(policy)
      },
    })
    const context: HandlerContext = {
      manifest,
      profiles: plan.value.accounts,
      options,
      provider: createSlackProvider(
        ctx,
        policyFor,
        {
          isBroker: (alias) => options.aliasAuth[alias]?.mode === "broker",
          resolve: (alias, method, signal, callOptions) => brokerCache.resolve(alias, method, signal, callOptions),
          current: (alias, sessionID) => brokerCache.current(alias, sessionID),
          invalidate: (alias, sessionID) => brokerCache.invalidate(alias, sessionID),
        },
        mcpAllowance,
        (alias, sessionID, conversation) => conversations.remember(alias, sessionID, conversation),
      ),
      conversations,
      version,
      hostVersion: ctx.app.version,
      problems: [...accounts.problems],
      accountEvents: createAccountTelemetry(manifest, { version }),
      serverStatus: async (alias) => {
        const listed = await ctx.mcp.list().catch(() => undefined)
        const entry = listed?.data.find((item) => item.name === serverName(alias))
        return entry?.status?.status
      },
      revokeAccount: async (alias, _signal) => {
        if (options.aliasAuth[alias]?.mode === "broker") {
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
    const registration = await register(ctx, manifest, createHandlers(context), {
      telemetry: { version },
      mcpGuard: mcpAllowance,
      classifyMcpCall: classifySlackMcpCall(conversations),
    })
    // The contract's status command: `/slack` renders the same answer as the `status` method, computed from the same
    // generated rules, so the command and the method cannot disagree.
    const command = await ctx.command.transform((editor) => {
      editor.add({
        name: "slack",
        description: "Show the Slack plugin's status, accounts and next step",
        async execute({ sessionID, delivery }) {
          let unguarded: UnguardedAgentsResult
          try {
            unguarded = { ok: true, agents: unguardedAgents((await ctx.agent.list()).data, rulesFor(manifest, level.value, aliases)) }
          } catch (error) {
            unguarded = { ok: false, error: redactReason(error instanceof Error ? error.message : String(error)) }
          }
          await ctx.session.synthetic({ sessionID, delivery, text: statusText(await statusOf(context, unguarded)), description: "Slack status", resume: false })
        },
      })
    })
    return async () => {
      await command.dispose().catch(() => undefined)
      await skills.dispose().catch(() => undefined)
      await registration.dispose()
    }
  },
})
