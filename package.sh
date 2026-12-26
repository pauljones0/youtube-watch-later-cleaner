#!/bin/bash
# Package the extension for Chrome Web Store (.zip) and Firefox AMO (.xpi).
# Usage: ./package.sh
#
# An .xpi is a .zip with a different extension. Both packages share one codebase;
# the Chrome archive omits Firefox-only manifest keys.

set -euo pipefail
cd "$(dirname "$0")"
node build.mjs

NAME="youtube-watch-later-cleaner"
VERSION=$(python3 -c 'import json; print(json.load(open("manifest.json"))["version"])')
FILES="manifest.json cleaner-core.js content.js page-bridge.js popup.html popup.js icons/icon16.png icons/icon32.png icons/icon48.png icons/icon128.png"

echo "Packaging $NAME v$VERSION..."

for f in $FILES; do
  if [ ! -f "$f" ]; then
    echo "Missing: $f"
    exit 1
  fi
done

if [ ! -f icons/icon128.png ]; then
  echo "PNG icons are missing. Run node render-icons.mjs first."
  exit 1
fi

STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT
mkdir -p "$STAGE/chrome/icons" "$STAGE/firefox/icons"

for f in cleaner-core.js content.js page-bridge.js popup.html popup.js; do
  cp "$f" "$STAGE/chrome/$f"
  cp "$f" "$STAGE/firefox/$f"
done
cp icons/icon16.png icons/icon32.png icons/icon48.png icons/icon128.png "$STAGE/chrome/icons/"
cp icons/icon16.png icons/icon32.png icons/icon48.png icons/icon128.png "$STAGE/firefox/icons/"
cp manifest.json "$STAGE/firefox/manifest.json"

python3 - "$STAGE/chrome/manifest.json" << 'PY'
import json, sys
manifest = json.load(open("manifest.json"))
manifest.pop("browser_specific_settings", None)
json.dump(manifest, open(sys.argv[1], "w"), indent=2)
open(sys.argv[1], "a").write("\n")
PY

rm -f "$NAME.xpi" "$NAME.zip" "$NAME-chrome.zip" "$NAME-firefox.xpi"

pack() {
  local src="$1" dest="$2"
  if command -v zip >/dev/null 2>&1; then
    (cd "$src" && zip -qr "$OLDPWD/$dest" .)
  else
    python3 - "$src" "$dest" << 'PY'
import os, sys, zipfile
src, dest = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(dest, "w", zipfile.ZIP_DEFLATED) as archive:
    for root, _, files in os.walk(src):
        for name in files:
            path = os.path.join(root, name)
            archive.write(path, os.path.relpath(path, src))
PY
  fi
}

pack "$STAGE/firefox" "$NAME.xpi"
cp "$NAME.xpi" "$NAME-firefox.xpi"
pack "$STAGE/chrome" "$NAME-chrome.zip"
cp "$NAME-chrome.zip" "$NAME.zip"

python3 - "$NAME.xpi" "$NAME-chrome.zip" << 'PY'
import json, sys, zipfile

def inspect(path, firefox):
    with zipfile.ZipFile(path) as archive:
        names = set(archive.namelist())
        required = {
            "manifest.json", "cleaner-core.js", "content.js", "page-bridge.js",
            "popup.html", "popup.js", "icons/icon16.png", "icons/icon32.png",
            "icons/icon48.png", "icons/icon128.png"
        }
        missing = sorted(required - names)
        if missing:
            raise SystemExit(f"{path} is missing: {', '.join(missing)}")
        manifest = json.loads(archive.read("manifest.json"))
        if manifest.get("manifest_version") != 3:
            raise SystemExit(f"{path} is not Manifest V3")
        if "page-bridge.js" not in json.dumps(manifest):
            raise SystemExit(f"{path} does not declare the MAIN-world bridge")
        if firefox and "browser_specific_settings" not in manifest:
            raise SystemExit(f"{path} is missing Firefox gecko settings")
        if not firefox and "browser_specific_settings" in manifest:
            raise SystemExit(f"{path} still contains Firefox-only manifest keys")
        print(f"Verified {path}: MV3, {len(names)} files, version {manifest['version']}")

inspect(sys.argv[1], True)
inspect(sys.argv[2], False)
PY

echo "Created $NAME-chrome.zip and $NAME.xpi (v$VERSION)"
