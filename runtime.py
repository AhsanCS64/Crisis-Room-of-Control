"""Streamlit session commands. Simulations and gallery entries belong to one visitor."""
from base64 import b64encode
from copy import copy, deepcopy
import csv
from functools import lru_cache
from hashlib import blake2s
from io import BytesIO
import json
import math
import os
from statistics import fmean
from urllib.parse import parse_qsl, urlsplit
from uuid import uuid4

from model_store import configured, weights
from policy import ARTIFACTS, dispatch_learned, load_policy
from simulation import CONDITIONS, POLICIES, Simulation


def run_state(sim):
    state = sim.state()
    state["policy"] = sim.dispatcher
    state["decision"] = sim.last_decision
    return state


def set_policy(sim, policy):
    if policy not in (*POLICIES, "learned", "hybrid", "manual"):
        raise ValueError("Unknown dispatcher.")
    if policy in ("learned", "hybrid"):
        sim.model = load_policy(sim.mode)
    elif hasattr(sim, "model"):
        del sim.model
    sim.dispatcher = policy
    sim.policy = policy if policy in POLICIES else "priority"
    sim.last_decision = None


def advance_run(sim, record=True):
    """Live playback and comparisons must use identical dispatch logic."""
    if sim.dispatcher in ("learned", "hybrid"):
        sim.last_decision = dispatch_learned(sim, sim.model, record)
        if sim.dispatcher == "hybrid":
            idle = [u for u in sim.units.values() if u.status == "idle"]
            sim.dispatch()
            sent = {u.id: u.target for u in idle if u.target is not None}
            sim.last_decision["fallback"] = len(sent)
            for row in sim.last_decision["traces"]:
                row["fallback"] = sent.get(row["unit"])
    sim.advance(auto_dispatch=sim.dispatcher in POLICIES)


def preview_steps(sim, data):
    """Prepare bounded playback frames without committing unseen simulation time."""
    after = int(data["after"])
    count = min(12, max(1, int(data["count"])), sim.horizon - after)
    if not sim.tick <= after <= min(sim.horizon, sim.tick + 24 - count):
        raise ValueError("Invalid playback interval.")
    upcoming = sim.__dict__.setdefault("_upcoming", {})
    cursor = sim if after == sim.tick else upcoming[after]
    frames = []
    for tick in range(after + 1, after + count + 1):
        if tick not in upcoming:
            # Share the immutable map and model. Copy mutable responders and
            # calls, and fork the append-only logs without copying every entry.
            child = copy(cursor)
            child.__dict__.pop("_upcoming", None)
            # The graph view's edge filter closes over its original simulation.
            child.__dict__.pop("open_graph", None)
            for field in ("schedule", "events", "log", "history", "stock", "blocked", "route_cache"):
                setattr(child, field, getattr(cursor, field).copy())
            child.units = deepcopy(cursor.units)
            child.incidents = deepcopy(cursor.incidents)
            advance_run(child)
            upcoming[tick] = child
        cursor = upcoming[tick]
        frame = run_state(cursor)
        del frame["history"]  # The client appends this tick's metrics locally.
        frames.append(frame)
    return {"value": frames}


def displayed_run(runs, key, tick):
    """Acknowledge only the tick displayed when the user issued the command."""
    sim = runs[key]
    if tick == sim.tick:
        return sim
    upcoming = getattr(sim, "_upcoming", {})
    if tick not in upcoming:
        raise ValueError("Playback is out of sync. Reset to start a new run.")
    active = upcoming[tick]
    active._upcoming = {t: frame for t, frame in upcoming.items() if t > tick}
    runs[key] = active
    return active


def candidate_route(item, sim):
    if sim.mode != "city":
        raise ValueError("Candidate routes require the city map.")
    pid = item["id"]
    index = (int(pid) * 61 + 33 if pid.isdecimal()
             else int.from_bytes(blake2s(pid.encode(), digest_size=4).digest()))
    node = sim.nodes[index % len(sim.nodes)]
    routes = []
    for unit in sim.units.values():
        if unit.kind == "police" and unit.status == "idle":
            path, cost = sim.route(unit.node, node, unit.mode)
            if math.isfinite(cost):
                routes.append((cost / unit.speed, unit.id, [unit.node, *path]))
    result = {**item, "node": node, "location": sim.location(node), "eta": None, "route": []}
    if routes:
        eta, unit, route = min(routes)
        result.update(eta=round(eta, 1), unit=unit, route=route)
    return result



def file_reply(data, mime):
    return {"file": b64encode(data).decode("ascii"), "mime": mime}


def image_reply(image):
    if image is None:
        raise ValueError("Unknown image.")
    output = BytesIO()
    image.save(output, "PNG")
    return file_reply(output.getvalue(), "image/png")


def clip_enabled():
    # CLIP adds a separate 600 MB backbone. Keep it opt-in on hosted instances.
    default = "0" if os.getenv("CRC_MODEL_REPO") else "1"
    return os.getenv("CRC_ENABLE_CLIP", default).lower() in ("1", "true", "yes")


def dispatch_available():
    if not configured():
        return False
    weights("dispatch")
    return True


def compare(data):
    mode = data["mode"]
    try:
        trained = dispatch_available()
    except ValueError:
        trained = False
    methods = POLICIES + (("learned", "hybrid") if trained else ())
    results = {}
    for method in methods:
        sim = Simulation(mode, int(data["seed"]), data.get("condition"))
        set_policy(sim, method)
        for _ in range(sim.horizon):
            advance_run(sim, record=False)
        results[method] = {"metrics": sim.metrics()}
    return results


def active_run(sim, command, data):
    if command == "preview":
        return preview_steps(sim, data)
    if command == "export":
        config = dict(mode=sim.mode, seed=sim.seed, condition=sim.condition,
                      policy=sim.dispatcher, initial_policy=sim.initial_policy)
        return file_reply(json.dumps(dict(config=config, events=sim.events, metrics=sim.history)).encode(),
                          "application/json")
    if command.startswith("options/"):
        incident = sim.incidents.get(int(command.split("/")[1]))
        if not incident or incident.resolved is not None:
            raise ValueError("Select an active incident.")
        choices = []
        for unit in sim.units.values():
            if sim.eligible(unit, incident):
                route, cost = sim.route(unit.node, incident.node, unit.mode)
                choices.append(dict(unit=unit.id, kind=unit.kind, route=[unit.node, *route],
                                    eta=math.ceil(cost / unit.speed)))
        return {"value": sorted(choices, key=lambda choice: choice["eta"])}
    if command == "policy":
        if sim.tick >= sim.horizon:
            raise ValueError("Reset the completed run to change dispatchers.")
        set_policy(sim, data["policy"])
        sim.note(f"Dispatcher changed to {sim.dispatcher}")
        sim.events.append(dict(tick=sim.tick, action="policy", payload={"policy": sim.dispatcher}))
    elif command == "event":
        sim.inject(data["action"], data.get("payload", {}))
    elif command == "step":
        if sim.tick < sim.horizon:
            advance_run(sim)
    else:
        raise ValueError("Unknown simulation action.")
    sim.__dict__.pop("_upcoming", None)
    return {"value": run_state(sim)}


def vision_command(command, data, query, sim=None):
    from vision import inference, gallery
    from vision import xbd
    match command.split("/"):
        case ["status"]:
            return {"value": dict(find=configured() and clip_enabled(),
                                  compact=configured(),
                                  damage=configured(),
                                  damage_segmentation=configured(),
                                  damage_example=all((ARTIFACTS / name).is_file() for name in xbd.EXAMPLES),
                                  find_model="Fine-tuned CLIP ViT-B/32", colors=gallery.COLORS)}
        case ["gallery"]:
            return {"value": inference.gallery_rows()}
        case ["people"]:
            return {"value": gallery.add_person(data).row()}
        case ["person", "preview"]:
            return image_reply(gallery.sprite(gallery.validate_colors(query), 44))
        case ["person", pid, "image"] | ["person", pid]:
            person = gallery.person_by_id(pid)
            if person is None:
                raise ValueError("Person not found in this session.")
            if sim is not None:
                return {"value": candidate_route(person.row(), sim)}
            return image_reply(person.image(0))
        case ["find"]:
            engine = data["engine"]
            if engine not in ("compact", "clip") or (engine == "clip" and not clip_enabled()):
                raise ValueError("Choose an enabled search model.")
            return {"value": inference.retrieve(str(data["description"])[:250], weights(engine), engine)}
        case ["assess"]:
            return {"value": xbd.assess(data, weights("damage"), ARTIFACTS)}
        case ["xbd-example", "before" | "after" as date]:
            path = ARTIFACTS / xbd.EXAMPLES[date == "after"]
            if not path.is_file():
                raise ValueError("The xBD example pair is unavailable.")
            return file_reply(path.read_bytes(), "image/png")
        case ["image", kind, index, view]:
            return image_reply(inference.image_for(kind, int(index), int(view)))
        case _:
            raise ValueError("Unknown vision action.")


DOWNLOADS = {"dispatch": "benchmark/runs.csv", "dispatch-summary": "benchmark/summary.json",
             "find": "find-metrics.json", "damage": "storm-results.json",
             "damage-segmentation": "xbd-segment-results.json", "clip": "clip-metrics.json"}


@lru_cache(maxsize=1)
def benchmark_coverage():
    """Give each national scenario seed equal weight across trained actors."""
    grouped = {}
    with (ARTIFACTS / DOWNLOADS["dispatch"]).open(encoding="utf-8", newline="") as source:
        for row in csv.DictReader(source):
            if row["mode"] == "national":
                key = (row["condition"], row["policy"])
                grouped.setdefault(key, {}).setdefault(row["scenario_seed"], []).append(row)
    coverage = {}
    for (condition, policy), seeds in grouped.items():
        coverage.setdefault(condition, {})[policy] = {
            field: fmean(fmean(float(r[field]) for r in rows) for rows in seeds.values())
            for field in ("reached24", "reached72")
        }
    return coverage


def damage_reports(summary=False):
    reports = {}
    for key, download in (("damage", "damage"), ("damage_segmentation", "damage-segmentation")):
        path = ARTIFACTS / DOWNLOADS[download]
        report = json.loads(path.read_text(encoding="utf-8")) if path.is_file() else {}
        if summary:
            report.pop("predictions", None)
        reports[key] = report
    return reports


def execute(item, runs, people):
    """Resolve a component message directly, with no external HTTP service."""
    url = urlsplit(item["path"])
    if not url.path.startswith("/api/") or ".." in url.path or len(url.path) > 512:
        raise ValueError("Unknown command.")
    name = url.path[5:]
    data = item.get("data", {})
    sim = None
    if name == "sovereign":
        from sovereign import (PPO_TRAIN_SEEDS, PPO_VALIDATION_SEEDS, PROFILES, ROUNDS, TIERS,
                               Scenario, load_ppo_model, ppo_orders, study)
        action = data["action"]
        profile = data.get("profile", "escalating")
        if profile not in PROFILES:
            raise ValueError("Choose a scenario profile.")
        if action == "live":
            from sovereign import LIVE_EXPOSURES, LIVE_MODEL, SECTORS, LivePosition, live_features, load_live_model
            if "wave" not in data:
                return {"value": dict(names=SECTORS, exposure=LIVE_EXPOSURES, stock=TIERS["standard"])}
            position = LivePosition(data["wave"], data["ready"])
            if LIVE_MODEL.is_file() and "arrivals" in data:
                features = live_features(position, data["arrivals"], data["cooldowns"])
                orders = ppo_orders(position, load_live_model(), features)
                return {"value": {"orders": orders, "timed": True}}
            return {"value": {"orders": ppo_orders(position, load_ppo_model())}}
        if action == "map":
            from geography import load_map
            _, points, _, shapes, _ = load_map("national")
            return {"value": {"points": points, "shapes": shapes}}
        if action == "study":
            seed = int(data["seed"])
            count = int(data.get("count",5))
            if not 1 <= count <= 30 or not 10000 <= seed <= 1000000-count:
                raise ValueError("Use 1–30 consecutive seeds between 10000 and 999999.")
            used_seeds = (range(50000, 51024), PPO_TRAIN_SEEDS, PPO_VALIDATION_SEEDS)
            if any(seed < used.stop and seed+count > used.start for used in used_seeds):
                raise ValueError("Choose seeds outside Q-learning training and PPO training or validation ranges.")
            return {"value": study(seed, data["tier"], profile, count)}
        if action == "start":
            seed = int(data["seed"])
            if not 0 <= seed <= 999999 or data["tier"] not in TIERS:
                raise ValueError("Choose a resource tier and a seed from 0 to 999999.")
            runs["sovereign"] = Scenario(seed, data["tier"], profile)
            return {"value": runs["sovereign"].view()}
        sim = runs.get("sovereign")
        if sim is None or sim.turn >= ROUNDS or data["turn"] != sim.turn:
            raise ValueError("The scenario has advanced or ended. Start a new scenario if needed.")
        wave = data.get("wave")
        if wave is not None:
            sim = sim.with_wave(wave)
        if action in ("recommend", "auto"):
            model = load_ppo_model()
            orders = ppo_orders(sim, model)
            if action == "recommend":
                return {"value": dict(sim.outcome(orders), steps=int(model["training_steps"]),
                                      checkpointStep=int(model["checkpoint_steps"]), gpu=str(model["gpu"]))}
            if data.get("orders") is not None and orders != data["orders"]:
                raise ValueError("The PPO allocation changed. Preview the round again.")
        elif action == "preview":
            return {"value": sim.outcome(data["orders"])}
        elif action == "advance":
            orders = data["orders"]
        else:
            raise ValueError("Unknown Sovereign Defense action.")
        sim.advance(orders, action)
        if wave is not None:
            sim.history[-1]["wave"] = wave
            runs["sovereign"] = sim
        return {"value": sim.view()}
    if name == "policies":
        try:
            available = dispatch_available()
            warning = None if available else "Set CRC_MODEL_REPO in Streamlit secrets to enable trained models."
        except ValueError as exc:
            available, warning = False, str(exc)
        return {"value": {**dict.fromkeys(CONDITIONS, available), "warning": warning,
                          "clip": clip_enabled() and configured()}}
    if name == "run":
        mode = data["mode"]
        sim = Simulation(mode, int(data["seed"]), data.get("condition"))
        set_policy(sim, data["policy"])
        sim.initial_policy = sim.dispatcher
        key = uuid4().hex
        runs[key] = sim
        if len(runs) - ("sovereign" in runs) > 6:
            del runs[next(run_id for run_id in runs if run_id != "sovereign")]
        return {"value": dict(id=key, map=sim.map_data(), state=run_state(sim), buffered=True)}
    if name.startswith("run/"):
        _, key, command = name.split("/", 2)
        if key not in runs:
            raise ValueError("The simulation expired. Reset to start a new run.")
        runs.move_to_end(key)
        sim = runs[key]
        tick = dict(parse_qsl(url.query)).get("tick")
        if tick is not None:
            sim = displayed_run(runs, key, int(tick))
        if not command.startswith("person/"):
            return active_run(sim, command, data)
        name = "vision/" + command
    if name.startswith("vision/"):
        from vision.gallery import SESSION_PEOPLE
        token = SESSION_PEOPLE.set(people)
        try:
            return vision_command(name[7:], data, dict(parse_qsl(url.query)), sim)
        finally:
            SESSION_PEOPLE.reset(token)
    if name == "replay":
        key = "replay"
        if data.get("restart") or key not in runs:
            sim = Simulation(data["mode"], int(data["scenarioSeed"]), data["condition"])
            sim.model = load_policy(sim.mode, int(data["seed"]))
            sim.dispatcher = "learned"
            runs[key] = sim
        sim = runs[key]
        while sim.tick < sim.horizon:
            advance_run(sim)
            rows = sim.last_decision["traces"]
            if rows:
                return {"value": rows}
        return {"value": []}
    if name == "inference":
        model = load_policy(data["mode"], int(data["seed"]))
        demo = Simulation(data["mode"], int(data["scenarioSeed"]), data["condition"])
        return {"value": dispatch_learned(demo, model)["traces"]}
    if name == "compare":
        return {"value": compare(data)}
    if name == "results/damage":
        return {"value": damage_reports(summary=True)}
    if name in ("results", "results/overview"):
        results = json.loads((ARTIFACTS / "figures/manifest.json").read_text(encoding="utf-8"))
        for scenario, scores in benchmark_coverage().items():
            if scenario in results["dispatch"]["national"]:
                results["dispatch"]["national"][scenario]["coverage"] = scores
        results["figures"]["archived"] = results["figures"].get("assess", [])
        results["archived_damage"] = results.get("damage", {})
        if name == "results":
            results.update(damage_reports())
        else:
            results.pop("damage", None)
        return {"value": results}
    if name.startswith("results/download/"):
        file = ARTIFACTS / DOWNLOADS[name.split("/")[-1]]
        return file_reply(file.read_bytes(), "text/csv" if file.suffix == ".csv" else "application/json")
    if name.startswith("figures/"):
        directory = (ARTIFACTS / "figures").resolve()
        file = (directory / name[8:]).resolve()
        if file.parent == directory and file.suffix == ".png":
            return file_reply(file.read_bytes(), "image/png")
    raise ValueError("Unknown command.")

