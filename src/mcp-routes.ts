/**
 * Routes for Slack's action-backed pass-through MCP tools.
 *
 * Each raw Slack tool that backs a declared action is mapped to that action, so the shared MCP guard asks the person
 * for every direct raw call. A commit's own fresh inner call is allowed through
 * `McpActionAllowance.dispatch` while the commit is in flight. The allowance takes full per-alias action keys because
 * Slack's raw tool names start with the plugin name, beside the `default` alias's server name.
 */
import { toolAction } from "@we-the-rebel-alliance/plugin-contract/access"
import { accountName } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { manifest } from "./manifest.ts"

export const MCP_ROUTES: Readonly<Record<string, string>> = {
  slack_create_conversation: "slack.channel-create",
  slack_create_canvas: "slack.canvas-create",
  slack_update_canvas: "slack.canvas-update",
  slack_create_list: "slack.list-create",
  slack_update_list: "slack.list-update",
  slack_add_list_record: "slack.list-record-add",
  slack_update_list_record: "slack.list-record-update",
  slack_get_file_upload_url: "slack.file-upload-url",
}

/** Full per-alias action routes for the configured aliases. */
export function mcpRoutesFor(aliases: readonly string[]): Readonly<Record<string, string>> {
  const routes: Record<string, string> = {}
  for (const alias of aliases.length === 0 ? ["default"] : aliases) {
    const server = accountName(manifest.plugin.name, alias)
    for (const [tool, action] of Object.entries(MCP_ROUTES)) routes[toolAction(server, tool)] = action
  }
  return routes
}
