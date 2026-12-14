// The status path records every account change in the contract's event envelope (contract §19): a first read signs the
// accounts in, a read that finds one signed out writes its sign-out, and a status that repeats writes nothing.
import assert from "node:assert/strict"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { validateEvent } from "@we-the-rebel-alliance/plugin-contract/telemetry"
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
