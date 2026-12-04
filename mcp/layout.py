"""Dungeon layout model: cells, roles, connectivity, validation and room composition."""
from .config import CELL_LIMIT, HGRID, INVENTORY, LOCK_TAGS, STD_LIMIT, TILE_KINDS, load_json
from .library import (
    SOLID_ROLES, corner_rot, describe, fp_exact, footprint,
    index, item_of, orient_for, role_of,
    rot_fp, rot_side,
)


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
    fp = fp_exact(model)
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


def compose(rooms, corridors, dividers=None, theme=None):
    """Build a shell from rooms that may be any union of rectangles.

    Each room is {x,z,w,h} or {"parts":[{x,z,w,h}, ...]} — the parts are merged, so
    L, T and plus shapes work. Walls are placed only on the outside of that union
    (never on the seams between parts or where a corridor joins, which becomes a
    doorway). `dividers` are 8-cell-thick strips filled with back-to-back wall
    pieces, giving a 1-inch interior wall with floor on both sides.
    """
    # The piece family used to be hardcoded to "cut stone", which silently
    # ignored every other theme's floors, walls and corners (dungeon_stone,
    # cavern, aztlan…). Any theme the library has can be requested now.
    theme = (theme or "cut stone").strip().lower()
    resources = {
        "floor": {k: find_model([theme, "floor", k]) for k, _ in FLOOR_SIZES},
        "wall": {k: find_model([theme, "wall", k]) for k, _ in WALL_SIZES},
        "corner": find_model([theme, "corner", "2x2"]),
        "corridor": find_model([theme, "corridor", "1x2"]),
    }
    problems = []
    for kind, val in resources.items():
        if isinstance(val, dict):
            for k, v in val.items():
                if not v:
                    problems.append("library is missing a %s %s %s" % (theme, kind, k))
        elif not val:
            problems.append("library is missing a %s %s" % (theme, kind))
    if problems:
        # piece families are the "<family>#" prefix of the file name
        families = sorted({item["n"].split("#")[0] for item in index()
                           if item.get("r") == "tiles" and "#" in item["n"]})
        usable = [f for f in families
                  if all(find_model([f.lower(), kind, size]) for kind, size in
                         (("floor", "2x2"), ("wall", "2x2"), ("corner", "2x2"), ("corridor", "1x2")))]
        problems.append("themes with a full set (floor + wall + corner + corridor): "
                        + (", ".join(usable[:10]) or "none"))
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
        fp = rot_fp(fp_exact(model), rot)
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
