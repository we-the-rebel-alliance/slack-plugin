/**
 * Every declared source declares the standard `chat` category so source discovery resolves it via `sourceCategoryOf`.
 */
import assert from "node:assert/strict"
import { test } from "node:test"
import { checkManifest, sourceCategoryOf } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { manifest } from "../../src/manifest.ts"

const SOURCE_IDS = ["slack.channels", "slack.direct", "slack.mentions", "slack.users", "slack.workspace"] as const

test("every declared Slack source carries category chat and resolves through sourceCategoryOf", () => {
  const checked = checkManifest(manifest)
  assert.equal(checked.ok, true, checked.ok ? "" : checked.problems.join("\n"))
  if (!checked.ok) return

  assert.deepEqual(checked.value.sources.map((source) => source.id).sort(), [...SOURCE_IDS])
  for (const source of checked.value.sources) {
    assert.equal(source.category, "chat", `${source.id} declares category chat`)
    assert.equal(sourceCategoryOf(source), "chat", `${source.id} resolves to chat`)
  }
  assert.equal("x-memory2" in checked.value, false, "x-memory2 extension is removed")
})
