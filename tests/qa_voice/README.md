# Desktop QA fixtures

Do not commit local recordings, runtime logs or model weights. Run from the repository root on macOS. The opt-in speech tests use two synthetic 16 kHz mono PCM clips. Generate them with the Tingting voice and ffmpeg if absent.

```bash
work=$(mktemp -d)
for id in a b; do
  text=今天上午我们讨论项目进度
  if [ "$id" = b ]; then text=明天下午三点开会; fi
  say -v Tingting -o "$work/$id.aiff" "$text" && ffmpeg -nostdin -n -i "$work/$id.aiff" -ar 16000 -ac 1 -c:a pcm_s16le "tests/qa_voice/$id.wav"
done
```

For public.wav use the audio URL and SHA-256 in tests/fixtures/streaming-zh.json. The two diarization fixtures are identified by speakers.sha256. Use only synthetic test notes and a disposable Vault for integration tests. Set QA_URL to the local Vite preview, QA_DIR to an existing evidence directory and UAT_WEBKIT to the local WebKit launcher for rc12.cjs and rc12-import.cjs. The latter expects the four example files under QA_DIR/skill-examples. Copy tests/qa_voice/skill-examples there first.

## Historical results

These reports describe earlier builds and specific speech fixtures. They do not establish accuracy for arbitrary meetings or certify the current release. For the current release, see [rc21](../../docs/RC21.md).

- [Early voice QA, including failures](REPORT.md)
- [Streaming audio regression](robust.md)
- [Mandarin recognition and segment timing](realworld.md)
