"""Embedded by diarize.rs. Read decrypted mono S16LE only from the stdin pipe."""
import math
import json
from pathlib import Path
import sys


def decode(source, hz, count):
    import av
    import numpy as np

    rate = 16000
    size = math.ceil(count * rate / hz)
    if size > 4 * 3600 * rate:
        raise OverflowError
    samples = np.zeros(size, dtype=np.float32)
    resampler = av.AudioResampler(format="flt", layout="mono", rate=rate)
    offset = 0
    while True:
        frame = None
        if count:
            n = min(count, 65536)
            raw = source.read(2 * n)
            if len(raw) != 2 * n:
                raise ValueError
            frame = av.AudioFrame.from_ndarray(
                np.frombuffer(raw, dtype="<i2")[None, :], format="s16", layout="mono")
            frame.sample_rate = hz
            count -= n
        for block in resampler.resample(frame):
            out = samples[offset:offset + block.samples]
            out[:] = block.to_ndarray()[0, :len(out)]
            offset += block.samples
        if frame is None:
            break
    return samples


def engine(root):
    import sherpa_onnx as s

    config = s.OfflineSpeakerDiarizationConfig(
        segmentation=s.OfflineSpeakerSegmentationModelConfig(
            pyannote=s.OfflineSpeakerSegmentationPyannoteModelConfig(
                model=str(root / "segmentation.onnx")), num_threads=2),
        embedding=s.SpeakerEmbeddingExtractorConfig(
            model=str(root / "embedding.onnx"), num_threads=2),
        clustering=s.FastClusteringConfig(num_clusters=-1, threshold=0.75),
    )
    if not config.validate():
        raise ValueError
    return s.OfflineSpeakerDiarization(config)


def timeline(turns, duration):
    speakers = {}
    for turn in sorted(turns, key=lambda x: x.start):
        start, end = max(0, turn.start), min(duration, turn.end)
        if start < end:
            yield dict(speaker=speakers.setdefault(turn.speaker, len(speakers)),
                       start=start, end=end)


def main():
    root = Path(sys.argv[1])
    sys.path.insert(0, str(root / "deps"))
    try:
        diarizer = engine(root)
        import av
        import numpy as np
    except Exception:
        return 2
    try:
        samples = decode(sys.stdin.buffer, int(sys.argv[2]), int(sys.argv[3]))
    except OverflowError:
        return 4
    except Exception:
        return 3
    turns = []
    if np.any(samples):
        result = diarizer.process(samples)
        turns = list(timeline(result.sort_by_start_time(), len(samples) / 16000))
    print(json.dumps(turns, allow_nan=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
