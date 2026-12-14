"""Local WhisperX worker. Protocol uses UTF-8 metadata and little-endian mono PCM."""
import contextlib
import json
import math
import sys


def refine_pauses(words, audio):
    """CTC may allocate silence to a neighbouring token. Snap only to observed quiet intervals."""
    import numpy as np
    if not words:
        return
    frame = 160  # 10 ms at 16 kHz
    samples = audio[:len(audio) // frame * frame]
    if not len(samples):
        return
    energy = np.sqrt(np.mean(samples.reshape(-1, frame) ** 2, axis=1))
    # Cap the floor on noisy recordings so speech is never trimmed wholesale.
    floor = min(0.006, max(0.001, float(np.percentile(energy, 10)) * 2))
    edges = np.diff(np.r_[False, energy < floor, False].astype(int))
    gaps = [(int(a)*10, int(b)*10) for a, b in zip(np.where(edges == 1)[0], np.where(edges == -1)[0])
            if b - a >= 5]
    if gaps and gaps[0][0] == 0 and words[0]["start_ms"] <= gaps[0][1] < words[0]["end_ms"]:
        words[0]["start_ms"] = gaps[0][1]
    for left, right in zip(words, words[1:]):
        boundary = (left["end_ms"] + right["start_ms"]) / 2
        candidates = [(a,b) for a,b in gaps if left["start_ms"] < a and b < right["end_ms"]
                      and abs((a+b)/2 - boundary) <= 200]
        if candidates:
            a,b = min(candidates, key=lambda g:abs(sum(g)/2 - boundary))
            left["end_ms"], right["start_ms"] = a,b
    if gaps and gaps[-1][1] == len(energy)*10 and words[-1]["start_ms"] < gaps[-1][0] <= words[-1]["end_ms"]:
        words[-1]["end_ms"] = gaps[-1][0]


def main():
    # Library progress output must never enter the response stream.
    output = sys.stdout
    with contextlib.redirect_stdout(sys.stderr):
        import jieba
        import numpy as np
        import torch
        from whisperx.alignment import align, load_align_model

        torch.set_num_threads(2)
        model, meta = load_align_model("zh", "cpu", model_name=sys.argv[1])
        model.eval()
        stream = sys.stdin.buffer
        while line := stream.readline():
            header = json.loads(line)
            size = header["size"]
            if not 0 < size <= 2_000_000 or size % 2:
                raise ValueError("invalid PCM length")
            pcm = stream.read(size)
            if len(pcm) != size:
                return
            audio = np.frombuffer(pcm, dtype="<i2").astype("float32") / 32768
            text = header["text"]
            # Bad timestamps in one clip must not terminate the session worker.
            words = []
            try:
                with torch.inference_mode():
                    result = align([{"text": text, "start": 0, "end": len(audio) / 16000}],
                                   model, meta, audio, "cpu", return_char_alignments=True)
                chars = [c for seg in result["segments"] for c in seg.get("chars", [])
                         if not c["char"].isspace()]
                compact = "".join(text.split())
                if "".join(c["char"] for c in chars) == compact:
                    cursor = 0
                    for token, _, _ in jieba.tokenize(text):
                        if not token.strip():
                            continue
                        end = cursor + len("".join(token.split()))
                        span = chars[cursor:end]
                        cursor = end
                        if not all(math.isfinite(c[k]) for c in span for k in ("start", "end", "score")):
                            words = []
                            break
                        words.append({"text": token, "start_ms": round(span[0]["start"] * 1000),
                                      "end_ms": min(len(audio) // 16, round(span[-1]["end"] * 1000)),
                                      "confidence": min(c["score"] for c in span)})
                refine_pauses(words, audio)
            except (KeyError, TypeError, ValueError, IndexError, ZeroDivisionError, OverflowError):
                words = []
            print(json.dumps(words, allow_nan=False), file=output, flush=True)


if __name__ == "__main__":
    main()
