# Changelog

## 0.0.5 (2026-12-08)

Moves the plugin to OpenCode 2.4.5 and plugin-contract v0.4.3. It also ships the `v0.0.0` wave that master carried
unreleased: every write the plugin owns is a declared action, the docs site sets its own typefaces and the reusable
workflows run the gate.

- **OpenCode 2.4.5:** `@opencode/plugin` and `@opencode/sdk` move from 2.4.1 to 2.4.5, and
  `capabilities.plugin.host.tested` names `2.4.5`. The host range stays `>=2.4.1 <2.5.0`, so a 2.4.1 install still
  starts. CI sets `NODE_EXTRA_CA_CERTS` to the runner's CA bundle because the `boxd-public` runner intercepts TLS.
- **plugin-contract v0.4.3:** the pin moves from `v0.4.0` to `v0.4.3`, commit
  `a1c2ddc6f4337d061285081cb70a884ce8891f90`, over `git+https://`. That wave trusts RPC output schemas with `pattern`
  keywords (0.4.1), makes a declined change final (0.4.2, P0-4), names a commit `commit_<action>` (0.4.2, P1-3, a
  convention), keeps a `share_*` method that only previews as class `read` (0.4.3) and adds `AutomationApi.run` for
  2.4.5. `PERMISSION_DENIED` now states the refusal is final, and the generated tables write `none` in an empty cell
  instead of an em dash. None of those rules changes this plugin's code, plan or commit.
- **The `v0.0.0` wave, uncommitted to a release until now:** `slack.mark-read` and `slack.channel-invite` are declared
  actions with a plan that writes nothing, alongside the existing `slack.reply`, `slack.send` and `slack.delete`; every
  action input property carries a `title`; the docs site self-hosts OpenMono and Inter; and the brand guard proves
  itself in a `brand` job the required `ci` needs.
- **The reusable workflows:** the release pins `reusable-plugin-release.yml` at
  `9845d9676dc7424f09171cec82ebefa97e77b88a`.
- **The version is read, not restated:** the embedded-host status test reads `package.json`, so the next bump changes
  one line.
- `package.json`, `package-lock.json`, the built `dist/index.js`, `NOTICE` and this changelog name version 0.0.5.

## 0.0.0 (2026-12-06)

The wave release: one `v0.0.0` reset on one plugin-contract wave, with every write the plugin owns declared as an action.

- `slack.mark-read` is a declared action: `plan_mark_read` previews the conversation and the message ts with `account`,
  writes nothing and calls Slack not at all, and `mark_read` commits only the `planId` and marks the conversation read
  with `conversations.mark`. It is `local`, and it asks at every access level.
- `slack.channel-invite` is a declared action: `plan_channel_invite` previews the channel and the people, then
  `channel_invite` commits only the `planId` and invites them with `conversations.invite`. It is `notify`, and it asks
  at every access level.
- Every action input property carries a `title`, including the nested file properties, so a host's confirm screen can
  label each field.
- The version resets to `0.0.0`. The Release workflow calls the organisation's reusable plugin release workflow, pinned
  to a full commit, and publishes bare-filename `SHA256SUMS`.
- The documentation site sets code in self-hosted OpenMono 1.001 and text in self-hosted Inter 4.1, and the theme's own
  font loader is off.
- The brand guard runs in a `brand` job that `ci` needs, and proves itself with `--self-test`.
- The contract pin moves to `@we-the-rebel-alliance/plugin-contract` `v0.4.0`, commit
  `842ab9885458dc39c6264066802e19542062bbd2`, over `git+https://`, the wave release that carries the action metadata,
  the event schemas and the package rules. `package.json`, the lockfile and the contract pages name the tag and commit.

## 0.0.5 (2026-12-04)

- Every message `slack.send` and `slack.reply` post through a person's Slack account ends with
  `_Sent by an agent on your behalf._`. The preview shows the line, so the person approves exactly what will be posted,
  and the commit posts the planned text unchanged. An alias turns the line off for itself alone with
  `accounts.<alias>.attribution: false`.
- A Slack sign-in asks Read-only or Read and write from the alias's `access`, and `status` reports what an account cannot do yet as the contract's shortfall, including a write scope the app does not offer (`provider_admin`).
- The `slack.direct` events source reads direct messages, group messages, mentions and the user's own replies, with each item's sender, conversation, thread and permalink.

## 0.0.4 (2026-12-01)

- `channel_invite` invites up to 100 named people to a channel that already exists, with `conversations.invite`.
- The `slack` skill says how to behave around a send: send only what was asked, to whom it was asked; say who it reaches
  and the exact text before `send`; send once and never retry blindly; attach only the named files; give the permalink;
  and keep the person's access choice (#80).

## 0.0.3 (2026-12-01)

- A message reaches only the person or channel it was addressed to. The `slack.send` action resolves the conversation
  from a person's user id or a channel id and names who it reaches before the person confirms; its commit takes only the
  plan. A direct message's `D…` id is refused.
- Slack's raw send tools (`slack_send_message`, `slack_send_message_draft`, `slack_schedule_message` and
  `slack_complete_file_upload`) are `effect: deny` at every access level.
- The `slack.delete` action deletes a message only when the signed-in user posted it.
- The default sign-in scopes add `im:write` and `files:write`; sign in again to grant them.
- `status` names the default scopes a Slack sign-in lacks, such as `channels:write` and `groups:write`, and says to sign
  in again.

## 0.0.2 (2026-12-01)

- Every emitted event carries plugin-contract v0.1.1's event envelope, and the status path writes one account event when
  an account is ready, signs out or needs sign-in.
- The lockfile resolves `cross-spawn` 7.1.2, past the critical advisory GHSA-ghv9-86vm-4v8m.

## 0.0.1 (2026-12-01)

- `accounts_list` lists every signed-in account by OpenCode credential id, with the workspace and user names Slack gives
  and which credential is active; the `/slack` status text names each account's Slack user and workspace.
- Slack's create-conversation tool creates a channel and invites the people named in the same `share` call, and the
  default sign-in scopes include `channels:write` and `groups:write` for it.

## 0.0.0 (2026-11-25)

The first release on plugin-contract v0.

- Slack's 27 MCP tools, passed through as `mcp:<tool>` methods and classed read, write, send or share, with one access
  rule per account alias.
- The plugin's own reads: `status`, `probe`, `events_list`, `thread_read`, `channels_list` and `mentions_list`; and one
  write, `mark_read`, which emits `changed` for the workspace source after the write.
- Accounts through the contract's `accounts` module: one Slack workspace per alias, one MCP server per alias with its
  own OAuth, and one global Slack-app client-ID integration at `slack-app`. `account` on every method that reads or
  writes Slack.
- Two events sources: `slack.workspace`, with a channel scope and a thread detail, and `slack.mentions`. Cursors are
  bound to the plugin, source, account and scope.
- One `register` call wires the agent tool, Code Mode, the RPC and the bus; the access rules are generated from `access`
  and each method's class and effect.
- Documentation and the `slack-search` skill, and a conformance fixture recorded over the two synthetic workspaces
  `work` and `personal`, with T0 and T1.

### Removed since v0.0.7

- The TUI status dialog (the `slack.workspace.tui` plugin): the contract's `status` method and the `/slack` command show
  the same state, so the dialog duplicated a second UI surface. OpenCode 2.4 clients render status from the method; the
  old dialog's refresh key has no replacement, because the method is read on demand.
- The `slack.dms` snapshot and `dms_list` (the old 35th method): phase 4a removed the app-only DMs inbox read per plan
  §5.2, which keeps only the `workspace` and `mentions` sources; `slack.mentions` still searches direct and group
  messages. The manifest now has 34 methods.
- The tools RPC's `describe`: contract §18 makes `describe` diagnostics only, and the manifest and catalog are the
  discovery path. The tools RPC itself is replaced by the contract RPC id `slack` (see the parity table in the pull
  request).
