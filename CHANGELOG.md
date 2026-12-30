# Changelog

## [0.0.17] - 2026-12-30

- Aligns `README.md` to the canonical ten-section layout: `Capabilities` and `Errors` follow `Documentation`, before `Development`, `Release` and `Licence`, and the install pin names `#v0.0.17`.
- Documents `slack.revoke` and all five sources (`slack.channels`, `slack.users`, `slack.workspace`, `slack.mentions` and `slack.direct`) in `skills/`, and aligns the permission wording with contract `v0.8.3` allow-by-default rules.
- Removes stale permission claims from the docs and `AGENTS.md`, and re-records the conformance fixture for `0.0.17`.

## 0.0.16 (2026-12-30)

- Updates `@we-the-rebel-alliance/plugin-contract` to `v0.8.3` (`cccf84a31421717b335bde9f7d06bf86e5a863ec`): permissions are allowed by default under `options.access: "all"`, `ask-changes` asks for mutating methods, `read-only` refuses them, and `effect: "deny"` and user OpenCode rules always apply.
- Removes the per-method `effect: "ask"` overrides and the MCP conversation-kind classifier; sensitive reads and raw action-backed tools now follow the person's access setting and OpenCode rules.
- Adds the `slack.users` snapshot source (`users_snapshot`, via `users.list` with `users:read`) so a reader can list a workspace's people without messages.
- Adds three previewed actions: `slack.schedule-delete` (`chat.deleteScheduledMessage`), `slack.channel-topic` (`conversations.setTopic`) and `slack.channel-archive` (`conversations.archive`), each using scopes the plugin already requests.

## 0.0.15 (2026-12-28)

- Routes background source reads (`events_list`, `thread_read`, `channels_list`, `channels_snapshot`, `mentions_list`, `direct_list`, `direct_thread_read`, and `probe` for the four sources) and `status` through the host's optional `serviceRead` capability when available, keeping interactive conversation calls on the existing path.
- Keeps the existing path when no `serviceRead` endpoint or bridge is configured, and treats any refusal or failure from a configured `serviceRead` endpoint or bridge as final (no fallback to raw credentials or connector tokens, no automatic retry).
- Maps `serviceRead` policy denials (`method_not_allowed`, `service_read_disabled`, `policy_denied`, `not_allowed`) to `error` in `status`, preserves `retryAfterSeconds` as `retryAfterSec`, and forwards host-supplied `credentialID`, `credentialRevision`, and `auth.test` `scopes`.
- Updates `@we-the-rebel-alliance/plugin-contract` to `v0.8.2` (`93da62e3542d38674257fe7ce23a1ff10a3ec85c`).

## 0.0.14 (2026-12-28)

- Requests the full read-only scope set (`READ_SCOPES`, 13 scopes, no write scopes) for brokered background reads (`probe`, `events_list`, `thread_read`, `channels_list`, `channels_snapshot`, `mentions_list`, `direct_list`, and `direct_thread_read`) so read-only Slack apps match the host's returned grant and share a single cached read token per session.

## 0.0.0-beta.13 (2026-12-28)

- Maps HTTP 429 and rate-limit connector-token broker refusals (`RATE_LIMITED`, `overloaded`, `slow_down`, `rate_limited`, `too many requests`, `token ceiling reached`) to `RATE_LIMITED` with a wait-and-retry next step, preserving optional `retryAfterSec` when supplied.
- Reflects account-level errors in top-level `status` `state` (`"error"`) and `nextStep` (including surfacing the rate-limit reset instruction without truncation) instead of reporting `"ready"` with `nextStep: null`.

## 0.0.0-beta.12 (2026-12-28)

- Treats broker policy denials (`unattended_ship_floor`, `access_denied`, `authority_denied`, including prefixed variants) as errors in `status` instead of reporting missing workspace setup.
- Keeps `forceRefresh` set for every scope set after a session or alias broker cache invalidation until each key refreshes, and fails closed with an empty scope list when a narrow read scope request has no account policy.

## 0.0.0-beta.11 (2026-12-28)

- Requests only each source's minimal read-only Slack scopes (and never write scopes) from the host connector-token broker during `events_list`, `thread_read`, `mentions_list`, `direct_list`, `direct_thread_read`, `channels_list`, `channels_snapshot`, and `probe`, keeping `sessionID` attached and keying the in-memory broker token cache by `(alias, sessionID, scopes)`.

## 0.0.0-beta.10 (2026-12-28)

- Updates `@we-the-rebel-alliance/plugin-contract` to `0.0.0-beta.7` (`3a916c63e9f3696ad9be5793f2ce54d6eda71444`).

## 0.0.0-beta.9 (2026-12-28)

- Updates `@we-the-rebel-alliance/plugin-contract` to `0.0.0-beta.6`.

## 0.0.0-beta.8 (2026-12-27)

- Updates `@we-the-rebel-alliance/plugin-contract` to `0.0.0-beta.5`.
- Automatically uses the host connector-token bridge when available and neither an OAuth client nor an explicit account mode is configured; stays quiet with no tools or skills and a plain `status` message until Slack is configured and connected.

## 0.0.0-beta.7 (2026-12-27)

- **Card action bindings:** adds `promptField: "emoji"` to `slack.react` and `slack.unreact` on `message` events so cards can collect the emoji name from the person.
- **Source bindings:** declares `appliesTo.sources` on `slack.send` (`slack.workspace`, `slack.direct`) and `slack.channel-invite` (`slack.workspace`) to match the other Slack workspace and direct-message actions. (`slack.revoke` remains unbound because it disconnects the account rather than acting on a source or event.)
- **Multi-account and `plugin-contract` `0.0.0-beta.4`:** pins `plugin-contract` `0.0.0-beta.4`, keeps skills unregistered until at least one account is ready, enables dynamic account management via `ctx.storage` when available, and binds `events_list`, `mentions_list`, and `direct_list` cursors to the verified workspace and user hash so a swapped account under the same alias refuses prior cursors with `CURSOR_INVALID`.

## 0.0.0-beta.6 (2026-12-27)

- **Faster backfills in broker mode:** raises Slack Web API page sizes for `users.conversations`, `conversations.history`, and `conversations.replies` (provider default; `thread_read` continues passing `100` for reply pages) to `1000`, while keeping Slack MCP reads at their native caps (`200` / `100`).
- **Priority channels first:** on a fresh auto-discovered `events_list` scan (no cursor), runs a best-effort lookup (`assistant.search.context`, now declared in `events_list` and `slack.workspace` operations) for channels with the person's own words (`from:me`) and mentions (`<@self>`) and reads up to 16 of them before quieter channels. The priority list is carried deterministically in the compact cursor during pagination and dropped once idle; missing search scopes fall back cleanly to normal channel order, while sign-in refusals and caller aborts propagate.
- **Polite rate-limit backoff for reads:** retries HTTP `429` and JSON `ratelimited` responses on read-only Web API methods up to twice when `Retry-After` is absent or within 5 seconds, honoring `Retry-After` and `AbortSignal` and cancelling retried 429 response bodies. Longer or unparseable `Retry-After` values and write methods return `RATE_LIMITED` immediately without retrying.

## 0.0.0-beta.5 (2026-12-27)

- **Automatic channel discovery:** when `events.channels` and `scope.channels` are unset, `events_list` discovers all joined public and private channels using a compact cursor that stays within 1,024 characters for large workspaces. Raises the explicit `events.channels` cap from 16 to 1,000 channels (reading per-channel when auto-discovered or above 16 channels, oldest-first across up to 16 explicit channels; caller `scope.channels` stays capped at 64). Add `events.excludeChannels` to omit channels from automatic discovery.
- **Own-account reads:** `mentions_list`, `direct_list` and `direct_thread_read` follow the person's access rules without forcing a confirmation prompt on every call. Raw sensitive MCP reads (`slack_search_public_and_private`, `slack_read_file`, `slack_read_canvas`, `slack_read_list`) keep asking freshly.
- **Unified scopes:** adds `groups:history` (read) and `mpim:write` (write) to `DEFAULT_SCOPES`, `SCOPE_NEEDS` and `presentation.v1.json` so all 20 user scopes match `docs/slack-app-manifest.json`.
- **Broker mode:** exposes an opaque `access:<sha256>` credential revision on broker accounts so `direct_list` and `direct_thread_read` bind and revalidate cleanly, and routes `readChannel`, `readThread`, `listChannels` and `listAllChannels` through Slack's Web API (`conversations.history`, `conversations.replies`, `users.conversations`) in broker mode.

## 0.0.0-beta.4 (2026-12-27)

- **Release workflow:** passes `extra-build` to `reusable-plugin-release.yml` so the portable guide is built inside the release job when Actions artifact uploads are disabled (`v0.0.0-beta.3` has a tag but no release).

## 0.0.0-beta.3 (2026-12-27)

- **Contract:** moves to `plugin-contract` v0.0.0-beta.3, commit `adf52f959f68bab604d8a28c457f7d60a1517986`.
- **Previews:** when long preview text is truncated, `previewTextLines` now shows both the start and the end, states how many characters are omitted, and notes that the full text is in `output`, within `CHANGE_LINE_LIMIT`.
- **Tests:** adds coverage through the registered handler and host question for public-thread search links (`mentions_list`).
- **Release workflow:** updates the pinned `reusable-plugin-release.yml` commit.

## 0.0.0-beta.2 (2026-12-27)

- Sign-in instructions name `/mcps` and `opencode mcp auth <server>` for workspace sign-ins (while **Slack app client ID**
  stays in `/connect`, followed by a restart).
- `status` reports a still-connecting server as `error` ("the server is still connecting", next step "Ask again in a few
  seconds.") without writing an account event, uses `<server> needs a sign-in.` for `needs_auth` and `NEEDS_SIGN_IN`,
  and skips pending servers in `accounts_list`.

## 0.0.0-beta.1 (2026-12-27)

- **Contract:** moves to `plugin-contract` v0.0.0-beta.2, commit `e6eb2d0715665d27fbe5f921171c5de224d2c3bd`.
- **Storage of previews:** the content of a preview is deleted from the local file when its commit ends, or at the next
  preview or start after its 15 minutes if nobody commits it. The answer of a successful commit stays for at least seven
  days, so a repeated commit gets the same answer and nothing runs twice.

## 0.0.0-beta (2026-12-27)

- **Contract:** moves to `plugin-contract` v0.0.0-beta.1, commit `db6f0b6c3d407022e0ec8527df9063589a33fc10`.
- **Host baseline 2.6.7:** bumps the beta OpenCode baseline from `2.6.6` to exact `2.6.7` across the manifest,
  `@opencode/plugin` and `@opencode/sdk` pins, generated docs, fixture and bundle; `tested` stays `[]`.
- Move the contract pin from `v0.10.0` (commit `2b82d278d07186852382fba26b51f974f3529466`) to the prerelease tag
  `v0.0.0-beta` (commit `06404083bb6a9f201e05c95410afefcbee0ca570`), in `package.json` and `package-lock.json`.
- **Manifest v2 beta:** sets `capabilities.version` to 2, targets exact OpenCode `2.6.6` with `tested: []`, pins
  `@opencode/plugin` and `@opencode/sdk` at `2.6.6`, and keeps presentation v1. Every action now declares a title, a
  description, `effects` and `reversible`, with `slack.react` and `slack.unreact` naming each other as undo actions.
- **Signals and consent:** `slack.channels` now receives a scoped `changed` nudge after `channel_create`, and the beta
  tests cover the v2 consent projection, all four sources, the four raw send denials, aliases and confirmation refusal
  with valid synthetic plans for delete, edit, schedule and send.
- **Direct thread proof:** `direct_list` and `direct_thread_read` require a trusted credential revision and entry-pinned
  selected-page snapshots; OAuth revisions are rechecked after async resolution and `auth.test`, while broker alias or
  connection-id-only paths refuse as unsupported with a `none` status shortfall. Slack page parsing refuses malformed
  entries, messages fields and thread timestamps, and contradictory Markdown or JSON `has_more` and cursor results.
- **Release polish:** own tool descriptions are Slack-routed and at most 300 characters; the namespace summary fits
  the manifest and namespace budgets; skills, guides, generated docs, `product/review.sha256` and `dist/index.js` are
  aligned.
- The package version is `0.0.0-beta`; the contract pin test now accepts a prerelease suffix on the tag.

## 0.0.13 (2026-12-21)

- **Four sources.** Adds the `slack.channels` snapshot source, a `table` of the conversations an account can see, read by
  `channels_snapshot` through `slack_list_user_channels`. The workspace, mentions and direct feeds are unchanged.
- **Eighteen actions.** Adds twelve preview-then-commit actions beside the existing six: `slack.react`, `slack.unreact`,
  `slack.edit` and `slack.schedule` on Slack's Web API (`reactions.add`, `reactions.remove`, `chat.update`,
  `chat.scheduleMessage`), and `slack.channel-create`, `slack.canvas-create`, `slack.canvas-update`,
  `slack.list-create`, `slack.list-update`, `slack.list-record-add`, `slack.list-record-update` and
  `slack.file-upload-url` through the alias's own Slack MCP tools. Every commit takes only `{ planId }`, checks the plan
  is its own method's and account's, and emits `changed`. Each vendor call carries the exact parameter names Slack's own
  recorded `inputSchema` declares (`canvas_id` with `action`, `columns`, `updated_columns`, `content_length`). The
  `slack.draft` action is not declared: it would commit through `slack_send_message_draft`, which stays `effect: deny`.
- **`reactions:write`** joins the Read and write default scopes, and the app manifest and connection screens describe it.
- The channel snapshot source and the twelve new actions arrived in `#116`.
- `package.json`, `package-lock.json`, the built `dist/index.js`, `fixtures/conformance.json`, the install pins and this
  changelog name version `0.0.13`.

## 0.0.12 (2026-12-20)

- Export Slack connection instructions, permission descriptions and icons for neutral and branded hosts.
- Pin `plugin-contract` `v0.10.0`, commit `2b82d278d07186852382fba26b51f974f3529466`.
- Check the connection metadata and exported artwork in the packed plugin.

## 0.0.11 (2026-12-19)

- **OpenCode 2.6.4 and contract pin (`v0.9.0`):** upgrades `@opencode/plugin` and `@opencode/sdk` to `2.6.4`, sets `host.opencode` to `>=2.5.1 <2.7.0` (`tested: ["2.6.4", "2.5.1"]`), and pins `@we-the-rebel-alliance/plugin-contract` (`plugin-contract` v0.9.0) at commit `d4a0d0db5b48e06d883555ab9fb39ba94e6c692a` over `git+https://`.
- **Session-scoped broker tokens (`src/provider/broker.ts`, `src/provider/slack.ts`, `src/handlers/*`):** forwards `sessionID` into `connectorToken` and keys in-memory broker token caches by `(alias, sessionID)`.

## 0.0.10 (2026-12-18)

Sign-in behind an HTTPS reverse proxy that forwards to the local listener, on plugin-contract v0.8.0:

- **Hosted OAuth redirects:** `oauth.redirect_uri` and `oauth.callback_port`, and their `accounts.<alias>.oauth` overrides, are the accepted settings; `SLACK_OAUTH_REDIRECT_URI` and `SLACK_OAUTH_CALLBACK_PORT` fill both for a managed deployment. Both variables must be set together. Precedence is the alias, then top-level `oauth`, then the environment pair, then the plugin's loopback default. An `https:` redirect takes `callback_port`, and a loopback one refuses it.
- **Stripped paths:** a bare host redirect such as `https://vm.example.test/` is accepted when `callback_port` is set, so a proxy that strips the path still forwards the callback. Credentials, a query and a fragment remain refused.
- **Discovery preserved:** an alias that names `auth_server_metadata_url` and sets no redirect leaves the callback to that server's discovery, which keeps a client ID metadata document available. A Slack sign-in keeps the documented loopback redirect, because Slack publishes neither a client metadata document nor a registration endpoint.
- **Account registration:** `registerSlackAccounts` in `src/accounts.ts` reads the same resolution, so a hosted redirect and the environment pair reach every alias, and the alias profile keeps the discovery decision that the sign-in carries.
- **Source categories:** `capabilities.sources` declares `category: "chat"` on `slack.workspace`, `slack.mentions` and `slack.direct`, and no longer carries `x-memory2.capture_kind`.
- **Contract pin:** `@we-the-rebel-alliance/plugin-contract` moves to the released `v0.8.0` tag, which names commit `97fdf34a7deb0aebacf364b94174312a9ed41eff`, with the multi-account reconciliation and the `slack.revoke` output alignment that the tag carries.
- `test/unit/oauth-redirect.test.ts` proves the precedence, the refusals, the forwarding and the discovery preservation, and `test/unit/source-category.test.ts` pins the neutral category.
- `package.json`, `package-lock.json`, the built `dist/index.js`, `fixtures/conformance.json`, the install pins and this changelog name version `0.0.10`.

## 0.0.9 (2026-12-17)

Declares the connected capture kind for every source so auto-discovery can bind Slack without hardcoding the plugin:

- **Capture-kind hint:** `capabilities.x-memory2.capture_kind` maps `slack.workspace`, `slack.mentions` and `slack.direct` to `slack`, and `docs/capabilities.md` documents the hint for source discovery.
- **Extension validation:** a unit test proves the contract accepts the extension, includes it in the manifest hash, and refuses an ordinary key of that name.
- `package.json`, `package-lock.json`, the built `dist/index.js`, `fixtures/conformance.json`, and this changelog name version `0.0.9`.

## 0.0.8 (2026-12-15)

Hardens `mode: "broker"` error guidance and single-retry token refresh:

- **Preserved host sign-in guidance:** `src/provider/broker.ts` preserves `result.what` and `result.next` (including host-supplied sign-in URLs) when `connectorToken` returns `NEEDS_SIGN_IN`, falling back to workspace connector settings guidance instead of `/connect` (`oauth: false`).
- **Broker retry on Slack auth refusal:** `src/provider/slack.ts` (`callBroker`) and `src/provider/broker.ts` (`createBrokerTokenCache`) evict the cached token and perform one `forceRefresh: true` retry via `connectorToken` when Slack returns `invalid_auth`, `token_expired`, or `token_revoked` (or after `invalidate(alias)`), and throw broker remediation instead of `/connect` if the retry is still refused.
- `package.json`, `package-lock.json`, the built `dist/index.js`, `fixtures/conformance.json`, and this changelog name version `0.0.8`.

## 0.0.7 (2026-12-15)

Adopts `@we-the-rebel-alliance/plugin-contract` `v0.7.0` (`5d923a0523b0aed03313f5882d7735cef458f382`) and wires Wave A host-brokered `connectorToken("slack", ...)` authentication for `mode: "broker"` accounts:

- **Host connector-token broker (`mode: "broker"`):** `src/provider/broker.ts` resolves short-lived Slack access tokens through `plugin-contract`'s `connectorToken(kind, options)` (`Symbol.for("opencode.plugin.connectorToken")` or `OPENCODE_CONNECTOR_TOKEN_URL`) with optional `accounts.<alias>.broker.orgId` and `connectorKind`, zero `clientSecret` / `refresh_token` persistence in `opencode.db` / `opencode.json` / disk, and clean `NEEDS_SIGN_IN` refusal when the host bridge is absent.
- **Per-alias OAuth & hosted redirects:** preserves standalone personal OAuth and per-alias `accounts.<alias>.oauth` overrides (`client_id`, `client_secret`, `redirect_uri`, `callback_port`, `scopes`, `auth_server_metadata_url`).
- `package.json`, `package-lock.json`, the built `dist/index.js`, `NOTICE`, `fixtures/conformance.json`, and this changelog name version `0.0.7`.

## 0.0.6 (2026-12-14)

Moves the plugin to OpenCode 2.5.1 and plugin-contract v0.6.0, and adopts the organisation's repository standards check.
No rule is loosened and no manifest method changes.

- **OpenCode 2.5.1:** `@opencode/plugin` and `@opencode/sdk` move from 2.4.5 to 2.5.1, and
  `capabilities.plugin.host` becomes `>=2.4.5 <2.6.0` with `tested: ["2.5.1"]`. The host test and the pack test run on
  2.5.1, and the recorded status answer is 0.0.6 on host 2.5.1.
- **plugin-contract v0.6.0:** the pin moves from the tag `v0.5.0` to the tag `v0.6.0`, which names the commit
  `b3af392c48abf670a85706b13230af0db119d63e`, and `NOTICE` names the new version. `register(...)` receives
  `{ telemetry: { version } }`. The account recorder continues the call's W3C trace, so `status` passes
  `call.traceparent` and `call.tracestate` into `accountTelemetry.record`.
- **The organisation's reusable workflows:** `ci.yml` adds the `repo-check` job, which calls
  `reusable-repository-check.yml` at `master` with `kind: plugin`, and the required `ci` check needs it. `release.yml`
  pins `reusable-plugin-release.yml` at `df619fa03ec7fcd69cf0c415170edc204c6418b9`.
- **Decision 0058:** `LICENSE` names `we-the-rebel-alliance` as the copyright holder, `AGENTS.md` stays inside its line
  budget with no stale release literal, the README carries the managed header, and the repository passes the standards
  check.
- `package.json`, `package-lock.json`, the built `dist/index.js` and this changelog name version 0.0.6.

## 0.0.5 (2026-12-08)

Moves the plugin to OpenCode 2.4.5 and plugin-contract v0.4.3, and ships the `v0.0.0` wave: every write the plugin owns
is a declared action, the docs site sets its own typefaces and the reusable workflows run the gate.

- **OpenCode 2.4.5:** `@opencode/plugin` and `@opencode/sdk` move from 2.4.1 to 2.4.5, and
  `capabilities.plugin.host.tested` names `2.4.5`. The host range stays `>=2.4.1 <2.5.0`, so a 2.4.1 install still
  starts. CI sets `NODE_EXTRA_CA_CERTS` to the runner's CA bundle because the `boxd-public` runner intercepts TLS.
- **plugin-contract v0.4.3:** the pin moves from `v0.4.0` to `v0.4.3`, commit
  `a1c2ddc6f4337d061285081cb70a884ce8891f90`, over `git+https://`. That wave trusts RPC output schemas with `pattern`
  keywords (0.4.1), makes a declined change final (0.4.2, P0-4), names a commit `commit_<action>` (0.4.2, P1-3, a
  convention), keeps a `share_*` method that only previews as class `read` (0.4.3) and adds `AutomationApi.run` for
  2.4.5. `PERMISSION_DENIED` now states the refusal is final, and the generated tables write `none` in an empty cell
  instead of an em dash. None of those rules changes this plugin's code, plan or commit.
- **The `v0.0.0` wave:** `slack.mark-read` and `slack.channel-invite` are declared actions with a plan that writes
  nothing, alongside the existing `slack.reply`, `slack.send` and `slack.delete`; every action input property carries a
  `title`, including the nested file properties, so a host's confirm screen can label each field; the docs site self-hosts
  OpenMono 1.001 for code and Inter 4.1 for text, and the theme's own font loader is off; and the brand guard proves
  itself in a `brand` job the required `ci` needs.
- **The reusable workflows:** the release pins `reusable-plugin-release.yml` at
  `9845d9676dc7424f09171cec82ebefa97e77b88a`.
- **Every posted message says an agent sent it:** `slack.send` and `slack.reply` end their text with
  `_Sent by an agent on your behalf._`. The preview shows the line, so the person approves exactly what will be posted,
  and the commit posts the planned text unchanged. An alias turns the line off for itself alone with
  `accounts.<alias>.attribution: false`.
- **A sign-in asks Read-only or Read and write** from the alias's `access`, and `status` reports what an account cannot
  do yet as the contract's shortfall, including a write scope the app does not offer (`provider_admin`).
- **`slack.direct` reads direct messages**, group messages, mentions and the user's own replies, with each item's
  sender, conversation, thread and permalink.
- **The version is read, not restated:** the embedded-host status test reads `package.json`, so the next bump changes
  one line.
- `package.json`, `package-lock.json`, the built `dist/index.js` and this changelog name version 0.0.5, and `NOTICE`
  lists the licences of the packages the bundle inlines.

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
