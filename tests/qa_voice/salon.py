"""Run from repo root on macOS. Pass compiled robust.rs probes in comparison order."""
import array
import pathlib
import struct
import subprocess
import sys
import tempfile
import wave

sentences = [
    "今天请大家讲讲沙龙的主题以及接下来的活动安排",
    "欢迎大家来到今天的沙龙我们先请现场的嘉宾讲讲自己的创业经历",
    "大家好好想想再说说自己的看法谢谢大家",
    "我们今天要讨论人工智能如何帮助企业提高工作效率",
]


def distance(a, b):
    row = list(range(len(b) + 1))
    for x in a:
        nxt = [row[0] + 1]
        for j, y in enumerate(b):
            nxt.append(min(row[j] + (x != y), row[j+1] + 1, nxt[-1] + 1))
        row = nxt
    return row[-1]


cases = [(speed, s) for speed in (155, 215) for s in sentences]
cases.append((165, "".join(sentences * 2)))
payload = bytearray()
with tempfile.TemporaryDirectory() as tmp:
    path = pathlib.Path(tmp) / "speech.wav"
    for speed, s in cases:
        subprocess.run(["say", "-v", "Tingting", "-r", str(speed), "-o", str(path),
                        "--data-format=LEI16@16000", s], check=True)
        with wave.open(str(path)) as wav:
            assert (wav.getnchannels(), wav.getsampwidth(), wav.getframerate()) == (1, 2, 16000)
            pcm = array.array("h", wav.readframes(wav.getnframes()))
        data = array.array("f", (x / 32768 for x in pcm)).tobytes()
        payload.extend(struct.pack("<I", len(data)) + data)

for probe in sys.argv[1:]:
    lines = subprocess.check_output([probe, "16000"], input=payload).decode().splitlines()
    assert len(lines) == len(cases)
    errors = total = 0
    for (speed, ref), hyp in zip(cases, lines):
        n = distance(ref, "".join(hyp.split()))
        print(speed, n, hyp)
        total += len(ref)
        errors += n
    print(probe, errors, total, f"CER {errors/total:.2%}")
