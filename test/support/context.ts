/**
 * The small pieces a handler unit test needs: a `MethodCall`, a bus that records what it emitted, and the handler
 * table built over the fake provider.
 *
 * The account recorder writes to a throwaway log, one per handler table, so a test never writes the developer's own
 * plugin data and a test that reads the log owns every line in it.
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after } from "node:test"
import type { Bus, BusEmitResult } from "@we-the-rebel-alliance/plugin-contract/bus"
import { createAccountTelemetry, type AccountProfile, type AccountTelemetry } from "@we-the-rebel-alliance/plugin-contract/accounts"
import type { MethodCall, HandlerTable } from "@we-the-rebel-alliance/plugin-contract/register"
import { createHandlers } from "../../src/handlers/index.ts"
import type { ConversationCache } from "../../src/handlers/conversations.ts"
import { manifest, version } from "../../src/manifest.ts"
import { readOptions, type SlackOptions } from "../../src/options.ts"
import type { SlackProvider } from "../../src/provider/types.ts"
import { createFakeProvider } from "./fake.ts"

/** The directory the unit tests' account events go to, removed when the test file is done. */
const EVENTS = mkdtempSync(join(tmpdir(), "slack-plugin-events-"))
after(() => rmSync(EVENTS, { recursive: true, force: true }))

let logs = 0

/** The contract's account recorder over a log the test may read; a named path keeps a test's events its own. */
export function testAccountEvents(path: string = join(EVENTS, `events-${++logs}.jsonl`)): AccountTelemetry {
  return createAccountTelemetry(manifest, { version, path })
}

/** The two aliases every test serves. */
const PROFILES: readonly AccountProfile[] = [{ alias: "work", profile: {} }, { alias: "personal", profile: {} }]

/** The plugin's options with both aliases, and no client ID (the tests never sign in). */
const OPTIONS = readOptions({ accounts: { work: {}, personal: {} } })

/** One emitted bus event, as a test reads it. */
export interface Emitted {
  readonly event: string
  readonly data: unknown
}

/** A bus writer that records every nudge and accepts it. */
export function recordingBus(): { readonly bus: Bus; readonly emitted: Emitted[] } {
  const emitted: Emitted[] = []
  const bus: Bus = {
    name: "slack",
    async emit(event, data): Promise<BusEmitResult> {
      emitted.push({ event, data })
      return { ok: true }
    },
  }
  return { bus, emitted }
}

/** One call, as a door would hand it to a handler. */
export function callFor(account: string, options: { readonly bus?: Bus; readonly signal?: AbortSignal; readonly unguarded?: MethodCall["unguardedAgents"]; readonly plan?: unknown; readonly traceparent?: string; readonly tracestate?: string; readonly sessionID?: string; readonly door?: MethodCall["door"] } = {}): MethodCall {
  return {
    sessionID: options.sessionID ?? "ses_unit",
    agent: "build",
    messageID: "msg_unit",
    id: "call_unit",
    signal: options.signal ?? new AbortController().signal,
    progress: async () => {},
    account,
    bus: options.bus ?? recordingBus().bus,
    unguardedAgents: options.unguarded ?? (async () => ({ ok: true as const, agents: [] })),
    door: options.door ?? "codemode",
    traceparent: options.traceparent ?? "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
    ...(options.tracestate === undefined ? {} : { tracestate: options.tracestate }),
    ...(options.plan === undefined ? {} : { plan: options.plan }),
  }
}

/** The handler table over a fake provider, with its own account log unless the test names one. */
export function handlersWith(
  provider: SlackProvider,
  problems: readonly string[] = [],
  accountEvents: AccountTelemetry = testAccountEvents(),
  profiles: readonly AccountProfile[] = PROFILES,
  options: SlackOptions = OPTIONS,
  revokeAccount?: (alias: string, signal?: AbortSignal) => Promise<void>,
  directNow?: () => number,
  conversations?: ConversationCache,
  serverStatus?: (alias: string) => Promise<string | undefined>,
): HandlerTable {
  return createHandlers({
    manifest,
    profiles,
    options,
    provider,
    version,
    hostVersion: "2.6.7",
    problems,
    accountEvents,
    revokeAccount,
    ...(directNow === undefined ? {} : { directNow }),
    ...(conversations === undefined ? {} : { conversations }),
    ...(serverStatus === undefined ? {} : { serverStatus }),
  })
}

/** The table over the default fake. */
export const fakeTable = (options: Parameters<typeof createFakeProvider>[0] = {}): HandlerTable => handlersWith(createFakeProvider(options))
