from pathlib import Path
import json
import sys
import zipfile

root = Path(__file__).resolve().parent.parent
manifest = json.loads((root / "manifest.json").read_text())
app = manifest["applications"]["zotero"]
for field in ("id", "update_url", "strict_max_version"):
    assert app.get(field), f"Zotero requires applications.zotero.{field}"
assert app["strict_max_version"] == "10.0.*"
with zipfile.ZipFile(Path(sys.argv[1]) if len(sys.argv) > 1 else root / "zotero-mineru-md.xpi") as archive:
    assert archive.testzip() is None
    assert json.loads(archive.read("manifest.json")) == manifest
print("PASS: Zotero required manifest fields and XPI contents")
