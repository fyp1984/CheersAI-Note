#!/usr/bin/env bash
# Run after scripts/build-slim.sh. Signs a local copy; never publishes or uploads.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
desktop=packages/platform/desktop
config="$desktop/src-tauri/tauri.conf.json"
key="${TAURI_SIGNING_PRIVATE_KEY_PATH:-$HOME/.tauri/cheersai-note/updater.key}"
test -f "$key" || { echo "Missing updater signing key" >&2; exit 1; }
target="$(cargo metadata --format-version=1 --no-deps | python3 -c 'import json,sys;print(json.load(sys.stdin)["target_directory"])')"
app="$target/release/bundle/macos/CheersAI Note.app"
codesign --verify --deep --strict "$app"
version="$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist")"
arch="$(lipo -archs "$app/Contents/MacOS/cheersai-note-desktop")"
case "$arch" in arm64) arch=aarch64;; x86_64) ;; *) echo "Expected a single-architecture app." >&2; exit 1;; esac
dest="$target/release/bundle/updater/$version/darwin-$arch"
mkdir -p "$dest"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
name="CheersAI-Note-$version-darwin-$arch.app.tar.gz"
python3 - "$config" "$version" "$tmp/public" <<'PY'
from pathlib import Path
import base64,sys,json
cfg=json.loads(Path(sys.argv[1]).read_text())
assert cfg["version"]==sys.argv[2],"Rebuild the app first; version mismatch"
assert cfg["plugins"]["updater"]["requireSignedVersion"] is True
Path(sys.argv[3]).write_bytes(base64.b64decode(cfg["plugins"]["updater"]["pubkey"],validate=True))
PY
COPYFILE_DISABLE=1 tar -czf "$tmp/$name" -C "$(dirname "$app")" "CheersAI Note.app"
export TAURI_SIGNING_PRIVATE_KEY_PASSWORD="${TAURI_SIGNING_PRIVATE_KEY_PASSWORD:-}"
pnpm -C "$desktop" tauri signer sign --private-key-path "$key" --app-version "$version" "$tmp/$name" >/dev/null
python3 - "$tmp" "$name" "$version" "$arch" <<'PY'
import base64,datetime,json,sys
from pathlib import Path
folder,name,version,arch=sys.argv[1:]
folder=Path(folder)
sig=(folder / (name+".sig")).read_text().strip()
(folder/"signature").write_bytes(base64.b64decode(sig,validate=True))
obj={"version":version,"pub_date":datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
     "platforms":{"darwin-"+arch:{"signature":sig,"url":"https://github.com/fyp1984/CheersAI-Note/releases/download/v"+version+"/"+name}}}
(folder/"latest.json").write_text(json.dumps(obj,indent=2)+"\n")
PY
# The official updater depends on minisign-verify. Reuse its actual compiled verifier.
lib="$(find "$target/release/deps" -name 'libminisign_verify-*.rlib' -print | head -1)"
test -n "$lib" || { echo "Missing release updater dependencies; rebuild first" >&2; exit 1; }
rustc --edition=2021 -C lto=fat -C opt-level=1 scripts/update-verify.rs -L "dependency=$target/release/deps" --extern "minisign_verify=$lib" -o "$tmp/check"
"$tmp/check" "$tmp/public" "$tmp/signature" "$version" "$tmp/$name"
if "$tmp/check" "$tmp/public" "$tmp/signature" "$version-invalid" "$tmp/$name" >/dev/null 2>&1; then
  echo "Version mismatch accepted" >&2; exit 1
fi
mkdir "$tmp/extract"
tar -xzf "$tmp/$name" -C "$tmp/extract"
codesign --verify --deep --strict "$tmp/extract/CheersAI Note.app"
mv "$tmp/$name" "$tmp/$name.sig" "$tmp/latest.json" "$dest/"
(cd "$dest" && shasum -a 256 "$name" "$name.sig" latest.json > manifest.sha256)
echo "Version mismatch rejected. Archive extracted and code signature verified."
echo "$dest"
if [[ "$version" == *-* ]]; then echo "Prerelease only; stable updater will ignore this version."; fi
