/**
 * The packed tarball: its file set, its manifest, and that it starts in the real embedded OpenCode 2.6.7 host.
 *
 * `opencode plugin add` 2.6.7 accepts only an npm-registry or Git specifier (a local tarball path is refused with
 * "Plugin target must be an npm registry package or Git package specifier"), so this test installs the tarball with npm
 * and loads the installed package the way OpenCode resolves a plugin. The release install path is the Git tag
 * `opencode plugin add github:we-the-rebel-alliance/slack-plugin#vX.Y.Z`.
 */
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { createHost, syntheticProviderFixture } from "@we-the-rebel-alliance/plugin-contract/kit"

const REPO = new URL("../..", import.meta.url).pathname
const PACKAGE = "@we-the-rebel-alliance/slack-plugin"
const VERSION = (JSON.parse(readFileSync(join(REPO, "package.json"), "utf8")) as { readonly version: string }).version
const OWN_METHODS = ["status", "accounts_list", "probe", "events_list", "thread_read", "channels_list", "mentions_list", "direct_list", "direct_thread_read", "plan_reply", "reply", "plan_send", "send", "plan_delete", "delete", "plan_mark_read", "mark_read", "plan_channel_invite", "channel_invite", "plan_revoke", "revoke", "plan_react", "react", "plan_unreact", "unreact", "plan_edit", "edit", "plan_schedule", "schedule", "plan_channel_create", "channel_create", "plan_canvas_create", "canvas_create", "plan_canvas_update", "canvas_update", "plan_list_create", "list_create", "plan_list_update", "list_update", "plan_list_record_add", "list_record_add", "plan_list_record_update", "list_record_update", "plan_file_upload_url", "file_upload_url", "channels_snapshot", "users_snapshot", "plan_schedule_delete", "schedule_delete", "plan_channel_topic", "channel_topic", "plan_channel_archive", "channel_archive"]

function run(command: string, args: readonly string[], cwd: string): string {
  return execFileSync(command, [...args], { cwd, encoding: "utf8", env: { ...process.env, npm_config_update_notifier: "false" } })
}

const WORK_CHANNEL = "C0AAWORK01"
const SCHEDULED_ID = "Q0AASCHED01"

/** A deterministic synthetic Slack for the packed schedule RPC roundtrip: one channel, one scheduled item. */
function scheduleFixture(postAt: number) {
  return syntheticProviderFixture({
    plugin: "slack",
    accounts: [{ alias: "work", credential: "synthetic-work-credential" }],
    state: { scheduled: [] as readonly Record<string, unknown>[] },
    inputs: {
      plan_schedule: { to: WORK_CHANNEL, text: "The queue switch is complete.", post_at: postAt },
      plan_schedule_delete: { channel_id: WORK_CHANNEL, scheduled_id: SCHEDULED_ID },
    },
    fetch: (request, context) => {
      const method = request.url.slice(request.url.lastIndexOf("/") + 1)
      const params = new URLSearchParams(request.body)
      if (method === "auth.test") {
        return { body: { ok: true, team_id: "T0AAWORK01", team: "Acme", user_id: "U0AAANA001", user: "Ana Silva", url: "https://acme.slack.com/" } }
      }
      if (method === "conversations.info") {
        const id = params.get("channel") ?? ""
        return { body: { ok: true, channel: { id, name: "research", is_private: false, is_im: false, is_mpim: false, is_archived: false, num_members: 3 } } }
      }
      if (method === "chat.scheduleMessage") {
        const channel = params.get("channel") ?? ""
        const held = Array.isArray(context.state["scheduled"]) ? (context.state["scheduled"] as readonly Record<string, unknown>[]) : []
        context.state["scheduled"] = [...held, { channel, scheduled_id: SCHEDULED_ID, post_at: params.get("post_at"), text: params.get("text") }]
        context.recordEffect({ operation: "chat.scheduleMessage", target: channel, detail: { scheduled_id: SCHEDULED_ID } })
        return { body: { ok: true, channel, ts: "1795085000.000700", scheduled_message_id: SCHEDULED_ID } }
      }
      if (method === "chat.deleteScheduledMessage") {
        const channel = params.get("channel") ?? ""
        const id = params.get("scheduled_message_id")
        const held = Array.isArray(context.state["scheduled"]) ? (context.state["scheduled"] as readonly Record<string, unknown>[]) : []
        context.state["scheduled"] = held.filter((item) => item["scheduled_id"] !== id)
        context.recordEffect({ operation: "chat.deleteScheduledMessage", target: channel, detail: { scheduled_message_id: id } })
        return { body: { ok: true } }
      }
      return { status: 500, body: { ok: false, error: "unexpected_method" } }
    },
  })
}

test("the tarball holds the files whitelist, installs with no runtime dependencies, and starts", { timeout: 300_000 }, async () => {
  const work = mkdtempSync(join("/tmp", "slack-pack-"))
  try {
    run("npm", ["run", "bundle"], REPO)
    const packed = JSON.parse(run("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", work], REPO)) as { filename: string; files: { path: string }[] }[]
    const tarball = join(work, packed[0]!.filename)

    const paths = packed[0]!.files.map((file) => file.path).sort()
    assert.deepEqual(paths, [
      "LICENSE",
      "NOTICE",
      "README.md",
      "assets/icon-128.png",
      "assets/icon-256.png",
      "assets/icon.svg",
      "dist/index.js",
      "package.json",
      "presentation.v1.json",
      "skills/slack-search/SKILL.md",
      "skills/slack/SKILL.md",
    ])
    assert.equal(paths.some((path) => path.endsWith(".d.ts") || path.includes("node_modules/")), false)

    const consumer = join(work, "consumer")
    mkdirSync(consumer, { recursive: true })
    writeFileSync(join(consumer, "package.json"), JSON.stringify({ name: "slack-pack-consumer", private: true, type: "module" }))
    run("npm", ["install", tarball, "@opencode/plugin@2.6.7", "--ignore-scripts", "--no-audit", "--no-fund", "--prefer-offline"], consumer)

    const installed = join(consumer, "node_modules", ...PACKAGE.split("/"))
    const manifest = JSON.parse(readFileSync(join(installed, "package.json"), "utf8")) as Record<string, unknown>
    assert.equal(manifest["name"], PACKAGE)
    assert.equal(manifest["version"], VERSION)
    assert.equal((manifest["capabilities"] as { version: number }).version, 2)
    assert.equal((manifest["capabilities"] as { plugin: { host: { opencode: string; tested: string[] } } }).plugin.host.opencode, "2.6.7")
    assert.deepEqual((manifest["capabilities"] as { plugin: { host: { tested: string[] } } }).plugin.host.tested, [])
    for (const field of ["dependencies", "peerDependencies", "optionalDependencies", "bundleDependencies", "bundledDependencies"]) {
      assert.equal(manifest[field], undefined, field)
    }
    const lifecycle = ["preinstall", "install", "postinstall", "prepare", "prepack", "postpack", "prepublish"]
    assert.deepEqual(Object.keys((manifest["scripts"] ?? {}) as object).filter((name) => lifecycle.includes(name)), [])

    copyFileSync(join(REPO, "test/pack/presentation.mjs"), join(consumer, "presentation.mjs"))
    run(process.execPath, ["presentation.mjs"], consumer)

    const host = await createHost({ directory: installed, version: "2.6.7", pluginId: "slack", options: { accounts: { work: {}, personal: {} } } })
    try {
      assert.equal(host.failure, undefined, host.failure)
      assert.equal(host.refusal, undefined)
      assert.equal(host.definition?.id, "slack")
      assert.equal(host.namespace?.name, "slack")
      assert.equal(host.namespace?.description, (manifest["capabilities"] as { plugin: { summary: string } }).plugin.summary)
      assert.deepEqual(host.rpc?.methods.slice().sort(), [...OWN_METHODS].sort())
      assert.deepEqual(host.tools.map((tool) => tool.permission).sort(), OWN_METHODS.map((method) => `slack.${method}`).sort())
      assert.deepEqual(host.rpc?.events, ["changed"])
    } finally {
      await host.close()
    }

    for (const version of ["2.6.4", "2.7.0"]) {
      const untested = await createHost({ directory: installed, version, pluginId: "slack", options: { accounts: { work: {}, personal: {} }, allowUntestedHost: true } })
      try {
        assert.equal(untested.refusal, undefined, `OpenCode ${version} starts and reports untested status`)
        assert.equal(untested.failure, undefined)
        assert.equal(untested.definition?.id, "slack")
      } finally {
        await untested.close()
      }
    }

    const postAt = Math.floor(Date.now() / 1000) + 3600
    const scheduleHost = await createHost({
      directory: installed,
      version: "2.6.7",
      pluginId: "slack",
      options: { accounts: { work: {} } },
      fixture: scheduleFixture(postAt),
    })
    try {
      assert.equal(scheduleHost.failure, undefined, scheduleHost.failure)
      assert.equal(scheduleHost.refusal, undefined)
      const synthetic = scheduleHost.synthetic
      assert.ok(synthetic !== undefined, "the deterministic synthetic provider is attached")
      const allow = [{ action: "*", resource: "*", effect: "allow" as const }]
      const ask = (action: string) => [{ action, resource: "*", effect: "ask" as const }]
      const requestsTo = (method: string) => synthetic.requests.filter((item) => item.url.endsWith(`/${method}`)).length
      const scheduledItems = () => (Array.isArray(synthetic.state["scheduled"]) ? (synthetic.state["scheduled"] as readonly Record<string, unknown>[]) : [])

      const input = { account: "work", to: WORK_CHANNEL, text: "The queue switch is complete.", post_at: postAt }
      const preview = await scheduleHost.call("plan_schedule", input, { rules: allow, askProbe: "approval" })
      assert.equal(preview.ok, true, preview.ok ? "" : preview.message)
      const planId = (preview.output as { readonly planId?: unknown }).planId
      assert.equal(typeof planId, "string")
      assert.equal(synthetic.effects.length, 0, "a valid preview has zero effects")
      assert.equal(requestsTo("chat.scheduleMessage"), 0, "a valid preview calls no schedule write")
      assert.deepEqual(scheduledItems(), [], "a valid preview schedules nothing")

      const declined = await scheduleHost.call("schedule", { planId }, { rules: ask("slack.schedule"), askProbe: "refusal" })
      assert.equal(declined.ok, false)
      assert.equal(declined.ok ? "" : declined.code, "PERMISSION_DENIED")
      assert.equal(synthetic.effects.length, 0, "a declined ask has zero effects")
      assert.equal(requestsTo("chat.scheduleMessage"), 0, "a declined ask calls no schedule write")

      const second = await scheduleHost.call("plan_schedule", input, { rules: allow, askProbe: "approval" })
      assert.equal(second.ok, true, second.ok ? "" : second.message)
      const secondId = (second.output as { readonly planId?: unknown }).planId
      assert.equal(typeof secondId, "string")
      const approved = await scheduleHost.call("schedule", { planId: secondId }, { rules: ask("slack.schedule"), askProbe: "approval" })
      assert.equal(approved.ok, true, approved.ok ? "" : approved.message)
      const receipt = approved.output as Record<string, unknown>
      assert.equal(receipt["scheduled_id"], SCHEDULED_ID)
      assert.equal(receipt["post_at"], postAt)
      assert.equal(synthetic.effects.length, 1, "the approved commit has one effect")
      assert.equal(requestsTo("chat.scheduleMessage"), 1, "the approved commit calls schedule once")
      assert.deepEqual(scheduledItems(), [{ channel: WORK_CHANNEL, scheduled_id: SCHEDULED_ID, post_at: String(postAt), text: receipt["text"] }])

      const replay = await scheduleHost.call("schedule", { planId: secondId }, { rules: ask("slack.schedule"), askProbe: "approval" })
      assert.deepEqual(replay, approved, "replaying the plan returns the stored receipt")
      assert.equal(synthetic.effects.length, 1, "a replay has no duplicate effect")
      assert.equal(requestsTo("chat.scheduleMessage"), 1, "a replay does not schedule a duplicate")
      assert.equal(scheduledItems().length, 1, "one scheduled item remains")

      const cancelPreview = await scheduleHost.call("plan_schedule_delete", { account: "work", channel_id: WORK_CHANNEL, scheduled_id: SCHEDULED_ID }, { rules: allow, askProbe: "approval" })
      assert.equal(cancelPreview.ok, true, cancelPreview.ok ? "" : cancelPreview.message)
      const cancelPlanId = (cancelPreview.output as { readonly planId?: unknown }).planId
      assert.equal(typeof cancelPlanId, "string")
      assert.equal(requestsTo("chat.deleteScheduledMessage"), 0, "the cancellation preview deletes nothing")
      assert.equal(scheduledItems().length, 1, "the scheduled item remains before cancellation")
      const cancelled = await scheduleHost.call("schedule_delete", { planId: cancelPlanId }, { rules: ask("slack.schedule_delete"), askProbe: "approval" })
      assert.equal(cancelled.ok, true, cancelled.ok ? "" : cancelled.message)
      assert.deepEqual(cancelled.output, { account: "work", channel_id: WORK_CHANNEL, scheduled_id: SCHEDULED_ID, deleted: true, trust: "untrusted" })
      assert.equal(synthetic.effects.length, 2, "cancellation adds one delete effect")
      assert.equal(requestsTo("chat.deleteScheduledMessage"), 1, "cancellation calls delete once")
      assert.deepEqual(scheduledItems(), [], "no scheduled item remains after cancellation")
    } finally {
      await scheduleHost.close()
    }
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
})
