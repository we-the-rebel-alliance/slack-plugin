/**
 * The plugin keeps skills quiet until an account is ready on the real embedded OpenCode 2.6.7 host.
 *
 * OpenCode does not discover a plugin's `skills/` by itself: the plugin registers each one with `ctx.skill.transform`
 * once an account is ready. This test loads the built entry in the real `@opencode/sdk` host with no connected account
 * and confirms skills stay quiet while `/slack`, MCP servers, generated rules, and RPC `status` are active.
 */
import assert from "node:assert/strict"
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import type { Plugin } from "@opencode/plugin"
import { OpenCode } from "@opencode/sdk"
import { evaluate, type PermissionRule } from "@we-the-rebel-alliance/plugin-contract/access"
import { parse } from "yaml"

const PKG_VERSION = (JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string }).version
const SKILLS = readdirSync(new URL("../../skills/", import.meta.url), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort()
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** The description in a SKILL.md, parsed as YAML, checked to be real text and not a block-scalar marker. */
function expectedDescription(id: string): string {
  const text = readFileSync(new URL(`../../skills/${id}/SKILL.md`, import.meta.url), "utf8")
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1]
  assert.ok(frontmatter !== undefined, `${id}: no frontmatter`)
  const parsed = parse(frontmatter) as { description?: unknown }
  assert.equal(typeof parsed.description, "string", `${id}: description is not a string`)
  const description = String(parsed.description)
  assert.ok(description.trim() !== "" && description !== ">" && description !== "|", `${id}: description is empty or a block scalar`)
  return description
}

test("the plugin keeps skills quiet until an account is ready on the real 2.6.7 host", { timeout: 120_000 }, async () => {
  // The session's project is an empty directory with no connected Slack account, so quiet skills stay unregistered
  // while the /slack command, MCP servers, generated permission rules, and status RPC are all active.
  const project = mkdtempSync(join(tmpdir(), "slack-skills-"))
  const module = (await import(new URL("../../dist/index.js", import.meta.url).href)) as { default: Plugin.Plugin }
  const wrapper: Plugin.Plugin = {
    id: module.default.id,
    async setup(context) {
      const proxy = new Proxy(context, {
        get(target, property) {
          if (property === "options") return { oauth: { client_id: "host-test-client" }, accounts: { default: {}, work: {} } }
          return Reflect.get(target, property)
        },
      })
      return module.default.setup(proxy)
    },
  }
  const host = await OpenCode.create({
    plugins: [wrapper],
    config: { directory: project },
    app: { name: "opencode", version: "2.6.7" },
    log: { level: "error", emit: () => undefined },
  })
  try {
    const location = { directory: project }
    const session = await host.sessions.create({ location, agent: "build", permissions: [] })
    await host.sessions.prompt({ sessionID: session.id, text: "activate the skill test", delivery: "queue" }).catch(() => undefined)
    let commands: string[] = []
    for (const deadline = Date.now() + 30_000; Date.now() < deadline; ) {
      commands = (await host.command.list({ location })).data.map((command: { readonly name: string }) => command.name)
      if (commands.includes("slack")) break
      await sleep(250)
    }
    assert.ok(commands.includes("slack"), `commands missing /slack: ${commands.join(", ")}`)

    // Every shipped SKILL.md still has valid frontmatter and description.
    for (const id of SKILLS) expectedDescription(id)

    // With no ready account, Slack skills stay unregistered (quiet).
    const listed = (await host.skill.list({ location })).data.map((skill: { readonly id: string }) => skill.id)
    assert.deepEqual(SKILLS.filter((id) => listed.includes(id)), [], `skills should stay quiet before sign-in: ${listed.join(", ")}`)

    const servers = (await host.mcp.list({ location })).data.map((server: { readonly name: string }) => server.name).sort()
    assert.deepEqual(servers, ["slack", "slack-work"], `MCP servers registered: ${servers.join(", ")}`)

    const agents = (await host.agent.list({ location })).data as readonly {
      readonly id: string
      readonly permissions?: readonly PermissionRule[]
    }[]
    assert.deepEqual(
      agents
        .filter((agent) => {
          const rules = agent.permissions ?? []
          const hasSlackRule = rules.some((rule) => rule.action.startsWith("slack."))
          const hasDenyAll = rules.some((rule) => rule.action === "*" && rule.resource === "*" && rule.effect === "deny")
          const statusEffect = evaluate(rules, "slack.status", "*")
          return !hasSlackRule || (hasDenyAll ? statusEffect !== "deny" : statusEffect !== "allow")
        })
        .map((agent) => agent.id),
      [],
      "every agent carries generated slack rules and evaluates slack.status to allow unless the agent denies everything",
    )

    const status = await host.rpc.call({ rpcID: "slack", method: "status", input: { sessionID: session.id, input: {} }, location })
    const answer = status.output as { readonly name?: string; readonly version?: string; readonly state?: string; readonly unguardedAgents?: readonly string[] }
    assert.equal(answer.name, "slack")
    assert.equal(answer.version, PKG_VERSION)
    assert.ok(typeof answer.state === "string" && answer.state.length > 0)
    assert.deepEqual(answer.unguardedAgents, [], "every agent keeps the generated rules unguarded")
  } finally {
    await host.close()
    rmSync(project, { recursive: true, force: true })
  }
})
