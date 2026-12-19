"""CPU inference for the xBD tile-level damage classifier."""
from base64 import b64decode, b64encode
from binascii import Error as Base64Error
from functools import lru_cache
from io import BytesIO
from threading import Lock
from time import perf_counter

import numpy as np
from PIL import Image, ImageOps, UnidentifiedImageError
import torch
from torch import nn
from torch.nn import functional as F

from vision.xbd_segment import SEGMENT_CHECKPOINT, damage_mask, load_segmenter


CHECKPOINT = "storm-classifier.pt"
ENCODER = "damage-binary-encoder"
MODEL_FILES = (CHECKPOINT, f"{ENCODER}/config.json", f"{ENCODER}/model.safetensors")
EXAMPLES = ("xbd-example-before.png", "xbd-example-after.png")
CROP_SIZE = 280
GRID = 20
TOKEN_WIDTH = 384
MEAN = torch.tensor([.485, .456, .406])[None, :, None, None]
STD = torch.tensor([.229, .224, .225])[None, :, None, None]
MAX_BYTES = 5 * 1024 * 1024
MAX_EDGE = 1024
CPU_LOCK = Lock()


def available(directory):
    return all((directory / name).is_file() for name in MODEL_FILES)


def decode(data):
    if not isinstance(data, str) or not data or len(data) > ((MAX_BYTES + 2) // 3) * 4:
        raise ValueError("Choose a PNG, JPEG or WebP image of up to 5 MB for each date.")
    try:
        raw = b64decode(data, validate=True)
        if len(raw) > MAX_BYTES:
            raise ValueError("Each image must be at most 5 MB.")
        with Image.open(BytesIO(raw), formats=("PNG", "JPEG", "WEBP")) as source:
            if min(source.size) < 128 or max(source.size) > MAX_EDGE:
                raise ValueError("Each image edge must be between 128 and 1,024 pixels.")
            if source.is_animated:
                raise ValueError("Choose a single-frame image for each date.")
            return ImageOps.exif_transpose(source).convert("RGB")
    except (Base64Error, UnidentifiedImageError, OSError, Image.DecompressionBombError) as exc:
        raise ValueError("One of the files could not be read as a PNG, JPEG or WebP image.") from exc


class StormNet(nn.Module):
    """Spatially pool local damage features into a single tile logit."""

    def __init__(self, width=96, dropout=.25, context=True):
        super().__init__()
        self.project = nn.Sequential(nn.Linear(TOKEN_WIDTH * 4, width), nn.LayerNorm(width), nn.GELU(),
                                     nn.Dropout(dropout))
        self.spatial = nn.Sequential(
            nn.Conv2d(width, width, 3, padding=1, groups=width), nn.Conv2d(width, width, 1),
            nn.GroupNorm(8, width), nn.GELU()
        ) if context else None
        self.local = nn.Conv2d(width, 3, 1)
        self.scene = nn.Sequential(nn.Linear(width * 2 + 9, 64), nn.LayerNorm(64), nn.GELU(),
                                   nn.Dropout(dropout), nn.Linear(64, 1))

    def forward(self, features):
        base = self.project(features).permute(0, 3, 1, 2)
        if self.spatial is not None:
            base = base + self.spatial(base)
        scores = self.local(base).float().flatten(2)
        peaks = scores.topk(10, dim=2).values
        spatial = torch.cat((peaks[:, :, 0], peaks.mean(2), scores.mean(2)), dim=1)
        pooled = torch.cat((base.mean((2, 3)), base.flatten(2).topk(5, dim=2).values.mean(2), spatial), dim=1)
        return self.scene(pooled).flatten().float() + .25 * peaks[:, 1, :3].mean(1)


@lru_cache(maxsize=1)
def load(directory, modified):
    from transformers import AutoModel

    data = torch.load(directory / CHECKPOINT, map_location="cpu", weights_only=True)
    threshold = float(data["threshold"])
    if not 0 < threshold < 1 or not data["members"]:
        raise ValueError("The installed xBD tile classifier has an invalid threshold or no model weights.")

    encoder = AutoModel.from_pretrained(directory / ENCODER, local_files_only=True).eval()
    members = []
    parameters = sum(p.numel() for p in encoder.parameters())
    for entry in data["members"]:
        model = StormNet(**entry["config"])
        model.load_state_dict(entry["state"])
        members.append((model.eval(), entry["mean"], entry["scale"]))
        parameters += sum(p.numel() for p in model.parameters())
    return encoder, members, threshold, parameters


def encode_pair(encoder, images):
    import cv2

    width, height = images[0].size
    crops = []
    for image in images:
        rgb = np.asarray(image)
        for row in range(2):
            for col in range(2):
                crop = rgb[row * height // 2:(row + 1) * height // 2, col * width // 2:(col + 1) * width // 2]
                crops.append(cv2.resize(crop, (CROP_SIZE, CROP_SIZE), interpolation=cv2.INTER_AREA))
    pixels = torch.from_numpy(np.stack(crops)).permute(0, 3, 1, 2).float() / 255
    hidden = encoder(pixel_values=(pixels - MEAN) / STD).last_hidden_state[:, 1:].float()
    # Reassemble the quadrants, grouping four neighboring tokens per spatial cell.
    tokens = F.normalize(hidden, dim=-1).reshape(2, 2, 2, 10, 2, 10, 2, TOKEN_WIDTH)
    before, after = tokens.permute(0, 1, 3, 2, 5, 4, 6, 7).reshape(2, GRID, GRID, 4, TOKEN_WIDTH)
    change = (after - before).abs()
    features = torch.cat((before.mean(2), after.mean(2), change.mean(2), change.amax(2)), dim=-1)
    # The exported head was evaluated on float16 features converted back to float32 for normalization.
    return features[None].half().float()


def segment_pair(images, path):
    model, threshold = load_segmenter(path, path.stat().st_mtime_ns)
    pair = torch.from_numpy(np.concatenate([np.asarray(image) for image in images], axis=-1))[None]
    start = perf_counter()
    mask = damage_mask(model, pair, threshold)[0].numpy()
    elapsed = (perf_counter() - start) * 1000
    rgba = np.zeros((*mask.shape, 4), dtype=np.uint8)
    rgba[mask] = (255, 115, 78, 168)
    png = BytesIO()
    Image.fromarray(rgba).save(png, format="PNG")
    return dict(overlay=b64encode(png.getvalue()).decode("ascii"), pixels=int(mask.sum()),
                fraction=float(mask.mean()), threshold=threshold, latency=elapsed)


def assess_pair(images, directory, modified, segment_path, example):
    if images[0].size != images[1].size:
        raise ValueError("Before and after images must have identical pixel dimensions and be aligned.")

    encoder, members, threshold, parameters = load(directory, modified)
    start = perf_counter()
    features = encode_pair(encoder, images)
    scores = [model(((features - mean) / scale).clamp(-6, 6)).sigmoid() for model, mean, scale in members]
    score = torch.stack(scores).mean().item()
    elapsed = (perf_counter() - start) * 1000

    damaged = score >= threshold
    decision = "Damage detected" if damaged else "No damage detected"
    result = dict(damaged=damaged, decision=decision, score=score, threshold=threshold, dimensions=images[0].size)
    trace = dict(result, model="damage", file=CHECKPOINT, parameters=parameters, latency=elapsed,
                 example=example, size=CROP_SIZE)
    if segment_path.is_file():
        segmentation = segment_pair(images, segment_path)
        result["segmentation"] = segmentation
        trace["segmentation"] = {name: value for name, value in segmentation.items() if name != "overlay"}
    return dict(result=result, trace=trace)


@lru_cache(maxsize=1)
def assess_example(directory, examples, modified, segment_revision, image_revision):
    images = [decode(b64encode((examples / name).read_bytes()).decode("ascii")) for name in EXAMPLES]
    return assess_pair(images, directory, modified, directory / SEGMENT_CHECKPOINT, example=True)


@torch.inference_mode()
def assess(data, directory, examples):
    if not available(directory):
        raise ValueError("The xBD tile classifier or its encoder is missing.")
    example = data.get("example") is True
    if not example:
        images = [decode(data.get(key)) for key in ("before", "after")]

    with CPU_LOCK:
        torch.set_num_threads(min(4, torch.get_num_threads()))
        modified = tuple((directory / name).stat().st_mtime_ns for name in MODEL_FILES)
        segment_path = directory / SEGMENT_CHECKPOINT
        if not example:
            return assess_pair(images, directory, modified, segment_path, example=False)
        example_paths = [examples / name for name in EXAMPLES]
        if not all(path.is_file() for path in example_paths):
            raise ValueError("The xBD example pair is unavailable.")
        image_revision = tuple(path.stat().st_mtime_ns for path in example_paths)
        segment_revision = segment_path.stat().st_mtime_ns if segment_path.is_file() else None
        hits = assess_example.cache_info().hits
        response = assess_example(directory, examples, modified, segment_revision, image_revision)
        return dict(result=response["result"],
                    trace={**response["trace"], "cached_example": assess_example.cache_info().hits > hits})
