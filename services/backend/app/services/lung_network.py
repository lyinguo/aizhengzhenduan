"""Trainable dense lung-tissue model. ResNet18 encoder + spatial U-Net decoder.

This is an independently trained research baseline, not the WISH checkpoint.
Training requires actual pixel masks; inference never invents masks from labels.
"""
import torch
from torch import nn
from torch.nn import functional as F
from torchvision.models import resnet18, ResNet18_Weights

ARCHITECTURE = "lamina-lung-resnet18-unet-v1"
LABELS = ["tumor", "tumor-associated stroma", "normal lung tissue", "background"]


class Decoder(nn.Module):
    def __init__(self, inputs, outputs):
        super().__init__()
        self.conv = nn.Sequential(nn.Conv2d(inputs, outputs, 3, padding=1, bias=False),
            nn.GroupNorm(8, outputs), nn.ReLU(), nn.Conv2d(outputs, outputs, 3, padding=1, bias=False),
            nn.GroupNorm(8, outputs), nn.ReLU())

    def forward(self, image, skip):
        image = F.interpolate(image, size=skip.shape[-2:], mode="bilinear", align_corners=False)
        return self.conv(torch.cat([image, skip], 1))


class LungUNet(nn.Module):
    def __init__(self, pretrained=False):
        super().__init__()
        from app.services.model_zoo import local_backbone
        encoder = local_backbone(resnet18, ResNet18_Weights.IMAGENET1K_V1 if pretrained else None)
        self.stem = nn.Sequential(encoder.conv1, encoder.bn1, encoder.relu)
        self.pool = encoder.maxpool
        self.encoder1, self.encoder2 = encoder.layer1, encoder.layer2
        self.encoder3, self.encoder4 = encoder.layer3, encoder.layer4
        self.decoder4 = Decoder(512 + 256, 128)
        self.decoder3 = Decoder(128 + 128, 64)
        self.decoder2 = Decoder(64 + 64, 32)
        self.decoder1 = Decoder(32 + 64, 32)
        self.head = nn.Conv2d(32, 4, 1)
        self.register_buffer("input_mean", torch.tensor([.485, .456, .406]).reshape(1, 3, 1, 1))
        self.register_buffer("input_std", torch.tensor([.229, .224, .225]).reshape(1, 3, 1, 1))

    def forward(self, image, *, feature_downsample=1):
        size = image.shape[-2:]
        if feature_downsample != 1 and (self.training or feature_downsample not in (2, 4)
                or tuple(size) != (128 * feature_downsample,) * 2):
            raise ValueError("动态特征下采样仅适用于匹配窗口的推理")
        f0 = self.stem((image - self.input_mean) / self.input_std)
        if feature_downsample != 1:
            # Pool learned stem responses, not RGB pixels or predicted class IDs.
            # Deeper blocks receive the same spatial shape as during training.
            f0 = F.avg_pool2d(f0, kernel_size=feature_downsample, stride=feature_downsample)
        f1 = self.encoder1(self.pool(f0))
        f2 = self.encoder2(f1)
        f3 = self.encoder3(f2)
        f4 = self.encoder4(f3)
        decoded = self.decoder1(self.decoder2(self.decoder3(self.decoder4(f4, f3), f2), f1), f0)
        return F.interpolate(self.head(decoded), size=size, mode="bilinear", align_corners=False)
