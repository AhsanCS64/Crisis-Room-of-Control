"""Synthetic gallery with per-session custom people."""
from dataclasses import dataclass
from contextvars import ContextVar
from uuid import uuid4

from vision.models import COLORS, attribute_split, sprite


BUILTINS = attribute_split()[1][::9][:10]
GARMENTS = ("jacket", "trousers", "shoes")
SESSION_PEOPLE = ContextVar("session_people", default=None)


@dataclass(frozen=True)
class Person:
    id: str
    name: str
    colors: tuple
    seed: int
    custom: bool = False

    def image(self, view):
        return sprite(self.colors, self.seed + view, view)

    def row(self):
        return {
            "id": self.id, "label": self.name, "custom": self.custom,
            "description": ", ".join(f"{color} {garment}" for garment, color in zip(GARMENTS, self.colors)),
            "image": f"/api/vision/person/{self.id}/image",
        }


def people():
    baseline = [Person(str(i), f"Candidate {i + 1:02}", colors, 2_451_000 + i * 3)
                for i, colors in enumerate(BUILTINS)]
    return baseline + (SESSION_PEOPLE.get() or [])


def validate_colors(data):
    colors = tuple(data.get(key) for key in GARMENTS)
    if any(not isinstance(color, str) or color not in COLORS for color in colors):
        raise ValueError("Choose a color for the jacket, trousers, and shoes.")
    return colors


def add_person(data):
    name = data.get("name", "")
    if not isinstance(name, str) or not 1 <= len(name.strip()) <= 45:
        raise ValueError("Enter a person name between 1 and 45 characters.")
    colors = validate_colors(data)
    pid = uuid4().hex
    person = Person(pid, name.strip(), colors, int(pid[:8], 16), True)
    gallery = SESSION_PEOPLE.get()
    if gallery is None:
        raise ValueError("No gallery session.")
    if len(gallery) >= 32:
        raise ValueError("The session gallery is full.")
    gallery.append(person)
    return person


def person_by_id(pid):
    return next((person for person in people() if person.id == pid), None)

