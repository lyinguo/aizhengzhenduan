"""Independent PyTorch interoperability adapter for the published SHG checkpoint.

No author source or weights are bundled. Tensor names are translated into this
adapter's modules and every tensor must load strictly. Published workflow:
https://github.com/uw-loci/he_shg_synth_workflow (research evaluation).
"""
import re

import torch
from torch import nn
from torch.nn import functional as F


class ResidualScale(nn.Module):
    def __init__(self, inputs, outputs, down=False, first=False):
        super().__init__()
        kernel, stride, padding = (4, 2, 1) if down else (3, 1, 1)
        activation = lambda: nn.LeakyReLU(.1) if down else nn.ReLU()
        layers = [nn.Conv2d(inputs, outputs, kernel, stride, padding),
                  nn.BatchNorm2d(outputs), activation(), nn.Conv2d(outputs, outputs, 1, bias=False)]
        if not first:
            layers.append(nn.BatchNorm2d(outputs))
        layers.append(activation())
        self.trunk = nn.Sequential(*layers)
        self.projection = nn.Conv2d(inputs, outputs, 2 if down else 1, 2 if down else 1, bias=False)

    def forward(self, image):
        return self.trunk(image) + self.projection(image)


class SHGGenerator(nn.Module):
    def __init__(self):
        super().__init__()
        channels = [3, 64, 128, 256, 512, 512, 512]
        self.encoder = nn.ModuleList(ResidualScale(a, b, down=True, first=i == 0)
                                     for i, (a, b) in enumerate(zip(channels, channels[1:])))
        self.bridges = nn.ModuleList(nn.Sequential(nn.Conv2d(c, c, 3, padding=1), nn.BatchNorm2d(c),
            nn.LeakyReLU(.1), nn.Conv2d(c, c, 1), nn.BatchNorm2d(c), nn.LeakyReLU(.1)) for c in channels[1:6])
        self.decoder = nn.ModuleList(ResidualScale(a, b) for a, b in
                                     [(512, 512), (1024, 512), (1024, 256), (512, 128), (256, 64)])
        self.output = nn.Sequential(nn.Conv2d(128, 4, 3, padding=1), nn.PixelShuffle(2), nn.Sigmoid())

    def forward(self, image):
        features = []
        for block in self.encoder:
            image = block(image)
            features.append(image)
        for index, block in enumerate(self.decoder):
            image = block(F.interpolate(image, scale_factor=2, mode="bilinear", align_corners=False))
            skip_index = 4 - index
            image = torch.cat((image, self.bridges[skip_index](features[skip_index])), dim=1)
        return self.output(image)


def translate_checkpoint(state):
    translated = {}
    for original, tensor in state.items():
        name = original.removeprefix("module.")
        match = re.fullmatch(r"(down|up|skip)([1-6])\.(model|side\.0|skip)\.(.+)", name)
        if match:
            group, number, part, tail = match.groups()
            prefix = {"down": "encoder", "up": "decoder", "skip": "bridges"}[group]
            section = "" if part == "skip" else ("trunk." if part == "model" else "projection.")
            name = f"{prefix}.{int(number) - 1}.{section}{tail}"
        elif name.startswith("final."):
            name = "output." + name[6:]
        else:
            raise RuntimeError("SHG 检查点包含未知张量：" + original)
        if name in translated:
            raise RuntimeError("SHG 检查点张量名称重复")
        translated[name] = tensor
    return translated
