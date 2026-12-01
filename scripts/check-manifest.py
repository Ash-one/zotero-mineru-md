import argparse
import hashlib
import json
from pathlib import Path
import zipfile


root = Path(__file__).resolve().parent.parent
package = "zotero-mineru-md.xpi"
parser = argparse.ArgumentParser(description="Check a release XPI and its Zotero update feed.")
parser.add_argument("xpi", nargs="?", type=Path, default=root / package)
parser.add_argument("--write-updates", type=Path, metavar="PATH")
args = parser.parse_args()

manifest = json.loads((root / "manifest.json").read_text(encoding="utf-8"))
app = manifest["applications"]["zotero"]
version = manifest["version"]
release_url, suffix, remaining = app["update_url"].partition("/releases/latest/download/updates.json")
assert release_url.startswith("https://github.com/") and suffix and not remaining, "Invalid release feed URL"
with zipfile.ZipFile(args.xpi) as archive:
    assert archive.testzip() is None, "Corrupt XPI"
    assert json.loads(archive.read("manifest.json")) == manifest, "Stale packaged manifest"
    for license_path in ("LICENSE", "vendor/marked-LICENSE.md"):
        assert archive.read(license_path) == (root / license_path).read_bytes(), license_path

update = {
    "version": version,
    "update_link": f"{release_url}/releases/download/v{version}/{package}",
    "update_hash": "sha256:" + hashlib.sha256(args.xpi.read_bytes()).hexdigest(),
    "applications": {"zotero": {key: app[key] for key in ("strict_min_version", "strict_max_version")}},
}
feed = {"addons": {app["id"]: {"updates": [update]}}}
if args.write_updates:
    args.write_updates.write_text(json.dumps(feed, indent=2) + "\n", encoding="utf-8")
else:
    assert json.loads((root / "updates.json").read_text(encoding="utf-8")) == feed, "Stale updates.json"
print(f"PASS: release package and update manifest for {version}")
