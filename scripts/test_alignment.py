"""Measure word onset and offset error against independently assembled PCM."""
import json
import os
from pathlib import Path
import subprocess
import sys
import wave

root = Path(__file__).resolve().parents[1]
resources = Path(sys.argv[1]) if len(sys.argv) == 2 else root
python = resources / "alignment-runtime" / ("python.exe" if os.name == "nt" else "bin/python3.11")
fixture = root / "tests/fixtures/alignment-zh"
gold = json.loads(fixture.with_suffix(".json").read_text(encoding="utf-8"))
with wave.open(str(fixture.with_suffix(".wav")), "rb") as wav:
    assert wav.getparams()[:3] == (1, 2, 16000)
    pcm = wav.readframes(wav.getnframes())
packet = json.dumps({"text": gold["text"], "size": len(pcm)}).encode() + b"\n" + pcm
output = subprocess.run([python, "-I", "-B", resources / "scripts/align_worker.py", resources / "models/alignment-zh"],
                        input=packet, stdout=subprocess.PIPE, check=True, timeout=120,
                        env={**os.environ, "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1"})
words = json.loads(output.stdout)
assert [w["text"] for w in words] == [w["text"] for w in gold["words"]], words
errors = []
for word, target in zip(words, gold["words"]):
    diff = [word[k] - target[k] for k in ("start_ms", "end_ms")]
    print(f"{word['text']} 起点 {diff[0]:+d} ms，终点 {diff[1]:+d} ms")
    errors.extend(diff)
if max(map(abs, errors)) > 200:
    sys.exit("词级时间误差超过 ±200 ms")
