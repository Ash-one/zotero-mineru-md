#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
stage=$(mktemp -d "$ROOT/.release.XXXXXXXX")
trap 'rm -rf "$stage"' EXIT
package=zotero-mineru-md.xpi
zip -q -X -MM "$stage/$package" manifest.json bootstrap.js prefs.js icon.svg LICENSE \
  prefs/prefs.xhtml prefs/prefs.js prefs/prefs.css locale/*/zotero-mineru-md.ftl \
  vendor/marked.js vendor/marked-LICENSE.md
python3 scripts/check-manifest.py "$stage/$package" --write-updates "$stage/updates.json"
mv -f "$stage/$package" "$ROOT/$package"
mv -f "$stage/updates.json" "$ROOT/updates.json"
echo "$ROOT/$package"
echo "$ROOT/updates.json"
