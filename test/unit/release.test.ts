/**
 * The release is the organisation's reusable workflow, not a hand-written job.
 *
 * A `v*` tag calls `.github/workflows/reusable-plugin-release.yml` at the full commit this repository reviewed, on the
 * public runner. The called workflow makes the GitHub Release from the committed dist/, writes SHA256SUMS by bare
 * filename (so `sha256sum -c SHA256SUMS` passes in the download folder), and publishes nothing to npm.
 */
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { parse as parseYaml } from "yaml"

const workflow = readFileSync(new URL("../../.github/workflows/release.yml", import.meta.url), "utf8")
const RELEASE = "we-the-rebel-alliance/.github/.github/workflows/reusable-plugin-release.yml"

interface Job {
  readonly name?: string
  readonly permissions?: Record<string, string>
  readonly uses?: string
  readonly with?: Record<string, string>
  readonly "runs-on"?: string
  readonly steps?: readonly { readonly run?: string, readonly uses?: string, readonly with?: Record<string, unknown> }[]
  readonly needs?: string | readonly string[]
}

interface ReleaseWorkflow {
  readonly on?: { readonly push?: { readonly tags?: readonly string[] } }
  readonly permissions?: Record<string, string>
  readonly jobs?: Record<string, Job | undefined>
}

const parsed = parseYaml(workflow) as ReleaseWorkflow

test("the release calls the org's reusable plugin release on the public runner", () => {
  assert.deepEqual(parsed.on?.push?.tags, ["v*"], "a tag starts the release")
  assert.deepEqual(parsed.permissions, { contents: "read" }, "the workflow itself holds read only")
  const job = parsed.jobs?.["release"]
  assert.ok(job !== undefined, "the workflow declares a release job")
  assert.equal(job.name, "release")
  assert.deepEqual(job.permissions, { contents: "write" }, "the calling job grants the Release its write token")
  assert.match(job.uses ?? "", new RegExp(`^${RELEASE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}@[0-9a-f]{40}$`), "the call is pinned to a full commit")
  assert.equal(job.needs, "guide", "the release must wait for the guide checks")
  assert.deepEqual(job.with, {
    runner: "boxd-public",
    "extra-artifact": "slack-guide",
    "extra-build": 'python3 -B product/guide.py --tag "$GITHUB_REF_NAME" "$EXTRA_DIR"',
  })
  assert.equal(job.steps, undefined, "no hand-written release step remains")
})

test("the guide prepares tag-bound files with read-only permissions", () => {
  const guide = parsed.jobs?.["guide"]
  assert.ok(guide)
  assert.equal(guide.permissions, undefined, "inherit contents read")
  assert.equal(guide["runs-on"], "boxd-public")
  const steps = guide.steps ?? []
  assert.equal(steps.length, 3)
  assert.equal(steps[0]?.with?.["persist-credentials"], false)
  assert.ok(steps[1]?.run?.includes("python3 -B product/test_guide.py"))
  assert.ok(steps[1]?.run?.includes('product/guide.py --tag "$GITHUB_REF_NAME" "$RUNNER_TEMP/guide"'))
  assert.match(steps[2]?.uses ?? "", /^actions\/upload-artifact@[0-9a-f]{40}$/)
  assert.equal(steps[2]?.with?.["name"], "slack-guide")
  assert.equal(steps[2]?.with?.["if-no-files-found"], "error")
})

test("no hand-written release job or sums command remains", () => {
  assert.deepEqual(Object.keys(parsed.jobs ?? {}), ["guide", "release"])
  const commands = workflow
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("#"))
    .join("\n")
  assert.doesNotMatch(commands, /gh release create/)
  assert.doesNotMatch(commands, /sha256sum\b/)
  assert.doesNotMatch(commands, /\bnpm publish\b/)
})
