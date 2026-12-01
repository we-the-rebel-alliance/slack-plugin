// The lockfile is the build's word on what it installs. cross-spawn 7.0.0 to 7.0.x is inside GHSA-ghv9-86vm-4v8m
// (CVE-2026-137199: command injection on Windows when spawning batch files), so every installed copy, nested ones
// included, must be 7.1.0 or later. The only parent in this repository, @opencode/util, pins 7.0.6 exactly and no
// release carries 7.1, so package.json's `overrides` holds the resolution; the second test fails if that entry goes.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../../", import.meta.url))

/** The first version in a range, which is its floor for a caret, a tilde or a bare version. */
const FLOOR = /(\d+)\.(\d+)\.(\d+)/

const read = <T>(path: string): T => JSON.parse(readFileSync(join(root, path), "utf8")) as T

interface Lockfile {
  readonly packages: Record<string, { readonly version?: string }>
}

interface Manifest {
  readonly overrides?: Record<string, string>
}

/** Every installed copy of cross-spawn: its path in the tree and the version the lockfile resolved. */
function installs(lockfile: Lockfile): Array<readonly [string, string]> {
  return Object.entries(lockfile.packages)
    .filter(([path]) => path === "node_modules/cross-spawn" || path.endsWith("/node_modules/cross-spawn"))
    .map(([path, entry]) => [path, entry.version ?? "unknown"] as const)
}

function isAtLeast(version: string, floor: readonly number[]): boolean {
  const match = FLOOR.exec(version)
  if (match === null) return false
  const parts = match.slice(1).map(Number)
  const first = parts.findIndex((part, index) => part !== floor[index])
  return first === -1 || (parts[first] ?? 0) > (floor[first] ?? 0)
}

const SAFE = [7, 1, 0] as const

test("the lockfile resolves every cross-spawn at 7.1.0 or later", () => {
  const found = installs(read<Lockfile>("package-lock.json"))
  assert.ok(found.length > 0, "package-lock.json installs no cross-spawn, so nothing holds the advisory's floor")
  for (const [path, version] of found) {
    assert.ok(isAtLeast(version, SAFE), `${path} resolves ${version}, below 7.1.0 (GHSA-ghv9-86vm-4v8m)`)
  }
})

test("the manifest holds cross-spawn at 7.1.0 or later with an override", () => {
  const override = read<Manifest>("package.json").overrides?.["cross-spawn"]
  assert.ok(override !== undefined, "package.json has no overrides entry for cross-spawn")
  assert.ok(isAtLeast(override, SAFE), `the cross-spawn override is ${override}, below 7.1.0 (GHSA-ghv9-86vm-4v8m)`)
})
