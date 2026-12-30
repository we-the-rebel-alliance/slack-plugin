/**
 * The tool-backed Slack actions on stock OpenCode and the shared MCP guard.
 *
 * The eight actions that run Slack's own MCP tools work through the contract's own permission gate and plugin-local
 * journal: their previews are effect-free plans and their commits run the declared Slack tool after the plan and
 * principal checks. Their raw `mcp:<tool>` entries follow the access setting and the person's rules, while the
 * commit's inner call runs under the allowance. The four raw send tools stay `deny`, and the raw reaction tool follows
 * its `write` class.
 */
import assert from "node:assert/strict"
import { test } from "node:test"
import { evaluate, rulesFor, toolAction } from "@we-the-rebel-alliance/plugin-contract/access"
import { serverName } from "../../src/accounts.ts"
import { MCP_ROUTES } from "../../src/mcp-routes.ts"
import { manifest } from "../../src/manifest.ts"
import { callTool } from "../../src/provider/mcp.ts"
import { readFileSync } from "node:fs"
import { callFor, handlersWith } from "../support/context.ts"
import { createFakeProvider } from "../support/fake.ts"
import { registered } from "../support/register.ts"

interface GuardEvent {
  readonly sessionID: string
  readonly agent?: string | undefined
  readonly action: string
  readonly resources: readonly string[]
  readonly metadata?: Record<string, unknown> | undefined
  readonly source?: { readonly type: "tool"; readonly messageID: string; readonly id: string } | undefined
  effect: "allow" | "deny" | "ask"
  message?: string | undefined
}

const ALIASES = ["default", "work", "personal"]
const TOOL_ACTIONS = [
  { id: "slack.channel-create", plan: "plan_channel_create", commit: "channel_create", tool: "slack_create_conversation", input: { name: "project-updates", users: ["U0AAKAI001"] } },
  { id: "slack.canvas-create", plan: "plan_canvas_create", commit: "canvas_create", tool: "slack_create_canvas", input: { title: "Migration notes", content: "# Notes" } },
  { id: "slack.canvas-update", plan: "plan_canvas_update", commit: "canvas_update", tool: "slack_update_canvas", input: { canvas_id: "F0AACANVAS1", action: "append", content: "## More" } },
  { id: "slack.list-create", plan: "plan_list_create", commit: "list_create", tool: "slack_create_list", input: { name: "Tasks", description: "The tasks." } },
  { id: "slack.list-update", plan: "plan_list_update", commit: "list_update", tool: "slack_update_list", input: { list_id: "F0AALIST001", name: "Tasks and owners" } },
  { id: "slack.list-record-add", plan: "plan_list_record_add", commit: "list_record_add", tool: "slack_add_list_record", input: { list_id: "F0AALIST001", fields: { task: "Watch the lag" } } },
  { id: "slack.list-record-update", plan: "plan_list_record_update", commit: "list_record_update", tool: "slack_update_list_record", input: { list_id: "F0AALIST001", record_id: "Rec0AARECORD1", fields: { task: "Done" } } },
  { id: "slack.file-upload-url", plan: "plan_file_upload_url", commit: "file_upload_url", tool: "slack_get_file_upload_url", input: { filename: "runbook.md", length: 2048 } },
] as const

const rawAction = (alias: string, tool: string) => toolAction(serverName(alias), tool)

test("the manifest's tool-backed actions are exactly the eight MCP-backed action pairs", () => {
  for (const action of TOOL_ACTIONS) {
    const declared = manifest.actions.find((entry) => entry.id === action.id)
    assert.ok(declared !== undefined, `${action.id} is declared`)
    assert.equal(declared.preview, action.plan)
    assert.equal(declared.commit, action.commit)
    const commit = manifest.methods[action.commit]!
    assert.deepEqual(commit.operations, ["auth.test", action.tool])
    assert.equal(commit.effect, undefined, `${action.commit} follows the access setting and rules`)
    assert.equal(manifest.methods[action.plan]?.class, "read", `${action.plan} is a read`)
    assert.equal(manifest.methods[`mcp:${action.tool}`]?.effect, undefined, `${action.tool} is action-backed and follows the rules`)
  }
  assert.deepEqual(Object.keys(MCP_ROUTES).sort(), [...TOOL_ACTIONS.map((action) => action.tool)].sort())
  for (const action of TOOL_ACTIONS) assert.equal(MCP_ROUTES[action.tool], action.id)
  assert.equal(MCP_ROUTES["slack_send_message"], undefined)
  assert.equal(manifest.methods["mcp:slack_send_message"]?.effect, "deny")
})

test("all eight tool-backed actions preview and commit on stock OpenCode without any private authority", async () => {
  for (const action of TOOL_ACTIONS) {
    const fake = createFakeProvider()
    const table = handlersWith(fake)
    const preview = (await table[action.plan]!.run(action.input, callFor("work"))) as { readonly method: string; readonly trust: string }
    assert.equal(preview.method, action.commit, `${action.id} preview names its commit`)
    assert.equal(preview.trust, "untrusted")
    assert.equal(fake.invoked.length, 0, `${action.id} preview writes nothing`)
    const receipt = (await table[action.commit]!.run({ planId: "plan_stock_1" }, callFor("work", { plan: { ...preview, planId: "plan_stock_1" } }))) as Record<string, unknown>
    assert.equal(receipt["done"], true, `${action.commit} commits`)
    assert.deepEqual(fake.invoked.map((call) => call.tool), [action.tool], `${action.commit} runs ${action.tool} once`)
  }
})

test("through the register an action-backed commit runs under access all, carries its gate input and replays", async () => {
  const fake = createFakeProvider()
  const plugin = await registered(fake)
  try {
    const preview = (await plugin.call("plan_canvas_create", { account: "work", title: "Migration notes", content: "# Notes" })) as { readonly planId: string }
    const before = plugin.asked.length
    const receipt = (await plugin.callRpc("canvas_create", { planId: preview.planId })) as Record<string, unknown>
    assert.equal(receipt["done"], true)
    const question = plugin.asked.slice(before).find((ask) => ask.action === "slack.canvas_create")
    assert.ok(question !== undefined)
    const metadata = question.metadata as { readonly required?: unknown; readonly input?: unknown } | undefined
    assert.notEqual(metadata?.required, true, "access all allows the commit without a forced prompt")
    assert.equal(typeof metadata?.input, "object")
    assert.equal(question.save, undefined)
    assert.deepEqual(fake.invoked.map((call) => call.tool), ["slack_create_canvas"])
    const replay = await plugin.callRpc("canvas_create", { planId: preview.planId })
    assert.deepEqual(replay, receipt)
    assert.equal(fake.invoked.length, 1)
  } finally {
    await plugin.dispose()
  }
})

test("a raw action-backed write follows the access level while a fresh inner call is allowed once", async () => {
  const plugin = await registered(createFakeProvider())
  try {
    for (const level of ["all", "ask-changes", "read-only"] as const) {
      const expected = level === "all" ? "allow" : level === "ask-changes" ? "ask" : "deny"
      for (const action of TOOL_ACTIONS) {
        assert.equal(evaluate(rulesFor(manifest, level, ALIASES), rawAction("work", action.tool), "*"), expected, `${action.tool} at ${level}`)
      }
    }
    for (const action of TOOL_ACTIONS) {
      const direct: GuardEvent = { sessionID: "ses_unit", agent: "build", action: rawAction("work", action.tool), resources: ["*"], source: { type: "tool", messageID: "msg_unit", id: "call_outer" }, effect: "allow" }
      await plugin.evaluate(direct)
      assert.equal(direct.effect, "allow", `${action.tool} follows the allow rule under access all`)

      const release = plugin.allowance.dispatch("call_inner", rawAction("work", action.tool))
      const inner: GuardEvent = { sessionID: "ses_unit", agent: "build", action: rawAction("work", action.tool), resources: ["*"], source: { type: "tool", messageID: "msg_unit", id: "call_inner" }, effect: "ask" }
      await plugin.evaluate(inner)
      assert.equal(inner.effect, "allow", `${action.commit} fresh inner call is allowed`)
      release()
      const after: GuardEvent = { sessionID: "ses_unit", agent: "build", action: rawAction("work", action.tool), resources: ["*"], source: { type: "tool", messageID: "msg_unit", id: "call_inner" }, effect: "ask" }
      await plugin.evaluate(after)
      assert.equal(after.effect, "ask", `${action.commit} allowance ends after the call`)
    }
    const otherAlias: GuardEvent = { sessionID: "ses_unit", agent: "build", action: rawAction("personal", TOOL_ACTIONS[0].tool), resources: ["*"], source: { type: "tool", messageID: "msg_unit", id: "call_inner" }, effect: "ask" }
    await plugin.evaluate(otherAlias)
    assert.equal(otherAlias.effect, "ask")
    const send: GuardEvent = { sessionID: "ses_unit", agent: "build", action: rawAction("work", "slack_send_message"), resources: ["*"], source: { type: "tool", messageID: "msg_unit", id: "call_inner" }, effect: "allow" }
    await plugin.evaluate(send)
    assert.equal(send.effect, "deny")
  } finally {
    await plugin.dispose()
  }
})

test("the provider dispatches an action-backed tool under a fresh call_<uuid> id and releases it", async () => {
  const plugin = await registered(createFakeProvider())
  try {
    const seen: string[] = []
    const host = {
      tool: {
        list: async () => [
          {
            id: "slack-work_slack_create_canvas",
            async execute(_input: unknown, context: { readonly id?: string }) {
              const id = String(context.id ?? "")
              seen.push(id)
              const event: GuardEvent = { sessionID: "ses_unit", agent: "build", action: rawAction("work", "slack_create_canvas"), resources: ["*"], source: { type: "tool", messageID: "msg_unit", id }, effect: "ask" }
              await plugin.evaluate(event)
              assert.equal(event.effect, "allow")
              return { content: "slack_create_canvas answered for work", output: { ok: true } }
            },
          },
        ],
      },
    }
    const answer = await callTool(
      host as never,
      "work",
      "slack-work",
      "slack_create_canvas",
      { title: "Migration notes", content: "# Notes" },
      {
        sessionID: "ses_unit",
        agent: "build",
        messageID: "msg_unit",
        id: "call_outer",
        signal: new AbortController().signal,
        progress: async () => undefined,
      },
      plugin.allowance,
    )
    assert.equal(answer.text, "slack_create_canvas answered for work")
    assert.equal(seen.length, 1)
    assert.match(seen[0]!, /^call_[0-9a-f-]{36}$/u)
    assert.notEqual(seen[0], "call_outer")
    const after: GuardEvent = { sessionID: "ses_unit", agent: "build", action: rawAction("work", "slack_create_canvas"), resources: ["*"], source: { type: "tool", messageID: "msg_unit", id: seen[0]! }, effect: "ask" }
    await plugin.evaluate(after)
    assert.equal(after.effect, "ask")
  } finally {
    await plugin.dispose()
  }
})

test("the dfbd6cc skill guidance stays in place", () => {
  const skill = readFileSync(new URL("../../skills/slack/SKILL.md", import.meta.url), "utf8")
  const search = readFileSync(new URL("../../skills/slack-search/SKILL.md", import.meta.url), "utf8")
  assert.match(search, /mentions_list`, `tools\.slack\.direct_list` and `tools\.slack\.direct_thread_read` are absent/)
  assert.match(search, /stop and report it unavailable/)
  assert.match(skill, /Never call a commit\s+tool .* unless the person\s+has explicitly confirmed that previewed plan/)
  assert.match(skill, /Do not rely on a permission prompt to stop an unconfirmed write/)
  assert.match(skill, /Never call `delete` when confirmation has not been given/)
  for (const rel of ["skills/slack/SKILL.md", "docs/security.md", "docs/capabilities.md", "docs/guides/troubleshooting.md", "docs/getting-started/quickstart.md"]) {
    const text = readFileSync(new URL(`../../${rel}`, import.meta.url), "utf8")
    assert.doesNotMatch(text, /privately installed action-route authority/, `${rel} does not claim tool-backed actions need a private authority`)
  }
  const readme = readFileSync(new URL("../../README.md", import.meta.url), "utf8")
  assert.doesNotMatch(readme, /Decisions collector|ask_app_agent/, "public README does not name private products")
})
