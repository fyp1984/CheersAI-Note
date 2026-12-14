import hashlib,json,math,os,subprocess,wave,array
from pathlib import Path
q=Path(__file__).resolve().parent
os.chdir(q.parents[1])
case=json.loads(Path('tests/fixtures/streaming-zh.json').read_text())
def sha(p):
    h=hashlib.sha256()
    with p.open('rb') as f:
        for b in iter(lambda:f.read(1048576),b''): h.update(b)
    return h.hexdigest()
assert sha(q/'public.wav')==case['sha256']
for item in json.loads(Path('models/manifest.json').read_text())['models']:
    p=Path('models')/item['path']
    if str(p).startswith('models/embedding'): continue
    assert sha(p)==item["sha256"],p; print(p,"SHA OK")
def read(p,rate=16000):
    with wave.open(str(p)) as w:
        assert w.getparams()[:3]==(1,2,rate)
        return w.readframes(w.getnframes())
def run(data,rate):
    (q/'master.pcm').write_bytes(data)
    out=subprocess.check_output([q/'lane',str(rate)],text=True)
    assert read(q/'export.wav',rate)==data
    s=array.array('h',data)
    rms=math.sqrt(sum(x*x for x in s)/len(s))
    print(rate,len(s)/rate,'s RMS dBFS',round(20*math.log10(rms/32768),2),'peak',max(map(abs,s)),'rail',sum(abs(x)>=32767 for x in s),'WAV exact',out)
    rows=[line.split(' ',2) for line in out.splitlines()]
    assert rows and all(1370<=int(a)<int(b) for a,b,_ in rows)
    return rows
pub=run(read(q/'public.wav'),16000)
assert all(x in ''.join(r[2] for r in pub) for x in case['expected_fragments'])
a,b=[read(q/(x+'.wav')) for x in 'ab']
pcm=a+bytes(32000)+b+bytes(16000)
print('second section ms',len(a)/32+1000)
failures=0
for rate in (16000,48000):
    data=pcm if rate==16000 else subprocess.check_output(['ffmpeg','-v','error','-f','s16le','-ar','16000','-i','-','-ar',str(rate),'-f','s16le','-'],input=pcm)
    rows=run(data,rate)
    print('split count',len(rows),'exact text',''.join(r[2] for r in rows)=='今天上午我们讨论项目进度明天下午三点开会')
    assert len(rows)==2 and abs(int(rows[1][0])-1370-(len(a)/32+1000))<200
    assert not any(abs(x)>=32767 for x in array.array('h',data))
    if ''.join(r[2] for r in rows)!='今天上午我们讨论项目进度明天下午三点开会': failures+=1
raise SystemExit(bool(failures))
