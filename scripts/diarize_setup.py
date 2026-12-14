"""Run after setup_alignment.py, before full Tauri build. --check is offline."""
import argparse
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile

from fetch_models import digest, ensure

ROOT = Path(__file__).resolve().parents[1]
BASE = "https://github.com/k2-fsa/sherpa-onnx/releases/download/"
SEG = "sherpa-onnx-pyannote-segmentation-3-0"
SEG_HASH = "220ad67ca923bef2fa91f2390c786097bf305bceb5e261d4af67b38e938e1079"
ARCHIVE = dict(path="seg.tar.bz2", url=BASE + f"speaker-segmentation-models/{SEG}.tar.bz2",
               sha256="24615ee884c897d9d2ba09bb4d30da6bb1b15e685065962db5b02e76e4996488")
EMBED = dict(path="embedding.onnx",
             url=BASE + "speaker-recongition-models/3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx",
             sha256="e6af4d4c444f3dab01d991bb9b7d5af98eb979e329f6c8880a19d5553561ed25")


def setup(runtime, check):
    python = runtime / ("python.exe" if os.name == "nt" else "bin/python3.11")
    if not python.is_file():
        raise SystemExit("请先运行 python3 scripts/setup_alignment.py")
    root = runtime / "diarize"
    target = root / "segmentation.onnx"
    if not target.is_file() or digest(target) != SEG_HASH:
        if check:
            raise SystemExit("分段模型缺失或校验失败")
        root.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=root) as work:
            tmp = Path(work)
            ensure(ARCHIVE, tmp, False)
            model = tmp / target.name
            with tarfile.open(tmp / ARCHIVE["path"]) as archive:
                with archive.extractfile(f"{SEG}/model.onnx") as src, model.open("wb") as dst:
                    shutil.copyfileobj(src, dst)
            if digest(model) != SEG_HASH:
                raise SystemExit("分段模型校验失败")
            with tarfile.open(tmp / ARCHIVE["path"]) as archive:
                with archive.extractfile(f"{SEG}/LICENSE") as src:
                    (root / "LICENSE-segmentation.txt").write_bytes(src.read())
            model.replace(target)
    ensure(EMBED, root, check)
    if not check:
        uv = shutil.which("uv") or ROOT / ".alignment-tools" / (
            "Scripts/uv.exe" if os.name == "nt" else "bin/uv")
        subprocess.run([uv, "pip", "install", "--python", python, "--target", root / "deps",
                        "--only-binary", ":all:", "av==16.1.0", "sherpa-onnx==1.12.39",
                        "sherpa-onnx-core==1.12.39"], check=True)
    result = subprocess.run([python, "-I", "-B", Path(__file__).with_name("diarize_worker.py"),
                             root, "16000", "16000"], input=bytes(32000), stdout=subprocess.PIPE)
    if result.returncode or result.stdout.strip() != b"[]":
        raise SystemExit("离线分轨组件自检失败")
    print("离线分轨组件校验通过", root)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runtime", type=Path, default=ROOT / "alignment-runtime")
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    setup(args.runtime.resolve(), args.check)
