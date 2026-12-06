# Release

Releases are tags, not npm packages. A consumer pins the tag: `github:we-the-rebel-alliance/slack-plugin#vX.Y.Z`.

## Prepare

A release is prepared in one pull request, `chore(release): prepare vX.Y.Z`:

- the version in `package.json` and `package-lock.json`;
- the `CHANGELOG.md` section;
- `npx plugin-kit docs` when the manifest changed.

Merge it only once CI is green.

## Cut

Only the owner decides a release. An agent never pushes a tag.

Once the release pull request is merged and `master`'s CI passed, push the tag on that commit:

```sh
git tag vX.Y.Z
git push origin vX.Y.Z
```

## What the tag does

`.github/workflows/release.yml` calls the organisation's reusable workflow,
`we-the-rebel-alliance/.github/.github/workflows/reusable-plugin-release.yml`, pinned to the full commit this repository
reviewed, on `boxd-public`. The tag:

1. must be on `master` and name the version in `package.json`;
2. runs `plugin-kit check` against the committed `dist/`, without rebuilding it;
3. packs the release files: the tarball, `conformance.json` from `plugin-kit check`, and `SHA256SUMS`;
4. checks the files against `SHA256SUMS`;
5. creates a non-draft GitHub release with those files and generated notes.

Each sum names its file by bare name, so `sha256sum -c SHA256SUMS` passes in the folder a person downloads. Nothing is
published to npm, and nothing is signed: `sha256sum -c` is the check a person runs.

A tag that names another version, or is not on `master`, fails before anything is published. The workflow does not run
the gate or rebuild `dist/`: `ci` on `master` already proved the committed bundle.

## Install a release

```sh
opencode plugin add github:we-the-rebel-alliance/slack-plugin#vX.Y.Z
```

A Git install does not update by itself: remove the exact tag you installed and add the next one.
