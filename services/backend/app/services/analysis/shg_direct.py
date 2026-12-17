"""A selected stain region is one network input, independent of TIFF encoding."""
from collections import defaultdict
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
from PIL import Image

from .semantic_grid import partitions


def boxes(plan):
    w, h = plan["width"], plan["height"]
    step, count = plan["chunk_size"], plan["partition_count"]
    if count == plan["chunks"]:
        for y in range(0, h, step):
            for x in range(0, w, step):
                yield x, y, min(step, w-x), min(step, h-y)
    else:
        yield from partitions(w, h, count)


def predict_one(model, rgb, device):
    """SHGGenerator is fully convolutional with six stride-two encoder stages."""
    import torch
    h, w = rgb.shape[:2]
    if not (0 < min(h,w) and max(h,w) <= 2032):
        raise ValueError("SHG 分片超出整块推理上限")
    if max(h,w) < 128:
        scale = 128 / max(h,w)
        rgb = np.asarray(Image.fromarray(rgb).resize(
            (max(1,round(w*scale)), max(1,round(h*scale))), Image.Resampling.BILINEAR))
    rh, rw = rgb.shape[:2]
    height, width = [max(128, (v+63)//64*64) for v in (rh,rw)]
    top, left = (height-rh)//2, (width-rw)//2
    padded = np.pad(rgb, ((top,height-rh-top),(left,width-rw-left),(0,0)),
                    mode="reflect" if min(rh,rw)>1 else "edge")
    with torch.inference_mode():
        tensor = torch.from_numpy(padded).to(device).permute(2,0,1).unsqueeze(0).float().div_(255)
        prediction = model(tensor)
        if tuple(prediction.shape) != (1,1,height,width):
            raise RuntimeError("SHG 单片推理返回尺寸异常")
        output = prediction[0,0,top:top+rh,left:left+rw].float().cpu().numpy()
    if not np.isfinite(output).all():
        raise RuntimeError("SHG 单片推理包含无效值")
    if (rh,rw) != (h,w):
        output = np.asarray(Image.fromarray(output).resize((w,h), Image.Resampling.BOX))
    return output, [width,height]


class DirectInputs:
    """Feed each complete rectangle once. Only its prediction can span TIFF tiles."""
    def __init__(self, ctx, plan, reader, model):
        self.ctx, self.plan, self.reader, self.model = ctx, plan, reader, model
        self.step = step = plan['chunk_size']
        self.cols = (plan['width']+step-1)//step
        self.regions = list(boxes(plan))
        self.members = defaultdict(list)
        self.last = {}
        self.trace = {}
        self.calls = 0
        for i,(x,y,w,h) in enumerate(self.regions):
            for row in range(y//step,(y+h-1)//step+1):
                for col in range(x//step,(x+w-1)//step+1):
                    index = row*self.cols+col
                    self.members[index].append(i)
                    self.last[i] = index

    def __enter__(self):
        self.temp = TemporaryDirectory(dir=self.ctx.artifact_dir)
        self.ctx.report('compute',0,len(self.regions))
        return self

    def __exit__(self,*args):
        self.temp.cleanup()

    def record(self, i, shape):
        x,y,w,h = self.regions[i]
        ds = self.plan['downsample']
        self.trace[i] = dict(index=i, input_size=shape, output_xywh=[x,y,w,h],
                             source_xyxy=[x*ds,y*ds,min((x+w)*ds,self.ctx.width0),
                                          min((y+h)*ds,self.ctx.height0)],
                             restored=shape is None)
        self.ctx.report('compute',len(self.trace),len(self.regions))

    def restored(self, index):
        # A partially restored region is processed once on its first missing tile.
        for i in self.members[index]:
            if self.last[i] == index and i not in self.trace:
                self.record(i,None)

    def predict(self,index,*args):
        step = self.step
        left, top = index%self.cols*step, index//self.cols*step
        right, bottom = min(left+step,self.plan['width']), min(top+step,self.plan['height'])
        her2 = self.plan.get('kind') == 'virtual_her2'
        channels = (3,) if her2 else ()
        tile = np.empty((bottom-top,right-left,*channels),dtype=np.uint8 if her2 else np.float32)
        filled = 0
        for i in self.members[index]:
            if self.ctx.cancelled():
                raise RuntimeError('CANCELLED')
            x,y,w,h = self.regions[i]
            spill = Path(self.temp.name)/str(i)
            if i in self.trace:
                output = np.fromfile(spill,dtype=tile.dtype).reshape(h,w,*channels)
                if self.last[i] == index:
                    spill.unlink()
            else:
                image = self.reader.read_region(x,y,w,h,0)[...,:3]
                if image.shape != (h,w,3):
                    raise RuntimeError("染色分片读取不完整")
                if her2:
                    from .virtual_stain import predict as predict_her2
                    output = predict_her2(self.model, image, self.ctx.device)
                    shape = [(d+31)//32*32 for d in (w,h)]
                else:
                    output, shape = predict_one(self.model,image,self.ctx.device)
                self.calls += 1
                if self.last[i] != index:
                    output.tofile(spill)
                self.record(i,shape)
            l,t,r,b = max(left,x),max(top,y),min(right,x+w),min(bottom,y+h)
            tile[t-top:b-top,l-left:r-left] = output[t-y:b-y,l-x:r-x]
            filled += (r-l)*(b-t)
        if filled != (bottom-top)*(right-left):
            raise RuntimeError('染色分片拼接不完整')
        return tile
