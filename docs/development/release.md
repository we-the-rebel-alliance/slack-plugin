# Release

Releases are tags, not npm packages. `v0.0.0-beta.11` is a beta release for OpenCode 2.6.7. A consumer pins the tag: `github:we-the-rebel-alliance/slack-plugin#v0.0.0-beta.11`, whose package version is `0.0.0-beta.11`.

## Prepare

A release is prepared in one pull request, `chore(release): prepare <version>`:

- the version in `package.json` and `package-lock.json`;
- the `CHANGELOG.md` section;
- `npx plugin-kit docs` when the manifest changed.

Merge it only once CI is green.

## Cut

An annotated tag `v<version>` on a green commit of `master` starts `release.yml`:

```sh
git tag -a v<version> -m "v<version>"
git push origin v<version>
```

## What the tag does

`.github/workflows/release.yml` calls the organisation's reusable workflow,
`we-the-rebel-alliance/.github/.github/workflows/reusable-plugin-release.yml`, pinned to the full commit this repository
reviewed, on `boxd-public`. The tag:

1. must be on `master` and match the version in `package.json` (`v0.0.0-beta.11` for `0.0.0-beta.11`);
2. runs `plugin-kit check` against the committed `dist/`, without rebuilding it;
3. packs the tarball, `conformance.json` and the three guide files together under one `SHA256SUMS`;
4. checks the files against `SHA256SUMS`;
5. creates a non-draft GitHub release with those files and generated notes.

Each sum names its file by bare name, so `sha256sum -c SHA256SUMS` passes in the folder a person downloads. Nothing is
published to npm, and nothing is signed: `sha256sum -c` is the check a person runs.

A tag that names another version, or is not on `master`, fails before anything is published. The workflow does not run
the gate or rebuild `dist/`: `ci` on `master` already proved the committed bundle.

## Portable guide

The release job runs the same guide tests as the required docs job and checks the exact tag before packing.
The shared workflow includes these files in the release checksums.

| File | Purpose |
|---|---|
| `slack-guide.html` | Open this self-contained guide locally or host the file at any path. It includes the feature matrix, cookbook, host range, configuration, actions, sources and every method. |
| `slack-plugin.json` | Schema 1 for developer tools. It names the tag, commit, qualified features, selected examples, recipes, operations and interfaces. RPC links lead to registrations. MCP links lead to manifest declarations. |
| `slack-customer.json` | A separate allowlist of reviewed examples, benefits and prerequisites. It has no implementation links or method inventory. |

Use the tag and the exact archive checksum when choosing an edition. Check the host range and the tested
versions before offering an integration. A method declaration does not prove access. Honour explicit denials,
workspace permissions, account access and confirmation requirements. A preview is never a release.
The guide contains no workspace data or credentials and adds no files to the installed plugin.

Earlier tags remain unchanged. To check a reviewed edition against its published
package, fetch the tag and use the guide revision reviewed for that edition. Run these commands in a
checkout containing the guide. The output directory must be new or empty.

```sh
version="$(node -p "require('./package.json').version")"
tag="v${version}"
git fetch origin "refs/tags/$tag:refs/tags/$tag"
gh release download "$tag" --dir .cache/released -p SHA256SUMS -p '*.tgz'
python3 -B product/guide.py --tag "$tag" --published .cache/released .cache/edition
```

The check compares the tarball digest and archived manifest with the tag. A different capability
fingerprint fails the build. Do not apply current copy to an unreviewed older release.
Keep each released website under a versioned path. A correction needs a separate reviewed guide
revision for the original subject.

## Install a release

```sh
opencode plugin add github:we-the-rebel-alliance/slack-plugin#v0.0.0-beta.11
```

A Git install does not update by itself: remove the exact tag you installed and add the next one.
