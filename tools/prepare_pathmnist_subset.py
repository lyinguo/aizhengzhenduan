"""Derive complete PNG samples from official NPZ ranges without relabeling splits.

Full-NPZ MD5 is deliberately NOT claimed for partial reads. Labels are read in
full with ZIP CRC validation; image NPY prefixes are explicitly recorded.
"""
import io,json,hashlib,struct,time,urllib.request,zipfile
from pathlib import Path
import numpy as np
from PIL import Image

URL='https://zenodo.org/records/10519652/files/pathmnist.npz?download=1'
SIZE=205615438
LABELS=['adipose','background','debris','lymphocytes','mucus','smooth muscle','normal colon mucosa','cancer-associated stroma','colorectal adenocarcinoma epithelium']

PLUS_URL = URL.replace('pathmnist.npz', 'pathmnist_224.npz')
PLUS_SIZE = 12629854322
PLUS_MD5 = '2c51a510bcdc9cf8ddb2af93af1eadec'


def read_range(url, start, stop, total):
    request = urllib.request.Request(url, headers={'Range': f'bytes={start}-{stop}'})
    for attempt in range(5):
        try:
            with urllib.request.urlopen(request, timeout=45) as response:
                if response.headers.get('Content-Range') != f'bytes {start}-{stop}/{total}':
                    raise ValueError('Incorrect source range')
                data = response.read()
                if len(data) != stop-start+1:
                    raise OSError('Incomplete source range')
                return data
        except OSError:
            if attempt == 4:
                raise
            time.sleep(4*(attempt+1))


class RangeFile(io.RawIOBase):
    def __init__(self,cache=None,side=28):
        self.position=0
        self.cache=Path(cache) if cache else None
        self.ranges=[]
        self.url,self.size=(PLUS_URL,PLUS_SIZE) if side==224 else (URL,SIZE)
        self.block_size=1048576 if side==224 else 65536
    def seekable(self):return True
    def readable(self):return True
    def tell(self):return self.position
    def seek(self,offset,whence=0):
        self.position=offset if whence==0 else self.position+offset if whence==1 else self.size+offset
        return self.position
    def read(self,size=-1):
        size=self.size-self.position if size<0 else min(size,self.size-self.position)
        if not size:return b''
        begin=self.position;end=begin+size-1;parts=[]
        while self.position<=end:
            stop=min(end,self.position+self.block_size-1)
            block=self.position//1048576*1048576
            cached=self.cache/str(block) if self.cache else None
            if cached and cached.is_file() and stop<block+cached.stat().st_size:
                with cached.open('rb') as f:f.seek(self.position-block);data=f.read(stop-self.position+1)
            else:
                data=read_range(self.url,self.position,stop,self.size)
            if len(data)!=stop-self.position+1:raise RuntimeError('Incomplete source range')
            self.ranges.append({'start':self.position,'end':stop,'sha256':hashlib.sha256(data).hexdigest()})
            self.position=stop+1;parts.append(data)
        return b''.join(parts)

def prepare(output,count=360,cache=None,side=28):
    if side not in (28,224) or count < 1 or (side==224 and cache):
        raise ValueError("224 px requires official ranges without the legacy 28 px cache")
    source=RangeFile(cache,side);records=[]
    with zipfile.ZipFile(source) as remote,zipfile.ZipFile(output,'w',zipfile.ZIP_DEFLATED) as target:
        for split in ('train','val','test'):
            with remote.open(split+'_labels.npy') as stream:labels=np.load(io.BytesIO(stream.read()),allow_pickle=False).ravel()
            with remote.open(split+'_images.npy') as stream:
                version=np.lib.format.read_magic(stream)
                shape,fortran,dtype=(np.lib.format.read_array_header_1_0 if version==(1,0) else np.lib.format.read_array_header_2_0)(stream)
                assert not fortran and shape[1:]==(side,side,3) and dtype==np.dtype('uint8')
                if len(labels)!=shape[0] or not np.isin(labels,range(len(LABELS))).all():
                    raise ValueError('Label count or category mismatch')
                n=min(count,shape[0]);raw=stream.read(n*side*side*3)
                if len(raw)!=n*side*side*3:raise ValueError('Incomplete images')
                images=np.frombuffer(raw,dtype=np.uint8).reshape(n,side,side,3)
            for index,image in enumerate(images):
                path=f'{split}/{index}.png';buffer=io.BytesIO();Image.fromarray(image).save(buffer,format='PNG');data=buffer.getvalue();target.writestr(path,data)
                records.append({'image':path,'label':LABELS[int(labels[index])],'split':split,'group_id':f'official-{split}-sample-{index}',
                    'sha256':hashlib.sha256(data).hexdigest(),'source_index':index})
            print(json.dumps({'split':split,'complete_images':n,'classes':len(set(labels[:n].tolist()))}),flush=True)
        provenance={'source':source.url,'license':'CC BY 4.0','official_full_npz_md5_expected':PLUS_MD5 if side==224 else 'a8b06965200029087d5bd730944a56c1','full_npz_md5_verified':False,
            'read_method':'official HTTPS byte ranges; complete image prefixes and full labels with ZIP CRC','source_groups':'official split/sample IDs; patient independence not verified','synthetic':False,'ranges':source.ranges}
        target.writestr('manifest.json',json.dumps({'samples':records,'provenance':provenance},ensure_ascii=False))
    return {'samples':len(records),'bytes':Path(output).stat().st_size,'sha256':hashlib.sha256(Path(output).read_bytes()).hexdigest()}

if __name__=='__main__':
    import argparse
    p=argparse.ArgumentParser();p.add_argument('output');p.add_argument('--count',type=int,default=360);p.add_argument('--cache')
    p.add_argument('--side',type=int,choices=[28,224],default=28)
    args=p.parse_args();print(json.dumps(prepare(args.output,args.count,args.cache,args.side)),flush=True)
