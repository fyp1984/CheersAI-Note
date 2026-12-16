"""Compare actual PE icon resources with the Tauri-generated ICO."""
import sys
from pathlib import Path
import pefile
from gen_icons import icons, require, struct

def images(path):
    pe=pefile.PE(str(path),fast_load=True)
    try:
        pe.parse_data_directories(directories=[pefile.DIRECTORY_ENTRY['IMAGE_DIRECTORY_ENTRY_RESOURCE']])
        for entry in pe.DIRECTORY_ENTRY_RESOURCE.entries:
            if entry.id==3:
                for item in entry.directory.entries:
                    for lang in item.directory.entries:
                        resource=lang.data.struct
                        yield pe.get_data(resource.OffsetToData,resource.Size)
    finally:
        pe.close()

def verify(path):
    data=(icons/'icon.ico').read_bytes()
    expected={}
    for i in range(data[4]):
        width,_,_,_,_,_,size,pos=struct.unpack_from('<BBBBHHII',data,6+i*16)
        expected[data[pos:pos+size]]=width or 256
    matched={expected[b] for b in images(path) if b in expected}
    print(path.name,"matching CheersAI sizes",sorted(matched))
    require({16,32,48}<=matched,"wrong or missing app/installer icon")

if __name__=='__main__':
    require(len(sys.argv)>1,"no PE input")
    for file in sys.argv[1:]:
        verify(Path(file))
