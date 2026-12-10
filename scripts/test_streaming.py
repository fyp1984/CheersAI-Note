"""Run the native streaming regression against a pinned public bilingual clip."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

from fetch_models import ROOT, ensure

project = ROOT.parent
case = json.loads((project / "tests/fixtures/streaming-zh.json").read_text())
subprocess.run([sys.executable, project / "scripts/fetch_models.py"], check=True)
with tempfile.TemporaryDirectory() as folder:
    ensure({"path": "speech.wav", "url": case["audio_url"], "sha256": case["sha256"]}, Path(folder), False)
    subprocess.run(["cargo", "test", "-p", "cheersai-note-core", "--features", "speech",
                    "--test", "streaming_zh", "--", "--ignored"], check=True, cwd=project,
                   env={**os.environ, "CHEERSAI_TEST_WAV": str(Path(folder) / "speech.wav")})
