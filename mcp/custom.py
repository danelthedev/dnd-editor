"""Custom tile builder: recipe validation and the merged print-ready STL."""
import json
import os
import re
import struct
from .config import BASE, CUSTOM
from .stl import _bbox, _read_tris, _scene_tris
from .library import footprint, item_of, role_of


CUSTOM_ROLES = ("base", "floor", "wall", "corner", "door", "extra")


MAX_TILE_TRIS = 4000000


MAX_PART_TRIS = MAX_TILE_TRIS


def custom_dir(cid):
    return os.path.join(CUSTOM, cid)


def custom_path(cid):
    return os.path.join(CUSTOM, cid, "tile.json")


def load_custom(cid):
    try:
        with open(custom_path(cid)) as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return None


def custom_brief(cid):
    raw = load_custom(cid)
    if raw is None:
        return None
    parts = []
    for r in raw.get("parts", []):
        key = "tiles/" + r["p"]
        item = item_of(key)
        parts.append({
            "model": key,
            "name": (item or {}).get("n", r["p"]),
            "role": r.get("role", "extra"),
            "offset": [round(v, 2) for v in r.get("o", [0, 0, 0])],
            "rot": r.get("ry", 0),
        })
    return {
        "id": cid,
        "name": raw.get("name", ""),
        "fp": raw.get("fp", [2, 2]),
        "parts": parts,
        "hasStl": os.path.isfile(os.path.join(CUSTOM, cid, "tile.stl")),
    }


def list_customs():
    out = []
    try:
        names = sorted(os.listdir(CUSTOM))
    except OSError:
        return out
    for cid in names:
        if cid.startswith("."):
            continue
        brief = custom_brief(cid)
        if brief:
            out.append(brief)
    return out


def merge_parts_stl(parts):
    """Binary STL of the assembled parts (bytes), or None when nothing loaded.

    Same transform chain as the browser (rotateX(-90) -> rotation.y -> stack ->
    centre -> back to Z-up). Every rotation is a multiple of 90 degrees, so the
    whole chain collapses to a permutation of the print coordinates about Z:

        rot   0 -> ( x,  y, z)
        rot  90 -> (-y,  x, z)
        rot 180 -> (-x, -y, z)
        rot 270 -> ( y, -x, z)

    Offsets are given in the editor's scene axes (X, Y up, Z depth), so a scene
    translation (tx, ty, tz) becomes (tx, -tz, ty) in print space. Working on the
    raw 50-byte triangle records keeps a 1.5M-triangle tile in the seconds range.
    """
    from .stl import BIN_STL, read_stl_body, stl_bbox

    PERM = {
        0:   (0, 1, 1, 1),
        90:  (1, -1, 0, 1),
        180: (0, -1, 1, -1),
        270: (1, 1, 0, -1),
    }

    loaded = []
    total = 0
    stack = 0.0
    budget = MAX_TILE_TRIS
    for r in parts:
        item = item_of("tiles/" + r["p"])
        if not item:
            return None
        body = read_stl_body(os.path.join(BASE, "tiles", item["p"]))
        if not body:
            return None
        data, count = body
        if budget <= 0:
            break
        count = min(count, budget)
        budget -= count
        lo, hi = stl_bbox(data, count)
        pa, sa, pb, sb = PERM.get(int(r.get("ry", 0)) % 360, PERM[0])
        # rotated bounds in print space
        rx = sorted((lo[pa] * sa, hi[pa] * sa))
        ry_ = sorted((lo[pb] * sb, hi[pb] * sb))
        rz = [lo[2], hi[2]]
        o = r.get("o") or [0, 0, 0]
        dx_scene = -(rx[1] + rx[0]) / 2 + o[0]
        dy_scene = stack - rz[0] + o[1]                 # up = print +z
        dz_scene = (ry_[1] + ry_[0]) / 2 + o[2]         # depth = -print y
        tx = dx_scene
        ty = -dz_scene
        tz = dy_scene
        loaded.append((data, count, (pa, sa, pb, sb), tx, ty, tz))
        stack += rz[1] - rz[0]
        total += count
    if not loaded:
        return None

    # centre the assembly (same as the editor does after assembling)
    gx0 = gy0 = gz0 = float("inf")
    gx1 = gy1 = gz1 = float("-inf")
    for data, count, (pa, sa, pb, sb), tx, ty, tz in loaded:
        lo, hi = stl_bbox(data, count)
        rx = sorted((lo[pa] * sa, hi[pa] * sa))
        ry_ = sorted((lo[pb] * sb, hi[pb] * sb))
        gx0 = min(gx0, rx[0] + tx); gx1 = max(gx1, rx[1] + tx)
        gy0 = min(gy0, ry_[0] + ty); gy1 = max(gy1, ry_[1] + ty)
        gz0 = min(gz0, lo[2] + tz); gz1 = max(gz1, hi[2] + tz)
    cx, cy, cz = (gx0 + gx1) / 2, (gy0 + gy1) / 2, (gz0 + gz1) / 2

    out = bytearray(b"dnd-editor custom tile".ljust(84, b"\0"))
    struct.pack_into("<I", out, 80, total)
    out += bytes(total * 50)
    unpack = BIN_STL.unpack_from
    pack = BIN_STL.pack_into
    dst = 84
    for data, count, (pa, sa, pb, sb), tx, ty, tz in loaded:
        tx -= cx; ty -= cy; tz -= cz
        for i in range(count):
            v = unpack(data, 84 + i * 50)
            x1 = v[pa + 3] * sa + tx; y1 = v[pb + 3] * sb + ty; z1 = v[5] + tz
            x2 = v[pa + 6] * sa + tx; y2 = v[pb + 6] * sb + ty; z2 = v[8] + tz
            x3 = v[pa + 9] * sa + tx; y3 = v[pb + 9] * sb + ty; z3 = v[11] + tz
            ux, uy, uz = x2 - x1, y2 - y1, z2 - z1
            wx, wy, wz = x3 - x1, y3 - y1, z3 - z1
            nx, ny, nz = uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx
            ln = (nx * nx + ny * ny + nz * nz) ** 0.5 or 1.0
            pack(out, dst, nx / ln, ny / ln, nz / ln,
                 x1, y1, z1, x2, y2, z2, x3, y3, z3)
            dst += 50
    return bytes(out)


def norm_parts(args):
    """Validate the AI's part list -> (parts, error)."""
    raw = args.get("parts")
    if not isinstance(raw, list) or not raw:
        return None, "parts must be a non-empty list"
    if len(raw) > 50:
        return None, "too many parts (max 50)"
    parts = []
    for i, r in enumerate(raw):
        if not isinstance(r, dict):
            return None, "part %d is not an object" % (i + 1)
        key = r.get("model") or r.get("key") or ""
        if not isinstance(key, str) or not key.startswith("tiles/"):
            return None, "part %d: model must be a 'tiles/...' key from library_search" % (i + 1)
        item = item_of(key)
        if not item:
            return None, "part %d: unknown model %s" % (i + 1, key)
        role = r.get("role") or role_of(item)
        if role not in CUSTOM_ROLES:
            role = "extra"
        try:
            off = [float(v) for v in (r.get("offset") or [0, 0, 0])][:3]
        except (TypeError, ValueError):
            return None, "part %d: offset must be three numbers" % (i + 1)
        off += [0.0] * (3 - len(off))
        rot = int(r.get("rot") or 0) % 360
        if rot not in (0, 90, 180, 270):
            return None, "part %d: rot must be 0, 90, 180 or 270" % (i + 1)
        parts.append({"p": item["p"], "role": role, "o": [round(v, 2) for v in off], "ry": rot})
    return parts, None


def tile_warnings(parts, fp):
    """Catch wall/corner pieces whose walls end up inside the tile.

    A corner is only a corner if both of its walled sides sit on the tile edge;
    that is what went wrong when a mirrored (interior) corner read as a wall.
    """
    from .library import corner_info, footprint, rot_side, wall_sides, wall_strength
    from .config import HU

    W = fp[0] * HU
    D = fp[1] * HU
    out = []
    stack = []
    from .stl import read_stl_body, stl_bbox
    for r in parts:
        # only walls and corners claim a boundary; plates, doors, pillars and
        # props may sit anywhere inside
        if r.get("role") not in ("wall", "corner"):
            continue
        key = "tiles/" + r["p"]
        sides = wall_sides(key)
        if not sides:
            continue
        rot = int(r.get("ry", 0)) % 360
        turned = [rot_side(s, rot) for s in sides]
        edge = wall_strength(key)
        face = max(edge, key=lambda k: edge[k]) if edge else None
        face = rot_side(face, rot) if face else None
        item = item_of(key)
        body = read_stl_body(os.path.join(BASE, "tiles", item["p"])) if item else None
        if not body:
            continue
        lo_, hi_ = stl_bbox(*body)                  # measured size, not the name guess
        fw = (hi_[0] - lo_[0]) if rot % 180 == 0 else (hi_[1] - lo_[1])
        fd = (hi_[1] - lo_[1]) if rot % 180 == 0 else (hi_[0] - lo_[0])
        ox, _, oz = (r.get("o") or [0, 0, 0])
        x0, x1 = ox - fw / 2, ox + fw / 2
        z0, z1 = oz - fd / 2, oz + fd / 2
        on_edge = []
        for side in turned:
            if side == "x-" and x0 <= -W / 2 + 1.0: on_edge.append(side)
            elif side == "x+" and x1 >= W / 2 - 1.0: on_edge.append(side)
            elif side == "z-" and z0 <= -D / 2 + 1.0: on_edge.append(side)
            elif side == "z+" and z1 >= D / 2 - 1.0: on_edge.append(side)
        if r.get("role") == "corner":
            info = corner_info(key)
            if not info.get("usable"):
                out.append("corner %s is not a usable outer corner (%s) — it will read "
                           "as a plain wall; pick one with exactly one open quadrant"
                           % (r["p"].split("/")[-1], info.get("reason", "closed")))
            elif len(on_edge) < 2:
                out.append("corner %s: walls point %s, only %s reach the tile edge — "
                           "pick a corner whose walls can be rotated onto two outer sides"
                           % (r["p"].split("/")[-1], ",".join(turned) or "nowhere",
                              ",".join(on_edge) or "none"))
        elif face not in on_edge:
            out.append("wall %s has its face on %s but only %s reach the tile edge — "
                       "rotate it so the face continues the corner"
                       % (r["p"].split("/")[-1], face or "?", ",".join(on_edge) or "nothing"))
    # does the assembly actually fit the tile it claims to be?
    ext = {"x": [-1e9, 1e9], "y": [0, 0], "z": [-1e9, 1e9]}
    minx = minz = 1e9
    maxx = maxz = -1e9
    top = 0.0
    for r in parts:
        item = item_of("tiles/" + r["p"])
        body = read_stl_body(os.path.join(BASE, "tiles", item["p"])) if item else None
        if not body:
            continue
        lo, hi = stl_bbox(*body)
        ox, oy, oz = (r.get("o") or [0, 0, 0])
        rot = int(r.get("ry", 0)) % 360
        w = hi[0] - lo[0]
        d = hi[1] - lo[1]
        h = hi[2] - lo[2]
        if rot % 180:                                # rotated: plan axes swap
            w, d = d, w
        minx = min(minx, ox - w / 2); maxx = max(maxx, ox + w / 2)
        minz = min(minz, oz - d / 2); maxz = max(maxz, oz + d / 2)
        top = max(top, oy + h)
    # walls that should continue each other must share the same outer plane
    planes = {}
    for r in parts:
        if r.get("role") not in ("wall", "corner"):
            continue
        key = "tiles/" + r["p"]
        edge = wall_strength(key)
        if not edge:
            continue
        rot = int(r.get("ry", 0)) % 360
        face = rot_side(max(edge, key=lambda k: edge[k]), rot)
        item = item_of(key)
        body = read_stl_body(os.path.join(BASE, "tiles", item["p"])) if item else None
        if not body:
            continue
        lo, hi = stl_bbox(*body)
        w = (hi[0] - lo[0]) if rot % 180 == 0 else (hi[1] - lo[1])
        d = (hi[1] - lo[1]) if rot % 180 == 0 else (hi[0] - lo[0])
        ox, _, oz = (r.get("o") or [0, 0, 0])
        if face in ("x-", "x+"):
            planes.setdefault(face, []).append(ox + (-w / 2 if face == "x-" else w / 2))
        else:
            planes.setdefault(face, []).append(oz + (-d / 2 if face == "z-" else d / 2))
    for face, coords in planes.items():
        if len(coords) > 1 and (max(coords) - min(coords)) > 1.5:
            out.append("%d parts face %s but sit on different planes (%.1f mm apart) — "
                       "the wall is not continuing the corner"
                       % (len(coords), face, max(coords) - min(coords)))
    if minx < 1e8:
        over_x = max(0.0, abs(maxx - minx) - W)
        over_z = max(0.0, abs(maxz - minz) - D)
        if max(over_x, over_z) > 1.5:
            out.append("parts are %.0f x %.0f mm but the tile is %.0f x %.0f mm — "
                       "a piece is bigger than its name says; check mesh_mm from custom_parts"
                       % (maxx - minx, maxz - minz, W, D))
    return out


def save_custom(cid, name, parts, fp=None):
    os.makedirs(custom_dir(cid), exist_ok=True)
    if not fp:
        for r in parts:
            key = "tiles/" + r["p"]
            got = footprint(key)
            if got:
                fp = got
                break
    if not fp:
        fp = [2, 2]
    data = {"name": name, "fp": [float(fp[0]), float(fp[1])], "parts": parts}
    tmp = custom_path(cid) + ".tmp"
    with open(tmp, "w") as fh:
        json.dump(data, fh)
    os.replace(tmp, custom_path(cid))
    stl = merge_parts_stl(parts)
    stl_bytes = 0
    if stl:
        stl_bytes = len(stl)
        tmp_stl = os.path.join(custom_dir(cid), "tile.stl.tmp")
        with open(tmp_stl, "wb") as fh:
            fh.write(stl)
        os.replace(tmp_stl, os.path.join(custom_dir(cid), "tile.stl"))
    return {"id": cid, "name": name, "fp": data["fp"], "parts": len(parts), "stlBytes": stl_bytes,
            "hasStl": stl_bytes > 0, "warnings": tile_warnings(parts, data["fp"])}


def slot_of(item):
    key_l = item["p"].lower()
    if re.search(r"(^|/)bases/", key_l):
        return "base"
    if "floor" in key_l and "/floors/" not in key_l:
        return "floor"
    return "extra"
