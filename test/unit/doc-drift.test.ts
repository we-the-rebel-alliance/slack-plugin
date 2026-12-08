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

/** A version as three numbers, so the whole tuple compares and a patch release is not waved through. */
function parts(version: string): [number, number, number] {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version)
  if (match === null) throw new Error(`not a version: ${JSON.stringify(version)}`)
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

/** Whether `version` is at least `floor`, comparing the whole tuple. */
function atLeast(version: [number, number, number], floor: [number, number, number]): boolean {
  for (const index of [0, 1, 2] as const) {
    if (version[index] !== floor[index]) return version[index] > floor[index]
  }
  return true
}

test("the manifest declares one tested OpenCode release, inside its range", () => {
  assert.equal(tested.length, 1, "the manifest tests one OpenCode release")
  const floor = /^>=(\d+\.\d+\.\d+)/.exec(range)?.[1]
  const ceiling = /<(\d+\.\d+\.\d+)$/.exec(range)?.[1]
  assert.ok(floor !== undefined && ceiling !== undefined, `the host range is a range: ${range}`)
  const found = parts(tested[0]!)
  assert.ok(atLeast(found, parts(floor)), `${tested[0]} is at or above ${floor}`)
  assert.ok(!atLeast(found, parts(ceiling)), `${tested[0]} is below ${ceiling}`)
})

test("the host comparison reads the patch release, not only the minor", () => {
  // A release the old major-and-minor test waved through: below the floor, and equal to the ceiling it must refuse.
  assert.ok(!atLeast([2, 4, 0], [2, 4, 1]), "2.4.0 is below a floor of 2.4.1")
  assert.ok(atLeast([2, 4, 1], [2, 4, 1]), "2.4.1 is at its own floor")
  assert.ok(atLeast([2, 4, 5], [2, 4, 1]), "2.4.5 is at or above a floor of 2.4.1")
  // The range is half-open, so the tested release must be below its ceiling and the ceiling itself refused.
  assert.ok(!atLeast([2, 4, 5], [2, 4, 6]), "2.4.5 is below a ceiling of 2.4.6")
  assert.ok(atLeast([2, 4, 6], [2, 4, 6]), "2.4.6 is not below a ceiling of 2.4.6, so the ceiling refuses it")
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

// The standard and the contract are the pages this repository cites most, and a link to a path that does not exist
// sends a reader to a 404. Live links are checked by path, not fetched: CI has no network guarantee, and a moved page
// is a one-line fix here.
const CONTRACT_PAGES = ["docs/reference/plugin-standard.md", "docs/reference/contract.md"]

test("every link to the contract names a path the contract publishes", () => {
  const wrong: string[] = []
  for (const page of PAGES) {
    for (const match of read(page).matchAll(/plugin-contract\/blob\/master\/(\S+?)\)/g)) {
      const target = match[1] ?? ""
      if (!CONTRACT_PAGES.includes(target)) wrong.push(`${page}: ${target}`)
    }
  }
  assert.deepEqual(wrong, [], "a page links to a path the contract does not publish")
})

test("the gate the testing page lists is the gate package.json runs, in order", () => {
  // `npm run check` chains its steps with `&&`; the page's table lists them in the same order. A step written as
  // `npm run <name>` is compared by the command that name runs, so the page may say `plugin-kit docs --check` where the
  // chain says `npm run docs:check`.
  const scripts = (JSON.parse(read("package.json")) as { scripts: Record<string, string> }).scripts
  const command = (step: string) => {
    const named = /^npm run ([a-z:]+)$/.exec(step)?.[1]
    return named === undefined ? step : (scripts[named] ?? step)
  }
  const steps = (scripts["check"] ?? "").split("&&").map((step) => command(step.trim()))
  assert.ok(steps.length > 0, "package.json runs a check chain")
  const page = read("docs/development/testing.md")
  const listed = [...page.matchAll(/^\| `([^`]+)` \|/gm)]
    .map((match) => match[1] ?? "")
    .filter((step) => /^(?:npm|plugin-kit)\b/.test(step))
    .map(command)
  const missing = steps.filter((step) => !listed.includes(step))
  assert.deepEqual(missing, [], "a step of npm run check is missing from the testing page's table")
  assert.deepEqual(listed.filter((step) => !steps.includes(step)), [], "the testing page lists a step npm run check does not run")
})
