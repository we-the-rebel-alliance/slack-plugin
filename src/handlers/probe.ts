/**
 * `probe` (contract §11): the signed-in owner of an account, and the scopes its sign-in holds. It reads no content.
 *
 * The owner names the Slack user (`slack:U…`), and `orgs` carries the workspace and, on an Enterprise Grid, the
 * organization: `slack-team:T…` and `slack-enterprise:E…`, at most five.
 */
import { PROBE_SCHEMA, probeResult } from "@we-the-rebel-alliance/plugin-contract/events"
import type { MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import { failure } from "../errors.ts"
import type { HandlerContext } from "./index.ts"
import { ownerOf } from "./status.ts"

/** The sources a probe answers for: the workspace, the mentions feed, the direct feed and the channel list. */
const PROBE_SOURCES = ["workspace", "mentions", "direct", "channels"] as const

const INPUT = {
  type: "object",
  properties: {
    source: { type: "string", description: "The source to probe: workspace (the default), mentions, direct or channels" },
  },
  additionalProperties: false,
} as const

/** The probe handler. */
export function probeHandler(context: HandlerContext): MethodHandler {
  return {
    description: "Read the Slack owner and workspace a source's account is signed in as, with the scopes its sign-in holds. It reads no message.",
    input: INPUT,
    output: PROBE_SCHEMA,
    async run(input, call) {
      const source = typeof input["source"] === "string" ? input["source"] : "workspace"
      if (!(PROBE_SOURCES as readonly string[]).includes(source)) {
        throw failure("SOURCE_UNKNOWN", `probe has no source ${JSON.stringify(source)}`, "Pass workspace, mentions, direct or channels, or leave source out.")
      }
      const identity = await context.provider.identity(call.account, call.signal, call.sessionID)
      return probeResult({ source, account: call.account, owner: ownerOf(identity) }, identity.scopes === undefined ? {} : { scopes: identity.scopes })
    },
  }
}
