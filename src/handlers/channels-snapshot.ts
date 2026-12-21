/**
 * `channels_snapshot`, the `slack.channels` source's read: the person's conversations as the contract's `table` output.
 *
 * A dashboard reads this through the `slack.channels` source; an agent may read the same table directly. The snapshot
 * names each conversation's id, its kind and its label, one row each: `id` is the `C…`, `G…` or `D…` id, `kind` is
 * `channel`, `private channel` or `direct message` as the id itself decides, and `label` is the name Slack gave the
 * conversation, or the id when it gave none. Every row is one level of structured data with no second envelope. It
 * reads no message: only the conversation list the alias's own `slack_list_user_channels` answers, so a person can see
 * what an account may read. `truncated` is true when that list stopped at its page or option cap with more unread.
 */
import { outputValidator } from "@we-the-rebel-alliance/plugin-contract/outputs"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import type { MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import { failure } from "../errors.ts"
import type { ChannelOption } from "../provider/types.ts"
import type { HandlerContext } from "./index.ts"
import { CONVERSATION_ID } from "./messages.ts"
import type { ToolCall } from "../provider/types.ts"

/** The contract's `table` schema, from the registry this package already holds. */
const TABLE: JsonSchema | undefined = outputValidator("table")?.jsonSchema()
if (TABLE === undefined) throw new Error("the contract has no table output")

/** The snapshot envelope the contract checks: the account, the table, its time and its trust. */
const SNAPSHOT: JsonSchema = {
  type: "object",
  properties: {
    account: { type: "string" },
    data: TABLE,
    asOf: { type: "string" },
    trust: { type: "string", const: "untrusted" },
  },
  required: ["account", "data", "asOf", "trust"],
  additionalProperties: false,
}

const INPUT: JsonSchema = {
  type: "object",
  properties: { source: { type: "string", description: "The source to read; only channels." } },
  additionalProperties: false,
}

/** The source this read answers for: `channels`. */
const SOURCE = "channels"

/** The conversation kind a `C…`, `G…` or `D…` id names, from the id alone. */
const kindOf = (option: ChannelOption): string => {
  if (option.id.startsWith("D")) return "direct message"
  if (option.id.startsWith("G")) return "private channel"
  return "channel"
}

/** `channels_snapshot`: the person's conversations as a table snapshot. */
export function channelsSnapshotHandler(context: HandlerContext): MethodHandler {
  return {
    description:
      "Read the Slack conversations this account can see as a table snapshot: id, kind and label, one row each. " +
      "It reads no message, and answers the `table` snapshot the slack.channels source binds to.",
    input: INPUT,
    output: SNAPSHOT,
    async run(input, call) {
      const source = input["source"]
      if (source !== undefined && source !== SOURCE) {
        throw failure("SOURCE_UNKNOWN", `channels_snapshot reads the source "${SOURCE}"`, `Leave source out, or pass "${SOURCE}".`)
      }
      const listed = await context.provider.listChannels(call.account, call as ToolCall)
      const rows = listed.options
        .filter((option) => CONVERSATION_ID.test(option.id))
        .map((option) => ({ id: option.id, kind: kindOf(option), label: option.label ?? option.id }))
      return {
        account: call.account,
        data: {
          columns: [
            { key: "id", label: "Conversation" },
            { key: "kind", label: "Kind" },
            { key: "label", label: "Name" },
          ],
          rows,
          truncated: listed.truncated,
        },
        asOf: context.provider.asOf(),
        trust: "untrusted" as const,
      }
    },
  }
}
