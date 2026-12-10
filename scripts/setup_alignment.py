"""Stage a relocatable CPython and the local WhisperX alignment dependencies."""
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

root = Path(__file__).resolve().parents[1]
runtime = root / "alignment-runtime"
executable = Path("python.exe" if os.name == "nt" else "bin/python3.11")
uv = shutil.which("uv")
if not uv:
    import venv
    tools_dir = root / ".alignment-tools"
    venv.create(tools_dir, with_pip=True)
    bindir = tools_dir / ("Scripts" if os.name == "nt" else "bin")
    subprocess.run([bindir / ("python.exe" if os.name == "nt" else "python"), "-m", "pip",
                    "install", "uv==0.10.12"], check=True)
    uv = str(bindir / ("uv.exe" if os.name == "nt" else "uv"))
if not (runtime / executable).is_file():
    with tempfile.TemporaryDirectory(dir=root) as work:
        subprocess.run([uv, "python", "install", "3.11.14", "--no-bin", "--no-registry",
                        "--install-dir", work], check=True)
        bases = [path for path in Path(work).glob("cpython-3.11.14-*") if (path / executable).is_file()]
        if len(bases) != 1:
            sys.exit("无法确定此平台的私有 Python 运行时")
        bases[0].rename(runtime)
python = runtime / executable
subprocess.run([uv, "pip", "install", "--break-system-packages", "--python", python,
                "torch==2.8.0", "torchaudio==2.8.0", "transformers==4.56.2",
                "numpy==1.26.4", "pandas==2.2.3", "nltk==3.9.2", "jieba==0.42.1",
                "setuptools<81"], check=True)
# Only the alignment module is used; the ASR and diarization extras are unnecessary.
subprocess.run([uv, "pip", "install", "--no-deps", "--break-system-packages", "--python", python,
                "whisperx==3.4.2"], check=True)
subprocess.run([python, "-I", "-c", "from whisperx.alignment import align; import jieba"], check=True)
