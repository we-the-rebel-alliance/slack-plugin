# CI

Every check runs in `.github/workflows/ci.yml` on the organisation's `boxd-public` runner, because the repository is
public. The `ci` job is the one required check on `master`, and it fails closed.

## The jobs

| Job | What it does |
|---|---|
| `brand` | Runs `scripts/check-brand.sh`, which refuses a product brand in the repository's paths or text, then `--self-test`, which proves a planted name, a compound name, a name behind a NUL byte and a path naming one all fail. |
| `docs` | Builds the docs site with `mkdocs build --strict` and the pinned `docs/requirements.txt`, then proves the built site carries its own fonts and asks no font host. |
| `check` | Installs Node 24 and actionlint, fetches the contract over HTTPS, and runs the whole gate. |
| `repo-check` | Calls the organisation's `reusable-repository-check.yml` at `master` with `kind: plugin` (decision 0058): the README's sections and managed header, the `AGENTS.md` baseline and its budget, CODEOWNERS, the docs' pins and the house style. |
| `ci` | Needs `brand`, `docs`, `check` and `repo-check`, runs with `if: always()`, and fails unless all four succeeded. |

A skipped job never passes the required check. The `ci` aggregate always runs and compares each needed job's result, so
a failed or skipped `brand`, `docs`, `check` or `repo-check` fails `ci` too.

The `check` job:

- checks out the repository and installs Node 24;
- points the contract's Git dependency at HTTPS, because a runner has no SSH key;
- installs actionlint 1.7.12 and puts it on `PATH`;
- runs `npm ci --ignore-scripts`;
- runs `npm run bundle && git diff --exit-code dist/`;
- runs `npm run check`.

`npm run check` runs the same code steps locally, including the brand guard. A pull request from a fork waits for
approval before the jobs run.

## The site

`.github/workflows/docs.yml` builds the site and publishes it to GitHub Pages on a push to `master`. The `deploy` job
runs only when the event is a push and the ref is `refs/heads/master`; it needs `build` and runs in the `github-pages`
environment. A manual run from another branch builds the site without publishing it. Pages must be on for the
repository, which is a repository setting.

## Release

`.github/workflows/release.yml` runs on a `v*` tag and calls the organisation's reusable plugin release workflow, pinned
to a full commit, on `boxd-public`. It checks that the tag is on `master` and names the version in `package.json`, packs
the release files, checks them against bare-filename `SHA256SUMS` and creates the GitHub release. [Release](release.md)
has the steps.
