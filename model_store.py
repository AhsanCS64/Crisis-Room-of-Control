"""Fetch only the CRC weights requested by the server and verify their contents."""
from functools import lru_cache
from hashlib import file_digest
import json
import logging
import os
from pathlib import Path
from threading import Lock

ROOT = Path(__file__).resolve().parent
CHECKSUMS = json.loads((ROOT / "model_files.json").read_text(encoding="utf-8"))
GROUPS = {
    "dispatch": tuple(name for name in CHECKSUMS if name.startswith("ppo-")),
    "compact": ("crisisfind.pt",),
    "clip": ("clip-projections.pt",),
    "damage": ("storm-classifier.pt", "damage-binary-encoder/config.json",
               "damage-binary-encoder/model.safetensors", "xbd-segment.pt"),
}
_LOCK = Lock()


def configured():
    return bool(os.getenv("CRC_MODEL_REPO") or (ROOT.parent / "HuggingFace").is_dir())


def weights(group):
    """Use a single download per group across simultaneous Streamlit sessions."""
    if group not in GROUPS:
        raise ValueError("Unknown model group.")
    with _LOCK:
        return _load(group, os.getenv("CRC_MODEL_REPO", "").strip(),
                     os.getenv("CRC_MODEL_REVISION", "main").strip())


@lru_cache(maxsize=8)
def _load(group, repo, revision):
    files = GROUPS[group]
    folder = ROOT.parent / "HuggingFace"
    if repo:
        from huggingface_hub import snapshot_download
        try:
            folder = Path(snapshot_download(
                repo_id=repo, revision=revision, allow_patterns=list(files), max_workers=2,
                token=os.getenv("CRC_HF_TOKEN") or False,
            ))
        except Exception as exc:
            logging.warning("CRC model download failed for %s (%s)", group, type(exc).__name__)
            raise ValueError("Could not load the model from Hugging Face. Check the repository, "
                             "revision and read access in Streamlit settings.") from None
    elif not folder.is_dir():
        raise ValueError("Set CRC_MODEL_REPO in Streamlit secrets to enable the trained models.")
    for name in files:
        path = folder / name
        if not path.is_file():
            raise ValueError(f"Missing model file {name}. Check the model repository layout.")
        with path.open("rb") as handle:
            if file_digest(handle, "sha256").hexdigest() != CHECKSUMS[name]:
                raise ValueError(f"Unexpected contents for {name}. Check the CRC model revision.")
    return folder
