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
  readonly steps?: readonly unknown[]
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
  assert.deepEqual(job.with, { runner: "boxd-public" }, "the public repository asks for the public runner")
  assert.equal(job.steps, undefined, "no hand-written release step remains")
})

test("no hand-written release job or sums command remains", () => {
  assert.deepEqual(Object.keys(parsed.jobs ?? {}), ["release"])
  const commands = workflow
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("#"))
    .join("\n")
  assert.doesNotMatch(commands, /gh release create/)
  assert.doesNotMatch(commands, /sha256sum\b/)
  assert.doesNotMatch(commands, /\bnpm publish\b/)
})
