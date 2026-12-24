"""Sovereign Defense uses fictional sectors and dimensionless simulation values."""
from copy import copy
from dataclasses import dataclass, field
from itertools import product
from functools import lru_cache
from pathlib import Path
import random

import numpy as np

SECTORS = ("North Reach", "Central Basin", "South Coast")
TIERS = {"lean": (8, 2, 2), "standard": (13, 3, 3), "reinforced": (19, 4, 4)}
PPO_MODEL = Path(__file__).with_name('artifacts') / 'sovereign-ppo.npz'
PPO_TRAIN_SEEDS = range(60000, 70000)
PPO_VALIDATION_SEEDS = range(71000, 71160)
ROUNDS = 10
DIRECTIONS = ("N", "NE", "E", "SE", "S", "SW", "W", "NW")
LEGACY_PPO_INPUTS = 11
PPO_INPUTS = LEGACY_PPO_INPUTS + len(SECTORS) * (1 + len(DIRECTIONS))
LIVE_INPUTS = PPO_INPUTS + 6 * 6 + 2 * 6
LIVE_MODEL = PPO_MODEL.with_name("sovereign-ppo-live.npz")
DIRECTIONAL_MODEL = PPO_MODEL.with_name("sovereign-ppo-directional.npz")
PROFILES = ('escalating', 'uniform')
IMPACTS = (1, 2, 4, 8)
RL_MODEL = Path(__file__).with_name('artifacts') / 'sovereign-q.npz'
MODEL = Path(__file__).with_name("artifacts") / "sovereign-model.npz"


@dataclass
class Scenario:
    seed: int
    tier: str
    profile: str = 'uniform'
    turn: int = 0
    disruption: list = field(default_factory=lambda: [0, 0, 0])
    history: list = field(default_factory=list)
    inventory: int = field(init=False)
    fighters: int = field(init=False)
    ground: int = field(init=False)
    waves: list = field(init=False, repr=False)
    impacts: list = field(init=False, repr=False)
    bearings: list = field(init=False, repr=False)
    exposures: list = field(init=False, repr=False)

    def __post_init__(self):
        self.inventory, self.fighters, self.ground = TIERS[self.tier]
        rng = random.Random(self.seed)
        self.waves = []
        for turn in range(ROUNDS):
            air = [rng.randrange(4) for _ in SECTORS]
            ground = [rng.randrange(4) for _ in SECTORS]
            focus = rng.randrange(3)
            air[focus] += rng.randrange(1, 3) if turn >= 3 else 0
            self.waves.append((air, ground))
        impact_rng = random.Random(self.seed ^ 0x4444)
        self.impacts = [
            impact_rng.choices(IMPACTS, weights=(10, 4, 3, 1) if turn < 4 else (3, 4, 4, 3))[0]
            if self.profile == "escalating" else 1 for turn in range(ROUNDS)
        ]

        direction_rng = random.Random(self.seed ^ 0x7713)
        self.bearings = [
            tuple(direction_rng.choices(DIRECTIONS, k=len(SECTORS))) for _ in range(ROUNDS)
        ]
        # Synthetic scoring weights are sampled without geography or equipment data.
        self.exposures = [
            tuple(tuple(direction_rng.choices((1, 2, 4), k=len(DIRECTIONS))) for _ in SECTORS)
            for _ in range(ROUNDS)
        ]

    def air_weights(self):
        return tuple(
            sector[DIRECTIONS.index(direction)]
            for sector, direction in zip(self.exposures[self.turn], self.bearings[self.turn])
        )

    @staticmethod
    def validate_wave(wave):
        if not isinstance(wave, dict):
            raise ValueError("Choose a valid wave.")
        air, ground, directions = (wave.get(key) for key in ("air", "ground", "directions"))
        for row, limit in ((air, 5), (ground, 3)):
            if (not isinstance(row, list) or len(row) != len(SECTORS)
                    or any(type(n) is not int or not 0 <= n <= limit for n in row)):
                raise ValueError("Use 0–5 air and 0–3 ground loads per sector.")
        if (not isinstance(directions, list) or len(directions) != len(SECTORS)
                or any(d not in DIRECTIONS for d in directions)):
            raise ValueError("Choose an approach direction for each sector.")
        return air, ground, directions

    def with_wave(self, wave):
        """Stage an edited round. A failed preview or confirmation cannot alter the run."""
        air, ground, directions = self.validate_wave(wave)
        staged = copy(self)
        staged.waves = self.waves.copy()
        staged.waves[self.turn] = (air.copy(), ground.copy())
        staged.bearings = self.bearings.copy()
        staged.bearings[self.turn] = tuple(directions)
        staged.history = self.history.copy()
        return staged

    def orders(self, raw):
        if not isinstance(raw, list) or len(raw) != 3:
            raise ValueError("Enter allocations for all three sectors.")
        for row, cap in zip(raw, (min(4, self.inventory), self.fighters, self.ground)):
            if not isinstance(row, list) or len(row) != 3 or any(type(v) is not int or v < 0 for v in row) or sum(row) > cap:
                raise ValueError("The allocation exceeds available resources.")
        return raw

    def assess(self, orders):
        air, ground = self.waves[self.turn]
        intercept, fighters, support = orders
        air_overflow = [max(0, a - m - f) for a,m,f in zip(air,intercept,fighters)]
        ground_overflow = [max(0, threat - guard) for threat,guard in zip(ground,support)]
        return air_overflow, ground_overflow

    def outcome(self, raw):
        """Resolve this wave without changing the scenario or its history."""
        if self.turn >= ROUNDS:
            raise ValueError("The simulation is complete.")
        orders = self.orders(raw)
        air, ground = self.assess(orders)
        impact = self.impacts[self.turn]
        weights = self.air_weights()
        incoming_air, incoming_ground = self.waves[self.turn]
        air_cost = [2 * impact * weight for weight in weights]

        def score(air_units, ground_units):
            return [cost * a + 2 * g for cost, a, g in zip(air_cost, air_units, ground_units)]

        damage = score(air, ground)
        return dict(turn=self.turn+1, impact=impact, orders=orders,
                    incomingAir=incoming_air.copy(), incomingGround=incoming_ground.copy(),
                    airCost=air_cost, unopposed=score(incoming_air, incoming_ground),
                    airWeights=weights, directions=self.bearings[self.turn],
                    airOverflow=air, groundOverflow=ground, disruption=damage)

    def advance(self, raw, source):
        result = self.outcome(raw)
        self.disruption = [old + new for old, new in zip(self.disruption, result["disruption"])]
        self.inventory -= sum(result["orders"][0])
        self.turn += 1
        self.history.append(dict(source=source, **result))

    def view(self):
        air, ground = self.waves[self.turn] if self.turn < ROUNDS else ([0]*3,[0]*3)
        return dict(seed=self.seed, tier=self.tier, profile=self.profile, turn=self.turn, rounds=ROUNDS,
                    impact=self.impacts[self.turn] if self.turn < ROUNDS else None,
                    inventory=self.inventory, fighters=self.fighters, ground=self.ground,
                    directions=self.bearings[self.turn] if self.turn < ROUNDS else None,
                    exposures=self.exposures[self.turn] if self.turn < ROUNDS else None,
                    sectors=[dict(name=name, air=air[i], ground=ground[i], disruption=self.disruption[i])
                             for i,name in enumerate(SECTORS)], history=self.history)


# Fixed, artificial game weights. Map geometry and unit positions never enter the actor.
LIVE_EXPOSURES = ((4, 1, 1, 4, 1, 2, 1, 2), (4, 2, 2, 4, 1, 1, 1, 4), (2, 4, 4, 1, 2, 1, 4, 2))


class LivePosition:
    """One live observation in the training format, with no generated rounds or results."""

    turn, profile, impacts = 0, "uniform", (1,)

    def __init__(self, wave, ready):
        air, ground, directions = Scenario.validate_wave(wave)
        if (not isinstance(ready, list) or len(ready) != 3 or
                any(type(v) is not int or not 0 <= v <= cap
                    for v, cap in zip(ready, TIERS["standard"]))):
            raise ValueError("Invalid live resource counts.")
        self.inventory, self.fighters, self.ground = ready
        self.waves = ((air, ground),)
        self.bearings = (directions,)

    def air_weights(self):
        return tuple(row[DIRECTIONS.index(d)] for row,d in zip(LIVE_EXPOSURES, self.bearings[0]))


def priority(sim):
    air, ground = sim.waves[sim.turn]
    fighters = greedy(air, sim.fighters)
    budget = min(4, sim.inventory, -(-sim.inventory // (ROUNDS-sim.turn)))
    missiles = greedy([duty-sent for duty,sent in zip(air,fighters)], budget)
    return [missiles, fighters, greedy(ground,sim.ground)]


def greedy(threat, budget):
    allocated = [0,0,0]
    for _ in range(budget):
        index = max(range(3), key=lambda i: threat[i] - allocated[i])
        if allocated[index] == threat[index]:
            break
        allocated[index] += 1
    return allocated


def options(capacity):
    return [values for values in product(range(capacity+1), repeat=3) if sum(values)<=capacity]


def candidates(sim):
    air, ground = sim.waves[sim.turn]
    fighter_orders = options(sim.fighters)
    ground_orders = options(sim.ground)
    reserve = sim.inventory / (ROUNDS-sim.turn)
    for kind, demand, cap, allocations in (
        ("air", air, min(4,sim.inventory), fighter_orders),
        ("ground", ground, 0, ground_orders),
    ):
        # Score each resource bundle in the dimensionless simulator.
        features, actions, labels = [], [], []
        ammunition = options(cap)
        for fighters in allocations:
            for missiles in ammunition:
                overflow = np.maximum(np.array(demand) - fighters - np.array(missiles), 0)
                spare = sim.inventory - sum(missiles)
                features.append([*np.array(demand)/5, *np.array(fighters)/4, *np.array(missiles)/4,
                                 *overflow/5, (ROUNDS-sim.turn)/10, sim.inventory/19,
                                 spare/19, reserve/19, float(kind=="air")])
                penalty = 0.42 if reserve >= 1.5 else 1.1
                if sim.turn == ROUNDS-1:
                    penalty = .1
                labels.append(-2*sum(overflow) - penalty*sum(missiles) - .02*sum(fighters))
                actions.append((missiles,fighters))
        yield np.asarray(features), actions, np.asarray(labels)


def neural(sim, model):
    selected = []
    for inputs, actions, _ in candidates(sim):
        values = inputs
        for i in range(3):
            values = values @ model[f"w{i}"] + model[f"b{i}"]
            if i < 2:
                values = np.maximum(values, 0)
        selected.append(actions[int(values.argmax())])
    return [list(selected[0][0]), list(selected[0][1]), list(selected[1][1])]


def load_model():
    with np.load(MODEL, allow_pickle=False) as weights:
        return dict(weights)


def load_rl_model():
    with np.load(RL_MODEL, allow_pickle=False) as weights:
        return dict(weights)


def rl_orders(sim, model):
    air, ground = sim.waves[sim.turn]
    fighters = greedy(air, sim.fighters)
    residual = [a-f for a,f in zip(air,fighters)]
    demand = min(4, sum(residual))
    key = (PROFILES.index(sim.profile), tuple(TIERS).index(sim.tier), sim.turn,
           sim.inventory, demand, IMPACTS.index(sim.impacts[sim.turn]))
    budget = int(model["q"][key][:min(demand,sim.inventory)+1].argmax())
    return [greedy(residual,budget), fighters, greedy(ground,sim.ground)]


def load_ppo_model():
    path = DIRECTIONAL_MODEL if DIRECTIONAL_MODEL.is_file() else PPO_MODEL
    if not path.is_file():
        raise ValueError("The Kaggle PPO checkpoint is unavailable.")
    with np.load(path, allow_pickle=False) as weights:
        return dict(weights)


def ppo_features(sim, directional=True):
    air, ground = sim.waves[sim.turn]
    base = [
        *(np.asarray([*air, *ground]) / 5),
        sim.impacts[sim.turn] / 8, sim.inventory / 19, sim.fighters / 4,
        (ROUNDS-sim.turn) / 10, float(sim.profile == "escalating"),
    ]
    if directional:
        base.extend(weight / 4 for weight in sim.air_weights())
        base.extend(float(direction == chosen) for chosen in sim.bearings[sim.turn] for direction in DIRECTIONS)
    return np.asarray(base, dtype=np.float32)


@lru_cache(maxsize=1)
def _read_live_model(revision):
    with np.load(LIVE_MODEL, allow_pickle=False) as weights:
        return dict(weights)


def load_live_model():
    return _read_live_model(LIVE_MODEL.stat().st_mtime_ns)


def live_features(position, arrivals, cooldowns):
    """Encode pending game pieces relative to the next arrival, in two-second bins."""
    queue = np.zeros((2, 3, 6), dtype=np.float32)
    recovery = np.zeros((2, 6), dtype=np.float32)
    if not isinstance(arrivals, list) or len(arrivals) != 2 or not isinstance(cooldowns, list) or len(cooldowns) != 2:
        raise ValueError("Expected air and ground arrival timers and fighter and support cooldowns.")
    for lane, (rows, counts) in enumerate(zip(arrivals, position.waves[0])):
        if not isinstance(rows, list) or len(rows) != 3:
            raise ValueError("Expected arrival timers for all three sectors.")
        for sector, (timers, count) in enumerate(zip(rows, counts)):
            if (not isinstance(timers, list) or len(timers) != count or
                    any(type(t) not in (int, float) or not 0 <= t <= 12 for t in timers)):
                raise ValueError("Invalid live arrival timers.")
    anchor = min((t for rows in arrivals for timers in rows for t in timers), default=0)
    for lane, rows in enumerate(arrivals):
        for sector, timers in enumerate(rows):
            for timer in timers:
                delay = timer - anchor
                bucket = 0 if delay < 1e-5 else min(5, 1 + int(delay / 2))
                queue[lane, sector, bucket] += 1
    for role, (timers, cap, available) in enumerate(zip(
            cooldowns, TIERS["standard"][1:], (position.fighters, position.ground))):
        if (not isinstance(timers, list) or len(timers) != cap - available or
                any(type(t) not in (int, float) or not 0 <= t <= 6 for t in timers)):
            raise ValueError("Invalid live cooldown timers.")
        for timer in timers:
            # Positive timer at contact remains unavailable for that event.
            recovery[role, min(5, int(max(0, timer - anchor) / 2))] += 1
    features = ppo_features(position)
    features[:6] = queue[:, :, 0].ravel() / 5
    return np.concatenate((features, queue.ravel() / 5, recovery.ravel() / 3))


def ppo_orders(sim, model, live=None):
    """Run the three learned action heads using the same masks as training."""
    air, ground = sim.waves[sim.turn]
    def layer(label, vector):
        return vector @ model[label+"_w"] + model[label+"_b"]
    if live is not None:
        air, ground = (live[:6] * 5).round().astype(int).reshape(2, 3)
    directional = model["first_w"].shape[0] in (PPO_INPUTS, LIVE_INPUTS)
    weights = np.asarray(sim.air_weights()) / 4 if directional else np.ones(len(SECTORS))
    features = live if live is not None else ppo_features(sim, directional)
    shared = np.tanh(layer("second", np.tanh(layer("first", features))))
    patterns = model["patterns"]
    totals = patterns.sum(axis=1)
    def choose(label, vector, limit, demand, weights):
        logits = layer(label, vector)
        score_layer = label + "_score"
        if score_layer + "_w" in model:
            covered_units = np.minimum(patterns, demand)
            coverage = (covered_units * weights).sum(axis=1)
            excess = totals - covered_units.sum(axis=1)
            coefficients = layer(score_layer, vector)
            logits = (logits + coverage * coefficients[0] + totals * coefficients[1]
                      + excess * coefficients[2])
        return patterns[np.where(totals <= limit, logits, -np.inf).argmax()]
    fighter = choose("fighter", shared, sim.fighters, air, weights)
    ground = choose("ground", shared, sim.ground, ground, 1)
    extra = np.concatenate((fighter, ground)).astype(np.float32) / 4
    combined = np.tanh(layer("mix", np.concatenate((shared, extra))))
    remaining_air = np.maximum(np.asarray(air) - fighter, 0)
    interceptor = choose("interceptor", combined, min(sim.inventory, 4), remaining_air, weights)
    return [interceptor.tolist(), fighter.tolist(), ground.tolist()]


def study(seed, tier, profile="escalating", count=5):
    model = load_model()
    rl_model = load_rl_model()
    ppo_model = load_ppo_model()
    rows = []
    policies = (
        ("Joint PPO", lambda sim: ppo_orders(sim, ppo_model)),
        ("Interceptor Q-learning", lambda sim: rl_orders(sim, rl_model)),
        ("Imitation", lambda sim: neural(sim, model)),
        ("Priority baseline", priority),
    )
    for key, policy in policies:
        for case in range(seed, seed+count):
            sim = Scenario(case, tier, profile)
            while sim.turn < ROUNDS:
                sim.advance(policy(sim), key)
            rows.append(dict(
                seed=case, policy=key, disruption=sum(sim.disruption),
                spent=TIERS[tier][0]-sim.inventory,
                airOverflow=sum(sum(r["airOverflow"]) for r in sim.history),
                groundOverflow=sum(sum(r["groundOverflow"]) for r in sim.history),
            ))
    return rows
