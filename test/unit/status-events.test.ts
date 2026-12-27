// The status path records every account change in the contract's event envelope (contract §19): a first read signs the
// accounts in, a read that finds one signed out writes its sign-out, and a status that repeats writes nothing.
import assert from "node:assert/strict"
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { fileURLToPath } from "node:url"
import { validateEvent } from "@we-the-rebel-alliance/plugin-contract/telemetry"
import { needsSignIn } from "../../src/errors.ts"
import { readOptions } from "../../src/options.ts"
import { callFor, handlersWith, testAccountEvents } from "../support/context.ts"
import { createFakeProvider } from "../support/fake.ts"

const TEMP = mkdtempSync(join(tmpdir(), "slack-plugin-status-events-"))
after(() => rmSync(TEMP, { recursive: true, force: true }))

let logs = 0
const logPath = (): string => join(TEMP, `events-${++logs}.jsonl`)

/** One event, as the log holds it. */
interface Line {
  readonly type: string
  readonly subjects?: Readonly<Record<string, string>>
  readonly traceparent?: string
  readonly tracestate?: string
  readonly data: Readonly<Record<string, unknown>>
}

/** The events at `path`, oldest first; a log nothing was written to holds none. */
function events(path: string): Line[] {
  if (!existsSync(path)) return []
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const parsed = JSON.parse(line) as Line
      assert.equal(validateEvent(parsed).ok, true)
      return parsed
    })
}

/** An event as the alias and type a reader checks. */
const aliasAndType = (event: Line): [unknown, string] => [event.data["account"], event.type]

test("a status that changes an account writes that account's one event", async () => {
  const path = logPath()
  const signedOut: string[] = []
  const table = handlersWith(createFakeProvider({ signedOut }), [], testAccountEvents(path))
  const status = () => table["status"]!.run({}, callFor("default"))

  await status()
  assert.deepEqual(events(path).map(aliasAndType), [
    ["work", "account.signed_in@1"],
    ["personal", "account.signed_in@1"],
  ])

  signedOut.push("work")
  await status()
  assert.deepEqual(events(path).slice(2).map(aliasAndType), [["work", "account.signed_out@1"]])
})

test("a status whose accounts have not changed writes no event", async () => {
  const path = logPath()
  const table = handlersWith(createFakeProvider(), [], testAccountEvents(path))
  const status = () => table["status"]!.run({}, callFor("default"))

  await status()
  await status()
  assert.deepEqual(events(path).map(aliasAndType), [
    ["work", "account.signed_in@1"],
    ["personal", "account.signed_in@1"],
  ])
})

test("a status read carries the call's trace into every account event", async () => {
  const path = logPath()
  const table = handlersWith(createFakeProvider(), [], testAccountEvents(path))
  const traceparent = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01"
  const tracestate = "congo=t61rcWkgMzE"

  await table["status"]!.run({}, callFor("default", { traceparent, tracestate }))

  const written = events(path)
  assert.equal(written.length, 2, "both accounts signed in")
  for (const event of written) {
    assert.equal(event.traceparent, traceparent, "the event continues the call's trace")
    assert.equal(event.tracestate, tracestate, "the event carries the call's tracestate")
  }
})

test("a pending server reports error with no account event, and accounts_list skips it", async () => {
  const path = logPath()
  let identityCalls = 0
  let accountsCalls = 0
  const base = createFakeProvider()
  const provider = {
    ...base,
    identity: async (alias: string, signal?: AbortSignal, sessionID?: string) => {
      if (alias === "work") identityCalls += 1
      return base.identity(alias, signal, sessionID)
    },
    accounts: async (alias: string, signal?: AbortSignal, sessionID?: string) => {
      if (alias === "work") accountsCalls += 1
      return base.accounts(alias, signal, sessionID)
    },
  }
  const table = handlersWith(
    provider,
    [],
    testAccountEvents(path),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    async (alias) => (alias === "work" ? "pending" : "connected"),
  )
  const answer = (await table["status"]!.run({}, callFor("default"))) as {
    state: string
    nextStep: string | null
    accounts: { alias: string; state: string; reason?: string }[]
  }
  assert.equal(answer.state, "error")
  assert.equal(answer.nextStep, "Ask again in a few seconds.")
  assert.deepEqual(answer.accounts.find((entry) => entry.alias === "work"), {
    alias: "work",
    state: "error",
    reason: "the server is still connecting",
  })
  assert.equal(identityCalls, 0, "does not probe a pending server")
  assert.deepEqual(events(path).map(aliasAndType), [["personal", "account.signed_in@1"]], "no account event written for pending alias")

  const listed = (await table["accounts_list"]!.run({}, callFor("default"))) as { accounts: { account: string }[] }
  assert.deepEqual(listed.accounts.map((entry) => entry.account), ["personal"])
  assert.equal(accountsCalls, 0, "accounts_list skips a pending server")
})

test("needs_auth and NEEDS_SIGN_IN name /mcps and never say renew; missing client ID keeps step 1 only", async () => {
  assert.equal(
    needsSignIn("work", "slack-work", "auth.test").next,
    "Open /mcps, choose slack-work and sign in, or run: opencode mcp auth slack-work",
  )
  const path = logPath()
  const table = handlersWith(
    createFakeProvider({ signedOut: ["personal"] }),
    [],
    testAccountEvents(path),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    async (alias) => (alias === "work" ? "needs_auth" : "connected"),
  )
  const answer = (await table["status"]!.run({}, callFor("default"))) as {
    state: string
    nextStep: string | null
    accounts: { alias: string; state: string; reason?: string }[]
  }
  assert.equal(answer.state, "needs_sign_in")
  assert.equal(answer.nextStep, "Open /mcps, choose slack-work and sign in, or run: opencode mcp auth slack-work")
  for (const entry of answer.accounts) {
    assert.equal(entry.state, "needs_sign_in")
    assert.match(entry.reason ?? "", /^slack-(work|personal) needs a sign-in\.$/)
    assert.doesNotMatch(entry.reason ?? "", /renew/i)
  }

  const clientProblem = 'OpenCode started without a Slack app client ID: paste it in /connect under "Slack app client ID" or set oauth.client_id, then restart OpenCode'
  const noClient = handlersWith(createFakeProvider({ signedOut: ["work", "personal"] }), [clientProblem], testAccountEvents(logPath()))
  const step1 = (await noClient["status"]!.run({}, callFor("default"))) as { state: string; nextStep: string | null }
  assert.equal(step1.state, "error")
  assert.equal(step1.nextStep, clientProblem)
  assert.doesNotMatch(step1.nextStep ?? "", /\/mcps/, "status names step 1 only when the client ID is missing")
})

test("a failed or switched-off server is not ready", async () => {
  for (const [server, reason] of [["failed", "the server could not connect"], ["disabled", "the server is switched off"]] as const) {
    const table = handlersWith(createFakeProvider(), [], testAccountEvents(logPath()), undefined, undefined, undefined, undefined, undefined, async (alias) => (alias === "work" ? server : "connected"))
    const answer = (await table["status"]!.run({}, callFor("default"))) as { state: string; nextStep: string | null; accounts: { alias: string; state: string; reason?: string }[] }
    assert.equal(answer.state, "error")
    assert.deepEqual(answer.accounts[0], { alias: "work", state: "error", reason })
    assert.equal(answer.nextStep, `${reason}: open /mcps and check slack-work`)
  }
})

test("a broker alias is sent to the connector settings, never to /mcps", async () => {
  const options = readOptions({ accounts: { work: { mode: "broker" }, personal: {} } })
  const table = handlersWith(createFakeProvider({ signedOut: ["work"] }), [], testAccountEvents(logPath()), undefined, options)
  const answer = (await table["status"]!.run({}, callFor("default"))) as { state: string; nextStep: string | null; accounts: { reason?: string }[] }
  assert.equal(answer.state, "needs_sign_in")
  assert.equal(answer.accounts[0]?.reason, "Slack is not authorised for this account.")
  assert.equal(answer.nextStep, 'Authorise Slack for the account "work" in your workspace connector settings, then read status again.')

  const working = handlersWith(createFakeProvider(), [], testAccountEvents(logPath()), undefined, options, undefined, undefined, undefined, async (alias) => (alias === "work" ? "needs_auth" : "connected"))
  assert.equal(((await working["status"]!.run({}, callFor("default"))) as { state: string }).state, "ready")
})

test("no source line sends a person to /connect for an MCP server sign-in", () => {
  const srcDir = fileURLToPath(new URL("../../src", import.meta.url))
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = join(dir, entry.name)
      return entry.isDirectory() ? walk(full) : full.endsWith(".ts") ? [full] : []
    })
  const bad: string[] = []
  for (const file of walk(srcDir)) {
    for (const [index, line] of readFileSync(file, "utf8").split(/\r?\n/).entries()) {
      if (!line.includes("/connect")) continue
      // Only the plugin's own global "Slack app client ID" entry belongs in /connect.
      if (!line.includes("Slack app client ID") && !line.includes("that entry") && !line.includes("client ID")) {
        bad.push(`${file}:${index + 1}: ${line.trim()}`)
      }
    }
  }
  assert.deepEqual(bad, [])
})
