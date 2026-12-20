/** Run from an independent consumer of the installed tarball, without importing the plugin server. */
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import manifest from "@we-the-rebel-alliance/slack-plugin/package.json" with { type: "json" }
import presentation from "@we-the-rebel-alliance/slack-plugin/presentation.v1.json" with { type: "json" }

const { plugin } = manifest.capabilities
assert.deepEqual(presentation.provider, { id: plugin.name, label: plugin.title })
const root = new URL(".", import.meta.resolve("@we-the-rebel-alliance/slack-plugin/package.json"))
assert.equal(presentation.artwork.length, plugin.icons.length)
for (const { iconIndex, size } of presentation.artwork) {
  const icon = plugin.icons[iconIndex]
  const filename = size ? `icon-${size}.png` : "icon.svg"
  const url = import.meta.resolve(`@we-the-rebel-alliance/slack-plugin/${filename}`)
  assert.equal(url, new URL(icon.src, root).href)
  const bytes = readFileSync(new URL(url))
  if (size) {
    assert.equal(icon.type, "image/png")
    assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a")
    assert.equal(bytes.readUInt32BE(16), size)
    assert.equal(bytes.readUInt32BE(20), size)
  } else {
    assert.equal(icon.type, "image/svg+xml")
    assert.match(bytes.toString("utf8"), /^<svg\b/)
  }
}
assert.throws(() => import.meta.resolve("@we-the-rebel-alliance/slack-plugin/assets/icon.svg"), { code: "ERR_PACKAGE_PATH_NOT_EXPORTED" })
