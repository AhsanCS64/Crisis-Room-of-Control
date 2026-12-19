"""Inference for saved MaskablePPO actors from NumPy exports."""
from functools import lru_cache
from time import perf_counter_ns

import numpy as np

from model_store import ROOT, weights

ARTIFACTS = ROOT / "artifacts"

KINDS = ("fire", "medical", "police", "rescue", "relief")

MODES = ("road", "water", "air")





def candidates(simulation, unit, count):

    if unit.status != "idle" or (unit.kind == "relief" and not simulation.stock.get(unit.home, 0)):

        return []

    choices = []

    for target in dict.fromkeys(target for target, _ in simulation.decision_slots(unit)):

        incident = simulation.incidents[target]

        score = simulation.utility(unit, incident)

        if score > 0:

            choices.append((score, incident))

    choices.sort(key=lambda item: (-item[0], item[1].id))

    return [incident for _, incident in choices[:count]]





def observation(simulation, unit, choices, count):

    matrix = np.zeros((count, 7), dtype=np.float32)

    for index, incident in enumerate(choices):

        eta = simulation.route_cost(unit.node, incident.node, unit.mode) / unit.speed

        attached = sum(u.target == incident.id for u in simulation.units.values())

        matrix[index] = [

            1, incident.severity / 10, min(1, incident.risk / (60 if simulation.mode == "city" else 1600)),

            incident.growth, min(1, eta / 40), min(1, attached / 4),

            min(1, (simulation.tick - incident.spawned) / 40),

        ]

    peers = sum(other.kind == unit.kind and other.status == "idle" and other.id != unit.id

                for other in simulation.units.values())

    unit_features = [float(unit.kind == kind) for kind in KINDS] + [float(unit.mode == mode) for mode in MODES]

    return np.concatenate((matrix.ravel(), np.array([

        *unit_features, min(1, peers / 4), simulation.tick / simulation.horizon,

    ], dtype=np.float32)))





def model_path(mode, seed=44):
    if mode not in ("city", "national") or seed not in (44, 45, 46):
        raise ValueError("Unknown actor.")
    return weights("dispatch") / f"ppo-{mode}-{seed}.npz"


@lru_cache(maxsize=6)
def load_policy(mode, seed=44):
    path = model_path(mode, seed)
    with np.load(path, allow_pickle=False) as arrays:
        layers = [(arrays[f"w{i}"], arrays[f"b{i}"]) for i in (0, 2, 4)]
        return DeterministicPolicy(layers, path.name, seed)


class DeterministicPolicy:
    def __init__(self, layers, filename, seed):
        self.layers = layers
        self.filename = filename
        self.seed = seed
        self.parameters = sum(w.size + b.size for w, b in layers)

    def predict(self, features, legal):
        start = perf_counter_ns()
        hidden = []
        x = features
        for w, b in self.layers[:-1]:
            x = np.tanh(x @ w + b)
            hidden.append(x)
        w, b = self.layers[-1]
        logits = x @ w + b
        # Exclude masked actions before softmax. The first action is always hold.
        valid = logits[:legal].astype(np.float64)
        action = int(valid.argmax())
        probs = np.exp(valid - valid[action])
        probs /= probs.sum()
        elapsed = (perf_counter_ns() - start) / 1e6
        return action, probs, logits, hidden, elapsed


def dispatch_learned(simulation, model, record=True):
    count = 12 if simulation.mode == "city" else 16
    dispatched = held = 0
    traces = []
    for unit in simulation.units.values():
        if unit.status != "idle":
            continue
        choices = candidates(simulation, unit, count)
        if not choices:
            continue
        values = observation(simulation, unit, choices, count)
        action, probs, logits, hidden, elapsed = model.predict(values, len(choices)+1)
        if record:
            rows = [{"label": "Hold position", "detail": "Keep "+unit.id+" available"}]
            for incident in choices:
                rows.append({"label": f"#{incident.id:03} {incident.title}",
                             "detail": simulation.location(incident.node)})
            for j, row in enumerate(rows):
                row.update(probability=float(probs[j]), logit=float(logits[j]))
            traces.append(dict(
                model=simulation.mode, file=model.filename, seed=model.seed,
                scenario=simulation.condition, scenarioSeed=simulation.seed, tick=simulation.tick,
                unit=unit.id, kind=unit.kind, travel=unit.mode, parameters=model.parameters,
                inputs=values.tolist(), hidden=[x.tolist() for x in hidden],
                latency=elapsed, options=rows, selected=action, masked=count-len(choices),
                decision=f"{unit.id} → #{choices[action-1].id:03}" if action else f"Hold {unit.id}",
            ))
        if action and simulation.assign(unit, choices[action-1]):
            dispatched += 1
        else:
            held += 1
    return {"dispatched": dispatched, "held": held, "traces": traces}
