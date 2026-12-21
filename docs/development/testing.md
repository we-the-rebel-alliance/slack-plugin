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
| `npm run test:pack` | the tarball carries the files whitelist, installs with no runtime dependencies, and starts in the embedded 2.6.4 host |
| `npm run test:host` | the real 2.6.4 host registers every shipped skill and the `/slack` command |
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

Open `.cache/guide/slack-guide.html` offline. CI attaches the candidate and checksums for seven days.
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
| `test/unit/attribution.test.ts` | the agent line every send and reply posts, the alias that turns it off, and the commit that posts the planned text |
| `test/unit/channel-invite.test.ts` | the `slack.channel-invite` declaration and preview, public and private invites, the single already-there case and the refused mixed list, the other refusals, a refused plan, the act door and the read-only denial |
| `test/unit/contract-pin.test.ts` | the contract is pinned to one release tag, and the lockfile, the NOTICE and the two contract pages name the same release |
| `test/unit/dependencies.test.ts` | the lockfile resolves every cross-spawn at 7.1.0 or later, and the manifest's override holds it there |
| `test/unit/delete.test.ts` | the `slack.delete` declaration, another person's message refused at the preview and the commit, and the one delete |
| `test/unit/direct-list.test.ts` | the `slack.direct` source: direct and group messages, mentions and own replies, the 45-second lookback cursor and `self: true` |
| `test/unit/dist.test.ts` | the committed bundle is the server entry, and a fresh bundle leaves it unchanged |
| `test/unit/doc-drift.test.ts` | no page names another OpenCode release or plugin version, every install tag matches `package.json`, the tested release sits inside the host range, the testing page lists every test file, and the changelog holds one section per version |
| `test/unit/extra-actions.test.ts` | every remaining write action: its declaration, its preview's confirm fields (with `reaches` cut to 20 for a channel creation of up to 100 people), its one write with Slack's own parameter names, an account mismatch refused, the act door, the register's replay, the `channels_snapshot` rows, kinds, invalid ids and truncation, and the read-only denial |
| `test/unit/fixture.test.ts` | the committed conformance recording is what the handlers answer now |
| `test/unit/handlers.test.ts` | every handler, over two synthetic workspaces, with `status` shortfalls for both sign-in choices and a scope the app does not offer |
| `test/unit/mark-read.test.ts` | the `slack.mark-read` declaration and preview, its two refusals, the act door, the register's single use of the plan and the read-only denial |
| `test/unit/notice.test.ts` | every package inlined in the bundle has its licence in `NOTICE` |
| `test/unit/oauth-redirect.test.ts` | the OAuth redirect precedence (alias, top-level, `SLACK_OAUTH_*` environment pair, loopback default), the URL and port refusals, the `callback_port` forwarding and the discovery preservation when no redirect is set |
| `test/unit/presentation.test.ts` | the provider, artwork, administrator setup, scope descriptions, narrowed sign-in and broker behaviour |
| `test/unit/provider.test.ts` | Slack's two answer shapes, `auth.test`, the Web API refusals, `chat.update`, `chat.scheduleMessage`, `reactions.add`, `reactions.remove`, the alias's own tool through `invoke`, and the per-alias credential |
| `test/unit/raw-writes.test.ts` | Slack's raw write tools denied at every access level and for every alias |
| `test/unit/release.test.ts` | the release calls the org's reusable plugin release, pinned to a full commit, on the public runner |
| `test/unit/reply.test.ts` | the `slack.reply` declaration, a preview that calls Slack not at all and keeps the act door's checks, and the commit's one post |
| `test/unit/repository-style.test.ts` | the README's sections, the docs site, the workflows, every relative link and the standard's legacy words |
| `test/unit/scopes.test.ts` | the read and write scope sets, both sign-in choices, and the sign-in, settings and provider-admin shortfalls |
| `test/unit/send.test.ts` | the `slack.send` declaration, a person's direct message resolved from their user id, a `D…` id refused at every door, and a commit that posts only the plan, once |
| `test/unit/source-category.test.ts` | every declared source resolves to the `chat` category through `sourceCategoryOf` |
| `test/unit/status-events.test.ts` | the status path writes one account event per change, and none when nothing changed |
| `test/pack/pack.test.ts` | the packed tarball's file set, consumer imports of both JSON exports and all three icons, and its start in the real embedded host |
| `test/host/skills.test.ts` | the skills and the `/slack` command on the real 2.6.4 host |

## The conformance fixture

`fixtures/conformance.json` is recorded from the plugin's own handlers over the two synthetic workspaces. It carries the
personal account's Read-only shortfalls and a recorded `SCOPE_MISSING` refusal with its provider-admin shortfall. After
a handler change, record it again and commit the result:

```sh
SLACK_RECORD=1 node --test test/unit/fixture.test.ts
```

`npx plugin-kit record --account <alias>` records from a real account and redacts personal data, which would replace the
invented names here, so it is not run on this fixture.

The action grants in `fixtures/conformance.json` are fixed test data: a public key and five tokens, recorded once so
the kit can replay them without a signing key. The recorder keeps the committed section as it is, because the kit's
redaction would replace every token and its secret scan exempts only the fixture. A recorded grant is never regenerated;
a change to the action's id or commit method needs new cases, signed by a host.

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
