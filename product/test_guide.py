"""Contract tests for the guide. Never load a provider or an account."""
from base64 import b64decode
import hashlib
from html.parser import HTMLParser
import io
import json
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch

import guide as g


class Page(HTMLParser):
    def __init__(self):
        super().__init__()
        self.ids = set()
        self.links = []
        self.remote = []
        self.icons = []

    def handle_starttag(self, tag, attrs):
        values = dict(attrs)
        if "id" in values:
            if values["id"] in self.ids:
                raise ValueError("duplicate HTML id")
            self.ids.add(values["id"])
        if tag == "a":
            self.links.append(values["href"])
        elif tag == "link" and values.get("rel") == "icon":
            self.icons.append(values)
        elif tag in ("script", "iframe", "link", "object", "embed") or "src" in values:
            self.remote.append(tag)


class Checks(unittest.TestCase):
    def setUp(self):
        self.commit, self.raw, self.handlers = g.read_source()
        self.pkg = json.loads(self.raw)
        self.caps = self.pkg["capabilities"]
        self.copy = json.loads((g.HERE / "content.json").read_bytes())
        self.review = (g.HERE / "review.sha256").read_text().strip()

    def build(self):
        return g.guide(self.commit, self.raw, self.handlers, self.copy, self.review)

    def test_inventory(self):
        data = self.build()
        self.assertEqual({op["id"] for op in data["operations"]}, set(self.caps["methods"]))
        for kind in ("actions", "sources"):
            self.assertEqual({r["name"] for r in data["interfaces"] if r["area"] == kind.title()},
                             {item["id"] for item in self.caps[kind]})
        for item in data["operations"] + data["interfaces"]:
            path, anchor = item["source"].split("#L")
            self.assertIn(f"/blob/{self.commit}/", path)
            file = self.raw if path.endswith("package.json") else self.handlers
            line = file.splitlines()[int(anchor) - 1]
            if "id" in item:
                self.assertIn(item["id"], line)

    def test_offline_render_and_preview(self):
        data = self.build()
        files = g.outputs(data, False)
        self.assertEqual(files, g.outputs(self.build(), False))
        page = Page()
        page.feed(files["slack-guide.html"].decode())
        self.assertFalse(page.remote)
        self.assertEqual(len(page.icons), 1)
        self.assertEqual(page.icons[0]["type"], "image/svg+xml")
        prefix, payload = page.icons[0]["href"].split(",", 1)
        self.assertEqual(prefix, "data:image/svg+xml;base64")
        self.assertEqual(b64decode(payload, validate=True), (g.HERE / "favicon.svg").read_bytes())
        self.assertEqual({href[1:] for href in page.links if href.startswith("#")}, page.ids - {
            i for i in page.ids if i.startswith("ref-")})
        self.assertNotIn("candidate", json.loads(files["slack-plugin.json"]))
        preview = g.outputs(data, True)
        self.assertTrue(json.loads(preview["slack-plugin.json"])["candidate"])
        self.assertTrue(json.loads(preview["slack-customer.json"])["candidate"])
        self.assertIn(b"Candidate", preview["slack-guide.html"])

    def test_missing_handler(self):
        self.handlers = self.handlers.replace("    status: statusHandler(context),", "")
        with self.assertRaisesRegex(ValueError, "handler drift"):
            self.build()

    def test_unmapped_method(self):
        self.copy["features"][0]["operations"].pop()
        with self.assertRaisesRegex(ValueError, "missing or obsolete method"):
            self.build()

    def test_manifest_review(self):
        self.raw = self.raw.replace('"tested": []', '"tested": ["0.0.0"]')
        with self.assertRaisesRegex(ValueError, "review capability"):
            self.build()

    def test_copy_review(self):
        self.copy["stories"][0]["example"] = "New claim."
        with self.assertRaisesRegex(ValueError, "review capability"):
            self.build()

    def test_denial(self):
        self.copy["stories"][0]["feature"] = "denied"
        with self.assertRaisesRegex(ValueError, "restricted method"):
            self.build()

    def test_export_boundary(self):
        data = self.build()
        data["examples"][0]["private"] = "internal sentinel"
        data["notes"] = "internal sentinel"
        customer = g.serial(g.customer(data))
        for marker in (b"internal sentinel", b"operations", b"source", b"github.com", self.commit.encode()):
            self.assertNotIn(marker, customer)
        data["examples"][0]["title"] = "https://example.invalid"
        with self.assertRaisesRegex(ValueError, "plain public text"):
            g.outputs(data, False)

    def test_wrong_tag(self):
        with patch.object(g, "git", side_effect=[self.commit, self.raw, self.handlers]):
            with self.assertRaisesRegex(ValueError, "tag and package"):
                g.read_source("v0.0.9-beta")
        for bad in ("v0.0.00-beta", "0.0.0-beta", "0.0.14", "v0.0.00", "v0.0.01", "beta-v0.0.0", "v0.0.01-beta", "v0.0.0-beta.0", "v0.0.0-beta.01", "v0.0.0-alpha"):
            with self.assertRaisesRegex(ValueError, "expected a version tag"):
                g.read_source(bad)
        self.assertEqual([g.tag_of(version) for version in ("0.0.0-beta", "0.0.0-beta.1", "0.0.14")], ["v0.0.0-beta", "v0.0.0-beta.1", "v0.0.14"])

    def test_downloaded_release(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            name = f'we-the-rebel-alliance-slack-plugin-{self.pkg["version"]}.tgz'
            info = tarfile.TarInfo("package/package.json")
            blob = self.raw.encode()
            info.size = len(blob)
            with tarfile.open(directory / name, "w:gz") as tgz:
                tgz.addfile(info, io.BytesIO(blob))
            digest = hashlib.sha256((directory / name).read_bytes()).hexdigest()
            (directory / "SHA256SUMS").write_text(f"{digest}  {name}\n")
            g.verify_package(directory, self.raw)
            self.caps["methods"].pop("status")
            with self.assertRaisesRegex(ValueError, "tagged manifest"):
                g.verify_package(directory, json.dumps(self.pkg))
            (directory / name).write_bytes(b"replaced")
            with self.assertRaisesRegex(ValueError, "checksum"):
                g.verify_package(directory, self.raw)


if __name__ == "__main__":
    unittest.main()
