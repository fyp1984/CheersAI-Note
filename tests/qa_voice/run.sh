#!/bin/bash
set -eu
cd "$(dirname "$0")/../.."
q="$PWD/tests/qa_voice"
export TMPDIR="$q" HF_HOME="$q/hf" XDG_CACHE_HOME="$q/cache" PYTHONDONTWRITEBYTECODE=1
bash "$q/build.sh"
status=0
python3 -u "$q/check.py" || status=1
node "$q/browser.cjs" || status=1
python3 scripts/test_alignment.py || status=1
hdiutil verify target/release/bundle/dmg-slim/*arm64.dmg || status=1
exit "$status"
