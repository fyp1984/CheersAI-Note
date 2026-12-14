set -eu
cd "$(dirname "$0")/../.."
q=tests/qa_voice
export TMPDIR="$PWD/$q"
for lib in $(ls -t target/debug/deps/libcheersai_note_core-*.rlib); do
  id=${lib##*-}
  grep -q 'features":"\[.*speech.*\]","declared' target/debug/.fingerprint/cheersai-note-core-${id%.rlib}/lib-cheersai_note_core.json || continue
  build_probe() {
    rustc "$@" --edition=2021 "$q/robust.rs" -L dependency=target/debug/deps -L native="$(echo target/sherpa-onnx-prebuilt/*osx-arm64*/lib)" --extern cheersai_note_core="$lib" --extern sherpa_onnx="$(ls -t target/debug/deps/libsherpa_onnx-*.rlib | head -1)"
  }
  if [ "${1:-}" = test ]; then
    export CARGO_MANIFEST_DIR="$PWD/packages/core"
    build_probe --test -o "$q/robust_tests"
    "$q/robust_tests" --include-ignored
    exit
  fi
  build_probe -o "$q/robust_bin"
  python3 "$q/robust.py"
  exit
done
exit 1
