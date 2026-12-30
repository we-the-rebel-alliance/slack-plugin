/**
 * `users_snapshot`, the `slack.users` source's read: the workspace's people as the contract's `table` output.
 *
 * A dashboard reads this through the `slack.users` source; an agent may read the same table directly. Each row names
 * one person's id, their display name (or id when Slack gave none) and whether Slack marks the account deactivated.
 * The read uses `users.list`, bounded to the pages and rows one call takes, so a large directory answers a truncated
 * table instead of reading without limit. It reads no message and no profile field beyond the display name.
 */
import { outputValidator } from "@we-the-rebel-alliance/plugin-contract/outputs"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import type { MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import { failure } from "../errors.ts"
import type { HandlerContext } from "./index.ts"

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
  properties: { source: { type: "string", description: "The source to read; only users." } },
  additionalProperties: false,
}

/** The source this read answers for: `users`. */
const SOURCE = "users"

/** `users_snapshot`: the workspace's people as a table snapshot. */
export function usersSnapshotHandler(context: HandlerContext): MethodHandler {
  return {
    description:
      "Slack: read the workspace's people as the slack.users table snapshot with id, name and deactivated per row, " +
      "without reading messages.",
    input: INPUT,
    output: SNAPSHOT,
    async run(input, call) {
      const source = input["source"]
      if (source !== undefined && source !== SOURCE) {
        throw failure("SOURCE_UNKNOWN", `users_snapshot reads the source "${SOURCE}"`, `Leave source out, or pass "${SOURCE}".`)
      }
      const listed = await context.provider.listUsers(call.account, call.signal, call.sessionID)
      const rows = listed.users.map((person) => ({
        id: person.id,
        name: person.name ?? person.id,
        deleted: person.deleted,
      }))
      return {
        account: call.account,
        data: {
          columns: [
            { key: "id", label: "Person" },
            { key: "name", label: "Name" },
            { key: "deleted", label: "Deactivated" },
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
