"""Create the portable offline ASR data pack without executables or personal data."""
from pathlib import Path
import hashlib,json,sys,zipfile
root=Path(__file__).resolve().parents[1]
out=Path(sys.argv[1])
items=[m for m in json.loads((root/'models/manifest.json').read_text())['models'] if m['path'].startswith('zipformer/') or m['path']=='silero_vad.onnx']
assert len(items)==5
with zipfile.ZipFile(out,'w',compression=zipfile.ZIP_DEFLATED,compresslevel=2) as archive:
    for item in items:
        path='models/'+item['path']
        data=(root/path).read_bytes()
        if hashlib.sha256(data).hexdigest()!=item['sha256']:raise ValueError(path)
        archive.writestr(path,data)
    archive.writestr('SOURCES.json',json.dumps(items,indent=2,ensure_ascii=False))
    archive.write(root/'LICENSE','LICENSE-Apache-2.0')
    archive.write(root/'models/LICENSE-Silero','LICENSE-Silero')
    archive.writestr('README.txt','CheersAI Note · Windows / macOS / Linux\n解压至独立目录。在设置 → 核心插件中选择包含 models 的上一级目录。\nExtract and select the parent of models. Zipformer bilingual ASR by k2-fsa contributors and Silero VAD. Files unchanged. See SOURCES.json and licenses.\n')
print(hashlib.sha256(out.read_bytes()).hexdigest(),out.name)
