// The repository reads to the organisation's repository style: the README's sections in order, the MkDocs site whose
// nav resolves and holds every page, the docs dependencies pinned, the docs job that the required check needs, the
// Pages workflow held to the default branch, every relative link resolving, and none of the standard's legacy words in
// prose. A published package named as its identifier in code formatting is allowed, so prose() removes inline code
// before the legacy words are matched.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { parse as parseYaml } from "yaml"

const root = fileURLToPath(new URL("../..", import.meta.url))
const docs = join(root, "docs")

const read = (path: string) => readFileSync(join(root, path), "utf8")
const exists = (path: string) => existsSync(join(root, path))

/** Every Markdown page under docs/, as a path relative to the repository root. */
function pagesIn(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    // The faces' attributions are assets beside the font files, not pages in the site's nav.
    if (entry.isDirectory()) return entry.name === "fonts" ? [] : pagesIn(path)
    return entry.name.endsWith(".md") ? [relative(root, path)] : []
  })
}

/** Every file under a directory, as a path relative to the repository root. */
function filesIn(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    return entry.isDirectory() ? filesIn(path) : [relative(root, path)]
  })
}

/** The text outside fenced code blocks, HTML comments and inline code. */
function prose(text: string): string {
  return text
    .replace(/(```|~~~).*?\1/gs, "")
    .replace(/<!--.*?-->/gs, "")
    .replace(/`[^`\n]*`/g, "")
}

const SECTIONS = ["What it does", "Contract", "Highlights", "30-second start", "Documentation", "Development", "Release", "Licence"]
const CONTRACT = ["For", "Not for", "Publishes", "Consumes", "Run by"]

// The standard's legacy words that this repository may name, as scripts/repository-check matches them, plus the
// README's own ban on history. The other products' names are left to the organisation's own check, because a plugin is
// host-neutral and the kit refuses an app name in its code.
const LEGACY: readonly (readonly [RegExp, string])[] = [
  // The deployment repository's old name carries a product name inside it, so it is written with an escape here.
  [new RegExp("(?<!@)\\bjoe-broadhead/(?:opencode-[a-z0-9-]+|messaging|hey\\u006aelly-deploy|[a-z0-9-]+-plugin)\\b"), "an old repository path"],
  [/(?<![\w/@])opencode-mem(?:ory)?\b/, "opencode-mem"],
  [/@joe-broadhead\/[a-z0-9-]+/, "a package name outside code"],
  [/\bParley\b/, "Parley"],
  [/\bMneme\b/, "Mneme"],
  [/\b(?:split from|formerly|moved from|renamed from)\b/i, "history"],
]
const HISTORY: readonly (readonly [RegExp, string])[] = [
  [/\b(?:split from|formerly|moved from|renamed from)\b/i, "history"],
  [/\bD\d{3,4}\b/, "a decision number"],
  // A link anchor such as `#30-second-start` is not an issue number, so a hyphen after the digits is allowed.
  [/#\d+\b(?!-)/, "an issue or pull-request number"],
]
const METADATA = ["README.md", "mkdocs.yml", "AGENTS.md", "CONTRIBUTING.md", "package.json"]

interface Step {
  readonly run?: string
}

interface Job {
  readonly "runs-on"?: string
  readonly needs?: string | readonly string[]
  readonly if?: string
  readonly uses?: string
  readonly with?: Readonly<Record<string, unknown>>
  readonly steps?: readonly Step[]
}

interface Workflow {
  readonly on?: { readonly push?: { readonly branches?: readonly string[] } }
  readonly jobs?: Record<string, Job | undefined>
}

/** A job's needs, as a list, for a workflow whose one or several needs is either form. */
function needsOf(job: Job): string[] {
  const needs = job.needs
  if (needs === undefined) return []
  return typeof needs === "string" ? [needs] : [...needs]
}

/** A named job, or a failed test when the workflow does not declare it. */
function job(workflow: Workflow, name: string): Job {
  const found = workflow.jobs?.[name]
  if (found === undefined) assert.fail(`the workflow has a ${name} job`)
  return found
}

/** The `run` scripts of a workflow's steps, in order across its jobs. */
function stepScripts(path: string): string[] {
  const jobs = Object.values((parseYaml(read(path)) as Workflow).jobs ?? {})
  return jobs.flatMap((job) => (job?.steps ?? []).map((step) => step.run ?? ""))
}

test("the README has the standard's sections, in order, under a title that is not a package name", () => {
  const text = prose(read("README.md"))
  const heads = [...text.matchAll(/^##\s+(.+)$/gm)].map((match) => match[1]?.trim().toLowerCase() ?? "")
  const found = heads
    .map((head) => SECTIONS.find((section) => head.startsWith(section.toLowerCase())))
    .filter((section): section is string => section !== undefined)
  assert.deepEqual(found, SECTIONS)
  const title = /^#\s+(.+)$/m.exec(text)
  if (title === null) assert.fail("the README has a title")
  assert.ok(!(title[1] ?? "").includes("@"), "the title is not a package name")
})

test("the README states the contract in five lines, and the docs page says it in full", () => {
  const readme = read("README.md").replace(/<!--.*?-->/gs, "").replace(/(```|~~~).*?\1/gs, "")
  const section = /^##\s+Contract\s*$(.*?)(?=^##\s|(?![\s\S]))/ms.exec(readme)
  if (section === null) assert.fail("the README has a `## Contract` section")
  for (const label of CONTRACT) {
    const line = new RegExp(`^\\s*[-*]\\s+\\*\\*${label}:\\*\\*(.*)$`, "m").exec(section[1] ?? "")
    if (line === null) assert.fail(`the README's contract has a \`**${label}:**\` line`)
    assert.ok((line[1] ?? "").trim().length > 0, `the README's \`**${label}:**\` line says something`)
  }

  assert.ok(exists("docs/reference/contract.md"), "the docs site has the contract page")
  const page = prose(read("docs/reference/contract.md"))
  const heads = [...page.matchAll(/^##\s+(.+)$/gm)].map((match) => match[1]?.trim() ?? "")
  assert.deepEqual(heads, CONTRACT)
  assert.match(read("mkdocs.yml"), /^\s+-\s+Contract:\s+reference\/contract\.md\s*$/m)
})

test("no legacy word appears in the metadata files or in docs/", () => {
  const found: string[] = []
  for (const path of [...METADATA.filter(exists), ...pagesIn(docs)]) {
    const body = prose(read(path))
    for (const [pattern, what] of LEGACY) {
      const match = pattern.exec(body)
      if (match !== null) found.push(`${path}: ${what} (${match[0]})`)
    }
    if (path === "README.md") {
      for (const [pattern, what] of HISTORY) {
        const match = pattern.exec(body)
        if (match !== null) found.push(`${path}: ${what} (${match[0]})`)
      }
    }
  }
  assert.deepEqual(found, [])
})

test("the MkDocs site is Material, with every page in the nav and every requirement pinned", () => {
  assert.ok(exists("mkdocs.yml"))
  assert.ok(exists("docs/index.md"))
  assert.ok(exists("docs/requirements.txt"))
  const mkdocs = read("mkdocs.yml")
  assert.match(mkdocs, /^\s{2}name: material$/m)
  assert.match(mkdocs, /^strict: true$/m)
  for (const section of ["Getting started:", "Guides:", "Reference:", "Development:"]) {
    assert.ok(mkdocs.includes(section), section)
  }

  const requirements = read("docs/requirements.txt")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"))
  assert.ok(requirements.length > 0)
  for (const requirement of requirements) assert.ok(requirement.includes("=="), requirement)

  const nav = mkdocs.slice(mkdocs.indexOf("\nnav:"))
  const targets = [...nav.matchAll(/^\s+-\s+[^:\n]+:\s+(\S+\.md)\s*$/gm)].map((match) => match[1] ?? "")
  assert.ok(targets.length > 0)
  for (const target of targets) assert.ok(exists(join("docs", target)), target)
  for (const page of pagesIn(docs)) {
    const inDocs = relative(docs, join(root, page))
    assert.ok(nav.includes(`: ${inDocs}`), `${page} is not in the nav`)
  }
  for (const directory of ["getting-started", "guides", "development"]) {
    assert.ok(pagesIn(docs).some((page) => page.startsWith(join("docs", directory))), directory)
  }
})

test("the docs site keeps OpenMono for code and Inter for text, self-hosted and pinned", () => {
  assert.match(read("mkdocs.yml"), /^\s{2}font: false$/m, "the theme's own font loader is off")
  const openmono = [
    ["OpenMono-Regular.woff2", "ad22946d643f79cd1e25e2df49f69b129ea9f720bdb9fb8019c1fa6a42894aa1"],
    ["OpenMono-Italic.woff2", "d990e6fe61dcd5778e145165e3c2e8c413b4bcb042762ccaab85a150b26bf25d"],
    ["OpenMono-SemiBold.woff2", "a1cd79ec9f6224e1bf867b9fb4af90360556ed81b35a60e73e4550a35c7efbfb"],
    ["OpenMono-Bold.woff2", "7d1023ccfa1a01bf78d41198f9b34eccb872a89811812bbbfb9b63a67c9ad575"],
  ] as const
  const attribution = read("docs/fonts/openmono/ATTRIBUTION.md")
  assert.match(attribution, /anomalyco\/openmono/, "the OpenMono attribution names its release")
  for (const [face, expected] of openmono) {
    const bytes = readFileSync(join(root, "docs/fonts/openmono", face))
    const sum = createHash("sha256").update(bytes).digest("hex")
    assert.equal(sum, expected, `${face}'s bytes are the pinned release`)
    assert.ok(attribution.includes(face) && attribution.includes(sum), `${face}'s hash is pinned in ATTRIBUTION.md`)
  }
  for (const face of ["InterVariable.woff2", "InterVariable-Italic.woff2"]) {
    assert.ok(existsSync(join(root, "docs/fonts/inter", face)), face)
    assert.ok(read("docs/fonts/inter/ATTRIBUTION.md").includes(face), `${face} is pinned in its ATTRIBUTION.md`)
  }

  const css = read("docs/stylesheets/extra.css")
  for (const [face] of openmono) assert.ok(css.includes(`url("../fonts/openmono/${face}")`), `${face} has an @font-face`)
  assert.match(css, /--md-code-font: "OpenMono"/)
  assert.match(css, /--md-text-font: "Inter"/)

  const host = /fonts\.googleapis\.com|fonts\.gstatic\.com|use\.typekit\.net|fonts\.bunny\.net|fontsource/
  const named: string[] = []
  for (const path of ["README.md", ".github/workflows/ci.yml", ".github/workflows/docs.yml", ...filesIn(join(root, "docs"))]) {
    if (!/\.(?:md|css|ya?ml|html|js)$/.test(path)) continue
    const match = host.exec(read(path))
    if (match !== null) named.push(`${path}: ${match[0]}`)
  }
  assert.deepEqual(named, [], "no page, stylesheet or workflow asks a font host")
})

test("no product brand word appears in the repository's text", () => {
  // Written with escapes so this test does not carry the names it refuses. The two long names are matched anywhere, so a
  // compound identifier is caught too; the four-letter compact client's name keeps an edge, because ordinary English
  // words end in those letters.
  const brand = /(?:\u006aelly|\u0074oqan|(^|[^A-Za-z0-9])\u0072unes?([^A-Za-z0-9]|$))/im
  const paths = [
    "README.md",
    "AGENTS.md",
    "CONTRIBUTING.md",
    "CHANGELOG.md",
    "package.json",
    "mkdocs.yml",
    ...["src", "test", "scripts", "skills", "docs", ".github"].flatMap((directory) => filesIn(join(root, directory))),
  ]
  const found: string[] = []
  for (const path of paths) {
    if (!existsSync(join(root, path)) || !/\.(?:md|ts|mjs|json|ya?ml|css|html|txt|svg)$/i.test(path)) continue
    const match = brand.exec(read(path))
    if (match !== null) found.push(`${path}: ${match[0]}`)
  }
  // `dist/` is generated from the pinned contract and is outside this scan, as the organisation's brand guard excludes
  // built output.
  assert.deepEqual(found, [])
})

test("the docs job builds the site on the public runner and the ci check needs it", () => {
  const workflow = parseYaml(read(".github/workflows/ci.yml")) as Workflow
  const docsJob = job(workflow, "docs")
  assert.equal(docsJob["runs-on"], "boxd-public")
  assert.match(JSON.stringify(docsJob.steps), /mkdocs build --strict/)
  assert.match(JSON.stringify(docsJob.steps), /docs\/requirements\.txt/)
  assert.match(JSON.stringify(docsJob.steps), /site\/fonts\/openmono/)

  const checkJob = job(workflow, "check")
  assert.equal(checkJob["runs-on"], "boxd-public")
  const steps = JSON.stringify(checkJob.steps)
  for (const step of ["npm ci --ignore-scripts", "git diff --exit-code dist/", "npm run check"]) {
    assert.ok(steps.includes(step), step)
  }

  const brandJob = job(workflow, "brand")
  assert.equal(brandJob["runs-on"], "boxd-public")
  const brandSteps = JSON.stringify(brandJob.steps)
  assert.match(brandSteps, /scripts\/check-brand\.sh/)
  assert.match(brandSteps, /scripts\/check-brand\.sh --self-test/, "the brand job proves the guard fails on a planted name")

  const aggregate = job(workflow, "ci")
  assert.deepEqual(needsOf(aggregate).sort(), ["brand", "check", "docs", "repo-check"])
  // Without this condition a failed needed job skips ci, and a skipped required check passes.
  assert.equal(aggregate.if, "always()")
  const aggregateSteps = JSON.stringify(aggregate.steps)
  assert.ok(aggregateSteps.includes("needs.brand.result"))
  assert.ok(aggregateSteps.includes("needs.docs.result"))
  assert.ok(aggregateSteps.includes("needs.check.result"))
  assert.ok(aggregateSteps.includes("needs.repo-check.result"))
  assert.ok(aggregateSteps.includes("exit 1"))
  // The names are not the guard: the step must compare each result with success and exit 1 on anything else.
  const aggregateText = read(".github/workflows/ci.yml")
  assert.match(aggregateText, /"\$BRAND_RESULT" != "success"/)
  assert.match(aggregateText, /"\$DOCS_RESULT" != "success"/)
  assert.match(aggregateText, /"\$CHECK_RESULT" != "success"/)
  assert.match(aggregateText, /"\$REPO_CHECK_RESULT" != "success"/)
})

// A single failed request for the actionlint release failed the whole check, with no code at fault, so the check
// workflow downloads it with a retry. The checksum check and the pinned version stay as they are. The release calls the
// organisation's reusable workflow, which runs the gate from the committed tree, so it downloads none here.
const RETRY = ["--retry 5", "--retry-delay 5", "--retry-all-errors", "--connect-timeout 20"] as const

test("every actionlint download retries, so one failed request does not fail the check", () => {
  const found: string[] = []
  let downloads = 0
  for (const script of stepScripts(".github/workflows/ci.yml")) {
    for (const line of script.split("\n")) {
      const text = line.trim()
      if (!/^curl\b/.test(text) || !text.includes("actionlint_")) continue
      downloads += 1
      for (const flag of RETRY) if (!text.includes(flag)) found.push(`ci.yml: ${text} has no ${flag}`)
    }
  }
  assert.equal(downloads, 2, "the check downloads the actionlint tarball and its checksums with curl")
  assert.deepEqual(found, [])
})

test("a second workflow publishes the site to GitHub Pages only on a push to master", () => {
  const workflow = parseYaml(read(".github/workflows/docs.yml")) as Workflow
  const build = job(workflow, "build")
  assert.equal(build["runs-on"], "boxd-public")
  assert.match(JSON.stringify(build.steps), /mkdocs build --strict/)
  assert.match(JSON.stringify(build.steps), /upload-pages-artifact/)
  const deploy = job(workflow, "deploy")
  assert.deepEqual(needsOf(deploy), ["build"])
  // A manual run from another branch builds the site; it must not publish it.
  assert.equal(deploy.if, "github.event_name == 'push' && github.ref == 'refs/heads/master'")
  assert.ok(workflow.on?.push?.branches?.includes("master"), "the workflow runs on a push to master")
})

test("the Release delegates its bare-filename SHA256SUMS to the reusable workflow", () => {
  const release = read(".github/workflows/release.yml")
  assert.match(release, /reusable-plugin-release\.yml@[0-9a-f]{40}/, "release.yml pins the reusable release workflow")
  const releaseJob = job(parseYaml(release) as Workflow, "release")
  assert.equal(
    releaseJob.uses,
    "we-the-rebel-alliance/.github/.github/workflows/reusable-plugin-release.yml@df619fa03ec7fcd69cf0c415170edc204c6418b9",
    "release.yml does not pin the reviewed reusable plugin release",
  )
  const commands = release
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("#"))
    .join("\n")
  assert.doesNotMatch(commands, /sha256sum\b/, "release.yml writes no sums of its own")
  assert.match(read("docs/development/release.md"), /bare name/, "the release page says each sum names its file by bare name")
})

test("the repository names the release it carries: the package, the contract and the host it runs on", () => {
  const pkg = JSON.parse(read("package.json")) as {
    readonly version: string
    readonly devDependencies?: Readonly<Record<string, string>>
    readonly capabilities: { readonly plugin: { readonly host: { readonly opencode: string; readonly tested: string[] } } }
  }
  assert.equal(pkg.version, "0.0.9")
  assert.equal(
    pkg.devDependencies?.["@we-the-rebel-alliance/plugin-contract"],
    "git+https://github.com/we-the-rebel-alliance/plugin-contract.git#97fdf34a7deb0aebacf364b94174312a9ed41eff",
    "package.json does not pin plugin-contract v0.8.0's exact commit",
  )
  assert.equal(pkg.devDependencies?.["@opencode/plugin"], "2.5.1", "package.json does not pin the OpenCode plugin at 2.5.1")
  assert.equal(pkg.devDependencies?.["@opencode/sdk"], "2.5.1", "package.json does not pin the OpenCode sdk at 2.5.1")
  const lock = JSON.parse(read("package-lock.json")) as {
    readonly packages?: Readonly<Record<string, { readonly resolved?: string }>>
  }
  assert.ok(
    lock.packages?.["node_modules/@we-the-rebel-alliance/plugin-contract"]?.resolved?.includes(
      "97fdf34a7deb0aebacf364b94174312a9ed41eff",
    ),
    "package-lock.json does not resolve plugin-contract to the v0.8.0 commit",
  )
  assert.doesNotMatch(read("package-lock.json"), /git\+ssh:/, "package-lock.json records a dependency over ssh")
  assert.deepEqual(pkg.capabilities.plugin.host, { opencode: ">=2.4.5 <2.6.0", tested: ["2.5.1"] })
})

test("the CI calls the organisation's repository standards check at master, and the required check needs it", () => {
  const ci = parseYaml(read(".github/workflows/ci.yml")) as Workflow
  const standards = job(ci, "repo-check")
  assert.equal(
    standards.uses,
    "we-the-rebel-alliance/.github/.github/workflows/reusable-repository-check.yml@master",
    "ci.yml does not call the repository standards check at master",
  )
  assert.deepEqual(standards.with, { runner: "boxd-public", kind: "plugin" })
  assert.ok(needsOf(job(ci, "ci")).includes("repo-check"), "the required check does not need repo-check")
})

test("every relative link in the README and in docs/ resolves", () => {
  const broken: string[] = []
  for (const path of ["README.md", ...pagesIn(docs).map((page) => relative(root, page))]) {
    for (const match of prose(read(path)).matchAll(/\]\(([^)\s]+)\)/g)) {
      const target = match[1] ?? ""
      if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("#")) continue
      const file = target.split("#", 1)[0]?.split("?", 1)[0] ?? ""
      if (file.length === 0) continue
      const resolved = resolve(root, dirname(join(root, path)), file)
      if (!existsSync(resolved)) broken.push(`${path}: ${target}`)
      if (path.startsWith("docs/")) {
        const inside = relative(docs, resolved)
        if (inside.startsWith("..") || inside === "") broken.push(`${path}: ${target} leaves docs/`)
      }
    }
  }
  assert.deepEqual(broken, [])
})
