"""Library index: model lookup, roles, footprints, scale and the measure cache."""
import json
import math
import os
from .config import BASE, FOOTPRINT_CACHE, HU, INDEX, SCALES, load_json
from .stl import measure, name_bounds


_INDEX = None


def index():
    global _INDEX
    if _INDEX is None:
        _INDEX = load_json(INDEX, {"items": []}).get("items", [])
    return _INDEX


_BY_KEY = None


def by_key():
    global _BY_KEY
    if _BY_KEY is None:
        _BY_KEY = {i["r"] + "/" + i["p"]: i for i in index()}
    return _BY_KEY


def item_of(key):
    return by_key().get(key)


def is_standee(item):
    """Mirror of the editor's rule: terrain-tagged floor/grate/door pieces are tiles."""
    if not item:
        return False
    if item.get("k") == "mini":
        return True
    return item.get("k") == "terrain" and role_of(item) in ("prop", "hazard")


ROLE_RULES = (
    ("corridor", ("corridor", "hallway", "passage")),
    ("door", ("door", "gate", "portcullis")),
    ("stairs", ("stair", "step", "ramp", "ladder")),
    ("grate", ("grate", "grill", "pit", "hole")),
    ("pillar", ("pillar", "column", "post")),
    ("hazard", ("trap", "spike", "blade")),
    ("corner", ("corner",)),
    ("wall", ("wall", "crenel")),
    ("floor", ("floor", "ground", "deck")),
    ("prop", ("barrel", "crate", "chest", "table", "chair", "bed", "pot", "sack",
              "bookcase", "shelf", "altar", "statue", "fountain", "cart", "stool",
              "candle", "lantern", "anvil", "forge", "well", "coffin", "sarcophagus")),
)


def role_of(item):
    """Coarse purpose, so a model can be placed sensibly."""
    if not item:
        return "unknown"
    kind = item.get("k")
    if kind == "mini":
        return "mini"
    if kind == "base":
        return "base"
    if kind == "clip":
        return "clip"
    low = item["n"].lower()
    for role, words in ROLE_RULES:
        if any(w in low for w in words):
            return role
    if kind == "terrain":
        return "prop"
    if kind == "floor":
        return "floor"
    if kind == "wall":
        return "wall"
    return "tile"


WALKABLE_ROLES = ("floor", "corridor", "grate", "stairs", "tile")


SOLID_ROLES = ("wall", "corner", "door", "pillar")


_CACHE = None


_CACHE_DIRTY = False


def cache():
    global _CACHE
    if _CACHE is None:
        raw = load_json(FOOTPRINT_CACHE, {})
        _CACHE = {k: v for k, v in raw.items() if isinstance(v, dict)} if isinstance(raw, dict) else {}
    return _CACHE


def _flush_on_exit():
    """Measurements are expensive; never lose them when a process ends."""
    try:
        flush_cache()
    except Exception:
        pass


import atexit  # noqa: E402

atexit.register(_flush_on_exit)


def flush_cache():
    if _CACHE_DIRTY:
        save_cache()


def save_cache():
    global _CACHE_DIRTY
    _CACHE_DIRTY = False
    tmp = FOOTPRINT_CACHE + ".tmp"
    try:
        with open(tmp, "w") as fh:
            json.dump(cache(), fh)
        os.replace(tmp, FOOTPRINT_CACHE)
    except OSError:
        pass


def model_scale(key, item, height_mm):
    """Same rule the editor uses: per-model override, else shrink minis >100mm."""
    overrides = load_json(SCALES, {})
    if isinstance(overrides, dict):
        val = overrides.get(key)
        if isinstance(val, (int, float)) and val > 0:
            return float(val)
    if item and item.get("k") == "mini" and height_mm and height_mm > 100:
        return round(30.0 / height_mm, 3)
    return 1.0


def fp_from_name(item):
    """Footprint in half-cells straight from the file name (`2x2`, `1.5x3`, `100x100mm`).

    The editor does exactly this (js/items.js fpOf), so trusting names keeps the
    MCP in step with the UI and avoids opening thousands of STLs.
    """
    b = name_bounds(item.get("n") or "")
    if not b:
        return None
    return [max(1, int(round(b[0] / HU))), max(1, int(round(b[1] / HU)))]


def describe(key):
    """Cached geometry + semantics for one model (opens the STL if needed)."""
    global _CACHE_DIRTY
    c = cache()
    meta = c.get(key)
    if meta and meta.get("src", "mesh") == "mesh":
        return meta
    item = item_of(key)
    if not item:
        return None
    info = measure(os.path.join(BASE, item["r"], item["p"]))
    if info:
        w, d, h, tall, open_ = info
        sc = model_scale(key, item, h)
        fp = [max(1, int(round(w * sc / HU))), max(1, int(round(d * sc / HU)))]
    else:
        b = name_bounds(item["n"])
        if b:
            fp = [max(1, int(round(b[0] / HU))), max(1, int(round(b[1] / HU)))]
        else:
            fp = [2, 2]
        h, tall, open_ = 0, [], []
        sc = 1.0
    meta = {"fp": fp, "h": h, "tall": tall, "open": open_, "scale": sc,
            "src": "mesh" if info else "name"}
    c[key] = meta
    _CACHE_DIRTY = True
    return meta


def footprint(key):
    """Plan footprint in half-cells, from the name (cheap).

    Same rule as the editor: an explicit size in the name wins, otherwise the
    piece is assumed to be one inch square. Nothing is opened here — a sweep of
    the whole library has to stay instant. Use `fp_exact` when geometry matters.
    """
    global _CACHE_DIRTY
    c = cache()
    meta = c.get(key)
    if meta:
        return meta["fp"]
    item = item_of(key)
    if not item:
        return [2, 2]
    fp = fp_from_name(item) or [2, 2]
    if role_of(item) == "mini":
        # a printed miniature stands on a 1 inch base = 2 half-cells, whatever
        # the mesh size says (same rule as the editor's fpCells)
        fp = [max(2, fp[0]), max(2, fp[1])]
    # provisional entry; describe() upgrades it if anyone needs heights/sides
    c[key] = {"fp": fp, "h": 0, "tall": [], "open": [], "scale": 1.0, "src": "name"}
    _CACHE_DIRTY = True
    return fp


def fp_exact(key):
    """Footprint from the actual mesh (measured once, then cached)."""
    meta = describe(key)
    return meta["fp"] if meta else [2, 2]


def rot_fp(fp, rot):
    return [fp[1], fp[0]] if rot % 180 else list(fp)


def rot_side(side, rot):
    """Where a model-local side points after `rot` degrees (app rotates by -rot)."""
    if not side:
        return None
    vec = {"x-": (-1, 0), "x+": (1, 0), "z-": (0, -1), "z+": (0, 1)}.get(side)
    if not vec:
        return None
    import math
    a = math.radians(-rot)
    x = vec[0] * math.cos(a) + vec[1] * math.sin(a)
    z = -vec[0] * math.sin(a) + vec[1] * math.cos(a)
    if abs(x) > abs(z):
        return "x+" if x > 0 else "x-"
    return "z+" if z > 0 else "z-"


def orient_for(model, facing, along):
    """Pick a rotation that points the model's wall face `facing` while the piece
    runs along `along` ("x" or "z"). Returns None when the mesh gives no cue."""
    meta = describe(model)
    if not meta:
        return None
    fp0 = meta["fp"]
    tall = meta["tall"][0] if meta["tall"] else None
    square = fp0[0] == fp0[1]
    for rot in (0, 90, 180, 270):
        fp = rot_fp(fp0, rot)
        if not square:                       # only rectangular pieces have a run axis
            if (along == "x") != (fp[0] >= fp[1]):
                continue
        if not tall:
            return rot
        if rot_side(tall, rot) == facing:
            return rot
    return None


CORNER_SIDES = {
    "nw": {"z-", "x-"},
    "ne": {"z-", "x+"},
    "se": {"z+", "x+"},
    "sw": {"z+", "x-"},
}


def corner_rot(model, corner):
    """Derive a corner piece's rotation from its measured wall sides."""
    meta = describe(model)
    if not meta or len(meta["tall"]) != 2:
        return {"nw": 0, "ne": 90, "se": 180, "sw": 270}[corner]
    want = CORNER_SIDES[corner]
    for rot in (0, 90, 180, 270):
        have = {rot_side(t, rot) for t in meta["tall"]}
        if have == want:
            return rot
    return 0


def wall_sides(key):
    """Which sides actually carry wall material, measured at the boundary.

    `tall` (from measure()) describes where the mesh is high, which is mirrored
    for depth and says nothing about inset geometry — a concave corner looks the
    same. This samples the outer band and reports the sides whose boundary is
    genuinely walled, which is what placement needs.
    """
    from .stl import BIN_STL, read_stl_body
    c = cache()
    meta = c.get(key)
    if meta and "wall" in meta:
        return meta["wall"]
    item = item_of(key)
    if not item:
        return []
    body = read_stl_body(os.path.join(BASE, item["r"], item["p"]))
    if not body:
        return []
    data, count = body
    lo = [float("inf")] * 3
    hi = [float("-inf")] * 3
    for i in range(count):
        v = BIN_STL.unpack_from(data, 84 + i * 50)
        for o in (3, 6, 9):
            for k in range(3):
                val = v[o + k]
                if val < lo[k]:
                    lo[k] = val
                if val > hi[k]:
                    hi[k] = val
    height = hi[2] - lo[2]
    if height <= 0:
        meta = meta or {}
        meta["wall"] = []
        c[key] = meta
        return []
    width = max(1e-6, hi[0] - lo[0])
    depth = max(1e-6, hi[1] - lo[1])
    band = 0.12
    edge = {"x-": 0, "x+": 0, "z-": 0, "z+": 0}
    total = 0
    step = max(1, count // 60000)          # 60k samples is plenty for a ratio
    for i in range(0, count, step):
        v = BIN_STL.unpack_from(data, 84 + i * 50)
        top = max(v[5], v[8], v[11])
        if top < lo[2] + height * 0.6:
            continue                      # floor triangle
        cx = (v[3] + v[6] + v[9]) / 3
        cy = (v[4] + v[7] + v[10]) / 3
        total += 1
        if cx < lo[0] + width * band:
            edge["x-"] += 1
        if cx > hi[0] - width * band:
            edge["x+"] += 1
        if cy < lo[1] + depth * band:
            edge["z-"] += 1
        if cy > hi[1] - depth * band:
            edge["z+"] += 1
    sides = [] if not total else [k for k, n in edge.items() if n / total >= 0.12]
    meta = meta or {"fp": fp_from_name(item) or [2, 2], "h": 0, "tall": [], "open": [],
                    "scale": 1.0, "src": "name"}
    meta["wall"] = sides
    meta["edge"] = {k: round(n / total, 3) for k, n in edge.items()} if total else {}
    c[key] = meta
    _CACHE_DIRTY = True
    return sides


def wall_strength(key):
    """Edge density per side (0..1): which side actually carries the wall face."""
    meta = cache().get(key)
    if not meta or "edge" not in meta:
        wall_sides(key)
        meta = cache().get(key) or {}
    return meta.get("edge", {})


def rotation_for_face(key, want):
    """Rotation putting the piece's *strongest* walled side on `want`.

    A wall often has thin end caps, so "any rotation where z- is walled" can put
    the end cap on the front and leave the face pointing inward. This uses the
    measured strength instead.
    """
    edge = wall_strength(key)
    if not edge:
        return None
    strongest = max(edge, key=lambda k: edge[k])
    for rot in (0, 90, 180, 270):
        if rot_side(strongest, rot) == want:
            return rot
    return None


def rotation_for_corner(key, want_pair):
    """Rotation putting a corner's two strongest sides on `want_pair`."""
    edge = wall_strength(key)
    if not edge:
        return None
    top2 = sorted(edge, key=lambda k: edge[k], reverse=True)[:2]
    for rot in (0, 90, 180, 270):
        if {rot_side(t, rot) for t in top2} == set(want_pair):
            return rot
    return None


def corner_info(key):
    """Decide whether a 1x1/2x2 corner piece is genuinely an *outer* corner.

    Sampling wall material per plan quadrant is the reliable test: a usable
    corner leaves exactly one quadrant empty (the side the room opens onto) and
    carries its walls on the two sides bounding the opposite quadrant. A piece
    walled on all four quadrants is a closed cell that reads as just another
    wall — that is what made a "corner" look like a long wall.
    """
    from .stl import BIN_STL, read_stl_body
    c = cache()
    meta = c.get(key) or {}
    if "corner" in meta:
        return meta["corner"]
    item = item_of(key)
    body = read_stl_body(os.path.join(BASE, item["r"], item["p"])) if item else None
    if not body:
        return {"usable": False, "reason": "unreadable"}
    data, count = body
    step = max(1, count // 40000)
    lo = [float("inf")] * 3
    hi = [float("-inf")] * 3
    for i in range(0, count, step):
        v = BIN_STL.unpack_from(data, 84 + i * 50)
        for o in (3, 6, 9):
            for k in range(3):
                val = v[o + k]
                if val < lo[k]:
                    lo[k] = val
                if val > hi[k]:
                    hi[k] = val
    height = hi[2] - lo[2] or 1.0
    mx, mz = (lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2
    q = {"x-z-": 0, "x-z+": 0, "x+z-": 0, "x+z+": 0}
    for i in range(0, count, step):
        v = BIN_STL.unpack_from(data, 84 + i * 50)
        if max(v[5], v[8], v[11]) < lo[2] + height * 0.6:
            continue
        cx = (v[3] + v[6] + v[9]) / 3
        cy = (v[4] + v[7] + v[10]) / 3
        q[("x-" if cx < mx else "x+") + ("z-" if cy < mz else "z+")] += 1
    total = sum(q.values()) or 1
    dens = {k: round(v / total, 3) for k, v in q.items()}
    empty = [k for k, v in dens.items() if v <= 0.06]
    if len(empty) != 1:
        info = {"usable": False, "density": dens,
                "reason": "walls on %d quadrants (need exactly one open corner)"
                          % (4 - len(empty))}
    else:
        ex, ez = empty[0][:2], empty[0][2:]
        walls = ("x+" if ex == "x-" else "x-"), ("z+" if ez == "z-" else "z-")
        info = {"usable": True, "walls": list(walls), "open": empty[0], "density": dens}
    meta["corner"] = info
    c[key] = meta
    _CACHE_DIRTY = True
    return info


def rotation_for_walls(key, want, exact=False):
    """Rotation that puts this piece's wall sides where you want them.

    A wall piece often carries thin end caps (walls on x- and x+ as well as the
    face), so by default the wanted sides only have to be *covered*; pass
    exact=True to demand the sets match exactly.
    """
    have = set(wall_sides(key))
    want = set(want)
    if not have:
        return None
    best = None
    for rot in (0, 90, 180, 270):
        turned = {rot_side(t, rot) for t in have}
        if exact and turned != want:
            continue
        if not want <= turned:
            continue
        extra = len(turned - want)
        if best is None or extra < best[0]:
            best = (extra, rot)
    return best[1] if best else None


def model_brief(key, item, measure=False):
    """Compact model info. `measure=True` opens the STL; the default only reads
    what is already known so search-style sweeps stay instant."""
    c = cache()
    meta = c.get(key)
    if measure or (meta and meta.get("src") == "mesh"):
        meta = describe(key) or meta
    fp = (meta or {}).get("fp") or footprint(key)
    meta = meta or {"fp": fp, "h": 0, "tall": [], "open": [], "scale": 1.0}
    return {
        "model": key,
        "name": item["n"],
        "role": role_of(item),
        "kind": item.get("k"),
        "tags": item.get("t", []),
        "footprint_cells": fp,
        "footprint_inches": [round(fp[0] * 0.5, 2), round(fp[1] * 0.5, 2)],
        "height_mm": meta["h"],
        "scale": meta.get("scale", 1.0),
        "tall_sides": meta["tall"],
        "wall_sides": wall_sides(key) if (meta.get("src") == "mesh" or measure) else [],
        "open_sides": meta["open"],
        "standee": is_standee(item),
    }
