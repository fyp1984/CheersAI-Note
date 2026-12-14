"""Google FLEURS, cmn_hans_cn test, CC-BY 4.0, first 10 WAVs in archive order."""
from pathlib import Path
import array, hashlib, json, math, random, struct, subprocess, sys, tarfile

q=Path(__file__).parent
cache=q/"realworld-temp"
version="70bb2e84b976b7e960aa89f1c648e09c59f894dd"
def fetch(name, rel, sha, options=()):
    p=cache/("hf-mirror.com."+name)
    if not p.is_file() or hashlib.sha256(p.read_bytes()).hexdigest()!=sha:
        for domain in ("huggingface.co","hf-mirror.com"):
            url=f"https://{domain}/datasets/google/fleurs/resolve/{version}/data/cmn_hans_cn/{rel}"
            result=subprocess.run(["curl","-fsSL","--max-time","80",*options,url,"-o",str(p)])
            if not result.returncode and hashlib.sha256(p.read_bytes()).hexdigest()==sha:
                break
        else: raise RuntimeError("Download failed or checksum changed")
    return p
def norm(text):
    return "".join(c for c in text.casefold() if c.isalnum())
def edits(a,b):
    row=list(range(len(b)+1))
    for i,c in enumerate(a):
        n=[i+1]
        for j,d in enumerate(b):
            n.append(min(n[-1]+1,row[j+1]+1,row[j]+(c!=d)))
        row=n
    return row[-1]
def wav(data):
    i=data.index(b"data")
    assert data[20:28]==struct.pack("<HHI",3,1,16000)
    return array.array("f",data[i+8:i+8+struct.unpack_from("<I",data,i+4)[0]])
tsv=fetch("tsv","test.tsv","5734461648f816181d7dab5fc79204b18c4b9bc2cd5138225b25c72d18385d21")
archive=fetch("tgz","audio/test.tar.gz","0e31a17c6ab1f69ca542b9e49d5556f6959924174382494f36be2294dd0bdca0",["-r","0-6291455"])
refs={r[1]:r for r in (l.split("\t") for l in tsv.read_text().splitlines())}
clips=[]
with tarfile.open(archive,"r|gz") as f:
    for item in f:
        if item.isfile():
            name=Path(item.name).name
            x=wav(f.extractfile(item).read())
            assert len(x)==int(refs[name][5])
            clips.append((name,x,norm(refs[name][3])))
        if len(clips)==10: break
assert len(clips)==10
print("FLEURS v",version,"seconds",sum(len(x) for _,x,_ in clips)/16000, "source hash",hashlib.sha256(Path("packages/core/src/asr/streaming.rs").read_bytes()).hexdigest())
proc=subprocess.Popen([sys.argv[1]],stdin=-1,stdout=-1)
def probe(x):
    buf=x.tobytes()
    proc.stdin.write(struct.pack("<I",len(buf))+buf)
    proc.stdin.flush()
    line=proc.stdout.readline().decode().strip()
    assert line
    partial,*blocks=line.split("\t")
    parts=[v.split(" ",3) for v in blocks]
    return [(int(a),int(b),int(c),s) for a,b,c,s in parts]
z=array.array("f",[0])*16000
rng=random.Random(42)
results=[]
for mode in ("clean","snr15","continuous"):
    tests=clips
    if mode=="continuous": tests=[("all",sum([x+z for _,x,_ in clips],array.array("f")),"".join(g for _,_,g in clips))]
    for name,x,gold in tests:
        if mode=="snr15":
            sigma=math.sqrt(sum(v*v for v in x)/len(x))/10**.75
            x=array.array("f",(max(-1,min(1,v+rng.gauss(0,sigma))) for v in x))
        parts=probe(x)
        hyp=norm("".join(s for _,_,_,s in parts))
        row=dict(mode=mode,name=name,chars=len(gold),errors=edits(gold,hyp),nonempty=bool(hyp),segments=len(parts),pcm=sum(c for _,_,c,_ in parts),ordered=all(a<=b[0] for a,b in zip([t[1] for t in parts],parts[1:])),spans=[v[:2] for v in parts])
        print(json.dumps(row))
        results.append(row)
    rows=[r for r in results if r["mode"]==mode]
    print(mode, {k:sum(r[k] for r in rows) for k in ("chars","errors","nonempty","segments","pcm","ordered")})
proc.stdin.close()
assert proc.wait()==0
assert all(r["segments"]==r["pcm"] and r["ordered"] and r["nonempty"] for r in results)
