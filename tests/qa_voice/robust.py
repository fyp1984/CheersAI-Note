import array, hashlib, json, random, struct, subprocess
from pathlib import Path

q = Path("tests/qa_voice")
meta = json.loads(Path("tests/fixtures/streaming-zh.json").read_text())
assert hashlib.sha256((q/"public.wav").read_bytes()).hexdigest() == meta["sha256"]

def distance(a,b):
    row = list(range(len(b)+1))
    for i,x in enumerate(a,1):
        prev,row = row,[i]
        for j,y in enumerate(b,1):
            row.append(min(prev[j]+1,row[-1]+1,prev[j-1]+(x!=y)))
    return row[-1]

def read(name):
    return array.array("f",subprocess.check_output([
        "ffmpeg","-loglevel","error","-i",str(q/name),"-ar",str(rate),"-f","f32le","-"]))

errors = chars = hits = total = emitted = speech = false = negative = 0
for rate in (16000,8000,44100,48000):
    proc = subprocess.Popen([q/"robust_bin",str(rate)],stdin=-1,stdout=-1)
    a,b,p = map(read,("a.wav","b.wav","public.wav"))
    z = array.array("f",[0])*rate
    ref = "今天上午我们讨论项目进度明天下午三点开会"
    for name,x,gold in [("pair",a+z+b,ref),("public",p,None),("repeat",b*3,ref[12:]*3),("silent",z*4,"")]:
        rng = random.Random(42)
        noise = array.array("f",(rng.gauss(0,1) for _ in x))
        rms = (sum(v*v for v in x)/len(x))**0.5
        cases = [(1,0),(.01,0),(.001,0),(2,0),(1,rms*.1),(1,rms*.31623)] if name in ("pair","public") else [(1,0),(1,.02)]
        for gain,sigma in cases:
            buf = array.array("f",(max(-1,min(1,v*gain+n*sigma)) for v,n in zip(x,noise))).tobytes()
            proc.stdin.write(struct.pack("<I",len(buf))+buf)
            proc.stdin.flush()
            line = proc.stdout.readline()
            assert line
            text = line.decode().strip()
            if gold != "":
                emitted += bool(text)
                speech += 1
            if gold:
                score = distance(gold,text)
                errors += score
                chars += len(gold)
            elif gold is None:
                score = sum(k in text.upper() for k in meta["expected_fragments"])
                hits += score
                total += len(meta["expected_fragments"])
            else:
                score = int(bool(text))
                false += score
                negative += 1
            print(rate,name,gain,round(sigma,5),score,text,flush=True)
    proc.stdin.close()
    assert proc.wait()==0
print(f"CER {errors}/{chars} public {hits}/{total} output {emitted}/{speech} false {false}/{negative}")
