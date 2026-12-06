/**
 * Every write the plugin owns is a declared action, and every action's input has a title on every property.
 *
 * A host previews an action and commits it under a host-signed grant (contract §8). The plugin's own writes therefore
 * pair a read-only plan with a commit, and a person can read each input field's title in that host's confirm screen.
 * Slack's pass-through MCP tools stay the vendor's own methods (`mcp:<tool>`), which the contract keeps out of
 * `actions`; the plugin denies their raw sends in the manifest.
 */
import assert from "node:assert/strict"
import { test } from "node:test"
import { manifest } from "../../src/manifest.ts"

/** The properties under a JSON Schema, including an array's item properties and nested object properties. */
function untitled(schema: unknown, path = "input"): string[] {
  if (typeof schema !== "object" || schema === null || Array.isArray(schema)) return []
  const record = schema as Record<string, unknown>
  const found: string[] = []
  if (typeof record["properties"] === "object" && record["properties"] !== null && !Array.isArray(record["properties"])) {
    for (const [key, value] of Object.entries(record["properties"] as Record<string, unknown>)) {
      const property = typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
      if (typeof property["title"] !== "string" || property["title"].trim() === "") found.push(`${path}.${key}`)
      found.push(...untitled(value, `${path}.${key}`))
    }
  }
  if (record["items"] !== undefined) found.push(...untitled(record["items"], `${path}[]`))
  return found
}

test("every write the plugin owns is the commit of a declared action", () => {
  const commits = new Set(manifest.actions.map((action) => action.commit))
  const missing = Object.entries(manifest.methods)
    .filter(([method, item]) => !method.startsWith("mcp:") && item.class !== "read" && !commits.has(method))
    .map(([method]) => method)
  assert.deepEqual(missing, [], `own writes without an action: ${missing.join(", ")}`)
})

test("every action pairs a read-only plan with a write, and every input property has a title", () => {
  for (const action of manifest.actions) {
    const preview = manifest.methods[action.preview]
    const commit = manifest.methods[action.commit]
    assert.equal(preview?.class, "read", `${action.id}'s preview writes nothing`)
    assert.equal(preview?.plans, true, `${action.id}'s preview plans`)
    assert.notEqual(commit?.class, "read", `${action.id}'s commit writes`)
    assert.equal(commit?.commits, action.preview, `${action.id}'s commit names its plan`)
    assert.deepEqual(untitled(action.input), [], `${action.id}'s input has a title on every property`)
  }
})
