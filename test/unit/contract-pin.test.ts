// The plugin consumes one exact released contract tag, never a bare commit: the contract's versions section has plugins
// and apps pin exact tags and move together. The lockfile, NOTICE and the two contract pages must name the same release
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

const PIN = /^git\+https:\/\/github\.com\/we-the-rebel-alliance\/plugin-contract\.git#(v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/
const COMMIT = /plugin-contract\.git#([0-9a-f]{40})$/

const pkg = JSON.parse(read("package.json")) as Manifest
const pin = pkg.devDependencies?.["@we-the-rebel-alliance/plugin-contract"] ?? ""
const tag = PIN.exec(pin)?.[1]
const version = tag?.slice(1)

/** The lockfile's resolved contract commit, the one the README and the contract page must name. */
function lockCommit(): string | undefined {
  const lock = JSON.parse(read("package-lock.json")) as Lockfile
  return COMMIT.exec(lock.packages?.["node_modules/@we-the-rebel-alliance/plugin-contract"]?.resolved ?? "")?.[1]
}

test("the contract is pinned to an exact release tag in package.json and package-lock.json", () => {
  assert.ok(tag !== undefined && version !== undefined, `package.json pins the contract at ${pin}, not an exact release tag`)
  const lock = JSON.parse(read("package-lock.json")) as Lockfile
  assert.equal(lock.packages?.[""]?.devDependencies?.["@we-the-rebel-alliance/plugin-contract"], pin, "package-lock.json does not repeat package.json's pin")
  assert.equal(lock.packages?.["node_modules/@we-the-rebel-alliance/plugin-contract"]?.version, version, "package-lock.json resolves another contract version")
  assert.ok(lockCommit() !== undefined, "package-lock.json does not resolve the contract to a commit")
})

test("NOTICE, the README and the contract page name the release package.json pins", () => {
  assert.ok(tag !== undefined && version !== undefined, `package.json pins the contract at ${pin}, not an exact release tag`)
  assert.ok(read("NOTICE").includes(`## @we-the-rebel-alliance/plugin-contract ${version} (MIT)`), "NOTICE names another contract version")
  const commit = lockCommit()
  assert.ok(commit !== undefined, "package-lock.json does not resolve the contract to a commit")
  for (const path of ["README.md", "docs/reference/contract.md"]) {
    assert.ok(read(path).includes(tag), `${path} names another contract tag`)
  }
  assert.ok(read("docs/reference/contract.md").includes(commit), "docs/reference/contract.md names another contract commit")
})
