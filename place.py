"""Grid placement for custom tiles: parts + faces + levels, no special cases.

A part is offered as `(key, role, anchor)`; this module decides *where* it goes.
Every part is placed on the half-inch cell grid with its measured footprint, and
a part that carries walls (faces) may only be rotated/positioned so those faces
end up on the tile boundary — that is what makes walls, corners and doors line up
instead of relying on insets and axis guesses. Parts that do not fit are skipped
and reported, never silently hung off the edge.
"""
from mcp import library as mlib
from mcp.stl import read_stl_body, stl_bbox

CELL = 12.7                      # half inch, the grid the whole app uses
ROTS = (0, 90, 180, 270)
_MESH = {}
_EDGE = 0.12                     # wall density that counts as a walled side


def mesh_of(key):
    """(width_mm, depth_mm, height_mm, faces) measured once per model."""
    if key in _MESH:
        return _MESH[key]
    item = mlib.item_of(key)
    w = d = h = 0.0
    if item:
        for base in (mlib.BASE,):
            try:
                body = read_stl_body(_path(base, item))
            except Exception:
                body = None
            if body:
                lo, hi = stl_bbox(*body)
                w, d, h = hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]
    if not w:
        fp = mlib.footprint(key)
        w, d = fp[0] * CELL, fp[1] * CELL
    edge = mlib.wall_strength(key) or {}
    faces = {side for side, val in edge.items() if val >= _EDGE}
    info = (w, d, h, faces)
    _MESH[key] = info
    return info


def _path(base, item):
    import os
    return os.path.join(base, item["r"], item["p"])


def cells_for(w, d, rot):
    cw = max(1, int(round(w / CELL)))
    cd = max(1, int(round(d / CELL)))
    return (cd, cw) if rot % 180 else (cw, cd)


def _rot_faces(faces, rot):
    return {mlib.rot_side(f, rot) for f in faces}


class Level:
    def __init__(self, w, d):
        self.w, self.d = w, d
        self.taken = [[False] * d for _ in range(w)]

    def free(self, cx, cz, cw, cd):
        if cx < 0 or cz < 0 or cx + cw > self.w or cz + cd > self.d:
            return False
        return not any(self.taken[x][z] for x in range(cx, cx + cw) for z in range(cz, cz + cd))

    def take(self, cx, cz, cw, cd):
        for x in range(cx, cx + cw):
            for z in range(cz, cz + cd):
                self.taken[x][z] = True


def _candidates(key, anchor, cells_w, cells_d, prefer_side=None, used_sides=()):
    """Every legal (rot, cx, cz) for this part, best first."""
    w, d, _h, faces = mesh_of(key)
    need = {"corner": 2, "edge": 1}.get(anchor, 0)
    out = []
    for rot in ROTS:
        fw, fd = cells_for(w, d, rot)
        turned = _rot_faces(faces, rot)
        for cx in range(cells_w - fw + 1):
            for cz in range(cells_d - fd + 1):
                on = set()
                if cx == 0 and "x-" in turned:
                    on.add("x-")
                if cx + fw == cells_w and "x+" in turned:
                    on.add("x+")
                if cz == 0 and "z-" in turned:
                    on.add("z-")
                if cz + fd == cells_d and "z+" in turned:
                    on.add("z+")
                if len(on) < need:
                    continue
                if anchor == "edge" and not (on - set(used_sides)):
                    continue                      # that side is already walled
                score = (len(on) if anchor == "corner" else 0,
                         -abs(len(on) - need),
                         0 if prefer_side in on else 1,
                         abs(cx + fw / 2 - cells_w / 2) + abs(cz + fd / 2 - cells_d / 2))
                out.append((score, rot, cx, cz, on))
    out.sort(key=lambda c: c[0])
    return out


def place(requests, cells_w, cells_d, pick, log=None):
    """requests: [{role, anchor, count, ...}] -> placed parts with mm offsets."""
    levels = {"below_base": Level(cells_w, cells_d),
              "below_floor": Level(cells_w, cells_d),
              "top": Level(cells_w, cells_d)}
    heights = {"below_base": 0.0, "below_floor": 0.0}
    placed = []
    used_sides = {}
    nth = {}

    for req in requests:
        role = req.get("role") or req.get("slot")
        anchor, count = req.get("anchor") or "edge", int(req.get("count") or 0)
        if count <= 0:
            continue
        if anchor == "below":
            level = "below_base" if role == "base" else "below_floor"
        else:
            level = "top"
        grid = levels[level]
        for i in range(count):
            chosen = None
            for attempt in range(4):
                key = pick(req, nth.get(role, 0) + attempt)
                if not key:
                    break
                sides = used_sides.setdefault(level + role, set())
                cands = _candidates(key, anchor, cells_w, cells_d,
                                    req.get("prefer_side"), sides)
                for score, rot, cx, cz, on in cands:
                    if not grid.free(cx, cz, *cells_for(*mesh_of(key)[:2], rot)):
                        continue
                    chosen = (key, rot, cx, cz, on)
                    break
                if chosen:
                    break
            if not chosen:
                if log is not None:
                    log.append("%s: nothing fits" % role)
                continue
            key, rot, cx, cz, on = chosen
            w, d, h, _f = mesh_of(key)
            cw, cd = cells_for(w, d, rot)
            grid.take(cx, cz, cw, cd)
            used_sides.setdefault(level + role, set()).update(on)
            nth[role] = nth.get(role, 0) + 1
            placed.append({
                "key": key, "role": role, "rot": rot, "level": level,
                "x": -cells_w * CELL / 2 + (cx + cw / 2) * CELL,
                "z": -cells_d * CELL / 2 + (cz + cd / 2) * CELL,
                "h": h,
            })
    return placed


def y_offsets(placed):
    """Turn levels into offsets the merge can stack: base, floor, everything else."""
    base_h = sum(p["h"] for p in placed if p["level"] == "below_base")
    floor_h = sum(p["h"] for p in placed if p["level"] == "below_floor")
    stack = 0.0
    for p in placed:
        want = 0.0
        if p["level"] == "below_floor":
            want = base_h
        elif p["level"] == "top":
            want = base_h + floor_h
        p["y"] = round(want - stack, 2)
        stack = max(stack, want + p["h"])
    return placed
