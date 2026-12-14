set -eu
cd "$(dirname "$0")/../.."
export TMPDIR="$PWD/tests/qa_voice"
for lib in $(ls -t target/debug/deps/libcheersai_note_core-*.rlib); do
  id=${lib##*-}
  grep -q 'features":"\[.*speech.*\]","declared' target/debug/.fingerprint/cheersai-note-core-${id%.rlib}/lib-cheersai_note_core.json || continue
  echo "$lib"
  cat tests/qa_voice/lane.rs > "$TMPDIR/probe.rs"
  sed -n "/^fn pcm_i16_to_wav(/,/^}/p" packages/platform/desktop/src-tauri/src/replay.rs >> "$TMPDIR/probe.rs"
  rustc --edition=2021 tests/qa_voice/probe.rs -L dependency=target/debug/deps -L native="$(echo target/sherpa-onnx-prebuilt/*osx-arm64*/lib)" --extern cheersai_note_core="$lib" -o tests/qa_voice/lane
  exit
done
exit 1
