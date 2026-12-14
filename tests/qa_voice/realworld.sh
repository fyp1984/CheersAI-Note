#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
q=tests/qa_voice
mkdir -p "$q/realworld-temp"
work="$(mktemp -d "$PWD/$q/realworld-temp/run-XXXXXX")"
export TMPDIR="$work"
trap 'rm -rf "$work"' EXIT
for lib in $(ls -t target/debug/deps/libcheersai_note_core-*.rlib); do
  id=${lib##*-}
  grep -q 'features":"\[.*speech.*\]","declared' target/debug/.fingerprint/cheersai-note-core-${id%.rlib}/lib-cheersai_note_core.json || continue
  rustc --edition=2021 -O "$q/realworld.rs" -L dependency=target/debug/deps -L native="$(echo target/sherpa-onnx-prebuilt/*osx-arm64*/lib)" --extern cheersai_note_core="$lib" --extern sherpa_onnx="$(ls -t target/debug/deps/libsherpa_onnx-*.rlib | head -1)" -o "$work/probe"
  python3 -u "$q/realworld.py" "$work/probe"
  exit
done
echo "Build the desktop debug speech target first" >&2
exit 1
