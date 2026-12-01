#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
zip -qr zotero-mineru-md.build.xpi manifest.json bootstrap.js prefs.js prefs locale vendor icon.svg
python3 "$ROOT/scripts/check-manifest.py" "$ROOT/zotero-mineru-md.build.xpi"
mv -f zotero-mineru-md.build.xpi zotero-mineru-md.xpi
echo "$ROOT/zotero-mineru-md.xpi"
