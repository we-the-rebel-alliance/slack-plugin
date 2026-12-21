# Contract

What the plugin is for, and where its concerns end. The README states the same five lines in brief.

## For

A person who works in Slack from OpenCode, and the teams whose agents read and change their Slack content. The plugin
passes Slack's own MCP tools through unchanged and adds the reads Slack's MCP server lacks: the workspace feed, a
thread detail, the conversation list a person confirms, the user's mentions and a probe of the signed-in owner. Each
account alias is one Slack workspace with its own sign-in, so several workspaces can be used at once.

## Not for

Slack itself: its API, its hosted MCP server and its web app are Slack's to run and version. The plugin is not the
plugin contract, which
[`we-the-rebel-alliance/plugin-contract`](https://github.com/we-the-rebel-alliance/plugin-contract) holds, and not the
OpenCode host, which [OpenCode](https://github.com/sst/opencode) runs. It reaches both only through their published
surfaces.

## Publishes

A release is a GitHub Release at `vX.Y.Z`, created on a `master` commit whose CI passed and whose tag names the package
version:

- `we-the-rebel-alliance-slack-plugin-X.Y.Z.tgz`, the package `@we-the-rebel-alliance/slack-plugin`, carrying the
  contract manifest at schema version 1, the [connection presentation and icons](../accounts.md#connection-screens)
  and the committed `dist/index.js`;
- `conformance.json`, the conformance report from `plugin-kit check`;
- `SHA256SUMS`, the SHA-256 of each file in the release.

No npm package is published. A consumer installs `github:we-the-rebel-alliance/slack-plugin#vX.Y.Z`. The release line is
`0.0.x`, and the version `package.json` names is the one the tag carries.

## Consumes

| What | Pin |
|---|---|
| `@we-the-rebel-alliance/plugin-contract` | `v0.0.0-beta` in `package.json`, commit `06404083bb6a9f201e05c95410afefcbee0ca570` in `package-lock.json`; bundled into `dist/index.js` |
| OpenCode's plugin API | OpenCode `>=2.5.1 <2.7.0`; `@opencode/plugin` and `@opencode/sdk` `2.6.4` |
| Slack's hosted MCP server | `https://mcp.slack.com/mcp`; Slack versions it |
| Slack's Web API | `https://slack.com/api/`; Slack versions it |

## Run by

The OpenCode hosts that install it: the family's managed host and a person's own OpenCode. `deploy` does not run it and
pins no plugin. Each host installs the release tag it chooses; OpenCode holds the Slack sign-in and the plugin never
reads a token.
