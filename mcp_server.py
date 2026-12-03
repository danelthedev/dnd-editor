#!/usr/bin/env python3
"""MCP server (stdio, stdlib only) so an AI can generate dnd-editor dungeons.

Talks the Model Context Protocol over stdin/stdout and reads/writes the same
files the web app uses:
  ~/Dungeons&Dragons/dungeons/<id>/design.json   layouts
  <app>/index.json                               model library
  <app>/inventory.json                           how many of each piece you own

Coordinates are half-cells: 1 cell = 0.5 inch, so a 2x2 inch tile is 4x4 cells.
The buildable board is 64x64 inches = 128x128 cells.

Add to an MCP client (e.g. Claude Desktop) as:
  {"mcpServers": {"dnd-editor": {"command": "python3",
    "args": ["/home/danel/Projects/dnd-editor/mcp_server.py"]}}}
"""
import json
import os
import re
import shutil
import struct
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
BASE = "/home/danel/Dungeons&Dragons"
DUNGEONS = os.path.join(BASE, "dungeons")
INDEX = os.path.join(HERE, "index.json")
INVENTORY = os.path.join(HERE, "inventory.json")
FOOTPRINT_CACHE = os.path.join(HERE, "footprints.json")
SCALES = os.path.join(HERE, "scales.json")

DU = 25.4                      # mm per inch
HU = DU / 2                    # mm per half-cell
HGRID = 128                    # half-cells per side (64 inches)
CELL_LIMIT = 5000
STD_LIMIT = 2000
CID = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
CELLKEY = re.compile(r"^\d+,\d+$")
LOCK_TAGS = ("openlock", "dragonlock", "dragonbite", "infinitylock", "magnetic")
TILE_KINDS = ("tile", "floor", "wall", "door", "base", "clip")

PROTOCOL = "2024-11-05"


# ---------------------------------------------------------------- library ----
def load_json(path, default):
    try:
        with open(path) as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return default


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


MAX_MEASURE_BYTES = 64 << 20     # big files are sampled (MAX_TRIS), not fully parsed
BINS = 12                        # coarse height map for orientation
MAX_TRIS = 150000                # bound the parse cost


def _measure_binary(path, size):
    with open(path, "rb") as fh:
        head = fh.read(84)
        if len(head) < 84:
            return None
        count = struct.unpack("<I", head[80:84])[0]
        if 84 + count * 50 != size:
            return None
        stride = max(1, count // MAX_TRIS)
        pts = []
        for i in range(count):
            rec = fh.read(50)
            if i % stride or len(rec) < 50:
                continue
            v = struct.unpack("<12f", rec[:48])
            # 12 floats = normal + three vertices; skip the normal entirely
            pts.append((v[3], v[4], v[5]))
            pts.append((v[6], v[7], v[8]))
            pts.append((v[9], v[10], v[11]))
    if not pts:
        return None
    return pts


def _measure_ascii(path):
    try:
        with open(path, "r", errors="ignore") as fh:
            text = fh.read()
    except OSError:
        return None
    if "vertex" not in text:
        return None
    pts = []
    for line in text.splitlines():
        line = line.strip()
        if line.startswith("vertex"):
            parts = line.split()
            if len(parts) >= 4:
                try:
                    pts.append((float(parts[1]), float(parts[2]), float(parts[3])))
                except ValueError:
                    continue
    return pts or None


def name_bounds(name):
    m = re.search(r"(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)", name)
    if not m:
        return None
    return (float(m.group(1)) * DU, float(m.group(2)) * DU)


def measure(path):
    """Geometric descriptor from the mesh.

    Returns (plan_w, plan_d, height, tall_sides, open_sides) in mm, where the
    sides are the model's own axes at rotation 0 (x-/x+/z-/z+, z being depth).
    """
    try:
        size = os.path.getsize(path)
    except OSError:
        return None
    if size > MAX_MEASURE_BYTES:
        return None
    pts = _measure_binary(path, size) or _measure_ascii(path)
    if not pts:
        return None
    xs = [p[0] for p in pts]; ys = [p[1] for p in pts]; zs = [p[2] for p in pts]
    x0, x1, y0, y1 = min(xs), max(xs), min(ys), max(ys)
    z0, z1 = min(zs), max(zs)
    w, d, h = x1 - x0, y1 - y0, z1 - z0
    tall_at = z0 + 0.6 * h if h > 0 else z0
    # coarse per-bin max height -> which edges carry the tall geometry
    bmax = [[z0] * BINS for _ in range(BINS)]
    for x, y, z in pts:
        bx = min(BINS - 1, int((x - x0) / (w or 1) * BINS))
        by = min(BINS - 1, int((y - y0) / (d or 1) * BINS))
        if z > bmax[by][bx]:
            bmax[by][bx] = z
    # The editor rotates the mesh by -90 deg about X, i.e. (x,y,z) -> (x, z, -y).
    # Plan X keeps its sign, plan depth is mirrored: file y-min becomes the model's
    # z+ side. Labels below are therefore in *editor* space, not file space.
    edge = {
        "x-": [bmax[r][0] for r in range(BINS)],
        "x+": [bmax[r][BINS - 1] for r in range(BINS)],
        "z+": bmax[0],
        "z-": bmax[BINS - 1],
    }
    tall, open_ = [], []
    for side, vals in edge.items():
        frac = sum(1 for v in vals if v > tall_at) / float(len(vals))
        if frac > 0.5:
            tall.append(side)
        elif frac < 0.2:
            open_.append(side)
    return (round(w, 2), round(d, 2), round(h, 2), tall, open_)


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


def describe(key):
    """Cached geometry + semantics for one model."""
    global _CACHE_DIRTY
    c = cache()
    if key in c:
        return c[key]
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
    meta = {"fp": fp, "h": h, "tall": tall, "open": open_, "scale": sc}
    c[key] = meta
    _CACHE_DIRTY = True
    return meta


def footprint(key):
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


def model_brief(key, item):
    meta = describe(key) or {"fp": [2, 2], "h": 0, "tall": [], "open": []}
    fp = meta["fp"]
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
        "open_sides": meta["open"],
        "standee": is_standee(item),
    }


# ------------------------------------------------------- cell semantics ----
# Every placement is expanded to cells labelled walk / solid / door, using the
# measured wall side so a wall-on-tile's floor corner is still usable.
def cell_roles(layout):
    roles = {}
    detail = {}
    for t in layout["tiles"]:
        role = t.get("role") or role_of(item_of(t["model"]))
        meta = describe(t["model"]) or {"tall": []}
        fp = rot_fp(t["fp"], t["rot"])
        cells = [(t["x"] + dx, t["z"] + dz) for dx in range(fp[0]) for dz in range(fp[1])]
        solid = set()
        if role in SOLID_ROLES:
            bands = meta["tall"] or []
            for side in bands:
                face = rot_side(side, t["rot"])
                if face == "z-":
                    solid |= {(x, z) for (x, z) in cells if z < t["z"] + 1}
                elif face == "z+":
                    solid |= {(x, z) for (x, z) in cells if z >= t["z"] + fp[1] - 1}
                elif face == "x-":
                    solid |= {(x, z) for (x, z) in cells if x < t["x"] + 1}
                elif face == "x+":
                    solid |= {(x, z) for (x, z) in cells if x >= t["x"] + fp[0] - 1}
            if not bands:                      # unknown geometry: treat the whole tile as solid
                solid = set(cells)
        for c in cells:
            if c in solid:
                roles[c] = "solid"
            elif role == "door":
                roles[c] = "door"
            else:
                roles[c] = "walk"
            detail[c] = t["name"]
    return roles, detail



def connectivity(roles):
    """Split walkable cells into connected areas (4-neighbour)."""
    walk = {c for c, r in roles.items() if r == "walk"}
    seen = set()
    areas = []
    for cell in walk:
        if cell in seen:
            continue
        area = {cell}
        stack = [cell]
        seen.add(cell)
        while stack:
            x, z = stack.pop()
            for dx, dz in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                c = (x + dx, z + dz)
                if c in walk and c not in seen:
                    seen.add(c)
                    area.add(c)
                    stack.append(c)
        areas.append(area)
    areas.sort(key=len, reverse=True)
    return areas


def walls_near(roles, cells, reach):
    """Count solid cells within `reach` of any footprint cell."""
    seen = set()
    for (x, z) in cells:
        for dx in range(-reach, reach + 1):
            for dz in range(-reach, reach + 1):
                if abs(dx) + abs(dz) > reach:
                    continue
                c = (x + dx, z + dz)
                if roles.get(c) == "solid":
                    seen.add(c)
    return len(seen)


def find_spots(layout, model, count=10, against_wall=True, bounds=None, wall_reach=None):
    """Where a specific model fits: every cell of its footprint walkable and free."""
    roles, _ = cell_roles(layout)
    taken = set()
    for s in layout["standees"]:
        fp = rot_fp(s["fp"], s["rot"])
        for dx in range(fp[0]):
            for dz in range(fp[1]):
                taken.add((s["x"] + dx, s["z"] + dz))
    fp = footprint(model)
    kind = (item_of(model) or {}).get("k")
    if wall_reach is None:
        # minis must sit on whole inches, so their anchor parity means the 1-cell
        # wall band is often unreachable; count walls a little further out.
        wall_reach = 2 if kind == "mini" else 1
    spots = []
    cells_all = list(roles.keys())
    if not cells_all:
        return []
    xs = [c[0] for c in cells_all]; zs = [c[1] for c in cells_all]
    step = 2 if (item_of(model) or {}).get("k") == "mini" else 1
    lo_x, lo_z = min(xs), min(zs)
    hi_x, hi_z = max(xs), max(zs)
    if bounds:
        lo_x = max(lo_x, bounds[0]); lo_z = max(lo_z, bounds[1])
        hi_x = min(hi_x, bounds[2]); hi_z = min(hi_z, bounds[3])
    for x in range(lo_x, hi_x + 1, step):
        for z in range(lo_z, hi_z + 1, step):
            cells = [(x + dx, z + dz) for dx in range(fp[0]) for dz in range(fp[1])]
            if any(roles.get(c) != "walk" or c in taken for c in cells):
                continue
            walls = walls_near(roles, cells, wall_reach)
            if against_wall and walls == 0:
                continue
            spots.append({"x": x, "z": z, "wall_sides": walls})
    spots.sort(key=lambda a: (-a["wall_sides"], a["z"], a["x"]))
    return spots[:count]

def walls_next_to(roles, cell):
    x, z = cell
    return sum(1 for d in ((1, 0), (-1, 0), (0, 1), (0, -1))
               if roles.get((x + d[0], z + d[1])) == "solid")


def prop_anchors(layout, limit=40):
    """Cells where a prop or mini makes sense: on walkable floor, against walls,
    not already occupied, and not in a doorway."""
    roles, _ = cell_roles(layout)
    taken = set()
    for s in layout["standees"]:
        fp = rot_fp(s["fp"], s["rot"])
        for dx in range(fp[0]):
            for dz in range(fp[1]):
                taken.add((s["x"] + dx, s["z"] + dz))
    door_cells = {c for c, r in roles.items() if r == "door"}
    out = []
    for cell, role in roles.items():
        if role != "walk" or cell in taken or cell in door_cells:
            continue
        walls = walls_next_to(roles, cell)
        if walls == 0:
            continue
        out.append({"x": cell[0], "z": cell[1], "sides_with_wall": walls})
    out.sort(key=lambda a: (-a["sides_with_wall"], a["z"], a["x"]))
    return out[:limit]


# ------------------------------------------------------------- validation ----
def cells_of(layout):
    """Expand tiles into a map cell -> index, for overlap checks."""
    occ = {}
    clashes = []
    for idx, t in enumerate(layout["tiles"]):
        fp = rot_fp(t["fp"], t["rot"])
        for dx in range(fp[0]):
            for dz in range(fp[1]):
                c = (t["x"] + dx, t["z"] + dz)
                if c in occ:
                    clashes.append((occ[c], idx, c))
                else:
                    occ[c] = idx
    return occ, clashes


def validate(layout):
    """Return a list of human-readable problems (empty = valid)."""
    problems = []
    tiles = layout["tiles"]
    if len(tiles) > CELL_LIMIT:
        problems.append("too many tiles (%d > %d)" % (len(tiles), CELL_LIMIT))
    anchors = set()
    for idx, t in enumerate(tiles):
        key = "%d,%d" % (t["x"], t["z"])
        if key in anchors:
            problems.append("tile %d: another tile already starts at %s" % (idx, key))
        anchors.add(key)
        fp = rot_fp(t["fp"], t["rot"])
        if t["x"] < 0 or t["z"] < 0 or t["x"] + fp[0] > HGRID or t["z"] + fp[1] > HGRID:
            problems.append("tile %d (%s) at %s is outside the %dx%d cell board"
                            % (idx, t["name"], key, HGRID, HGRID))
    occ, clashes = cells_of(layout)
    for a, b, c in clashes[:20]:
        problems.append("tiles %d (%s) and %d (%s) overlap at cell %d,%d"
                        % (a, layout["tiles"][a]["name"], b, layout["tiles"][b]["name"], c[0], c[1]))
    if len(layout["standees"]) > STD_LIMIT:
        problems.append("too many minis/props (%d > %d)" % (len(layout["standees"]), STD_LIMIT))
    roles, _ = cell_roles(layout)
    occupied = {}
    for idx, s in enumerate(layout["standees"]):
        fp = rot_fp(s["fp"], s["rot"])
        for dx in range(fp[0]):
            for dz in range(fp[1]):
                c = (s["x"] + dx, s["z"] + dz)
                if roles.get(c) == "solid":
                    problems.append("%s %d (%s) is inside a wall/pillar at cell %d,%d"
                                    % ("mini" if s["kind"] == "mini" else "prop",
                                       idx, s["name"], c[0], c[1]))
                    break
        if s["x"] < 0 or s["z"] < 0 or s["x"] + fp[0] > HGRID or s["z"] + fp[1] > HGRID:
            problems.append("standee %d (%s) at %d,%d is outside the board"
                            % (idx, s["name"], s["x"], s["z"]))
        if s["kind"] == "mini":
            if s["x"] % 2 or s["z"] % 2:
                problems.append("mini %d (%s) must sit on a whole inch (even cell), got %d,%d"
                                % (idx, s["name"], s["x"], s["z"]))
            for dx in range(fp[0]):
                for dz in range(fp[1]):
                    c = (s["x"] + dx, s["z"] + dz)
                    if occ.get(c) is None or roles.get(c) == "solid":
                        problems.append("mini %d (%s) has no floor under cell %d,%d"
                                        % (idx, s["name"], c[0], c[1]))
                        break
                else:
                    continue
                break
        for dx in range(fp[0]):
            for dz in range(fp[1]):
                c = (s["x"] + dx, s["z"] + dz)
                if c in occupied:
                    problems.append("standees %d (%s) and %d (%s) overlap at cell %d,%d"
                                    % (occupied[c], layout["standees"][occupied[c]]["name"],
                                       idx, s["name"], c[0], c[1]))
                else:
                    occupied[c] = idx
    return problems


def joinable(item):
    if not item:
        return False
    if "openlock" in item.get("t", []):
        return True
    if item.get("k") not in TILE_KINDS:
        return False
    return not any(t in item.get("t", []) for t in LOCK_TAGS)


def analyze(layout):
    inv = load_json(INVENTORY, {})
    need = {}
    for t in layout["tiles"]:
        need[t["model"]] = need.get(t["model"], 0) + 1
    for s in layout["standees"]:
        need[s["model"]] = need.get(s["model"], 0) + 1

    # clip estimate: one per shared edge between joinable tiles
    occ = {}
    for idx, t in enumerate(layout["tiles"]):
        fp = rot_fp(t["fp"], t["rot"])
        for dx in range(fp[0]):
            for dz in range(fp[1]):
                occ.setdefault((t["x"] + dx, t["z"] + dz), idx)
    pairs = set()
    for (x, z), a in occ.items():
        for c in ((x + 1, z), (x, z + 1)):
            b = occ.get(c)
            if b is None or b == a:
                continue
            ti, tj = layout["tiles"][a], layout["tiles"][b]
            if joinable(item_of(ti["model"])) and joinable(item_of(tj["model"])):
                pairs.add(tuple(sorted((a, b))))

    pieces = []
    have_total = missing_total = 0
    for key, n in sorted(need.items(), key=lambda kv: -kv[1]):
        item = item_of(key)
        have = int(inv.get(key, 0) or 0)
        miss = max(0, n - have)
        have_total += min(n, have)
        missing_total += miss
        pieces.append({
            "model": key,
            "name": (item or {}).get("n", key),
            "needed": n,
            "owned": have,
            "missing": miss,
        })
    return {
        "piece_count": sum(need.values()),
        "distinct_models": len(need),
        "owned_of_needed": have_total,
        "missing_total": missing_total,
        "clips": len(pairs),
        "pieces": pieces,
    }


# ----------------------------------------------------------------- storage ----
BACKUPS = os.path.join(DUNGEONS, ".backups")


def backup_design(did):
    """Copy the current design.json aside before it is overwritten or removed."""
    src = os.path.join(DUNGEONS, did, "design.json")
    if not os.path.isfile(src):
        return None
    try:
        os.makedirs(BACKUPS, exist_ok=True)
        dest = os.path.join(BACKUPS, "%s-%d.json" % (did, int(time.time())))
        shutil.copy2(src, dest)
        return dest
    except OSError:
        return None


def design_path(did):
    return os.path.join(DUNGEONS, did, "design.json")


def load_layout(did):
    raw = load_json(design_path(did), None)
    if not isinstance(raw, dict):
        return None
    scale = 1 if raw.get("v") == 2 else 2
    tiles, standees = [], []
    for k, v in (raw.get("cells") or {}).items():
        if not CELLKEY.match(k):
            continue
        x, z = (int(n) * scale for n in k.split(","))
        item = item_of(v.get("k", ""))
        if not item:
            continue
        tiles.append({"model": v["k"], "name": item["n"], "x": x, "z": z,
                      "rot": v.get("r", 0), "fp": footprint(v["k"]) or [2, 2],
                      "kind": item.get("k")})
    for s in (raw.get("standees") or []):
        item = item_of(s.get("k", ""))
        if not item:
            continue
        standees.append({"model": s["k"], "name": item["n"], "x": s["x"] * scale,
                         "z": s["z"] * scale, "rot": s.get("r", 0),
                         "fp": footprint(s["k"]) or [2, 2], "kind": item.get("k")})
    return {"name": raw.get("name", ""), "tiles": tiles, "standees": standees}


def layout_from_args(args):
    """Build an internal layout from tool arguments (lists of placements)."""
    tiles, standees, unknown = [], [], []
    for group, out in (("tiles", tiles), ("standees", standees)):
        for p in args.get(group) or []:
            if not isinstance(p, dict):
                continue
            model = p.get("model")
            item = item_of(model)
            if not item:
                unknown.append(model)
                continue
            x, z = p.get("x", 0), p.get("z", 0)
            rot = p.get("rot", 0)
            if rot not in (0, 90, 180, 270):
                unknown.append("%s (bad rot %r)" % (model, rot))
                continue
            if not isinstance(x, int) or not isinstance(z, int):
                unknown.append("%s (x,z must be integers in half-cells)" % model)
                continue
            out.append({"model": model, "name": item["n"], "x": x, "z": z, "rot": rot,
                        "fp": footprint(model) or [2, 2], "kind": item.get("k")})
    return tiles, standees, unknown


def write_layout(did, name, tiles, standees):
    cells = {}
    for t in tiles:
        cells["%d,%d" % (t["x"], t["z"])] = {"k": t["model"], "r": t["rot"]}
    payload = {
        "name": name,
        "v": 2,
        "cells": cells,
        "standees": [{"k": s["model"], "r": s["rot"], "x": s["x"], "z": s["z"]} for s in standees],
    }
    backup_design(did)
    dest = os.path.join(DUNGEONS, did)
    os.makedirs(dest, exist_ok=True)
    tmp = design_path(did) + ".tmp"
    with open(tmp, "w") as fh:
        json.dump(payload, fh)
    os.replace(tmp, design_path(did))


def slug(name):
    base = re.sub(r"[^a-z0-9_-]+", "-", (name or "dungeon").lower()).strip("-")[:40] or "dungeon"
    if not base[0].isalnum():
        base = "d" + base
    n = 0
    while True:
        suffix = "%x" % (int.from_bytes(os.urandom(2), "big") if n == 0 else n)
        did = "%s-%s" % (base, suffix)
        if not os.path.isdir(os.path.join(DUNGEONS, did)):
            return did
        n += 1


def list_dungeons():
    out = []
    try:
        names = sorted(os.listdir(DUNGEONS))
    except OSError:
        return out
    for did in names:
        if not CID.match(did):
            continue
        layout = load_layout(did)
        if not layout:
            continue
        out.append({
            "id": did,
            "name": layout["name"],
            "tiles": len(layout["tiles"]),
            "standees": len(layout["standees"]),
        })
    return out


def layout_report(layout, problems):
    return {
        "valid": not problems,
        "problems": problems,
        "tiles": len(layout["tiles"]),
        "standees": len(layout["standees"]),
        "board": {"inches": [64, 64], "cells": [HGRID, HGRID], "cell_inches": 0.5},
        "analysis": analyze(layout),
    }



# ------------------------------------------------------------- composing ----
FLOOR_SIZES = (("4x4", 8), ("2x2", 4), ("1x1", 2))
WALL_SIZES = (("4x2", 8), ("2x2", 4))


def find_model(pattern, exclude=("low", "broken", "ruined", "damaged", "split", "cut.")):
    """Best library model whose name contains every word and none of `exclude`.

    Exclusions matter: "cut stone wall 2x2" must not resolve to the 25mm-tall
    "2x2 cut stone low wall".
    """
    words = [w.lower() for w in pattern if w]
    for item in index():
        low = item["n"].lower()
        if not all(w in low for w in words):
            continue
        if any(x in low for x in exclude if x):
            continue
        return item["r"] + "/" + item["p"]
    return None


def _rect_cells(r):
    return {(r["x"] + dx, r["z"] + dz) for dx in range(r["w"]) for dz in range(r["h"])}


def compose(rooms, corridors, dividers=None):
    """Build a shell from rooms that may be any union of rectangles.

    Each room is {x,z,w,h} or {"parts":[{x,z,w,h}, ...]} — the parts are merged, so
    L, T and plus shapes work. Walls are placed only on the outside of that union
    (never on the seams between parts or where a corridor joins, which becomes a
    doorway). `dividers` are 8-cell-thick strips filled with back-to-back wall
    pieces, giving a 1-inch interior wall with floor on both sides.
    """
    resources = {
        "floor": {k: find_model(["cut stone", "floor", k]) for k, _ in FLOOR_SIZES},
        "wall": {k: find_model(["cut stone", "wall", k]) for k, _ in WALL_SIZES},
        "corner": find_model(["cut stone", "corner", "2x2"]),
        "corridor": find_model(["cut stone", "corridor", "1x2"]),
    }
    problems = []
    for kind, val in resources.items():
        if isinstance(val, dict):
            for k, v in val.items():
                if not v:
                    problems.append("library is missing a cut-stone %s %s" % (kind, k))
        elif not val:
            problems.append("library is missing a cut-stone %s" % kind)
    if problems:
        return [], problems

    parts = []
    for r in rooms:
        if isinstance(r.get("parts"), list):
            parts.extend(r["parts"])
        else:
            parts.append(r)
    for r in parts + list(corridors) + list(dividers or []):
        for k in ("x", "z", "w", "h"):
            if not isinstance(r.get(k), int):
                return [], ["every room/corridor/divider needs integer x,z,w,h in cells"]
        if r["w"] % 2 or r["h"] % 2 or r["w"] < 2 or r["h"] < 2:
            return [], ["room at %d,%d must be at least 2 cells and an even size" % (r["x"], r["z"])]

    region = set()
    for r in parts:
        region |= _rect_cells(r)
    corr_cells = set()
    for c in corridors:
        corr_cells |= _rect_cells(c)
        if min(c["w"], c["h"]) != 4:
            problems.append("corridor at %d,%d must be 4 cells across" % (c["x"], c["z"]))
    walkable = region | corr_cells

    tiles = []
    occ = {}

    def cells_for(model, x, z, rot):
        fp = rot_fp(footprint(model), rot)
        return [(x + dx, z + dz) for dx in range(fp[0]) for dz in range(fp[1])]

    def place(model, x, z, rot=0):
        cells = cells_for(model, x, z, rot)
        if any(c in occ for c in cells):
            return False
        for c in cells:
            occ[c] = len(tiles)
        tiles.append({"model": model, "x": x, "z": z, "rot": rot})
        return True

    # 1) corridors
    for c in corridors:
        x0, z0, w, h = c["x"], c["z"], c["w"], c["h"]
        if min(w, h) != 4:
            continue
        along_x = w >= h
        span = w if along_x else h
        rot = 0 if along_x else 90
        for i in range(0, span, 2):
            px, pz = (x0 + i, z0) if along_x else (x0, z0 + i)
            place(resources["corridor"], px, pz, rot)

    # 2) walls along the outside of the room union only
    def outside_open(band):
        """True when the 2-cell band outside an edge is genuinely outside."""
        return all(c not in walkable for c in band)

    wall = resources["wall"]["2x2"]
    for r in parts:
        x0, z0, w, h = r["x"], r["z"], r["w"], r["h"]
        x1, z1 = x0 + w, z0 + h
        for s in range(0, w, 4):                      # north / south edges
            xs = x0 + s
            band_n = {(xs + dx, z0 - dz) for dx in range(4) for dz in (1, 2)}
            if outside_open(band_n):
                rot = orient_for(wall, "z-", "x")
                place(wall, xs, z0, 0 if rot is None else rot)
            band_s = {(xs + dx, z1 - 1 + dz) for dx in range(4) for dz in (1, 2)}
            if outside_open(band_s):
                rot = orient_for(wall, "z+", "x")
                place(wall, xs, z1 - 4, 0 if rot is None else rot)
        for s in range(4, h - 4, 4):                  # west / east edges, between corners
            zs = z0 + s
            band_w = {(x0 - dx, zs + dz) for dz in range(4) for dx in (1, 2)}
            if outside_open(band_w):
                rot = orient_for(wall, "x-", "z")
                place(wall, x0, zs, 0 if rot is None else rot)
            band_e = {(x1 - 1 + dx, zs + dz) for dz in range(4) for dx in (1, 2)}
            if outside_open(band_e):
                rot = orient_for(wall, "x+", "z")
                place(wall, x1 - 4, zs, 0 if rot is None else rot)

    # 3) corner pieces wherever the two outside bands meet (convex corners)
    corner = resources["corner"]
    def band_north(x, z): return {(x + dx, z - dz) for dx in range(4) for dz in (1, 2)}
    def band_south(x, z): return {(x + dx, z + dz) for dx in range(4) for dz in (1, 2)}
    def band_west(x, z):  return {(x - dx, z + dz) for dz in range(4) for dx in (1, 2)}
    def band_east(x, z):  return {(x + dx, z + dz) for dz in range(4) for dx in (1, 2)}
    for r in parts:
        x0, z0, w, h = r["x"], r["z"], r["w"], r["h"]
        x1, z1 = x0 + w, z0 + h
        corners = (
            ("nw", x0, z0, (band_north(x0, z0), band_west(x0, z0))),
            ("ne", x1 - 4, z0, (band_north(x1 - 4, z0), band_east(x1 - 4, z0))),
            ("se", x1 - 4, z1 - 4, (band_south(x1 - 4, z1 - 4), band_east(x1 - 4, z1 - 4))),
            ("sw", x0, z1 - 4, (band_south(x0, z1 - 4), band_west(x0, z1 - 4))),
        )
        for name, cx, cz, bands in corners:
            # only convex corners: both neighbouring sides must face the outside
            if not all(outside_open(b) for b in bands):
                continue
            rot = corner_rot(corner, name)
            cells = cells_for(corner, cx, cz, rot)
            if not all(c in walkable for c in cells):
                continue
            if any(c in occ for c in cells):
                continue
            place(corner, cx, cz, rot)

    # 4) dividers (before floors so they claim their cells): back-to-back wall pieces -> a 1-inch interior wall
    for d in dividers or []:
        x0, z0, w, h = d["x"], d["z"], d["w"], d["h"]
        along_x = w >= h
        if (min(w, h) if along_x else max(w, h)) != 8 and min(w, h) != 8:
            problems.append("divider at %d,%d must be 8 cells thick" % (x0, z0))
            continue
        clash = [c for c in _rect_cells(d) if c in occ]
        if clash:
            problems.append("divider at %d,%d overlaps the room wall (%d cells); inset it 4 cells "
                            "from the room edge" % (x0, z0, len(clash)))
            continue
        if along_x:
            if h != 8:
                problems.append("divider at %d,%d must be 8 cells thick in z" % (x0, z0))
                continue
            for s in range(0, w, 4):
                rot_n = orient_for(wall, "z+", "x")     # stone on its +z edge -> z0+3
                rot_s = orient_for(wall, "z-", "x")     # stone on its -z edge -> z0+4
                place(wall, x0 + s, z0, 0 if rot_n is None else rot_n)
                place(wall, x0 + s, z0 + 4, 0 if rot_s is None else rot_s)
        else:
            if w != 8:
                problems.append("divider at %d,%d must be 8 cells thick in x" % (x0, z0))
                continue
            for s in range(0, h, 4):
                rot_w = orient_for(wall, "x+", "z")
                rot_e = orient_for(wall, "x-", "z")
                place(wall, x0, z0 + s, 0 if rot_w is None else rot_w)
                place(wall, x0 + 4, z0 + s, 0 if rot_e is None else rot_e)

    # 5) floors over everything still empty inside the rooms
    for r in parts:
        x0, z0, w, h = r["x"], r["z"], r["w"], r["h"]
        for x in range(x0, x0 + w, 2):
            for z in range(z0, z0 + h, 2):
                if (x, z) in occ:
                    continue
                for label, size in FLOOR_SIZES:
                    if x + size > x0 + w or z + size > z0 + h:
                        continue
                    cells = [(x + dx, z + dz) for dx in range(size) for dz in range(size)]
                    if any(c in occ or c not in region for c in cells):
                        continue
                    for c in cells:
                        occ[c] = len(tiles)
                    tiles.append({"model": resources["floor"][label], "x": x, "z": z, "rot": 0})
                    break

    return tiles, problems


# ------------------------------------------------------------------ tools ----
def tool_defs():
    return [
        {
            "name": "library_search",
            "description": ("Find models to place. Coordinates elsewhere use half-cells "
                            "(1 cell = 0.5 inch). Returns the 'model' key needed by the "
                            "other tools plus its footprint."),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "substring of the name or path"},
                    "kind": {"type": "string", "description": "filter by kind: floor, wall, door, tile, base, mini, terrain, clip"},
                    "connector": {"type": "string", "description": "tag filter, e.g. openlock, magnetic, dragonlock"},
                    "role": {"type": "string", "description": "purpose filter: floor, wall, corner, door, corridor, stairs, grate, prop, mini, hazard"},
                    "footprint_inches": {"type": "number", "description": "only models whose plan fits this many inches on both axes"},
                    "limit": {"type": "integer", "description": "max results, default 40"},
                },
            },
        },
        {
            "name": "library_stats",
            "description": "Summary of the library (counts by kind and footprint) to plan with.",
            "inputSchema": {"type": "object", "properties": {}},
        },
        {
            "name": "dungeon_list",
            "description": "List saved dungeons with piece counts.",
            "inputSchema": {"type": "object", "properties": {}},
        },
        {
            "name": "dungeon_get",
            "description": ("Read a saved dungeon: its placements, validation problems, "
                            "and the list of pieces you do not own yet."),
            "inputSchema": {
                "type": "object",
                "properties": {"id": {"type": "string"}},
                "required": ["id"],
            },
        },
        {
            "name": "dungeon_create",
            "description": ("Create a new dungeon and save it to the app. Tiles go in 'tiles' "
                            "(x,z = anchor cell, rot = 0/90/180/270). Minis and props go in "
                            "'standees'; minis must sit on whole inches (even x/z) on top of "
                            "tiles. Nothing is saved if the layout has problems."),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "name": {"type": "string"},
                    "tiles": {"type": "array", "items": {
                        "type": "object",
                        "properties": {"model": {"type": "string"}, "x": {"type": "integer"},
                                       "z": {"type": "integer"}, "rot": {"type": "integer"}},
                        "required": ["model", "x", "z"]}},
                    "standees": {"type": "array", "items": {
                        "type": "object",
                        "properties": {"model": {"type": "string"}, "x": {"type": "integer"},
                                       "z": {"type": "integer"}, "rot": {"type": "integer"}},
                        "required": ["model", "x", "z"]}},
                },
                "required": ["name"],
            },
        },
        {
            "name": "dungeon_update",
            "description": ("Change an existing dungeon. Pass 'tiles'/'standees' to replace "
                            "them wholesale, or 'add_tiles'/'add_standees' to append, or "
                            "'remove' with cell coordinates to clear tiles."),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "id": {"type": "string"},
                    "name": {"type": "string"},
                    "tiles": {"type": "array", "items": {"type": "object"}},
                    "standees": {"type": "array", "items": {"type": "object"}},
                    "add_tiles": {"type": "array", "items": {"type": "object"}},
                    "add_standees": {"type": "array", "items": {"type": "object"}},
                    "remove": {"type": "array", "items": {
                        "type": "object",
                        "properties": {"x": {"type": "integer"}, "z": {"type": "integer"}},
                        "required": ["x", "z"]}},
                },
                "required": ["id"],
            },
        },
        {
            "name": "dungeon_delete",
            "description": "Delete a saved dungeon.",
            "inputSchema": {"type": "object",
                            "properties": {"id": {"type": "string"}},
                            "required": ["id"]},
        },
        {
            "name": "compose_rooms",
            "description": ("Build a dungeon shell: rooms + corridors in, floor/wall/corner tiles out. "
                            "A room is {x,z,w,h} or {parts:[...]} so L, T and plus shapes work; walls "
                            "are only placed on the outside of that union (never on a seam or where a "
                            "corridor joins, which becomes a doorway) and are auto-rotated to face "
                            "outward. 'dividers' turn an 8-cell-thick strip into a 1-inch interior wall "
                            "with floor on both sides (leave a gap at one end so the room stays "
                            "connected). Sizes are even, corridors 4 cells across. Returns placements, "
                            "problems, and whether the result is still one connected space."),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "rooms": {"type": "array", "items": {
                        "type": "object",
                        "description": "{x,z,w,h} or {parts:[{x,z,w,h},...]}",
                        "properties": {
                            "x": {"type": "integer"}, "z": {"type": "integer"},
                            "w": {"type": "integer"}, "h": {"type": "integer"},
                            "parts": {"type": "array", "items": {"type": "object",
                                "properties": {"x": {"type": "integer"}, "z": {"type": "integer"},
                                               "w": {"type": "integer"}, "h": {"type": "integer"}}}}},
                    }},
                    "corridors": {"type": "array", "items": {
                        "type": "object",
                        "properties": {"x": {"type": "integer"}, "z": {"type": "integer"},
                                       "w": {"type": "integer"}, "h": {"type": "integer"}},
                        "required": ["x", "z", "w", "h"]}},
                    "dividers": {"type": "array", "items": {
                        "type": "object",
                        "properties": {"x": {"type": "integer"}, "z": {"type": "integer"},
                                       "w": {"type": "integer"}, "h": {"type": "integer"}},
                        "required": ["x", "z", "w", "h"]}},
                },
                "required": ["rooms"],
            },
        },
        {
            "name": "scatter_props",
            "description": ("Fill a room with set dressing. Give several prop models and a region; "
                            "returns placements that are footprint-valid, wall-adjacent, spread out "
                            "by min_gap cells, and round-robin across the models so it does not look "
                            "like one model repeated. Use the result as 'standees'."),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "models": {"type": "array", "items": {"type": "string"}},
                    "tiles": {"type": "array", "items": {"type": "object"}},
                    "standees": {"type": "array", "items": {"type": "object"}},
                    "id": {"type": "string"},
                    "region": {"type": "array", "items": {"type": "integer"},
                               "description": "[x0,z0,x1,z1] in cells"},
                    "count": {"type": "integer"},
                    "min_gap": {"type": "integer", "description": "cells between props, default 1"},
                    "against_wall": {"type": "boolean"},
                },
                "required": ["models"],
            },
        },
        {
            "name": "layout_insights",
            "description": ("Explain a layout so you can place things sensibly: walkable vs solid "
                            "cells (a wall-on-tile still has usable floor), doorway cells, and a "
                            "ranked list of prop/mini anchors that sit against walls and are free. "
                            "Accepts tiles/standees or an existing dungeon id."),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "id": {"type": "string"},
                    "tiles": {"type": "array", "items": {"type": "object"}},
                    "standees": {"type": "array", "items": {"type": "object"}},
                    "limit": {"type": "integer"},
                },
            },
        },
        {
            "name": "find_spot",
            "description": ("Where does this exact model fit? Returns anchors (x,z) whose whole "
                            "footprint is walkable floor, free of other minis/props, and touching "
                            "a wall (so barrels sit against walls, tables get corners). Use the "
                            "returned coordinates in dungeon_create/update."),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "model": {"type": "string"},
                    "id": {"type": "string"},
                    "tiles": {"type": "array", "items": {"type": "object"}},
                    "standees": {"type": "array", "items": {"type": "object"}},
                    "count": {"type": "integer"},
                    "against_wall": {"type": "boolean"},
                    "bounds": {"type": "array", "items": {"type": "integer"},
                               "description": "optional search box [x0,z0,x1,z1] in cells, e.g. one room"},
                },
                "required": ["model"],
            },
        },
        {
            "name": "dungeon_validate",
            "description": ("Dry run: check a layout without saving it. Useful to test a "
                            "generated design before creating it."),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tiles": {"type": "array", "items": {"type": "object"}},
                    "standees": {"type": "array", "items": {"type": "object"}},
                },
            },
        },
    ]


def ok(text):
    return {"content": [{"type": "text", "text": text}]}


def dump(obj):
    return json.dumps(obj, indent=2)


def call_tool(name, args):
    args = args or {}
    if name == "library_search":
        q = (args.get("query") or "").lower()
        kind = args.get("kind")
        conn = args.get("connector")
        role_want = args.get("role")
        fit = args.get("footprint_inches")
        limit = int(args.get("limit") or 40)
        hits = []
        for item in index():
            key = item["r"] + "/" + item["p"]
            if q and q not in item["n"].lower() and q not in item["p"].lower():
                continue
            if kind and item.get("k") != kind:
                continue
            if conn and conn not in item.get("t", []):
                continue
            if role_want and role_of(item) != role_want:
                continue
            fp = footprint(key)
            if not fp:
                continue
            if fit is not None and max(fp) > fit * 2:
                continue
            hits.append(model_brief(key, item))
            if len(hits) >= limit:
                break
        return ok(dump({"count": len(hits), "models": hits}))

    if name == "library_stats":
        kinds, sizes, standees = {}, {}, 0
        for item in index():
            key = item["r"] + "/" + item["p"]
            kinds[item.get("k", "?")] = kinds.get(item.get("k", "?"), 0) + 1
            if is_standee(item):
                standees += 1
                continue
            b = name_bounds(item["n"])
            if b:
                label = "%gx%g in" % (round(b[0] / DU, 1), round(b[1] / DU, 1))
                sizes[label] = sizes.get(label, 0) + 1
        top = sorted(sizes.items(), key=lambda kv: -kv[1])[:15]
        return ok(dump({
            "models": len(index()),
            "by_kind": dict(sorted(kinds.items(), key=lambda kv: -kv[1])),
            "placeable_tile_sizes": dict(top),
            "minis_and_props": standees,
            "board": {"inches": [64, 64], "cells": [HGRID, HGRID]},
        }))

    if name == "dungeon_list":
        return ok(dump({"dungeons": list_dungeons()}))

    if name == "dungeon_get":
        did = args.get("id") or ""
        if not CID.match(did):
            return {"content": [{"type": "text", "text": "invalid id"}], "isError": True}
        layout = load_layout(did)
        if not layout:
            return {"content": [{"type": "text", "text": "no such dungeon: " + did}], "isError": True}
        problems = validate(layout)
        return ok(dump({"id": did, **layout_report(layout, problems)}))

    if name == "compose_rooms":
        rooms = args.get("rooms") or []
        corridors = args.get("corridors") or []
        if not isinstance(rooms, list) or not rooms:
            return {"content": [{"type": "text", "text": "rooms is required"}], "isError": True}
        tiles, problems = compose(rooms, corridors, args.get("dividers") or [])
        tiles2, standees2, unknown = layout_from_args({"tiles": tiles})
        layout = {"name": "composed", "tiles": tiles2, "standees": []}
        val = validate(layout)
        roles, _ = cell_roles(layout)
        walk = sum(1 for r in roles.values() if r == "walk")
        areas = connectivity(roles)
        return ok(dump({
            "tiles": tiles,
            "tile_count": len(tiles),
            "problems": problems + val,
            "connected": len(areas) <= 1,
            "areas": [len(a) for a in areas[:6]],
            "walkable_cells": walk,
            "walkable_sq_inches": round(walk * 0.25, 1),
            "next": "call layout_insights with these tiles to choose anchors, then dungeon_create",
        }))

    if name == "find_spot":
        model = args.get("model") or ""
        if not item_of(model):
            return {"content": [{"type": "text", "text": "unknown model: " + model}],
                    "isError": True}
        did = args.get("id")
        if did:
            if not CID.match(did):
                return {"content": [{"type": "text", "text": "invalid id"}], "isError": True}
            layout = load_layout(did)
            if not layout:
                return {"content": [{"type": "text", "text": "no such dungeon: " + did}],
                        "isError": True}
        else:
            tiles, standees, unknown = layout_from_args(args)
            if unknown:
                return {"content": [{"type": "text",
                                     "text": "unknown or invalid models: " + ", ".join(unknown)}],
                        "isError": True}
            layout = {"name": "spot", "tiles": tiles, "standees": standees}
        bounds = args.get("bounds")
        if bounds is not None and (not isinstance(bounds, list) or len(bounds) != 4):
            return {"content": [{"type": "text",
                                 "text": "bounds must be [x0,z0,x1,z1] integers"}], "isError": True}
        spots = find_spots(layout, model, int(args.get("count") or 10),
                           args.get("against_wall", True), bounds)
        return ok(dump({"model": model, "name": item_of(model)["n"],
                        "footprint_cells": footprint(model), "spots": spots,
                        "note": ("x/z are the anchor cell; minis snap to even cells. "
                                 "wall_sides counts how many footprint cells border a wall")}))

    if name == "scatter_props":
        models = [x for x in (args.get("models") or []) if item_of(x)]
        if not models:
            return {"content": [{"type": "text", "text": "no known models given"}], "isError": True}
        did = args.get("id")
        if did:
            if not CID.match(did):
                return {"content": [{"type": "text", "text": "invalid id"}], "isError": True}
            layout = load_layout(did)
            if not layout:
                return {"content": [{"type": "text", "text": "no such dungeon: " + did}],
                        "isError": True}
        else:
            tiles, standees, unknown = layout_from_args(args)
            if unknown:
                return {"content": [{"type": "text",
                                     "text": "unknown models: " + ", ".join(unknown)}],
                        "isError": True}
            layout = {"name": "scatter", "tiles": tiles, "standees": standees}
        region = args.get("region")
        want = int(args.get("count") or 12)
        gap = max(0, int(args.get("min_gap") if args.get("min_gap") is not None else 1))
        wall = args.get("against_wall", True)
        placed = list(layout["standees"])
        out = []
        i = 0
        guard = 0
        while len(out) < want and guard < want * 12:
            guard += 1
            model = models[i % len(models)]
            i += 1
            cand = find_spots({"name": "s", "tiles": layout["tiles"], "standees": placed},
                              model, 40, wall, region)
            if not cand:
                continue
            pick = None
            for c in cand:
                fp = footprint(model)
                far = True
                for o in placed:
                    ofp = rot_fp(o["fp"], o["rot"])
                    if (c["x"] < o["x"] + ofp[0] + gap and o["x"] < c["x"] + fp[0] + gap
                            and c["z"] < o["z"] + ofp[1] + gap and o["z"] < c["z"] + fp[1] + gap):
                        far = False
                        break
                if far:
                    pick = c
                    break
            if not pick:
                continue
            entry = {"model": model, "x": pick["x"], "z": pick["z"], "rot": 0}
            placed.append(dict(entry, fp=footprint(model)))
            out.append({"model": model, "name": item_of(model)["n"],
                        "x": pick["x"], "z": pick["z"]})
        return ok(dump({"placed": len(out), "props": out,
                        "note": "append these to standees; they are already spaced by min_gap"}))

    if name == "layout_insights":
        did = args.get("id")
        if did:
            if not CID.match(did):
                return {"content": [{"type": "text", "text": "invalid id"}], "isError": True}
            layout = load_layout(did)
            if not layout:
                return {"content": [{"type": "text", "text": "no such dungeon: " + did}],
                        "isError": True}
        else:
            tiles, standees, unknown = layout_from_args(args)
            if unknown:
                return {"content": [{"type": "text",
                                     "text": "unknown or invalid models: " + ", ".join(unknown)}],
                        "isError": True}
            layout = {"name": args.get("name", "inspect"), "tiles": tiles, "standees": standees}
        roles, detail = cell_roles(layout)
        walk = [c for c, r in roles.items() if r == "walk"]
        solid = [c for c, r in roles.items() if r == "solid"]
        doors = [c for c, r in roles.items() if r == "door"]
        walls_only = [c for c in walk if walls_next_to(roles, c) > 0]
        xs = [c[0] for c in roles] or [0]
        zs = [c[1] for c in roles] or [0]
        occupied = []
        for s2 in layout["standees"]:
            occupied.append({"name": s2["name"], "x": s2["x"], "z": s2["z"],
                             "role": role_of(item_of(s2["model"]))})
        areas = connectivity(roles)
        return ok(dump({
            "bounds_cells": {"x": [min(xs), max(xs)], "z": [min(zs), max(zs)]},
            "connected": len(areas) <= 1,
            "areas": [len(a) for a in areas[:6]],
            "walkable_cells": len(walk),
            "walkable_sq_inches": round(len(walk) * 0.25, 1),
            "solid_cells": len(solid),
            "doorway_cells": len(doors),
            "floor_against_wall_cells": len(walls_only),
            "occupied": occupied,
            "prop_anchors": prop_anchors(layout, int(args.get("limit") or 30)),
            "hint": ("prop_anchors are walkable, free, next to a wall, and sorted best-first; "
                     "minis need even x/z on walkable cells"),
        }))

    if name == "dungeon_validate":
        tiles, standees, unknown = layout_from_args(args)
        if unknown:
            return {"content": [{"type": "text",
                                 "text": "unknown or invalid models: " + ", ".join(unknown)}],
                    "isError": True}
        layout = {"name": args.get("name", "check"), "tiles": tiles, "standees": standees}
        return ok(dump(layout_report(layout, validate(layout))))

    if name in ("dungeon_create", "dungeon_update"):
        if name == "dungeon_create":
            did = None
            tiles, standees, unknown = layout_from_args(args)
            layout = {"name": (args.get("name") or "").strip(), "tiles": tiles, "standees": standees}
        else:
            did = args.get("id") or ""
            if not CID.match(did):
                return {"content": [{"type": "text", "text": "invalid id"}], "isError": True}
            current = load_layout(did)
            if not current:
                return {"content": [{"type": "text", "text": "no such dungeon: " + did}],
                        "isError": True}
            # start from the existing layout, then apply the requested changes
            tiles = list(current["tiles"])
            standees = list(current["standees"])
            if "remove" in args:
                drop = {(int(p.get("x", -1)), int(p.get("z", -1))) for p in (args.get("remove") or [])}
                tiles = [t for t in tiles if (t["x"], t["z"]) not in drop]
                standees = [s for s in standees if (s["x"], s["z"]) not in drop]
            unknown = []
            for group, target in (("tiles", "replace"), ("add_tiles", "append")):
                if group in args:
                    new_tiles, _, bad = layout_from_args({"tiles": args[group]})
                    unknown += bad
                    tiles = new_tiles if target == "replace" else tiles + new_tiles
            for group, target in (("standees", "replace"), ("add_standees", "append")):
                if group in args:
                    _, new_std, bad = layout_from_args({"standees": args[group]})
                    unknown += bad
                    standees = new_std if target == "replace" else standees + new_std
            layout = {"name": (args.get("name") or current["name"]).strip(),
                      "tiles": tiles, "standees": standees}
        if unknown:
            return {"content": [{"type": "text",
                                 "text": "unknown or invalid models: " + ", ".join(unknown)}],
                    "isError": True}
        if not layout["name"]:
            return {"content": [{"type": "text", "text": "name is required"}], "isError": True}
        problems = validate(layout)
        if problems:
            return ok(dump({"saved": False,
                            **layout_report(layout, problems)}))
        if did is None:
            did = slug(layout["name"])
        write_layout(did, layout["name"], layout["tiles"], layout["standees"])
        return ok(dump({"saved": True, "id": did, **layout_report(layout, problems)}))

    if name == "dungeon_delete":
        did = args.get("id") or ""
        if not CID.match(did):
            return {"content": [{"type": "text", "text": "invalid id"}], "isError": True}
        src = os.path.join(DUNGEONS, did)
        if not os.path.isdir(src):
            return {"content": [{"type": "text", "text": "no such dungeon: " + did}],
                    "isError": True}
        # move to .trash instead of deleting, so a mistake is always recoverable
        backup_design(did)
        trash = os.path.join(DUNGEONS, ".trash")
        os.makedirs(trash, exist_ok=True)
        dest = os.path.join(trash, "%s-%d" % (did, int(time.time())))
        try:
            shutil.move(src, dest)
        except OSError as exc:
            return {"content": [{"type": "text", "text": "delete failed: %s" % exc}],
                    "isError": True}
        return ok(dump({"deleted": did, "recoverable_at": dest}))

    return {"content": [{"type": "text", "text": "unknown tool: " + name}], "isError": True}


# ------------------------------------------------------------------- mcp ----
def respond(msg):
    sys.stdout.write(json.dumps(msg) + "\n")
    sys.stdout.flush()


def handle(req):
    method = req.get("method")
    rid = req.get("id")
    if method == "initialize":
        return respond({"jsonrpc": "2.0", "id": rid, "result": {
            "protocolVersion": PROTOCOL,
            "capabilities": {"tools": {}},
            "serverInfo": {"name": "dnd-editor", "version": "1.0.0"},
        }})
    if method in ("notifications/initialized", "initialized"):
        return None
    if method == "ping":
        return respond({"jsonrpc": "2.0", "id": rid, "result": {}})
    if method == "tools/list":
        return respond({"jsonrpc": "2.0", "id": rid, "result": {"tools": tool_defs()}})
    if method == "tools/call":
        params = req.get("params") or {}
        try:
            result = call_tool(params.get("name"), params.get("arguments") or {})
        except Exception as exc:                      # never kill the server
            result = {"content": [{"type": "text", "text": "tool failed: %s" % exc}],
                      "isError": True}
        flush_cache()
        return respond({"jsonrpc": "2.0", "id": rid, "result": result})
    if rid is None:
        return None
    return respond({"jsonrpc": "2.0", "id": rid,
                    "error": {"code": -32601, "message": "unknown method: %s" % method}})


def main():
    os.makedirs(DUNGEONS, exist_ok=True)
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except ValueError:
            respond({"jsonrpc": "2.0", "id": None,
                     "error": {"code": -32700, "message": "parse error"}})
            continue
        if isinstance(req, list):
            for r in req:
                handle(r)
        else:
            handle(req)


if __name__ == "__main__":
    main()
