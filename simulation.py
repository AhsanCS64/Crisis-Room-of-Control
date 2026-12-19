"""Deterministic incident simulation shared by both map scales."""
from dataclasses import asdict, dataclass, field
from functools import cached_property
import math
import random

import networkx as nx
import numpy as np
from scipy.optimize import linear_sum_assignment
from scipy.sparse.csgraph import shortest_path

from geography import city_meters_per_unit, load_map, nearest

CITY = {
    "fire": ("Building fire", 0.52, {"fire": 1}),
    "medical": ("Medical emergency", 0.24, {"medical": 1}),
    "safety": ("Public safety", 0.39, {"police": 2, "medical": 1}),
    "flood": ("Street flooding", 0.33, {"fire": 1}),
}
NATIONAL = {
    "flood": ("River flooding", 0.35, {"relief": 1}),
    "landslide": ("Landslide", 0.55, {"rescue": 1}),
    "quake": ("Earthquake damage", 0.29, {"rescue": 1, "medical": 1}),
}
POLICIES = ("nearest", "priority", "optimizer")
STATIC_ROUTES = {"city": {}, "national": {}}
NATIONAL_TOPOLOGY = {}
CONDITIONS = {
    "city": ("normal", "surge", "blockage", "outage"),
    "national": ("flood", "landslide", "quake", "monsoon", "cascade", "depot", "blockage", "shortage"),
}


@dataclass
class Incident:
    id: int
    node: str
    kind: str
    title: str
    severity: float
    risk: int
    growth: float
    required: dict
    remaining: float
    spawned: int
    first_response: int | None = None
    resolved: int | None = None


@dataclass
class Unit:
    id: str
    kind: str
    node: str
    home: str
    speed: float
    mode: str = "road"
    status: str = "idle"
    target: int | None = None
    route: list = field(default_factory=list)
    progress: float = 0


class Simulation:
    def __init__(self, mode="city", seed=44, condition=None, policy="priority"):
        if mode not in CONDITIONS or policy not in POLICIES:
            raise ValueError("Unknown map or dispatcher.")
        condition = condition or CONDITIONS[mode][0]
        if condition not in CONDITIONS[mode]:
            raise ValueError("Unknown scenario.")
        self.mode, self.seed, self.condition, self.policy = mode, seed, condition, policy
        self.graph, self.points, self.nodes, self.shapes, self.labels = load_map(mode)
        self.types = CITY if mode == "city" else NATIONAL
        self.tick = 0
        self.horizon = 90 if mode == "city" else 120
        self.incidents = {}
        self.next_incident_id = 1
        self.units = {}
        self.stock = {}
        self.blocked = set()
        self.events = []
        self.log = []
        self.history = []
        self.route_cache = {}
        self._matrix = None
        self.harm = self.property_damage = self.death_estimate = 0.0
        self._place_units()
        self.sectors = tuple(dict.fromkeys(u.kind for u in self.units.values()))
        self.next_unit_id = len(self.units) + 1
        self.schedule = self._make_schedule()
        self._scheduled_events()
        self._record_metrics()

    def _place_units(self):
        if self.mode == "city":
            definitions = [
                ("E-1", "fire", (350, 205), "road"), ("E-2", "fire", (840, 542), "road"),
                ("E-3", "fire", (355, 630), "road"), ("M-1", "medical", (685, 183), "road"),
                ("M-2", "medical", (530, 590), "road"), ("P-1", "police", (875, 250), "road"),
                ("P-2", "police", (325, 394), "road"),
            ]
        else:
            definitions = [
                ("R-1", "rescue", (595, 446), "road"), ("R-2", "rescue", (517, 140), "road"),
                ("R-3", "rescue", (790, 566), "air"), ("R-4", "rescue", (680, 202), "road"),
                ("M-1", "medical", (629, 421), "road"), ("M-2", "medical", (515, 536), "road"),
                ("M-3", "medical", (777, 326), "air"),
                ("L-1", "relief", (586, 415), "road"), ("L-2", "relief", (519, 532), "road"),
                ("L-3", "relief", (683, 536), "water"), ("L-4", "relief", (647, 202), "road"),
            ]
        for uid, kind, coordinate, mode in definitions:
            node = nearest(self.nodes, self.points, coordinate)
            unit = Unit(uid, kind, node, node, {"road": 1, "air": 3.6, "water": 1.6}[mode], mode)
            self.units[uid] = unit
            if kind == "relief":
                self.stock[node] = self.stock.get(node, 0) + (5 if mode == "water" else 10)

    def _make_schedule(self):
        rng = random.Random(self.seed)
        result = []

        def arrival(tick, kind, node, severity, risk):
            result.append((tick, "incident", dict(kind=kind, node=node, severity=severity, risk=risk)))

        if self.mode == "city":
            initial = [
                ("fire", (731, 405), 7.8, 26), ("medical", (783, 162), 6.2, 11),
                ("safety", (466, 527), 5.4, 17), ("medical", (427, 278), 4.5, 8),
                ("fire", (917, 627), 5.9, 19),
            ]
            for kind, (x, y), severity, risk in initial:
                node = nearest(self.nodes, self.points, (x + rng.uniform(-22, 22), y + rng.uniform(-22, 22)))
                arrival(0, kind, node, severity, risk)
            for tick in range(4, 66, 3 if self.condition == "surge" else 7):
                arrival(tick, rng.choice(list(self.types)), rng.choice(self.nodes),
                        rng.randint(3, 8), rng.randint(5, 30))
            if self.condition == "blockage":
                result.append((7, "block", {"edge": list(self._busy_edges()[0])}))
            if self.condition == "outage":
                result.append((5, "outage", {"unit": "E-2"}))
        else:
            flood_conditions = {"flood", "monsoon", "depot", "blockage", "shortage"}
            if self.condition in flood_conditions:
                result.extend(self._flood_events(rng, 0, nearest(self.nodes, self.points, (590, 96))))
            if self.condition in {"landslide", "monsoon", "cascade"}:
                eastern = sorted(self.nodes, key=lambda n: self.points[n][0], reverse=True)[:13]
                for index, node in enumerate(rng.sample(eastern, 7)):
                    tick = (0 if self.condition == "landslide" else 4) + index * 3
                    arrival(tick, "landslide", node, rng.uniform(5, 9), rng.randint(120, 500))
                    a, b = max(self.graph.edges(node), key=lambda edge: self.graph.edges[edge]["cost"])
                    result.append((tick + 1, "block", {"edge": [a, b]}))
            if self.condition in {"quake", "cascade"}:
                result.extend(self._quake_events(rng, 0, nearest(self.nodes, self.points, (680, 280)), 7.4))
            if self.condition == "depot":
                result.append((3, "depot", {"node": self.units["L-1"].home}))
            if self.condition == "blockage":
                for index, edge in enumerate(self._busy_edges()[:10]):
                    result.append((1 + index // 3, "block", {"edge": list(edge)}))
            if self.condition == "shortage":
                result.extend((0, "outage", {"unit": uid}) for uid in list(self.units)[::2])
        return sorted(result, key=lambda event: event[0])

    def _flood_events(self, rng, tick, origin):
        queue = [(0, origin)]
        visited = {origin}
        pending = []
        while queue and len(pending) < 37:
            delay, node = queue.pop(0)
            severity = rng.uniform(4, 8) if delay == 0 else max(2.5, rng.uniform(5, 10) - delay * 0.10)
            pending.append((tick + delay, "incident", dict(kind="flood", node=node,
                           severity=severity, risk=rng.randint(200, 1400))))
            for target in sorted(self.graph[node], key=lambda n: self.points[n][1], reverse=True):
                if target in visited or self.points[target][1] < self.points[node][1] - 5:
                    continue
                visited.add(target)
                queue.append((delay + rng.randint(2, 5), target))
                if len(visited) <= 24 and rng.random() < 0.2:
                    pending.append((tick + delay + 2, "block", {"edge": [node, target]}))
        return sorted(pending, key=lambda event: event[0])

    def _quake_events(self, rng, tick, origin, magnitude):
        neighbors = sorted(self.nodes, key=lambda n: math.dist(self.points[n], self.points[origin]))
        pending = []
        for index, node in enumerate(neighbors[:max(2, int(magnitude * 2))]):
            distance = math.dist(self.points[node], self.points[origin])
            severity = min(10, max(3, magnitude + 2.3 - distance / 36 + rng.uniform(-0.8, 0.8)))
            pending.append((tick, "incident", dict(kind="quake", node=node, severity=severity,
                            risk=rng.randint(90, 650))))
            if index in (1, 3, 6):
                pending.append((tick + 8 + index, "incident", dict(kind="quake", node=node,
                                severity=severity * 0.67, risk=rng.randint(60, 160))))
        return pending

    def _busy_edges(self):
        return sorted(self.graph.edges, key=lambda e: (-self.graph.edges[e]["kind"],
                      math.dist(self.points[e[0]], (600, 400)) + math.dist(self.points[e[1]], (600, 400))))

    def _scheduled_events(self):
        while self.schedule and self.schedule[0][0] <= self.tick:
            _, action, payload = self.schedule.pop(0)
            self._apply_event(action, payload)

    def note(self, text, tone="neutral"):
        self.log.append({"tick": self.tick, "text": text, "tone": tone})

    def _apply_event(self, action, payload):
        if action == "incident":
            kind, node = payload["kind"], payload["node"]
            definition = self.types.get(kind)
            if self.mode == "city" and kind == "building_damage":
                definition = ("Building damage", 0.24, {"fire": 1})
            if definition is None or node not in self.graph:
                raise ValueError("Invalid incident type or location.")
            title, growth, requirements = definition
            severity = float(payload.get("severity", 6.0))
            risk = int(payload.get("risk", 15 if self.mode == "city" else 450))
            if not 0 < severity <= 10 or not 0 < risk <= 10000:
                raise ValueError("Severity or exposure is outside the simulation range.")
            requirements = requirements.copy()
            if kind == "fire" and severity >= 8.4:
                requirements["fire"] = 2 if severity < 9.5 else 3
            i = Incident(self.next_incident_id, node, kind, title, severity, risk, growth,
                         requirements, max(2, severity * 0.78), self.tick)
            self.next_incident_id += 1
            self.incidents[i.id] = i
            self.note(f"{title} reported · {self.location(node)}", kind)
        elif action == "block":
            a, b = payload["edge"]
            if not self.graph.has_edge(a, b):
                raise ValueError("Select an existing road first.")
            edge = frozenset((a, b))
            if edge not in self.blocked:
                self.blocked.add(edge)
                self.route_cache.clear()
                self._matrix = None
                for unit in self.units.values():
                    if unit.mode != "road" or not unit.route:
                        continue
                    if any(frozenset(pair) == edge for pair in zip([unit.node, *unit.route], unit.route)):
                        self._reroute(unit)
                self.note(f"Road closed · {self.graph.edges[a, b]['name']}", "warning")
        elif action == "delete":
            incident = self.incidents.get(int(payload["id"]))
            if not incident or incident.resolved is not None:
                raise ValueError("Only active incidents can be deleted.")
            released = []
            for unit in self.units.values():
                if unit.target == incident.id:
                    released.append(unit.id)
                    self._release(unit)
            del self.incidents[incident.id]
            payload = dict(id=incident.id, kind=incident.kind, node=incident.node, released=released)
            self.note(f"Deleted #{incident.id:03} {incident.title} · {self.location(incident.node)}", "warning")
        elif action == "relocate":
            incident = self.incidents.get(int(payload["id"]))
            node = payload["node"]
            if not incident or incident.resolved is not None:
                raise ValueError("Only active incidents can be moved.")
            if node not in self.nodes:
                raise ValueError("Choose a mapped street or district.")
            if incident.node == node:
                raise ValueError("Choose a different location.")
            old = self.location(incident.node)
            incident.node = node
            self.note(f"Moved #{incident.id:03} · {old} → {self.location(node)}", incident.kind)
            for unit in self.units.values():
                if unit.target == incident.id:
                    self._reroute(unit)
                    if unit.target is None:
                        self.note(f"{unit.id} released · no open route", "warning")
        elif action == "dispatch":
            unit = self.units.get(payload["unit"])
            incident = self.incidents.get(int(payload["id"]))
            if not unit or not incident or not self.assign(unit, incident):
                raise ValueError("Choose an available, compatible unit with a route to this incident.")
        elif action == "restore":
            unit = self.units.get(payload["unit"])
            if not unit or unit.status != "offline":
                raise ValueError("Choose a unit that is offline.")
            self._release(unit)
            self.note(f"{unit.id} returned to service", "success")
        elif action == "outage":
            unit = self.units.get(payload["unit"])
            if unit is None or unit.status == "offline":
                return
            self._release(unit, "offline")
            self.note(f"{unit.id} taken offline", "warning")
        elif action == "depot":
            node = payload["node"]
            if node not in self.stock:
                raise ValueError("Select a relief depot.")
            self.stock[node] = 0
            self.note(f"Relief depot lost · {self.location(node)}", "warning")
        elif action == "escalate":
            incident = self.incidents.get(int(payload["id"]))
            if incident is None or incident.resolved is not None:
                raise ValueError("Select an active incident.")
            incident.severity = min(10, incident.severity + 1.5)
            incident.remaining += 1.5
            self.note(f"{incident.title} escalated · #{incident.id:03}", "warning")
        elif action == "remove_unit":
            unit = self.units.get(payload["unit"])
            if unit is None:
                raise ValueError("Choose an existing unit.")
            del self.units[unit.id]
            self.note(f"{unit.id} removed from {unit.kind} fleet", "warning")
        elif action == "move_unit":
            unit = self.units.get(payload["unit"])
            node = payload["node"]
            if unit is None or node not in self.nodes:
                raise ValueError("Choose a unit and a mapped location.")
            unit.node, unit.progress = node, 0
            if unit.target is not None:
                self._reroute(unit)
                if unit.target is None:
                    self.note(f"{unit.id} released · no open route", "warning")
            self.note(f"{unit.id} repositioned · {self.location(node)}", unit.kind)
        elif action == "add_unit":
            kind, node = payload["kind"], payload["node"]
            mode = payload.get("mode", "road")
            allowed = ["road"]
            if self.mode == "national":
                allowed.append("water" if kind == "relief" else "air")
            if kind not in self.sectors or node not in self.nodes or mode not in allowed:
                raise ValueError("Invalid sector, transport or location.")
            prefix = {"fire":"E","medical":"M","police":"P","rescue":"R","relief":"L"}[kind]
            uid = f"{prefix}-{self.next_unit_id}"
            self.next_unit_id += 1
            self.units[uid] = Unit(uid, kind, node, node, {"road":1,"water":1.6,"air":3.6}[mode], mode)
            if kind == "relief":
                self.stock[node] = self.stock.get(node, 0) + (5 if mode == "water" else 10)
            self.note(f"{uid} joined {kind} fleet · {self.location(node)}", "success")
        elif action == "reinforce":
            template = self.units.get(payload["unit"])
            if template is None:
                raise ValueError("Select a unit to reinforce its station.")
            uid = f"{template.id.split('-')[0]}-X{self.next_unit_id}"
            self.next_unit_id += 1
            self.units[uid] = Unit(uid, template.kind, template.home, template.home, template.speed, template.mode)
            self.note(f"{uid} available at station", "success")
        else:
            raise ValueError("Unknown event.")
        self.events.append({"tick": self.tick, "action": action, "payload": payload})

    def inject(self, action, payload):
        self._inject(action, payload)
        # Live actions change the current snapshot without advancing the clock.
        self.history[-1] = self.metrics()

    def _inject(self, action, payload):
        if self.tick >= self.horizon:
            raise ValueError("This run is complete. Reset before injecting an event.")
        if self.mode == "national" and action in {"rain", "earthquake"}:
            node = payload["node"]
            if node not in self.graph:
                raise ValueError("Select a district.")
            rng = random.Random(self.seed * 1_000_003 + len(self.events))
            if action == "rain":
                intensity = min(10, max(1, float(payload.get("intensity", 6))))
                extra = self._flood_events(rng, self.tick, node)
                for _, event, params in extra:
                    if event == "incident":
                        params["severity"] = min(10, params["severity"] * (0.4 + 0.1 * intensity))
            else:
                extra = self._quake_events(rng, self.tick, node, min(9, max(4, float(payload.get("intensity", 7)))))
            self.events.append({"tick": self.tick, "action": action, "payload": payload})
            self.schedule = sorted(self.schedule + extra, key=lambda event: event[0])
            self.note(f"{action.title()} triggered · {node}", "warning")
            self._scheduled_events()
            return
        self._apply_event(action, payload)

    def location(self, node):
        if self.mode == "national":
            return node
        named_edges = [edge["name"] for edge in self.graph[node].values() if edge["name"] != "Local street"]
        return named_edges[0] if named_edges else "Dhanmondi"

    @cached_property
    def open_graph(self):
        return nx.subgraph_view(self.graph, filter_edge=lambda a, b: frozenset((a, b)) not in self.blocked)

    def route(self, start, end, mode):
        if start == end:
            return [], 0
        if mode != "road":
            return [end], self._cost(start, end, mode)
        if self.mode == "national":
            return self._district_route(start, end)
        key = (start, end)
        cache = self.route_cache if self.blocked else STATIC_ROUTES[self.mode]
        if len(cache) >= 8192:
            cache.clear()
        if key not in cache:
            def lower_bound(a, b):
                return math.dist(self.points[a], self.points[b]) / (49 if self.mode == "city" else 18)
            try:
                path = nx.astar_path(self.open_graph, start, end, heuristic=lower_bound, weight="cost")
                cache[key] = (path[1:], nx.path_weight(self.graph, path, "cost"))
            except nx.NetworkXNoPath:
                cache[key] = ([], math.inf)
        return cache[key]

    def _district_matrix(self):
        # The small district graph benefits from a dense shortest-path table per road state.
        if self._matrix is None:
            if not self.blocked and "table" in NATIONAL_TOPOLOGY:
                self._matrix = NATIONAL_TOPOLOGY["table"]
            else:
                nodes = tuple(self.graph)
                indices = {node: i for i, node in enumerate(nodes)}
                roads = nx.to_numpy_array(self.open_graph, nodelist=list(nodes), weight="cost", dtype=float)
                distances, predecessors = shortest_path(roads, method="FW", directed=False, return_predecessors=True)
                self._matrix = (nodes, indices, distances, predecessors)
                if not self.blocked:
                    NATIONAL_TOPOLOGY["table"] = self._matrix
        return self._matrix

    def route_cost(self, start, end, mode):
        if self.mode == "national" and mode == "road":
            _, indices, distances, _ = self._district_matrix()
            return float(distances[indices[start], indices[end]])
        return self.route(start, end, mode)[1]

    def _district_route(self, start, end):
        nodes, indices, distances, predecessors = self._district_matrix()
        source, location = indices[start], indices[end]
        distance = float(distances[source, location])
        if not math.isfinite(distance):
            return [], distance
        path = []
        while source != location:
            path.append(nodes[location])
            location = int(predecessors[source, location])
        return path[::-1], distance

    def _cost(self, a, b, mode):
        if mode == "road":
            return self.graph.edges[a, b]["cost"]
        return math.dist(self.points[a], self.points[b]) / 18

    def _release(self, unit, status="idle"):
        unit.target, unit.status, unit.route, unit.progress = None, status, [], 0

    def _reroute(self, unit):
        route, cost = self.route(unit.node, self.incidents[unit.target].node, unit.mode)
        if math.isinf(cost):
            self._release(unit)
            return
        if not route or not unit.route or route[0] != unit.route[0]:
            unit.progress = 0
        unit.route = route.copy()
        unit.status = "en route" if route else "on scene"

    def decision_slots(self, unit=None):
        free = []
        assigned = {}
        for candidate in self.units.values():
            if candidate.target is not None:
                key = (candidate.target, candidate.kind)
                assigned[key] = assigned.get(key, 0) + 1
        for incident in self.incidents.values():
            if incident.resolved is not None:
                continue
            for kind, count in incident.required.items():
                if unit is None or unit.kind == kind:
                    free.extend([(incident.id, kind)] * max(0, count - assigned.get((incident.id, kind), 0)))
        return free

    def eligible(self, unit, incident):
        if unit.status != "idle" or (incident.id, unit.kind) not in self.decision_slots(unit):
            return False
        if unit.kind == "relief" and not self.stock.get(unit.home, 0):
            return False
        return math.isfinite(self.route(unit.node, incident.node, unit.mode)[1])

    def assign(self, unit, incident):
        if not self.eligible(unit, incident):
            return False
        route, _ = self.route(unit.node, incident.node, unit.mode)
        unit.target, unit.route = incident.id, route.copy()
        unit.status = "en route" if route else "on scene"
        if unit.kind == "relief":
            self.stock[unit.home] -= 1
        self.note(f"{unit.id} dispatched to #{incident.id:03}", unit.kind)
        return True

    def utility(self, unit, incident):
        eta = self.route_cost(unit.node, incident.node, unit.mode) / unit.speed
        if self.policy == "nearest":
            return 1 / (1 + eta)
        urgency = incident.severity * incident.risk * (1 + incident.growth)
        return urgency / (1 + eta)

    def dispatch(self):
        units = [unit for unit in self.units.values() if unit.status == "idle"]
        slots = self.decision_slots()
        if not units or not slots:
            return
        scores = np.zeros((len(units), len(slots) + len(units)))
        for i, unit in enumerate(units):
            if unit.kind == "relief" and not self.stock.get(unit.home, 0):
                continue
            for j, (target, kind) in enumerate(slots):
                if unit.kind == kind:
                    scores[i, j] = self.utility(unit, self.incidents[target])
        if self.policy == "optimizer":
            # Solve the current assignment matrix, with dummy columns to allow units to hold.
            rows, cols = linear_sum_assignment(scores, maximize=True)
            pairs = zip(rows, cols)
        else:
            pairs = sorted(zip(*np.nonzero(scores)), key=lambda pair: -scores[pair])
        used = set()
        for i, j in pairs:
            if j < len(slots) and j not in used and scores[i, j] > 0:
                if self.assign(units[i], self.incidents[slots[j][0]]):
                    used.add(j)

    def _move(self, unit):
        travel_budget = unit.speed
        while unit.route and travel_budget > 0:
            target = unit.route[0]
            cost = max(1e-6, self._cost(unit.node, target, unit.mode))
            left = cost * (1 - unit.progress)
            if left > travel_budget:
                unit.progress += travel_budget / cost
                return
            travel_budget -= left
            unit.node, unit.progress = target, 0
            unit.route.pop(0)
        if not unit.route:
            unit.status = "on scene"

    def advance(self, auto_dispatch=True):
        if self.tick >= self.horizon:
            return
        if auto_dispatch:
            self.dispatch()
        self.tick += 1
        for unit in self.units.values():
            if unit.status == "en route":
                self._move(unit)
        for incident in self.incidents.values():
            if incident.resolved is not None:
                continue
            on_scene = [u for u in self.units.values() if u.target == incident.id and u.status == "on scene"]
            attended = all(sum(u.kind == kind for u in on_scene) >= count
                           for kind, count in incident.required.items())
            if attended:
                if incident.first_response is None:
                    incident.first_response = self.tick
                    self.note(f"Response on scene · #{incident.id:03}", "success")
                incident.remaining -= sum(0.65 if u.mode != "road" else 1 for u in on_scene)
                incident.severity = max(0.5, incident.severity - 0.65)
                if incident.remaining <= 0:
                    incident.resolved = self.tick
                    for unit in self.units.values():
                        if unit.target == incident.id:
                            self._release(unit)
                    self.note(f"{incident.title} resolved · #{incident.id:03}", "success")
            else:
                incident.severity = min(10, incident.severity + incident.growth)
                self.harm += incident.severity * incident.risk / (10 if self.mode == "national" else 1)
                if self.mode == "city" and incident.kind == "fire":
                    self.property_damage += incident.severity ** 2 / 10
                if self.mode == "national" and incident.kind == "quake":
                    self.death_estimate += incident.risk * incident.severity * 0.00009
        self._scheduled_events()
        self._record_metrics()

    def metrics(self):
        incidents = list(self.incidents.values())
        responded = [i.first_response - i.spawned for i in incidents if i.first_response is not None]
        total_risk = sum(i.risk for i in incidents)
        # Exposure belongs to an incident. The simulation has no person IDs
        # with which to deduplicate residents across overlapping disasters.
        reached = sum(i.risk for i in incidents if i.first_response is not None)
        return {
            "affected": total_risk, "reached": reached, "awaiting": total_risk - reached,
            "coverage": reached / total_risk if total_risk else None,
            "harm": round(self.harm, 1), "property": round(self.property_damage, 1),
            "estimated_deaths": round(self.death_estimate, 1),
            "resolved": sum(i.resolved is not None for i in incidents),
            "active": sum(i.resolved is None for i in incidents),
            "critical": sum(i.resolved is None and i.severity >= 8 for i in incidents),
            "response": round(sum(responded) / len(responded), 1) if responded else None,
            "ready": sum(u.status == "idle" for u in self.units.values()),
            "reached24": sum(i.risk for i in incidents if i.first_response is not None and
                             i.first_response - i.spawned <= 24) / max(1, total_risk),
            "reached72": sum(i.risk for i in incidents if i.first_response is not None and
                             i.first_response - i.spawned <= 72) / max(1, total_risk),
            "unserved_districts": len({i.node for i in incidents if i.first_response is None} -
                                      {i.node for i in incidents if i.first_response is not None}),
        }

    def _record_metrics(self):
        self.history.append(self.metrics())

    def state(self):
        units = []
        for unit in self.units.values():
            row = asdict(unit)
            p = self.points[unit.node]
            q = self.points[unit.route[0]] if unit.route else p
            if unit.route:
                legs = list(zip([unit.node, *unit.route], unit.route))
                costs = [self._cost(a, b, unit.mode) for a, b in legs]
                row["eta"] = math.ceil((sum(costs) - unit.progress * costs[0]) / unit.speed)
            row["xy"] = [a + (b - a) * unit.progress for a, b in zip(p, q)]
            units.append(row)
        return {
            "mode": self.mode, "seed": self.seed, "policy": self.policy, "condition": self.condition,
            "tick": self.tick, "horizon": self.horizon, "metrics": self.metrics(), "history": self.history,
            "incidents": [{**asdict(i), "location": self.location(i.node)} for i in self.incidents.values()],
            "units": units, "blocked": [sorted(edge) for edge in sorted(self.blocked, key=lambda e: sorted(e))],
            "log": self.log[-48:], "stock": self.stock,
        }

    def map_data(self):
        return {
            "points": {node: self.points[node] for node in self.graph},
            "edges": [[a, b, data["kind"]] for a, b, data in self.graph.edges(data=True)],
            "labels": self.labels, "shapes": self.shapes,
            "meters_per_unit": city_meters_per_unit() if self.mode == "city" else None,
            "types": {kind: value[0] for kind, value in self.types.items()},
            "locations": self.nodes, "sectors": self.sectors,
            "placeNames": {node: self.location(node) for node in self.nodes},
        }

