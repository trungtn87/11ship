#!/usr/bin/env python3
"""Build a deterministic, public-only Cao Bang route sample from repository OSM data."""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import math
import random
from dataclasses import dataclass
from pathlib import Path

from geographiclib.geodesic import Geodesic

ROOT = Path(__file__).resolve().parents[3]
HERE = Path(__file__).resolve().parents[1]
PBF = ROOT / "ops/m14/data/caobang.osm.pbf"
GEOJSON = ROOT / "mobile/gps-test/app/src/main/assets/caobang/map.geojson"
OUT = HERE / "datasets/test_routes.csv"
CONFIG = HERE / "config/audit_config.json"
SHOPS = HERE / "config/public_shops.json"
BOUNDS = (106.0, 22.43, 106.52, 22.91)


@dataclass(frozen=True)
class Point:
    lat: float
    lng: float
    osm_way: int
    highway: str
    name: str
    tags: str


class Roads:
    def __init__(self) -> None:
        self.groups: dict[str, list[Point]] = {k: [] for k in ("main", "small", "bridge", "oneway", "outskirts", "all")}

    def load(self, path: Path) -> None:
        data = json.loads(path.read_text(encoding="utf-8"))
        for ordinal, feature in enumerate(data["features"], 1):
            geometry, props = feature.get("geometry") or {}, feature.get("properties") or {}
            highway = props.get("highway")
            coords = geometry.get("coordinates") or []
            if highway and geometry.get("type") == "LineString" and len(coords) >= 2:
                self.add(ordinal, highway, props.get("name", ""), coords)

    def add(self, way_id: int, highway: str, name: str, coordinates: list) -> None:
        nodes = [coordinates[0], coordinates[len(coordinates)//2], coordinates[-1]]
        tags = {"classification_source": "derived map.geojson; bridge/oneway tags not exported"}
        folded_name = name.casefold()
        bridge_hint = "cầu" in folded_name or "bridge" in folded_name
        for lng, lat in nodes:
            if not (BOUNDS[1] <= lat <= BOUNDS[3] and BOUNDS[0] <= lng <= BOUNDS[2]):
                continue
            p = Point(lat, lng, way_id, highway, name, json.dumps(tags, ensure_ascii=False, sort_keys=True))
            self.groups["all"].append(p)
            if highway in {"trunk", "primary", "secondary", "tertiary", "trunk_link", "primary_link", "tertiary_link"}:
                self.groups["main"].append(p)
            if highway in {"residential", "service", "unclassified", "track"}:
                self.groups["small"].append(p)
            if bridge_hint:
                self.groups["bridge"].append(p)
            if highway in {"trunk_link", "primary_link", "tertiary_link", "motorway"}:
                self.groups["oneway"].append(p)
            if Geodesic.WGS84.Inverse(22.6667, 106.2583, lat, lng)["s12"] >= 4500:
                self.groups["outskirts"].append(p)


def distance(a: dict, b: Point) -> float:
    return Geodesic.WGS84.Inverse(a["lat"], a["lng"], b.lat, b.lng)["s12"]


def choose(pool: list[Point], shop: dict, target: int, used: set[tuple], rng: random.Random) -> Point:
    candidates = [p for p in pool if (p.osm_way, round(p.lat, 6), round(p.lng, 6)) not in used]
    if not candidates:
        raise RuntimeError("candidate pool exhausted")
    # A deterministic 300-point search is ample for stratified sampling and keeps
    # generation fast on a laptop; this is not an optimizer of routing results.
    sample = rng.sample(candidates, min(300, len(candidates)))
    return min(sample, key=lambda p: abs(distance(shop, p) - target))


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--pbf", type=Path, default=PBF, help="used for provenance checksum")
    parser.add_argument("--geojson", type=Path, default=GEOJSON)
    parser.add_argument("--out", type=Path, default=OUT)
    args = parser.parse_args()
    roads = Roads()
    roads.load(args.geojson)
    shops = json.loads(SHOPS.read_text(encoding="utf-8"))["shops"]
    rng = random.Random(1101)
    plan = [
        ("noi_thanh_duong_chinh", 20, "main", [500, 1000, 2000, 3000]),
        ("ngo_nho_duong_dan_sinh", 20, "small", [100, 300, 700, 1500]),
        ("qua_cau_ven_song", 10, "bridge", [300, 700, 1500, 3000]),
        ("duong_mot_chieu", 10, "oneway", [300, 700, 1500, 3000]),
        ("ngoai_thanh_doi_doc", 10, "outskirts", [5000, 7000, 10000]),
        ("sat_moc_phi_nghien_cuu", 20, "all", [950, 1000, 1050, 2950, 3000, 3050, 4950, 5000, 5050, 9950]),
        ("thay_the_don_hang_bang_osm_cong_khai", 10, "all", [500, 1500, 3000, 5000]),
    ]
    rows, used, index = [], set(), 1
    for group, count, key, targets in plan:
        pool = roads.groups[key] or roads.groups["all"]
        for i in range(count):
            shop = shops[(index - 1) % len(shops)]
            target = targets[i % len(targets)]
            point = choose(pool, shop, target, used, rng)
            used.add((point.osm_way, round(point.lat, 6), round(point.lng, 6)))
            rows.append({
                "route_id": f"CB-{index:03d}", "test_group": group,
                "a_lat": f"{shop['lat']:.8f}", "a_lng": f"{shop['lng']:.8f}",
                "b_lat": f"{point.lat:.8f}", "b_lng": f"{point.lng:.8f}",
                "a_description": shop["label"], "b_description": f"OSM-derived GeoJSON feature {point.osm_way} ({point.highway})",
                "source": "public production shop + repository OSM 2026-10-14",
                "notes": f"target={target}m; name={point.name or 'unnamed'}; tags={point.tags}",
                "production_shop_id": shop["id"], "wgs84_distance_m": f"{distance(shop, point):.3f}",
            })
            index += 1
    args.out.parent.mkdir(parents=True, exist_ok=True)
    with args.out.open("w", encoding="utf-8", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=rows[0].keys(), lineterminator="\n")
        writer.writeheader(); writer.writerows(rows)
    digest = hashlib.sha256(args.pbf.read_bytes()).hexdigest()
    config = json.loads(CONFIG.read_text(encoding="utf-8"))
    config["osm_pbf_sha256"] = digest
    config["generated_at"] = "2026-12-01T07:00:00Z"
    with CONFIG.open("w", encoding="utf-8", newline="\n") as stream:
        stream.write(json.dumps(config, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps({"routes": len(rows), "directed_routes": len(rows)*2, "pbf_sha256": digest, "output": str(args.out)}))


if __name__ == "__main__":
    main()
