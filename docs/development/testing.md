# Testing

`npm ci --ignore-scripts` installs the development tooling only; the plugin has no runtime dependencies. `npm test`
runs the unit tests with Node 24's own test runner.

## The gate

`npm run check` is the whole gate, in the order CI runs it:

| Step | What it proves |
|---|---|
| `npm run typecheck` | the sources and tests typecheck under strict settings |
| `npm run bundle` | `dist/index.js` is built from `src/index.ts` with esbuild; commit the result |
| `npm test` | the unit tests pass |
| `npm run test:pack` | the tarball carries the files whitelist, installs with no runtime dependencies, and starts in the embedded 2.6.7 host |
| `npm run test:host` | the real 2.6.7 host registers every shipped skill and the `/slack` command |
| `npm run actionlint` | every workflow parses as a workflow, in CI |
| `npm run brand` | `scripts/check-brand.sh`: no product brand in the repository's paths or text; CI also runs `--self-test` |
| `plugin-kit check` | conformance T0 and T1, the doc file set, the forbidden patterns and no bundled kit |
| `plugin-kit docs --check` | every generated doc section matches the manifest |

The CI check job also runs `npm run bundle && git diff --exit-code dist/`, so a stale committed bundle fails before a tag
can carry it.

## Portable guide checks

The required docs job runs these commands before building the main site. Use Python 3.10 or later.
Choose an empty destination. Commit any manifest and handler changes before exporting.

```sh
python3 -B product/test_guide.py
python3 -B product/guide.py --preview .cache/guide
```

Open `.cache/guide/slack-guide.html` offline. CI attaches the guide preview and checksums for seven days.
The preview marks both JSON files with `candidate: true`. The [release procedure](release.md#portable-guide)
describes the tagged files.

When a capability changes, update the operation groups, examples and recipes in `product/content.json`.
Compare the manifest, source links and changed wording together. Check the outcomes and prerequisites
on a supported host. Never offer denied methods in examples. Run the tests and inspect the proposed
fingerprint. Only after reviewing those changes, put that digest on one line in `product/review.sha256`
and rerun the checks. The digest covers both the declared capabilities and the reviewed copy.
Host terms, method effects and account settings all trigger a new review. The tests also check handler
coverage, fragment links, reproducibility, audience separation and release archive mismatches.

## The test files

| File | What it proves |
|---|---|
| `test/unit/accounts.test.ts` | the Slack-app client ID, one server per alias, the sign-in choice's scopes and no direct OAuth server without a client ID |
| `test/unit/actions.test.ts` | every write the plugin owns is an action commit, every preview is a read-only plan, and every action input property has a title |
| `test/unit/beta-contract.test.ts` | the v2 manifest, consent projection, source classification and bus signals, Slack-routed tool descriptions within 300 characters and a namespace summary within 400, all twenty-one action titles/effects/reversibility/forms, the four raw send denials, the sensitive reads and channel classification, account aliases, the four confirmation paths with valid synthetic plans, exact principal and workspace binding with same-workspace reauth refusal for every action, Slack's public search tool forwarding its query per alias and returning public-thread messages with linked root/reply identities, and skill and sign-in copy |
| `test/unit/attribution.test.ts` | the agent line every send and reply posts, the alias that turns it off, and the commit that posts the planned text |
| `test/unit/auto-broker.test.ts` | auto-detection of `OPENCODE_CONNECTOR_TOKEN_URL` and `Symbol.for("opencode.plugin.connectorToken")`, explicit mode and OAuth client precedence, plain `status` sentences when unconfigured or disconnected, omitted `orgId`, and quiet tools/skills until Slack is ready |
| `test/unit/channel-invite.test.ts` | the `slack.channel-invite` declaration and preview, public and private invites, the single already-there case and the refused mixed list, the other refusals, a refused plan, the act door and the read-only denial |
| `test/unit/conformance-fixture.test.ts` | the programmatic synthetic Slack fixture in `test/conformance/synthetic-fixture.ts`: immutable descriptor-checked public factory identity across a clean module copy and instrumented retained adapters, exact positive inputs, full independent receipts and state, strict request validation with ordered attempted traces including unknown URLs and credentials, all twenty-one actions and all twenty-seven raw MCP declarations through registered host SDK doors, the three cursor sources with exact ordered event IDs, alias controls and routing, fresh reject/approve/replay permission decisions with distinct asks and no wildcard replay bypass, mutation no-op audit, sibling isolation, deterministic clock or valid dynamic schedule times, and the byte-checked packed OpenCode 2.6.7 host without model turns, including real SDK persisted synthetic credentials for both profiles, advisory `needs_auth` status through `integration.get`, and sign-in loss after credential removal and restart |
| `test/unit/contract-pin.test.ts` | the contract is pinned to one release tag, and the lockfile, the NOTICE and the two contract pages name the same release |
| `test/unit/dependencies.test.ts` | the lockfile resolves every cross-spawn at 7.1.0 or later, and the manifest's override holds it there |
| `test/unit/delete.test.ts` | the `slack.delete` declaration, another person's message refused at the preview and the commit, a changed message refused before deletion, exact preview-workspace revalidation and old-plan refusal, and the one delete |
| `test/unit/direct-list.test.ts` | the `slack.direct` source: direct and group messages, mentions and own replies, permalink validation against the verified workspace/channel/message/thread identity, the 45-second lookback cursor, `self: true`, distinct immutable bounded expiring page snapshots bound to account/workspace/user/session/trusted credential revision, stable thread keys and hashes without random handles, entry-pinned snapshots against new membership during an outstanding read, exact membership in both directions with partial/empty detail refusal, legacy/unknown/stale/evicted/account/user/session/reauth/revision/revocation refusals including post-await changes, simultaneous pages, unsupported sign-in paths, secrets refusing the whole detail, workspace thread reads selecting exact members and refusing incomplete page budgets |
| `test/unit/dist.test.ts` | the committed bundle is the server entry, and a fresh bundle leaves it unchanged |
| `test/unit/doc-drift.test.ts` | no page names another OpenCode release or plugin version, every install tag matches `package.json`, the tested release sits inside the host range, the testing page lists every test file, and the changelog holds one section per version |
| `test/unit/extra-actions.test.ts` | every remaining write action: its declaration, its preview's confirm fields (with `reaches` cut to 20 for a channel creation of up to 100 people), its one write with Slack's own parameter names, an account mismatch refused, edit and delete exact-state workspace revalidation, old-plan refusal and agent-line checks, the frozen-clock 120-day schedule boundary and time rechecks before a direct-message open, after identity and direct-message awaits, and before dispatch, the schedule-delete, channel-topic and channel-archive actions, the act door, the register's replay, the `channels_snapshot` and `users_snapshot` rows, invalid ids and truncation, and the read-only denial |
| `test/unit/fixture.test.ts` | the committed conformance recording is what the handlers answer now |
| `test/unit/handlers.test.ts` | every handler, over two synthetic workspaces, with `status` shortfalls for both sign-in choices, a scope the app does not offer, a direct-binding shortfall without a trusted revision while identity readiness stays honest, `thread_read` scope confinement, search and channel permalink identity checks including missing hosts and arbitrary DNS suffixes, Markdown parent-thread validation against the original link including contradictory `cid` queries, both thread detail readers reconciling explicit Thread TS and original permalink evidence for roots and replies with valid controls, and similar-named workspace aliases keeping search links, reply plans and revoke state on their own alias |
| `test/unit/mark-read.test.ts` | the `slack.mark-read` declaration and preview, its two refusals, the act door, the register's single use of the plan and the read-only denial |
| `test/unit/notice.test.ts` | every package inlined in the bundle has its licence in `NOTICE` |
| `test/unit/oauth-redirect.test.ts` | the OAuth redirect precedence (alias, top-level, `SLACK_OAUTH_` environment pair, loopback default), the URL and port refusals, the `callback_port` forwarding and the discovery preservation when no redirect is set |
| `test/unit/presentation.test.ts` | the provider, artwork, administrator setup, scope descriptions, narrowed sign-in, broker behaviour, neutral and two alternate-brand screens, callback, wrong-account and limited-grant views |
| `test/unit/provider.test.ts` | Slack's two answer shapes including refusal of malformed entries and contradictory `has_more`/cursor pages, `auth.test`, the Web API refusals, `chat.update`, `chat.scheduleMessage` including Slack's `time_too_far` as `INPUT_INVALID` and wire deadline checks after OAuth credential resolution or broker token refresh with no dispatch on expiry, `reactions.add`, `reactions.remove`, the alias's own tool through `invoke`, per-alias credential revisions, and post-resolution/auth credential rechecks for OAuth and broker paths |
| `test/unit/raw-writes.test.ts` | Slack's raw send tools denied at every access level and for every alias, with the other raw tools following the access level and the raw reaction tool following its write class |
| `test/unit/release.test.ts` | the release calls the org's reusable plugin release, pinned to a full commit, on the public runner |
| `test/unit/reply.test.ts` | the `slack.reply` declaration, a preview that verifies the principal and workspace host and keeps the act door's checks, the commit's one post and host revalidation, refusal of a wrong posted conversation or invalid response timestamp, arbitrary DNS suffix refusal, and cross-workspace refusals with tampered plans |
| `test/unit/repository-style.test.ts` | the README's sections, the docs site, the workflows, every relative link and the standard's legacy words |
| `test/unit/replay-cursor.test.ts` | declarative sweep evidence: all twenty-one actions deny declined and cancelled commits with zero effects, approve exactly one write with direct-message opens counted separately and replay the stored result after a restart on the same journal; `send` and `reply` treat a lost success response as uncertain, refuse a retry before and after restart with one write only, and write nothing in another workspace; `events_list` (explicit and auto-discovered), `mentions_list` and `direct_list` resume across fresh handler tables, same-timestamp ties, new messages and overlapping pages |
| `test/unit/scopes.test.ts` | the read and write scope sets, both sign-in choices, and the sign-in, settings and provider-admin shortfalls |
| `test/unit/send.test.ts` | the `slack.send` declaration, a person's direct message resolved from their user id, a `D…` id refused at every door, and a commit that posts only the plan, once |
| `test/unit/service-read.test.ts` | optional host-side `serviceRead` routing for background sources and `status`, fallback preservation when absent, final refusals with `retryAfterSeconds` and policy denials, non-allowlisted method refusal, and interactive calls staying on the existing path |
| `test/unit/slack-standin.test.ts` | end-to-end checks against a Slack Web API stand-in: zero-config channel discovery beyond 16 channels, `events.excludeChannels`, private-channel history scopes, broker credential revisions, broker Web API reads and manifest scope parity |
| `test/unit/source-category.test.ts` | every declared source resolves to the `chat` category through `sourceCategoryOf` |
| `test/unit/status-events.test.ts` | the status path writes one account event per change, and none when nothing changed |
| `test/unit/tool-route.test.ts` | the eight tool-backed actions: preview and commit on stock OpenCode, the permission gate metadata, raw calls following the access level, and each commit's single inner call allowance |
| `test/pack/pack.test.ts` | the packed tarball's file set, v2 manifest, consumer imports of both JSON exports and all three icons, its start in the real embedded 2.6.7 host and untested status on another OpenCode version, the packed schedule RPC preview, declined ask, approved commit, replay and scheduled-message cancellation against a deterministic synthetic provider, refusing only when a required host function is missing |
| `test/pack/installed-evidence.test.ts` | an isolated installed tarball on the real embedded 2.6.7 SDK host with no model turns: host-registered per-alias public-search tool calls with permission routing, exact unmodified root and reply identities and URLs for both aliases, complete independent thread page and event identity (account, scope, source, channel, message, parent, structured ids, time and order) for both installed readers, intended-viewer thread identity derived from the exact returned link, strict rejection of repeated, extra or malformed query identities, exclusion of an unlinked provider reply, distinct absent-link fallback and repaired contradictory-link resolution with readable referenced replies, exact advisory integration/connection status identity without credential withdrawal, explicit external missing host sign-in refusal for fresh and stale raw search handles before and after restart with the sibling alias intact, wrong-alias controls and exact surviving alias results across a host restart, and `send` and `reply` through RPC with declined asks, cancelled calls, exact outbound write, effect and state assertions, lost responses and replay across a host reopen over the same durable database and execution journal |
| `test/host/skills.test.ts` | the skills and the `/slack` command on the real 2.6.7 host |

## Installed tarball evidence

`npm run test:pack` runs `test/pack/installed-evidence.test.ts`, which packs an isolated snapshot of the working tree and installs it in a temporary consumer beside `@opencode/plugin@2.6.7`. To run the same evidence against an already built tarball instead, supply its path:

```sh
SLACK_PLUGIN_TGZ=/path/to/we-the-rebel-alliance-slack-plugin-0.0.17.tgz node --test test/pack/installed-evidence.test.ts
```

The test lets npm install the tarball from the local cache when possible. It blocks the host's network fetch, captures synthetic Slack Web API and MCP traffic in memory, uses synthetic credentials and workspaces, activates the installed plugin with a queued `resume: false` input, asserts zero model requests and propagates activation errors. Its synthetic Slack MCP transport binds each alias to that alias's stored synthetic credential; missing connection is an explicit external credential removal, not the plugin's advisory status report. Under SDK 2.6.7, `integration.connection.status` keeps an in-memory report keyed by integration and connection identity and leaves `connection.active`, `connection.resolve` and the stored credential available, so the plugin's `revoke` only reports advisory status. The test verifies that exact report and does not treat it as sign-out, plugin-side fail-closed revocation, a live viewer or a live-provider run. Plugin-side disconnect/fail-closed behaviour remains unproven evidence outside this PR. The bare `plugin-kit check` conformance path and the model-backed packed path in `test/pack/pack.test.ts` remain unchanged, including their unproven warnings.

## The conformance fixture

`fixtures/conformance.json` is recorded from the plugin's own handlers over the two synthetic workspaces. It carries the
personal account's Read-only shortfalls, a recorded `SCOPE_MISSING` refusal with its provider-admin shortfall, and
declined confirmation calls for mark-read, delete, edit, schedule and send. The recorded `slack.direct.thread` case
takes the stable `thread` field of an actual selected direct event and records its whole-page answer from the live
selected-page snapshot; the arbitrary channel key records a `PERMISSION_DENIED` refusal. `plugin-kit check` still
reports unresolved `T1.rpc-confirmation` and `T1.replay-safe` warnings, one for each action commit, and
`T1.cursor-persistence` warnings for the three event sources, because the conformance host has no Slack sign-in and
the plugin ships no `syntheticProviderFixture`; the executable proof for every action and source sits in the unit
tests listed above, including `test/unit/replay-cursor.test.ts` through the contract's `register`. The action answers in the fixture are recorded from the plugin's own
handlers over `test/support/fake.ts`. The fixture keeps valid synthetic plan inputs and declined commits, and the unit
tests prove the allow-only refusals, declined asks, and approved replay. After a handler change, record it again and
commit the result:

```sh
SLACK_RECORD=1 node --test test/unit/fixture.test.ts
```

`npx plugin-kit record --account <alias>` records from a real account and redacts personal data, which would replace the
invented names here, so it is not run on this fixture.

The action grants in `fixtures/conformance.json` are fixed test data: a public key and five tokens, recorded once so
the kit can replay them without a signing key. The recorder keeps the committed section as it is, because the kit's
redaction would replace every token and its secret scan exempts only the fixture. A recorded grant is never regenerated;
a change to the action's id or commit method needs new cases, signed by a host.

## Sweep 123 evidence and real-workspace steps

No live Slack API or workspace is used by the test suite. The synthetic workspaces cover two similar-named aliases,
public-thread search links, all twenty-one confirmation and replay entries through `register`, lost success responses,
and cursor restart with overlap. Outstanding verification on a real workspace, confined to a dedicated test channel
and test account, is:

- open a search result permalink as the intended viewer and confirm the workspace, channel, parent and reply identities;
- select or revoke one similar-named workspace alias and confirm calls stay on the other alias's sign-in and server;
- post and reply once from an approved plan, lose the client response, restart OpenCode, retry the same plan and confirm
  the stored receipt and one message in the intended thread;
- record the installed plugin and OpenCode versions with sanitised counts and no message content.

## The docs site

```sh
python3 -m venv .cache/docs-venv
.cache/docs-venv/bin/pip install -r docs/requirements.txt
.cache/docs-venv/bin/mkdocs build --strict
.cache/docs-venv/bin/mkdocs serve
```

The virtual environment lives in `.cache`, which Git ignores and `plugin-kit check` skips.

`mkdocs build --strict` fails on a page that is not in the nav, a broken relative link or a missing file. CI runs it in
the `docs` job, which the `ci` check needs.
