"""Deployed network definitions and procedural image inputs."""
from itertools import product
import random

import numpy as np
from PIL import Image, ImageDraw, ImageEnhance, ImageFilter
import torch
from torch import nn
from torch.nn import functional as F

COLORS = {
    "green": "#59b06b", "white": "#f3eee5", "red": "#da525c",
    "blue": "#5089d9", "black": "#333344", "yellow": "#e8b951",
    "purple": "#925ed0", "orange": "#dc8144",
}
VOCAB = {word: i + 1 for i, word in enumerate((*COLORS, "jacket", "trousers", "shoes"))}


def tensor(image):
    return torch.from_numpy(np.array(image, dtype=np.float32) / 255).permute(2, 0, 1)


def sprite(attributes, seed, view=0):
    rng = random.Random(seed)
    image = Image.new("RGB", (64, 64), rng.choice(["#485563", "#70717e", "#615d6a", "#57665d", "#4e6170"]))
    draw = ImageDraw.Draw(image)
    for _ in range(14):
        x, y = rng.randrange(64), rng.randrange(64)
        draw.rectangle((x, y, x + rng.randint(2, 16), y + rng.randint(2, 10)),
                       fill=rng.choice(["#51596b", "#68757a", "#748179", "#565163", "#7f807b"]))
    x, y = 32 + rng.randint(-4, 4), 11 + rng.randint(-4, 3)
    jacket, trousers, shoes = (COLORS[key] for key in attributes)
    draw.ellipse((x - 16, y + 44, x + 16, y + 50), fill="#353745")
    draw.rounded_rectangle((x - 11, y + 28, x + 10, y + 44), 2, fill=trousers, outline="#242937")
    draw.line((x, y + 34, x, y + 44), fill="#303447", width=2)
    for offset in (-11, 2):
        draw.rounded_rectangle((x + offset, y + 44, x + offset + 9, y + 48), 2, fill=shoes, outline="#343647")
    w = 9 if view == 1 else 12
    draw.rounded_rectangle((x - w, y + 12, x + w, y + 31), 3, fill=jacket, outline="#343647")
    draw.line((x - w - 3, y + 15, x - w - 5, y + 30), fill=jacket, width=4)
    draw.line((x + w + 3, y + 15, x + w + 5, y + 29), fill=jacket, width=4)
    if view != 2:
        draw.line((x, y + 13, x, y + 27), fill="#303447", width=1)
    skin = rng.choice(["#9c6451", "#ba8468", "#dbad84", "#7b514c"])
    draw.ellipse((x - 6, y, x + 6, y + 13), fill=skin, outline="#353443")
    draw.arc((x - 6, y - 3, x + 6, y + 10), 180, 355, fill="#303147", width=4)
    if view != 2:
        draw.point((x + 2, y + 6), fill="#333143")
    if rng.random() < 0.25:
        image = image.filter(ImageFilter.GaussianBlur(rng.uniform(0, 0.6)))
    return ImageEnhance.Brightness(image).enhance(rng.uniform(0.85, 1.14))


def encode_text(text):
    # Order is retained, including the garment tokens, so color bindings can be learned.
    import re
    words = re.findall(r"[a-z]+", text.lower())
    words = [{"pants": "trousers", "coat": "jacket", "sneakers": "shoes"}.get(word, word) for word in words]
    ids = [VOCAB[word] for word in words if word in VOCAB][:9]
    return torch.tensor(ids + [0] * (9 - len(ids)))


def attribute_split():
    pairs = [(a, b) for a, b in product(COLORS, repeat=2) if a != b]
    # Keep each swapped pair in the same split and exclude all shoe colors for held-out pairs.
    held = {("green", "white"), ("blue", "yellow"), ("orange", "purple"),
            ("red", "black"), ("blue", "orange"), ("black", "yellow")}
    is_test = lambda a, b: (a, b) in held or (b, a) in held
    train = [(a, b, c) for a, b in pairs if not is_test(a, b) for c in COLORS]
    test = [(a, b, c) for a, b in pairs if is_test(a, b) for c in COLORS]
    return train, test


class Encoder(nn.Module):
    def __init__(self):
        super().__init__()
        self.layers = nn.Sequential(
            nn.Conv2d(3, 24, 5, 2, 2), nn.GroupNorm(4, 24), nn.GELU(),
            nn.Conv2d(24, 40, 3, 2, 1), nn.GroupNorm(5, 40), nn.GELU(),
            nn.Conv2d(40, 64, 3, 2, 1), nn.GroupNorm(8, 64), nn.GELU(),
            nn.AdaptiveAvgPool2d((4, 3)), nn.Flatten(), nn.Linear(768, 96),
        )

    def forward(self, x):
        return self.layers(x)


class DualEncoder(nn.Module):
    def __init__(self):
        super().__init__()
        self.image = Encoder()
        self.embedding = nn.Embedding(len(VOCAB) + 1, 24, padding_idx=0)
        self.text = nn.Sequential(nn.Flatten(), nn.Linear(72, 128), nn.GELU(), nn.Linear(128, 96))

    def captions(self, ids):
        embedded = self.embedding(ids)
        preceding = F.pad(embedded[:, :-1], (0, 0, 1, 0))
        roles = torch.stack([ids == VOCAB[role] for role in ("jacket", "trousers", "shoes")], dim=1)
        return self.text(roles.to(preceding.dtype) @ preceding)
