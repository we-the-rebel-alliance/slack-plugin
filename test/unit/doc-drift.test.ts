// The pages name the versions this package actually carries, and nothing older. The tested OpenCode release, the host
// range and the plugin's own version are read from package.json, so a page that restates an old number fails here
// rather than at a person's install. The testing page names every test file for the same reason: a test the page does
// not list is a test a reader does not know exists.
import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../..", import.meta.url))

const read = (path: string) => readFileSync(join(root, path), "utf8")
const exists = (path: string) => {
  try {
    read(path)
    return true
  } catch {
    return false
  }
}

/** Every Markdown page under docs/, as a path relative to the repository root. The faces' attributions are assets. */
function pagesIn(directory: string): string[] {
  return readdirSync(join(root, directory), { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return entry.name === "fonts" ? [] : pagesIn(path)
    return entry.name.endsWith(".md") ? [path] : []
  })
}

/** Every page a person reads: the README and the repository's own guides, then the site and the skills. */
const PAGES = ["README.md", "AGENTS.md", "CONTRIBUTING.md", ...pagesIn("docs"), ...pagesIn("skills")].filter(exists)

/** Every test file the testing page is expected to list. */
const TEST_FILES = ["unit", "pack", "host"].flatMap((directory) =>
  readdirSync(join(root, "test", directory))
    .filter((name) => name.endsWith(".test.ts"))
    .map((name) => `test/${directory}/${name}`),
)

interface Host {
  readonly opencode: string
  readonly tested: readonly string[]
}

interface Manifest {
  readonly version: string
  readonly capabilities: { readonly plugin: { readonly host: Host } }
}

const pkg = JSON.parse(read("package.json")) as Manifest
const { opencode: range, tested } = pkg.capabilities.plugin.host

test("the manifest declares one tested OpenCode release, inside its range", () => {
  assert.equal(tested.length, 1, "the manifest tests one OpenCode release")
  const floor = /^>=(\d+\.\d+\.\d+)/.exec(range)?.[1]
  const ceiling = /<(\d+\.\d+\.\d+)$/.exec(range)?.[1]
  assert.ok(floor !== undefined && ceiling !== undefined, `the host range is a range: ${range}`)
  const at = (version: string) => version.split(".").map(Number) as [number, number, number]
  const [major, minor, patch] = at(tested[0]!)
  const [floorMajor, floorMinor] = at(floor)
  const [topMajor, topMinor] = at(ceiling)
  const above = major > floorMajor || (major === floorMajor && minor >= floorMinor)
  const below = major < topMajor || (major === topMajor && minor < topMinor)
  assert.ok(above && below, `${tested[0]} is inside ${range}`)
  assert.ok(patch >= 0, `${tested[0]} is a release`)
})

// The major and minor a 2.4 release carries: an OpenCode release a page names, while a tool's own version, such as
// actionlint's or MkDocs's, is not this plugin's business.
const OPENCODE_RELEASE = /\b2\.\d+\.\d+\b/g

test("every page names the tested OpenCode release and no other", () => {
  const found: string[] = []
  for (const page of PAGES) {
    // The declared range is the one place an untested release is named, because it is the range itself.
    const text = read(page).split(range).join("").split(tested[0]!).join("")
    for (const match of text.matchAll(OPENCODE_RELEASE)) found.push(`${page}: ${match[0]}`)
  }
  assert.deepEqual(found, [], "a page names an OpenCode release the manifest does not test")
  assert.ok(PAGES.some((page) => read(page).includes(tested[0]!)), "no page names the tested OpenCode release")
  assert.ok(PAGES.some((page) => read(page).includes(range)), "no page names the host range")
})

test("every install tag names package.json's version", () => {
  const stale: string[] = []
  let tags = 0
  for (const page of PAGES) {
    for (const match of read(page).matchAll(/#v(\d+\.\d+\.\d+)/g)) {
      tags += 1
      if (match[1] !== pkg.version) stale.push(`${page}: ${match[0]} is not v${pkg.version}`)
    }
  }
  assert.ok(tags > 0, "a person is told how to install a release")
  assert.deepEqual(stale, [])
})

const PLUGIN_VERSION = /\b0\.0\.\d+\b/g

test("no page names a plugin version other than the one package.json carries", () => {
  const found: string[] = []
  for (const page of PAGES) {
    // `0.0.x` is the release line, not a version: it names the line that every release extends.
    const text = read(page).split(`v${pkg.version}`).join("").split(pkg.version).join("").split("0.0.x").join("")
    for (const match of text.matchAll(PLUGIN_VERSION)) found.push(`${page}: ${match[0]} is not ${pkg.version}`)
  }
  assert.deepEqual(found, [], "a page names a plugin version the release line no longer carries")
})

test("the testing page names every test file", () => {
  const page = read("docs/development/testing.md")
  const missing = TEST_FILES.filter((file) => !page.includes(file))
  assert.deepEqual(missing, [], "a test file is missing from the testing page")
})

test("the changelog holds one section per released version", () => {
  const heads = [...read("CHANGELOG.md").matchAll(/^## (.+)$/gm)].map((match) => match[1] ?? "")
  assert.ok(heads.length > 0, "the changelog has a section")
  const seen = new Set<string>()
  const repeated: string[] = []
  for (const head of heads) {
    const version = /^(\d+\.\d+\.\d+)\b/.exec(head)?.[1] ?? head
    if (seen.has(version)) repeated.push(version)
    seen.add(version)
  }
  assert.deepEqual(repeated, [], "a version has two sections, and a reader cannot tell which one shipped")
  assert.ok(seen.has(pkg.version), `the changelog has a section for ${pkg.version}`)
})
