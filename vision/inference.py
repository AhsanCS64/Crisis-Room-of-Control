"""Inference adapters for CRC checkpoints."""
from functools import lru_cache
from pathlib import Path
from time import perf_counter_ns
from threading import Lock

import torch
from torch.nn import functional as F

from vision.gallery import BUILTINS, people
from vision.models import DualEncoder, encode_text, sprite, tensor


CLIP_NAME = "ViT-B-32-quickgelu"
CLIP_WEIGHTS = "clip-projections.pt"
CLIP_LOCK = Lock()


def gallery_rows():
    return [person.row() for person in people()]


def image_for(kind, index, view):
    if kind == "find" and 0 <= index < len(BUILTINS) and 0 <= view <= 2:
        return sprite(BUILTINS[index], 2_451_000 + index * 3 + view, view)
    return None


@lru_cache(maxsize=4)
def load(model_type, path, modified):
    model = model_type()
    model.load_state_dict(torch.load(path, map_location="cpu", weights_only=True))
    return model.eval()


def read_model(model_type, directory, filename):
    path = Path(directory) / filename
    if not path.exists():
        raise ValueError("Model weights are pending. Run the vision training first.")
    torch.set_num_threads(min(4, torch.get_num_threads()))
    return load(model_type, path, path.stat().st_mtime_ns)


@lru_cache(maxsize=1)
def load_clip(checkpoint, revision):
    import open_clip

    torch.set_num_threads(min(4, torch.get_num_threads()))
    model, _, transform = open_clip.create_model_and_transforms(CLIP_NAME, pretrained="openai")
    heads = torch.load(checkpoint, map_location="cpu", weights_only=True)
    with torch.no_grad():
        model.visual.proj.copy_(heads["vision"])
        model.text_projection.copy_(heads["text"])
    return model.eval(), transform, open_clip.get_tokenizer(CLIP_NAME)


@lru_cache(maxsize=4)
@torch.inference_mode()
def builtin_index(model, transform, gallery):
    images = torch.stack([transform(person.image(view)) for person in gallery for view in range(3)])
    return torch.cat([image_embeddings(model, group) for group in images.split(6)])


@lru_cache(maxsize=384)
@torch.inference_mode()
def custom_embedding(model, transform, person):
    return image_embeddings(model, torch.stack([transform(person.image(view)) for view in range(3)]))


def image_embeddings(model, images):
    views = F.normalize(model.encode_image(images), dim=-1).reshape(len(images) // 3, 3, -1)
    return F.normalize(views.mean(dim=1), dim=-1)


@torch.inference_mode()
def compact_scores(description, gallery, directory):
    """The local three-view encoder with garment-aware text embeddings, with no external download."""
    ids = encode_text(description)
    if not ids.any():
        raise ValueError("Enter clothing colors, for example green jacket and white trousers.")
    model = read_model(DualEncoder, directory, "crisisfind.pt")
    images = torch.stack([tensor(person.image(view)) for person in gallery for view in range(3)])
    start = perf_counter_ns()
    vectors = torch.cat([model.image(batch) for batch in images.split(12)])
    index = F.normalize(vectors.reshape(len(gallery), 3, -1).mean(1), dim=-1)
    query = F.normalize(model.captions(ids[None]), dim=-1)
    scores = (query @ index.T)[0]
    return scores, model, ids, (perf_counter_ns()-start)/1e6, False


@torch.inference_mode()
def retrieve(description, directory, engine="clip"):
    if not description.strip():
        raise ValueError("Enter a clothing description to search.")
    gallery = tuple(people())
    if engine == "compact":
        result = compact_scores(description, gallery, directory)
    elif engine == "clip":
        result = clip_scores(description, gallery, directory)
    else:
        raise ValueError("Choose a supported search model.")
    scores, model, ids, elapsed, cached = result
    order = scores.argsort(descending=True, stable=True).tolist()
    items = [{**gallery[i].row(), "similarity": float(scores[i])} for i in order]
    trace = dict(model=engine, file="crisisfind.pt" if engine == "compact" else CLIP_WEIGHTS,
                 parameters=sum(p.numel() for p in model.parameters()), query=description,
                 tokens=ids.flatten().tolist(), latency=elapsed, cached=cached,
                 selected=0, decision=items[0]["label"], options=items)
    return {"result": items, "trace": trace}


def clip_scores(description, gallery, directory):
    checkpoint = Path(directory) / CLIP_WEIGHTS
    if not checkpoint.is_file():
        raise ValueError("The fine-tuned CLIP checkpoint is missing.")
    with CLIP_LOCK:
        model, transform, tokenize = load_clip(checkpoint, checkpoint.stat().st_mtime_ns)
        tokens = tokenize([description])
        hits = builtin_index.cache_info().hits
        start = perf_counter_ns()
        original = builtin_index(model, transform, gallery[:len(BUILTINS)])
        index = torch.cat([original, *(custom_embedding(model, transform, person)
                                      for person in gallery[len(BUILTINS):])])
        query = F.normalize(model.encode_text(tokens), dim=-1)
        scores = (query @ index.T)[0]
        elapsed = (perf_counter_ns()-start)/1e6
        return scores, model, tokens, elapsed, builtin_index.cache_info().hits > hits
