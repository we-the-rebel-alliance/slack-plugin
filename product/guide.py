"""Generate a portable Slack guide from one committed plugin manifest."""
import argparse
from base64 import b64encode
from hashlib import sha256
import html
import json
from pathlib import Path
import re
import subprocess
import tarfile

HERE = Path(__file__).resolve().parent
REPO = HERE.parent
MANIFEST = "package.json"
HANDLERS = "src/handlers/index.ts"
PROJECT = "we-the-rebel-alliance/slack-plugin"


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def serial(value):
    return (json.dumps(value, indent=2, ensure_ascii=False, sort_keys=True) + "\n").encode()


def git(*args):
    return subprocess.check_output(["git", *args], cwd=REPO).decode()


def fingerprint(caps, copy):
    return sha256(serial({"capabilities": caps, "content": copy})).hexdigest()


def tag_of(version):
    require(re.fullmatch(r"0\.0\.(?:0|[1-9][0-9]*)(?:-beta(?:\.[1-9][0-9]*)?)?", version), "expected a version 0.0.N, 0.0.N-beta or 0.0.N-beta.M")
    return f"v{version}"


def read_source(tag=None):
    if tag:
        require(re.fullmatch(r"v0\.0\.(?:0|[1-9][0-9]*)(?:-beta(?:\.[1-9][0-9]*)?)?", tag), "expected a version tag")
    ref = f"refs/tags/{tag}" if tag else "HEAD"
    commit = git("rev-parse", "--verify", f"{ref}^{{commit}}").strip()
    require(re.fullmatch("[a-f0-9]{40}", commit), "expected a commit")
    raw = git("show", f"{commit}:{MANIFEST}")
    handlers = git("show", f"{commit}:{HANDLERS}")
    package = json.loads(raw)
    require(package["name"] == "@we-the-rebel-alliance/slack-plugin", "unexpected package")
    if tag:
        require(tag == tag_of(package["version"]), "tag and package version disagree")
    return commit, raw, handlers


def inventory(commit, raw, handlers):
    """Resolve local handlers and vendor declarations separately. Refuse ambiguous anchors."""
    caps = json.loads(raw)["capabilities"]
    require(caps["version"] == 2, "review the new manifest version")
    base = f"https://github.com/{PROJECT}/blob/{commit}/"
    lines = raw.splitlines()

    def anchor(key, depth, start=0, value=None, end=len(lines)):
        target = " " * depth + json.dumps(key) + ": "
        if value is not None:
            target += json.dumps(value)
        matches = [i for i in range(start, end) if lines[i].startswith(target)]
        require(len(matches) == 1, f"expected one declaration of {key} {value or ''}")
        return matches[0]

    def at(i):
        return f"{base}{MANIFEST}#L{i + 1}"

    local = {}
    for i, line in enumerate(handlers.splitlines(), 1):
        m = re.fullmatch(r"    (\w+): \w+Handler\(context(?:, \w+)*\),", line)
        if m:
            require(m[1] not in local, "duplicate registration")
            local[m[1]] = f"{base}{HANDLERS}#L{i}"
    methods = caps["methods"]
    require(set(local) == {k for k in methods if not k.startswith("mcp:")}, "handler drift")
    operations, interfaces = [], []
    for key, row in sorted(methods.items()):
        source = local.get(key) or at(anchor(key, 6, anchor("methods", 4)))
        effect = row.get("effect", "host policy")
        note = f'{row["class"]}. Account selection: {row["accounts"]}. Policy: {effect}.'
        if row.get("operations"):
            note += " Uses " + ", ".join(row["operations"]) + "."
        operations.append(dict(id=key, method="RPC" if key in local else "MCP",
                               path=key, source=source, description=note))
    for group in ("actions", "sources"):
        for item in caps[group]:
            if group == "actions":
                preview, action = item["preview"], item["commit"]
                require(methods[preview]["class"] == "read" and methods[action].get("commits") == preview
                        and methods[action]["class"] != "read" and methods[action].get("effect") != "deny",
                        "review action policy")
                note = f'Preview with {preview}. Confirm with {action}. Effects: {", ".join(item["effects"])}.'
            else:
                method = item["method"]
                note = f'Reads through {method}. Policy: {methods[method].get("effect", "host policy")}.'
            interfaces.append(dict(name=item["id"], area=group.title(), note=note,
                                   source=at(anchor("id", 8, value=item["id"]))))
    for event in caps["events"]:
        interfaces.append(dict(name=event, area="Events", source=at(anchor(event, 6, anchor("events", 4))),
                               note="Declared change notification."))
    accounts = caps["accounts"]
    interfaces.append(dict(name=accounts["owner"], area="Accounts", source=at(anchor("accounts", 4)),
                           note=f'One workspace per account alias via {accounts["via"]}.'))

    def settings(options, prefix, line, depth):
        end = next(i for i in range(line + 1, len(lines))
                   if lines[i].startswith(" " * (depth - 2) + "}"))
        for key, spec in options.items():
            pos = anchor(key, depth, line, end=end)
            name = prefix + key
            interfaces.append(dict(name=name, area="Settings", source=at(pos),
                                   note=spec["type"] + ". " + spec.get("description", "")))
            if "properties" in spec:
                settings(spec["properties"], name + ".", pos, depth + 4)
            if isinstance(spec.get("additionalProperties"), dict):
                settings(spec["additionalProperties"]["properties"], name + ".<alias>.", pos, depth + 6)

    settings(caps["options"]["properties"], "", anchor("options", 4), 8)
    host = caps["plugin"]["host"]
    interfaces.append(dict(name="Host compatibility", area="Installation", source=at(anchor("host", 6)),
                           note=f'Declared host {host["opencode"]}. Tested binaries: {", ".join(host["tested"]) if host["tested"] else "none"}.'))
    return operations, interfaces


def guide(commit, raw, handlers, copy, review):
    pkg = json.loads(raw)
    caps = pkg["capabilities"]
    operations, interfaces = inventory(commit, raw, handlers)
    features = {f["id"]: f for f in copy["features"]}
    require(len(features) == len(copy["features"]), "duplicate feature")
    covered = set()
    for feature in features.values():
        require(set(feature) == {"id", "name", "area", "status", "benefit", "setup", "operations"},
                "unexpected feature fields")
        require(feature["status"] in {"Conditional", "Limited"}, "feature needs a qualification")
        require(feature["operations"] and not covered.intersection(feature["operations"]), "ambiguous feature")
        covered.update(feature["operations"])
    require(covered == set(caps["methods"]), "missing or obsolete method")
    examples, recipes = [], []
    for story in copy["stories"]:
        feature = features[story["feature"]]
        require(feature["status"] == "Conditional" and
                all(caps["methods"][k].get("effect") != "deny" for k in feature["operations"]),
                "restricted method in customer example")
        require(story["steps"] and all(story["steps"]) and story["check"], "missing recipe")
        examples.append(dict(feature=story["feature"], title=story["title"], benefit=feature["benefit"],
                             example=story["example"], setup=feature["setup"]))
        recipes.append(dict(title=story["title"], steps=story["steps"], check=story["check"]))
    require(examples and len({e["feature"] for e in examples}) == len(examples), "review examples")
    digest = fingerprint(caps, copy)
    require(digest == review, f"review capability and copy changes before recording {digest}")
    return dict(schema=1, id="slack-plugin", name="Slack", tag=tag_of(pkg["version"]), commit=commit,
                features=list(features.values()), examples=examples, recipes=recipes,
                operations=operations, interfaces=interfaces)


def customer(data):
    """Allowlist the reviewed, plain-text stories. Never serialise arbitrary package data here."""
    examples = [{k: e[k] for k in ("title", "benefit", "example", "setup")} for e in data["examples"]]
    for e in examples:
        for text in e.values():
            require(isinstance(text, str) and text.strip() and
                    not re.search(r"[<>]|https?:|github|\b[\da-f]{40}\b|\bmcp:|/v\d+/", text, re.I),
                    "customer examples require plain public text")
    return dict(schema=1, name="Slack", tag=data["tag"], examples=examples)


def neutral_site(data, preview):
    """One file works on disk or at any mount path, without scripts or third-party assets."""
    esc = html.escape

    def cards():
        for example in data["examples"]:
            yield (f'<article><small>Conditional</small><h3>{esc(example["title"])}</h3>'
                   f'<p>{esc(example["benefit"])}</p><p>{esc(example["example"])}</p>'
                   f'<p class="note">{esc(example["setup"])}</p></article>')

    def procedures():
        for recipe in data["recipes"]:
            steps = "".join(f"<li>{esc(step)}</li>" for step in recipe["steps"])
            yield (f'<details><summary>{esc(recipe["title"])}</summary><ol>{steps}</ol>'
                   f'<p><b>Check</b> {esc(recipe["check"])}</p></details>')

    def matrix():
        for feature in data["features"]:
            links = " ".join(f'<a href="#op-{esc(k)}">{esc(k)}</a>' for k in feature["operations"])
            yield (f'<details><summary>{esc(feature["name"])} · {esc(feature["status"])}</summary>'
                   f'<p>{esc(feature["benefit"])}</p><p>{esc(feature["setup"])}</p>'
                   f'<p class="links">{links}</p></details>')

    def row(area, key, note, link, anchor):
        return (f'<tr id="{esc(anchor)}"><td>{esc(area)}</td><th scope="row">'
                f'<a href="{esc(link)}">{esc(key)}</a></th><td>{esc(note)}</td></tr>')

    def table(rows):
        return ('<div class="scroll" tabindex="0"><table><thead><tr><th>Kind</th><th>Name and source</th>'
                '<th>Requirements and behaviour</th></tr></thead><tbody>' + "".join(rows) + '</tbody></table></div>')

    methods = table(row(op["method"], op["id"], op["description"], op["source"], "op-" + op["id"])
                    for op in data["operations"])
    extra = table(row(x["area"], x["name"], x["note"], x["source"], f"ref-{i}")
                  for i, x in enumerate(data["interfaces"]))
    host = next(x["note"] for x in data["interfaces"] if x["area"] == "Installation")
    icon = b64encode((HERE / "favicon.svg").read_bytes()).decode("ascii")
    label = "Candidate" if preview else "Release"
    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" type="image/svg+xml" href="data:image/svg+xml;base64,{icon}">
<title>Slack plugin · {label} {esc(data["tag"])}</title>
<style>{(HERE / 'site.css').read_text(encoding='utf-8')}</style></head>
<body><main><header><small>Connector guide &nbsp; / &nbsp; {label} {esc(data["tag"])}</small>
<h1>Slack</h1><p>Choose a workspace, read a thread and check who will receive an update.</p>
<p class="note">Host compatibility. {esc(host)} Check compatibility before installing.
Availability depends on the selected workspace, its permissions and host policy.</p></header>
<nav><a href="#examples">Examples</a><a href="#recipes">Cookbook</a><a href="#features">Features</a>
<a href="#methods">Methods</a><a href="#interfaces">Configuration and actions</a></nav>
<h2 id="examples">Where to start</h2><section>{''.join(cards())}</section>
<h2 id="recipes">Cookbook</h2>{''.join(procedures())}
<h2 id="features">Feature matrix</h2>{''.join(matrix())}
<h2 id="methods">{len(data["operations"])} declared methods</h2>
<p>RPC methods link to the handler table. MCP tools link to their declarations.
Denied methods are shown for policy reference. Confirm the account before any write.</p>{methods}
<h2 id="interfaces">Configuration and actions</h2>{extra}
<footer>Source revision <code>{esc(data["commit"])}</code></footer></main></body></html>
""".encode()


def verify_package(directory, raw):
    pkg = json.loads(raw)
    name = f'we-the-rebel-alliance-slack-plugin-{pkg["version"]}.tgz'
    digests = [line.split()[0] for line in (directory / "SHA256SUMS").read_text().splitlines()
               if len(line.split()) == 2 and line.split()[1] == name]
    archive = directory / name
    require(digests == [sha256(archive.read_bytes()).hexdigest()], "archive checksum mismatch")
    with tarfile.open(archive, "r:gz") as tgz:
        entries = [item for item in tgz if item.name == "package/package.json"]
        require(len(entries) == 1 and entries[0].isfile(), "expected one package manifest")
        packed = json.load(tgz.extractfile(entries[0]))
    require(all(packed[key] == pkg[key] for key in ("name", "version", "capabilities")),
            "archive and tagged manifest differ")


def outputs(data, preview):
    projection = customer(data)
    if preview:
        data = dict(data, candidate=True)
        projection = dict(projection, candidate=True)
    return {
        "slack-plugin.json": serial(data),
        "slack-customer.json": serial(projection),
        "slack-guide.html": neutral_site(data, preview),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("out", type=Path, help="a new or empty output directory")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--preview", action="store_true", help="mark all output as a candidate")
    mode.add_argument("--tag", help="bind the edition to this exact tag")
    parser.add_argument("--published", type=Path, help="verify the tagged package archive and SHA256SUMS")
    args = parser.parse_args()
    commit, raw, handlers = read_source(args.tag)
    if args.published:
        require(args.tag, "published package verification requires a tag")
        verify_package(args.published, raw)
    else:
        require(commit == git("rev-parse", "HEAD").strip(), "release tag must match the checkout")
        require(raw == (REPO / MANIFEST).read_text() and handlers == (REPO / HANDLERS).read_text(),
                "commit the manifest and handler changes first")
    copy = json.loads((HERE / "content.json").read_bytes())
    review = (HERE / "review.sha256").read_text().strip()
    data = guide(commit, raw, handlers, copy, review)
    files = outputs(data, args.preview)
    if args.preview:
        files["SHA256SUMS"] = "".join(f"{sha256(b).hexdigest()}  {k}\n" for k, b in files.items()).encode()
    args.out.mkdir(parents=True, exist_ok=True)
    require(not any(args.out.iterdir()), "output directory must be empty")
    for name, body in files.items():
        (args.out / name).write_bytes(body)


if __name__ == "__main__":
    main()
