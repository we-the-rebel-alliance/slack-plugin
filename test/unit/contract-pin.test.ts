// The plugin consumes one exact released contract version: an exact release tag, or the exact master commit of a
// version whose release tag is not cut yet. The lockfile, NOTICE and the two contract pages must name the same release
// as package.json, so a move of one without the others fails here.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../../", import.meta.url))
const read = (path: string) => readFileSync(join(root, path), "utf8")

interface Manifest {
  readonly devDependencies?: Record<string, string>
}

interface LockEntry {
  readonly version?: string
  readonly resolved?: string
  readonly devDependencies?: Record<string, string>
}

interface Lockfile {
  readonly packages?: Record<string, LockEntry | undefined>
}

const PIN_TAG = /^git\+https:\/\/github\.com\/we-the-rebel-alliance\/plugin-contract\.git#(v\d+\.\d+\.\d+)$/
const PIN_COMMIT = /^git\+https:\/\/github\.com\/we-the-rebel-alliance\/plugin-contract\.git#([0-9a-f]{40})$/
const COMMIT = /plugin-contract\.git#([0-9a-f]{40})$/

const pkg = JSON.parse(read("package.json")) as Manifest
const pin = pkg.devDependencies?.["@we-the-rebel-alliance/plugin-contract"] ?? ""
const tag = PIN_TAG.exec(pin)?.[1]
const pinnedCommit = PIN_COMMIT.exec(pin)?.[1]
const lock = JSON.parse(read("package-lock.json")) as Lockfile
const entry = lock.packages?.["node_modules/@we-the-rebel-alliance/plugin-contract"]
const version = tag?.slice(1) ?? entry?.version

/** The lockfile's resolved contract commit, the one the README and the contract page must name. */
function lockCommit(): string | undefined {
  return COMMIT.exec(entry?.resolved ?? "")?.[1]
}

test("the contract is pinned to an exact release tag or release commit in package.json and package-lock.json", () => {
  assert.ok(
    tag !== undefined || pinnedCommit !== undefined,
    `package.json pins the contract at ${pin}, not an exact release tag or 40-character commit`,
  )
  assert.equal(lock.packages?.[""]?.devDependencies?.["@we-the-rebel-alliance/plugin-contract"], pin, "package-lock.json does not repeat package.json's pin")
  assert.match(entry?.version ?? "", /^\d+\.\d+\.\d+$/, "package-lock.json resolves no contract release version")
  if (tag !== undefined) assert.equal(entry?.version, tag.slice(1), "package-lock.json resolves another contract version")
  const commit = lockCommit()
  assert.ok(commit !== undefined, "package-lock.json does not resolve the contract to a commit")
  if (pinnedCommit !== undefined) assert.equal(commit, pinnedCommit, "package-lock.json does not resolve the commit package.json pins")
})

test("NOTICE, the README and the contract page name the release package.json pins", () => {
  assert.ok(version !== undefined, `package.json pins a contract whose lockfile names no release version: ${pin}`)
  assert.ok(read("NOTICE").includes(`## @we-the-rebel-alliance/plugin-contract ${version} (MIT)`), "NOTICE names another contract version")
  const commit = lockCommit()
  assert.ok(commit !== undefined, "package-lock.json does not resolve the contract to a commit")
  for (const path of ["README.md", "docs/reference/contract.md"]) {
    const text = read(path)
    assert.ok(text.includes(`v${version}`), `${path} names another contract version`)
    assert.ok(text.includes(commit), `${path} names another contract commit`)
  }
})
