"""Prepare reusable map data and routing graphs."""
from functools import lru_cache
import json
import math
from pathlib import Path
import xml.etree.ElementTree as ET

import networkx as nx

DATA = Path(__file__).parent / "data"
ROAD_CLASSES = {
    "primary": 3, "secondary": 3, "tertiary": 2, "residential": 1,
    "unclassified": 1, "service": 0, "living_street": 0,
    "primary_link": 2, "secondary_link": 2, "tertiary_link": 1,
}


def projector(west, south, east, north, height=760):
    latitude = math.radians((south + north) / 2)
    factor = math.cos(latitude)
    scale = min(1110 / ((east - west) * factor), height / (north - south))

    def project(lon, lat):
        return [round(600 + (lon - (west + east) / 2) * scale * factor, 2),
                round(410 - (lat - (south + north) / 2) * scale, 2)]

    return project


def city():
    root = ET.parse(DATA / "dhanmondi.osm").getroot()
    bounds = root.find("bounds").attrib
    project = projector(*(float(bounds[k]) for k in ("minlon", "minlat", "maxlon", "maxlat")), height=850)
    points = {n.get("id"): project(float(n.get("lon")), float(n.get("lat")))
              for n in root.findall("node")}
    graph = nx.Graph()
    shapes = []
    names = {}
    outlines = {}
    for way in root.findall("way"):
        tags = {tag.get("k"): tag.get("v") for tag in way.findall("tag")}
        refs = [nd.get("ref") for nd in way.findall("nd")]
        if not refs or any(ref not in points for ref in refs):
            continue
        if refs[0] == refs[-1]:
            outlines[way.get("id")] = [points[i] for i in refs]
        street = ROAD_CLASSES.get(tags.get("highway"))
        if street is not None:
            for a, b in zip(refs, refs[1:]):
                distance = math.dist(points[a], points[b])
                if distance > 0:
                    graph.add_edge(a, b, kind=street, cost=distance / 49, name=tags.get("name", "Local street"))
            if street >= 2 and tags.get("name"):
                names.setdefault(tags["name"], points[refs[len(refs) // 2]])
        elif tags.get("natural") == "water" or tags.get("waterway") == "riverbank":
            shapes.append(["water", [points[i] for i in refs]])
        elif tags.get("leisure") in {"park", "pitch", "garden"} or tags.get("landuse") in {"grass", "forest", "recreation_ground"}:
            shapes.append(["park", [points[i] for i in refs]])
        elif tags.get("building") and refs[0] == refs[-1]:
            path = [points[i] for i in refs]
            if any(-60 < x < 1260 and -60 < y < 880 for x, y in path):
                shapes.append(["building", path])
    for relation in root.findall("relation"):
        tags = {tag.get("k"): tag.get("v") for tag in relation.findall("tag")}
        if tags.get("natural") != "water" or tags.get("type") != "multipolygon":
            continue
        members = [part for part in relation.findall("member") if part.get("type") == "way"]
        outer = [member.get("ref") for member in members if member.get("role") == "outer"]
        if outer and all(ref in outlines for ref in outer):
            # A bbox extract can omit islands beyond the map while retaining the complete shoreline.
            rings = [outlines[member.get("ref")] for member in members if member.get("ref") in outlines]
            shapes.append(["water_rings", rings])
    graph = graph.subgraph(max(nx.connected_components(graph), key=len)).copy()
    visible = [n for n in graph if 35 < points[n][0] < 1165 and 45 < points[n][1] < 755]
    landmarks = [
        ["DHANMONDI", [440, 173]], ["DHANMONDI LAKE", [640, 397]],
        ["KALABAGAN", [928, 274]], ["JIGATOLA", [358, 660]],
    ]
    return graph, points, visible, shapes, landmarks + [[name, xy, "street"] for name, xy in sorted(names.items())]


def polygon_rings(geometry):
    coordinates = geometry["coordinates"]
    return [coordinates] if geometry["type"] == "Polygon" else coordinates


def national():
    data = json.loads((DATA / "bangladesh.geojson").read_text(encoding="utf-8-sig"))
    project = projector(88.0, 20.55, 92.72, 26.69, height=730)
    points, shapes = {}, []
    for item in data["features"]:
        name = item["properties"]["shapeName"]
        polygons = polygon_rings(item["geometry"])
        exterior = max((p[0] for p in polygons), key=len)
        center = tuple(sum(pair[i] for pair in exterior) / len(exterior) for i in (0, 1))
        points[name] = project(*center)
        for polygon in polygons:
            shapes.append([name, [[project(*pair) for pair in ring] for ring in polygon]])
    graph = nx.Graph()
    graph.add_nodes_from(points)
    for a in points:
        neighbors = sorted((math.dist(points[a], points[b]), b) for b in points if a != b)
        for distance, b in neighbors[:3]:
            graph.add_edge(a, b, cost=distance / 18, kind=1, name=f"{a}–{b} corridor")
    # Connect isolated clusters using their nearest pair, for the illustrative transport network.
    while not nx.is_connected(graph):
        group = max(nx.connected_components(graph), key=len)
        distance, a, b = min((math.dist(points[a], points[b]), a, b)
                             for a in group for b in points.keys() - group)
        graph.add_edge(a, b, cost=distance / 18, kind=1, name=f"{a}–{b} corridor")
    return graph, points, list(points), shapes, []


@lru_cache(maxsize=2)
def load_map(mode):
    return city() if mode == "city" else national()


def nearest(nodes, points, coordinate):
    return min(nodes, key=lambda n: math.dist(points[n], coordinate))



@lru_cache(maxsize=1)
def city_meters_per_unit():
    bounds = ET.parse(DATA / "dhanmondi.osm").getroot().find("bounds").attrib
    west, south, east, north = (float(bounds[k]) for k in ("minlon", "minlat", "maxlon", "maxlat"))
    project = projector(west, south, east, north, height=850)
    height = abs(project(west, south)[1] - project(west, north)[1])
    return (north - south) * 111_132 / height
