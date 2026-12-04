"""STL parsing: measuring a print, reading triangles, and the scene<->print transforms."""
import math
import os
import re
import struct
from .config import DU


MAX_MEASURE_BYTES = 64 << 20


BINS = 12


MAX_TRIS = 150000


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
        # sample by seeking: a 60 MB model has ~1.2M triangles and we only need
        # MAX_TRIS of them, so reading every record was pointlessly slow
        for i in range(0, count, stride):
            fh.seek(84 + i * 50)
            rec = fh.read(50)
            if len(rec) < 50:
                break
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


BIN_STL = struct.Struct("<12f")


def read_stl_body(path):
    """(bytes, triangle count) of 50-byte triangle records, binary or ASCII.

    ASCII files are packed into the same layout so the merge has one code path.
    """
    try:
        with open(path, "rb") as fh:
            data = fh.read()
    except OSError:
        return None
    if len(data) >= 84:
        count = struct.unpack("<I", data[80:84])[0]
        if count and 84 + count * 50 == len(data):
            return data, count
    # ASCII fallback
    if b"vertex" not in data[:4096] and b"vertex" not in data:
        return None
    verts = []
    for line in data.decode("ascii", "ignore").splitlines():
        line = line.strip()
        if not line.startswith("vertex"):
            continue
        bits = line.split()
        if len(bits) < 4:
            continue
        try:
            verts.extend((float(bits[1]), float(bits[2]), float(bits[3])))
        except ValueError:
            continue
    tris = len(verts) // 9
    if not tris:
        return None
    body = bytearray(84 + tris * 50)
    struct.pack_into("<I", body, 80, tris)
    off = 84
    for t in range(tris):
        base = t * 9
        struct.pack_into("<12f", body, off, 0.0, 0.0, 0.0,
                         *verts[base:base + 9])
        off += 50
    return bytes(body), tris


def stl_bbox(data, count):
    """Axis-aligned bounds of every vertex in a binary STL body."""
    lo = [float("inf")] * 3
    hi = [float("-inf")] * 3
    unpack = BIN_STL.unpack_from
    for i in range(84, 84 + count * 50, 50):
        v = unpack(data, i)
        for o in (3, 6, 9):
            x, y, z = v[o], v[o + 1], v[o + 2]
            if x < lo[0]: lo[0] = x
            if y < lo[1]: lo[1] = y
            if z < lo[2]: lo[2] = z
            if x > hi[0]: hi[0] = x
            if y > hi[1]: hi[1] = y
            if z > hi[2]: hi[2] = z
    return tuple(lo), tuple(hi)


def _read_tris(path, limit=None):
    """Every triangle of an STL as raw (Z-up) vertex triples."""
    try:
        size = os.path.getsize(path)
    except OSError:
        return None
    with open(path, "rb") as fh:
        head = fh.read(84)
        if len(head) == 84:
            count = struct.unpack("<I", head[80:84])[0]
            if 84 + count * 50 == size:
                tris = []
                take = count if limit is None else min(count, limit)
                for _ in range(take):
                    rec = fh.read(50)
                    if len(rec) < 50:
                        break
                    v = struct.unpack("<12f", rec[:48])
                    tris.append(((v[3], v[4], v[5]), (v[6], v[7], v[8]), (v[9], v[10], v[11])))
                return tris or None
    # ascii fallback
    try:
        with open(path, "r", errors="ignore") as fh:
            text = fh.read()
    except OSError:
        return None
    verts = []
    for line in text.splitlines():
        line = line.strip()
        if line.startswith("vertex"):
            bits = line.split()
            if len(bits) >= 4:
                try:
                    verts.append((float(bits[1]), float(bits[2]), float(bits[3])))
                except ValueError:
                    continue
        if limit is not None and len(verts) >= limit * 3:
            break
    return [(verts[i], verts[i + 1], verts[i + 2]) for i in range(0, len(verts) - 2, 3)] or None


def _scene_tris(tris, ry):
    """STL (Z-up) -> scene (Y-up) exactly like three-view's rotateX(-90) + rotation.y."""
    import math
    a = math.radians(ry or 0)
    ca, sa = math.cos(a), math.sin(a)
    out = []
    for tri in tris:
        pts = []
        for (x, y, z) in tri:
            sx, sy, sz = x, z, -y                     # rotateX(-pi/2)
            rx = sx * ca + sz * sa                    # rotation.y
            rz = -sx * sa + sz * ca
            pts.append((rx, sy, rz))
        out.append(tuple(pts))
    return out


def _bbox(tris):
    xs = [p[0] for t in tris for p in t]
    ys = [p[1] for t in tris for p in t]
    zs = [p[2] for t in tris for p in t]
    return (min(xs), min(ys), min(zs)), (max(xs), max(ys), max(zs))
