"""A paired-image feature pyramid for pixel-level xBD damage segmentation."""

from functools import lru_cache

import torch
from torch import nn
from torch.nn import functional as F


SEGMENT_CHECKPOINT = "xbd-segment.pt"
SEGMENT_METRICS = "xbd-segment-results.json"
BACKGROUND, INTACT, DAMAGED = range(3)
IGNORE = 255


def conv(in_channels, out_channels, kernel=3):
    return nn.Sequential(
        nn.Conv2d(in_channels, out_channels, kernel, padding=kernel // 2, bias=False),
        nn.BatchNorm2d(out_channels),
        nn.SiLU(inplace=True),
    )


class DamageSegmenter(nn.Module):
    """Predict background, intact building, or damaged building at each pixel."""

    def __init__(self, pretrained=False):
        super().__init__()
        from torchvision.models import mobilenet_v3_large

        weights = "DEFAULT" if pretrained else None
        self.encoder = mobilenet_v3_large(weights=weights).features[:13]
        channels = (24, 32, 48, 64)
        self.fuse = nn.ModuleList(conv(3 * source, target, 1)
                                  for source, target in zip((16, 24, 40, 112), channels))
        self.decode = nn.ModuleList(
            nn.Sequential(conv(low + high, low, 1), conv(low, low))
            for low, high in zip(channels, channels[1:])
        )
        self.classifier = nn.Sequential(nn.Conv2d(channels[0], 12, 1), nn.PixelShuffle(2))
        self.register_buffer("mean", torch.tensor([.485, .456, .406])[None, :, None, None])
        self.register_buffer("std", torch.tensor([.229, .224, .225])[None, :, None, None])

    def forward(self, pair):
        height, width = pair.shape[1:3]
        before, after = pair.permute(0, 3, 1, 2).float().div(255).split(3, dim=1)
        encoded = (torch.cat((before, after)) - self.mean) / self.std
        pyramid = []
        for stage, module in enumerate(self.encoder):
            encoded = module(encoded)
            if stage in (1, 3, 6, 12):
                pre, post = encoded.chunk(2)
                merged = torch.cat((pre, post, (post - pre).abs()), dim=1)
                pyramid.append(self.fuse[len(pyramid)](merged))
        decoded = pyramid[-1]
        for feature, decoder in zip(reversed(pyramid[:-1]), reversed(self.decode)):
            upsampled = F.interpolate(decoded, size=feature.shape[-2:], mode="bilinear", align_corners=False)
            decoded = decoder(torch.cat((feature, upsampled), dim=1))
        return self.classifier(decoded)[..., :height, :width]


@torch.inference_mode()
def damage_mask(model, pair, threshold):
    """Return the damaged-building pixel mask at the input image resolution."""
    return model(pair).float().softmax(dim=1)[:, DAMAGED] >= threshold


@lru_cache(maxsize=1)
def load_segmenter(path, modified):
    checkpoint = torch.load(path, map_location="cpu", weights_only=True)
    if checkpoint.get("version") != 1 or not 0 < checkpoint["threshold"] < 1:
        raise ValueError("The installed damage segmentation checkpoint has an unsupported format.")
    model = DamageSegmenter()
    model.load_state_dict(checkpoint["state"])
    return model.eval().to(memory_format=torch.channels_last), float(checkpoint["threshold"])
