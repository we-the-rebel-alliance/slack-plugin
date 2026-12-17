/**
 * The manifest declares the host-neutral source category `chat` on every Slack events source (contract v0.8.0), so
 * generic source discovery can classify them without an app-only extension or hardcoded plugin or vendor names.
 */
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import {
  checkManifest,
  manifestHash,
  manifestProblems,
  resolveSourceCategory,
  sourceCategoryOf,
  type SourceItem,
} from "@we-the-rebel-alliance/plugin-contract/manifest"
import { manifest } from "../../src/manifest.ts"

const SOURCE_IDS = ["slack.direct", "slack.mentions", "slack.workspace"] as const

interface PackageManifest {
  readonly capabilities: Record<string, unknown>
}

interface RawCapabilities extends Record<string, unknown> {
  readonly sources: Array<Record<string, unknown>>
}

function packageCapabilities(): RawCapabilities {
  const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as PackageManifest
  return pkg.capabilities as RawCapabilities
}

test("the manifest declares category chat on every declared source and the v0.8.0 contract accepts it", () => {
  const checked = checkManifest(manifest)
  assert.equal(checked.ok, true, checked.ok ? "" : checked.problems.join("\n"))
  if (!checked.ok) return

  const pkg = packageCapabilities()
  assert.equal("x-memory2" in pkg, false, "the manifest does not require an app-only x-memory2 extension")
  assert.deepEqual(checked.value.sources.map((source) => source.id).sort(), [...SOURCE_IDS])
  for (const source of checked.value.sources) {
    assert.equal(source.category, "chat", `${source.id} declares category chat`)
    assert.equal(sourceCategoryOf(source), "chat", `${source.id} resolves to chat`)
    assert.deepEqual(resolveSourceCategory(source), { ok: true, category: "chat", via: "declared" })
  }
  for (const id of SOURCE_IDS) {
    assert.ok(manifest.sources.some((source) => source.id === id), `${id} is declared`)
  }
})

test("the declared category is part of the manifest hash and an invalid category is refused", () => {
  const pkg = packageCapabilities()
  const checked = checkManifest(pkg)
  assert.equal(checked.ok, true, checked.ok ? "" : checked.problems.join("\n"))
  if (!checked.ok) return
  assert.equal(manifestHash(checked.value), manifestHash(manifest))

  const withoutCategory = structuredClone(pkg)
  for (const source of withoutCategory.sources) delete source["category"]
  const stripped = checkManifest(withoutCategory)
  assert.equal(stripped.ok, true, stripped.ok ? "" : stripped.problems.join("\n"))
  if (!stripped.ok) return
  assert.notEqual(manifestHash(checked.value), manifestHash(stripped.value), "the category is part of the manifest hash")

  const invalid = structuredClone(pkg)
  invalid.sources[0]!["category"] = "slack"
  const problems = manifestProblems(invalid)
  assert.ok(problems.length > 0, "a vendor name is not a source category")
  assert.ok(
    problems.some((problem) => problem.includes("capabilities.sources[0].category")),
    "the invalid category is refused at its manifest path",
  )
})

test("the v0.8.0 category resolver fails closed on ambiguous and unmatched sources", () => {
  const base = manifest.sources[0]!
  const withoutCategory = { ...base } as Record<string, unknown>
  delete withoutCategory["category"]

  const ambiguous = {
    ...withoutCategory,
    id: "slack.mail-chat",
    reads: "message",
    service: { id: "acme.mail", label: "Mail" },
  } as unknown as SourceItem
  assert.deepEqual(resolveSourceCategory(ambiguous), {
    ok: false,
    reason: "ambiguous",
    candidates: ["email", "chat"],
    via: "id",
  })
  assert.equal(sourceCategoryOf(ambiguous), undefined)

  const unmatched = {
    ...withoutCategory,
    id: "slack.mentions",
    reads: "message",
    service: { id: "slack.messages", label: "Slack" },
  } as unknown as SourceItem
  assert.deepEqual(resolveSourceCategory(unmatched), { ok: false, reason: "unmatched" })
  assert.equal(sourceCategoryOf(unmatched), undefined)
})
