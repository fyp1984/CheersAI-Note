#!/usr/bin/env python3
"""Download pinned model files atomically and verify existing copies on every run."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import tempfile
import urllib.request

ROOT = Path(__file__).resolve().parents[1] / "models"


def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def ensure(model, root, check):
    path = root / model["path"]
    expected = model["sha256"]
    if path.is_file() and digest(path) == expected:
        return
    if check:
        raise ValueError(f"模型缺失或校验失败 {path.name}")
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        tmp = Path(f.name)
    try:
        with urllib.request.urlopen(model["url"], timeout=60) as response, tmp.open("wb") as out:
            shutil.copyfileobj(response, out)
        if digest(tmp) != expected:
            raise ValueError(f"下载校验失败 {path.name}")
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    for entry in json.loads((ROOT / "manifest.json").read_text())["models"]:
        if entry["status"] == "pending":
            print(f"{entry['id']} 尚待 {entry['milestone']} 接入")
            continue
        ensure(entry, ROOT, args.check)
        print(f"已校验 {entry['path']}")
