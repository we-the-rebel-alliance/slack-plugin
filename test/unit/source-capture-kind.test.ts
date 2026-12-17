/**
 * The manifest's `x-memory2` extension declares the connected capture kind for every events source, so a generic
 * source collector can bind the three Slack sources without hardcoding plugin or vendor names.
 */
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { checkManifest, manifestHash, manifestProblems } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { manifest } from "../../src/manifest.ts"

const SOURCE_IDS = ["slack.direct", "slack.mentions", "slack.workspace"] as const
const CAPTURE_KINDS = ["email", "slack", "file", "url"] as const
const EXTENSION = {
  capture_kind: {
    "slack.workspace": "slack",
    "slack.mentions": "slack",
    "slack.direct": "slack",
  },
}
const EXTENSION_KEY = "x-memory2"
const ORDINARY_KEY = EXTENSION_KEY.slice(2)

interface PackageManifest {
  readonly capabilities: Record<string, unknown>
}

test("the manifest declares the x-memory2 capture kind for every declared source and the contract accepts it", () => {
  const checked = checkManifest(manifest)
  assert.equal(checked.ok, true, checked.ok ? "" : checked.problems.join("\n"))
  if (!checked.ok) return

  assert.deepEqual(manifest.sources.map((source) => source.id).sort(), [...SOURCE_IDS])
  assert.deepEqual(checked.value[EXTENSION_KEY], EXTENSION)

  const captureKind = (checked.value[EXTENSION_KEY] as { readonly capture_kind?: Readonly<Record<string, string>> }).capture_kind ?? {}
  assert.deepEqual(Object.keys(captureKind).sort(), [...SOURCE_IDS])
  for (const source of manifest.sources) {
    assert.ok(
      CAPTURE_KINDS.includes(captureKind[source.id] as (typeof CAPTURE_KINDS)[number]),
      `${source.id} has a connected capture kind`,
    )
  }
})

test("the extension is an x-<app> hint: it survives validation, hashes, and an ordinary key of that name is refused", () => {
  const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as PackageManifest
  const checked = checkManifest(pkg.capabilities)
  assert.equal(checked.ok, true, checked.ok ? "" : checked.problems.join("\n"))
  if (!checked.ok) return
  assert.deepEqual(checked.value[EXTENSION_KEY], EXTENSION)
  assert.equal(manifestHash(checked.value), manifestHash(manifest))

  const { [EXTENSION_KEY]: extension, ...withoutExtension } = pkg.capabilities
  assert.notEqual(manifestHash(checked.value), manifestHash(withoutExtension), "the extension is part of the manifest hash")
  assert.ok(extension !== undefined)
  assert.deepEqual(manifestProblems({ ...withoutExtension, [ORDINARY_KEY]: extension }), [
    `capabilities.${ORDINARY_KEY}: is not a key the manifest defines; app-only hints use x-<app>`,
  ])
})
