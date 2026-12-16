"""Validate brand inputs and Tauri output. No placeholder fallback."""
import hashlib
from pathlib import Path
import struct
import sys

root = Path(__file__).resolve().parents[1] / "packages/platform/desktop"
icons = root / "src-tauri/icons"
def require(ok, reason):
    if not ok:
        raise SystemExit("Brand check failed: " + reason)

def check():
    for name, expected in {
        "cheersai-master.png": "525ed2c70832849d125ff859cbdc4900639726588ccb816b6152e9fd11b3b79d",
        "cheersai-logo.png": "2a56efa82fcb95bc3ddda5185fcceaa47f31a419a6154d8fdaba8aeb112c8a33",
    }.items():
        require(hashlib.sha256((root/"src/assets"/name).read_bytes()).hexdigest()==expected,name)
    if "--check" not in sys.argv:
        return
    for file in ("icon.icns","icon.png","128x128@2x.png","32x32.png","128x128.png"):
        require((icons/file).stat().st_size > 0, file)
    data = (icons/"icon.ico").read_bytes()
    reserved, kind, count = struct.unpack_from("<HHH",data)
    require((reserved,kind)==(0,1),"invalid ICO")
    sizes=set()
    for i in range(count):
        w,h,_,_,_,bits,length,offset=struct.unpack_from("<BBBBHHII",data,6+16*i)
        require(w==h and bits==32 and length and offset+length<=len(data),"invalid entry")
        sizes.add(w or 256)
    require({16,24,32,48,64,256}<=sizes,"missing sizes")
    print("CheersAI brand verified",sorted(sizes))
if __name__=="__main__":
    check()
