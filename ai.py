"""AI tile generation: an OpenAI-compatible chat loop that drives the MCP parts.

The model never touches files. It gets two tools:

    search_parts(slot, query, footprint_inches)  -> candidate models
    submit_tile(name, parts)                     -> the recipe it wants

`submit_tile` is validated with the same code the MCP server uses, so a tile the
AI proposes cannot be built from pieces that do not exist or do not fit. The
recipe comes back to the browser, which loads it into the modal as unsaved rows —
nothing lands in the library until the user presses Save.
"""
import json
import time
import uuid
import urllib.error
import urllib.request

from mcp import custom as mtile
import place as placer
from mcp import library as mlib

UA = "dnd-editor/1.0 (+local)"
MAX_ROUNDS = 1
# OpenCode's Go gateway routes by session; any stable id is accepted
SESSION = uuid.uuid4().hex

TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "search_parts",
            "description": "Find library parts for a slot. Returns id, name, size in "
                           "inches, height, wall sides and whether it is a corner/door.",
            "parameters": {
                "type": "object",
                "properties": {
                    "slot": {"type": "string",
                             "enum": ["base", "floor", "wall", "corner", "door", "extra"]},
                    "query": {"type": "string", "description": "name words, e.g. 'stone brick'"},
                    "footprint_inches": {"type": "number", "description": "exact plan size in inches"},
                    "limit": {"type": "integer"},
                },
                "required": ["slot"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "submit_tile",
            "description": "Finish: the tile recipe.",
            "parameters": {
                "type": "object",
                "properties": {
                    "name": {"type": "string"},
                    "footprint_inches": {"type": "array", "items": {"type": "number"}},
                    "parts": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "model": {"type": "string",
                                          "description": "id returned by search_parts"},
                                "role": {"type": "string"},
                                "offset": {"type": "array", "items": {"type": "number"}},
                                "rot": {"type": "integer"},
                                "edge": {"type": "string",
                                         "description": "x-|x+|z-|z+ for walls/doors, "
                                                        "or two of them (x-z-) for a corner. "
                                                        "Omit offsets and let the app place it."},
                            },
                            "required": ["model"],
                        },
                    },
                },
                "required": ["name", "parts"],
            },
        },
    },
]


def _search_parts(args, measure_always=False):
    """Cheap filter first, measure only the handful we actually return."""
    slot = (args.get("slot") or "extra").lower()
    query = (args.get("query") or "").lower()
    fit = args.get("footprint_inches")
    limit = int(args.get("limit") or 12)
    words = [w for w in query.split() if w]

    cheap = []
    for item in mlib.index():
        if item.get("r") != "tiles":
            continue
        key = "tiles/" + item["p"]
        name = item["n"].lower()
        if words and not all(w in name or w in key.lower() for w in words):
            continue
        if any(w in name for w in ("roof", "shingle", "gable", "chimney", "eave", "clip",
                                   "panel", "aenova", "trapdoor")):
            continue
        if slot == "door" and "trapdoor" in name:
            continue
        tags = item.get("t") or []
        if "magnetic" in tags and "magnet" not in query:
            continue
        role = mlib.role_of(item)
        if slot == "pillar":
            if role != "pillar" and "column" not in name and "pillar" not in name:
                continue
        elif slot in ("wall", "corner", "door"):
            if role != slot or slot not in name:
                continue
        elif slot == "floor":
            if role != "floor":
                continue
        elif slot == "base":
            if not key.lower().startswith("tiles/bases/"):
                continue
        else:                                  # extra: anything wall-like
            if role in ("floor", "base"):
                continue
        fp = mlib.footprint(key)
        if fit is not None and max(fp) != int(round(float(fit) * 2)):
            continue
        target = float(fit) * 2 if fit else (6 if slot == "wall" else 4)
        cheap.append((0 if "openlock" in tags else 1,
                       abs(max(fp) - target), len(name), item, key, fp, role, tags))
        if len(cheap) >= 400:
            break

    cheap.sort(key=lambda c: (c[0], c[1], c[2], c[3]["n"].lower()))
    out = []
    for _ol, _sz, _ln, item, key, fp, role, tags in cheap[:limit]:
        need_mesh = measure_always or role in ("wall", "corner", "door", "extra")
        if need_mesh:
            from mcp.stl import read_stl_body, stl_bbox
            import os as _os
            body = read_stl_body(_os.path.join(mlib.BASE, "tiles", item["p"]))
        else:
            body = None
        if body:
            lo_, hi_ = stl_bbox(*body)
            real = [round((hi_[0] - lo_[0]) / 25.4, 2), round((hi_[1] - lo_[1]) / 25.4, 2)]
        else:
            real = [fp[0] * 0.5, fp[1] * 0.5]
        entry = {
            "id": key,
            "name": item["n"],
            "size_in": real,
            "role": role,
        }
        if need_mesh:
            entry["wall_sides"] = mlib.wall_sides(key)
            entry["height_mm"] = round((mlib.describe(key) or {}).get("h", 0), 1)
        if role == "corner":
            info = mlib.corner_info(key)
            entry["usable_corner"] = bool(info.get("usable"))
            entry["corner_walls"] = info.get("walls") or []
        if role == "door":
            edge = mlib.wall_strength(key)
            entry["door_face"] = max(edge, key=lambda k: edge[k]) if edge else None
        out.append(entry)
    return {"count": len(out), "parts": out}


EDGES = ("x-", "x+", "z-", "z+")
DEFAULT_EDGES = {"wall": ["z-", "z+"], "extra": ["z-", "z+"], "door": ["z-"], "corner": ["x-z-"]}


def auto_place(norm, fp_cells):
    """Compute offsets for the model: it only chooses parts, roles and edges.

    base -> floor -> everything else on the floor top; walls sit against the
    requested edge with their wall face outward; corners go into a corner;
    doors cap an edge with their long axis along it.
    """
    from mcp.stl import read_stl_body, stl_bbox
    import os
    from mcp.config import BASE as BASE_DIR, HU

    W = fp_cells[0] * HU
    D = fp_cells[1] * HU
    stack = 0.0
    floor_top = 0.0
    out = []
    used = {role: 0 for role in ("wall", "extra", "door", "corner", "pillar")}
    used_edges = {}
    for r in norm:
        prev = stack                     # offsets are relative to the running stack
        key = "tiles/" + r["p"]
        item = mlib.item_of(key)
        body = read_stl_body(os.path.join(BASE_DIR, "tiles", item["p"])) if item else None
        if not body:
            continue
        lo, hi = stl_bbox(*body)
        mw, md, mh = hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]
        role = mlib.role_of(item)
        rot = int(r.get("ry", 0)) % 360
        w, d = (md, mw) if rot % 180 else (mw, md)      # plan size after rotation
        ox = oz = 0.0
        if role in ("base", "floor"):
            y = stack
            stack += mh
            if role == "floor":
                floor_top = stack
        else:
            y = floor_top
            given = r.get("o") or [0, 0, 0]
            if (given[0] or given[2]) and not (r.get("edge") or r.get("edges")):
                ox, oz = given[0], given[2]          # anchor placement, already computed
                edges = []
            else:
                edges = r.get("edge") or r.get("edges")
            if isinstance(edges, str):
                edges = [edges]
            if not edges and (ox or oz):
                pass
            elif not edges:
                seq = DEFAULT_EDGES.get(role, ["z-"])
                edges = [seq[used[role] % len(seq)]]
            edge = edges[0] if edges else None
            taken = used_edges.setdefault(role, [])
            if edge and edge in taken:           # two walls cannot share one side
                edge = {"z-": "z+", "z+": "z-", "x-": "x+", "x+": "x-"}.get(edge, edge)
            if edge:
                taken.append(edge)
            used[role] = used.get(role, 0) + 1
            if not edge:
                pass                                   # keep the given x/z
            elif role == "corner":
                want = tuple(e for e in EDGES if e in edge) or ("x-", "z-")
                if len(want) == 1:
                    want = (want[0], "z-" if want[0].startswith("x") else "x-")
                rot = mlib.rotation_for_corner(key, want)
                if rot is None:
                    rot = 0
                w, d = (md, mw) if rot % 180 else (mw, md)
                ox = (-1 if "x-" in want else 1) * (W / 2 - w / 2)
                oz = (-1 if "z-" in want else 1) * (D / 2 - d / 2)
            elif role == "door":
                # long axis along the edge, body tucked inside
                horizontal = edge.startswith("z")
                rot = 0 if (horizontal == (mw >= md)) else 90
                w, d = (md, mw) if rot % 180 else (mw, md)
                if horizontal:
                    oz = (-1 if edge == "z-" else 1) * (D / 2 - d / 2)
                else:
                    ox = (-1 if edge == "x-" else 1) * (W / 2 - w / 2)
            else:                                    # wall / extra
                face = mlib.rotation_for_face(key, edge)
                if face is None:
                    face = 0
                rot = face
                w, d = (md, mw) if rot % 180 else (mw, md)
                if edge.startswith("z"):
                    oz = (-1 if edge == "z-" else 1) * (D / 2 - d / 2)
                else:
                    ox = (-1 if edge == "x-" else 1) * (W / 2 - w / 2)
        out.append({"p": r["p"], "role": role,
                    "o": [round(ox, 2), round(y - prev, 2), round(oz, 2)], "ry": rot,
                    "edge": edge if role not in ("base", "floor") else None})
        stack = max(stack, y + mh)
    return out


def _submit(args):
    parts_in = args.get("parts")
    if not isinstance(parts_in, list) or not parts_in:
        return {"error": "parts must be a non-empty list"}
    norm, err = mtile.norm_parts({"parts": parts_in})
    if err:
        return {"error": err}
    fp = args.get("footprint_inches")
    fp_cells = [int(round(float(v) * 2)) for v in fp][:2] if isinstance(fp, list) and len(fp) == 2 else None
    if not fp_cells:
        for r in norm:
            got = mlib.footprint("tiles/" + r["p"])
            if got:
                fp_cells = got
                break
    fp_cells = fp_cells or [2, 2]
    # let the model pass edges instead of millimetres; we do the placement
    if any(len(r.get("o") or []) == 3 and any(r["o"]) for r in norm):
        placed = norm                            # explicit offsets win
    else:
        edge_by_p = {}
        for raw in parts_in:
            edge_by_p["tiles/" + mlib.item_of(raw.get("model"))["p"]] = (raw.get("edge") or raw.get("edges"))
        for r in norm:
            e = edge_by_p.get("tiles/" + r["p"])
            if e:
                r["edge"] = e
        placed = auto_place(norm, fp_cells)
    warnings = mtile.tile_warnings(placed, fp_cells)
    return {
        "ok": not warnings,
        "name": str(args.get("name") or "ai tile")[:80],
        "fp_cells": fp_cells,
        "parts": [{"model": "tiles/" + r["p"], "role": r["role"],
                   "offset": r["o"], "rot": r["ry"], "edge": r.get("edge")} for r in placed],
        "warnings": warnings,
    }


def _call_llm(st, messages):
    base = (st.get("baseUrl") or "").rstrip("/")
    if not base.endswith("/v1"):
        base += "/v1"
    body = json.dumps({
        "model": st.get("model"),
        "messages": messages,
        "tools": TOOLS,
        "tool_choice": "auto",
        "temperature": 0.3,
    }).encode()
    req = urllib.request.Request(base + "/chat/completions", data=body, headers={
        "Authorization": "Bearer " + (st.get("apiKey") or ""),
        "Content-Type": "application/json",
        "Accept": "application/json",
        "User-Agent": UA,
        "x-opencode-session": SESSION,
    })
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as exc:
        detail = ""
        try:
            detail = exc.read().decode("utf-8", "ignore")[:300]
        except Exception:
            pass
        raise ValueError("provider said HTTP %s %s%s" % (exc.code, exc.reason,
                                                        (": " + detail) if detail else ""))



SPEC_SYSTEM = """You turn a request for a 3D-printable dungeon tile into JSON.

Reply with JSON only:
{"name": "<short name>",
 "w": <width inches 2-4>, "d": <depth inches 2-4>,
 "needs": [{"slot": "...", "words": "...", "count": <int>, "anchor": "..."}]}

"needs" is a shopping list, one entry per kind of part the tile uses. Nothing
about the tile is hardcoded, so describe whatever the user asked for:

slot    base | floor | wall | corner | door | pillar | extra
words   the MATERIAL only, copied from the request ("stone brick", "volcanic",
        "sewer", "aztlan"). Never repeat the tile shape (hallway, room, corner).
count   how many of that part (walls: one per side; pillars: as many as asked)
anchor  where they go:
          "center"   one part in the middle; several are spread on the long axis
          "edge"     along the outer edges, one per side, faces turned outward
          "corner"   in the tile corners
          "grid"     an even lattice over the whole tile
          "below"    nothing else needed, used for base/floor (always centered)

Rules
- Always give a base and a floor need with anchor "below".
- Add ONLY what the user asked for. A "hallway" or "corridor" implies two side
  walls; a plain room/floor/chamber does not. A door only when a door/doorway/gate
  is mentioned; pillars only when columns/pillars/posts are.
- "columns", "pillars", "posts" -> slot "pillar". A doorway -> slot "door",
  count 1, anchor "edge". Braziers/barrels/statues -> slot "extra", anchor "grid".
- Only sizes 2, 3 or 4 inches per axis. Default 3x2 when unstated."""


def _chat(st, model, messages, max_tokens):
    """One chat call. Reasoning models can spend the whole budget thinking and
    return empty content, so that case gets one retry with a bigger budget."""
    base = (st.get("baseUrl") or "").rstrip("/")
    if not base.endswith("/v1"):
        base += "/v1"
    budget = max_tokens
    for attempt in range(2):
        body = json.dumps({"model": model, "messages": messages,
                           "temperature": 0, "max_tokens": budget}).encode()
        req = urllib.request.Request(base + "/chat/completions", data=body, headers={
            "Authorization": "Bearer " + (st.get("apiKey") or ""),
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": UA,
            "x-opencode-session": SESSION,
        })
        try:
            with urllib.request.urlopen(req, timeout=150) as r:
                data = json.loads(r.read())
        except urllib.error.HTTPError as exc:
            detail = ""
            try:
                detail = exc.read().decode("utf-8", "ignore")[:300]
            except Exception:
                pass
            if "isn't included" in detail or "not included" in detail:
                raise ValueError("that model id is not in your Go plan — pick one from the "
                                 "settings list (Ctrl+P). Provider said: " + detail[:160])
            raise ValueError("provider said HTTP %s %s%s" % (exc.code, exc.reason,
                                                            (": " + detail) if detail else ""))
        choice = (data.get("choices") or [{}])[0]
        msg = choice.get("message") or {}
        content = msg.get("content") or ""
        if content.strip():
            return content
        if choice.get("finish_reason") == "length" and attempt == 0:
            budget = min(8000, max_tokens * 5)
            continue                       # thinking ate the budget, try again
        raise ValueError("the model returned nothing (finish_reason=%s) — it is a reasoning "
                         "model and spent its budget thinking; use a non-reasoning model"
                         % choice.get("finish_reason"))
    return ""


def _json_call(st, system, user, max_tokens=700):
    return _chat(st, st.get("modelTile") or st.get("model"),
                 [{"role": "system", "content": system},
                  {"role": "user", "content": user}], max_tokens)


def _snap(v):
    v = max(2.0, min(4.0, float(v)))
    return round(v * 2) / 2.0


def _extract_json(text):
    text = (text or "").strip()
    if text.startswith("```"):
        text = text.split("```")[1] if "```" in text[3:] else text.strip("`")
        text = text.replace("json", "", 1).strip()
    lo, hi = text.find("{"), text.rfind("}")
    if lo < 0 or hi <= lo:
        return None
    try:
        return json.loads(text[lo:hi + 1])
    except ValueError:
        return None


def parse_spec(prompt, st):
    """Free text -> {name, w, d, needs[]}, with one retry if the JSON is broken."""
    raw = None
    text = ""
    for attempt in range(2):
        text = _json_call(st, SPEC_SYSTEM,
                          prompt if attempt == 0 else
                          prompt + "\n\nReturn ONLY the JSON object, nothing else.")
        raw = _extract_json(text)
        if isinstance(raw, dict):
            break
    if not isinstance(raw, dict):
        raise ValueError("the model did not return usable JSON")
    if False:
        pass
    if text.startswith("```"):
        text = text.split("```")[1] if "```" in text[3:] else text.strip("`")
        text = text.replace("json", "", 1).strip()
    lo, hi = text.find("{"), text.rfind("}")
    if lo < 0 or hi <= lo:
        raise ValueError("the model did not return JSON")
    raw = json.loads(text[lo:hi + 1])
    needs = []
    for n in raw.get("needs") or []:
        slot = str(n.get("slot") or "extra").lower()
        if slot not in ("base", "floor", "wall", "corner", "door", "pillar", "extra"):
            slot = "extra"
        needs.append({
            "slot": slot,
            "words": str(n.get("words") or ""),
            "count": max(0, min(12, int(n.get("count") or 1))),
            "anchor": str(n.get("anchor") or ("below" if slot in ("base", "floor") else "edge")),
        })
    if not any(n["slot"] == "base" for n in needs):
        needs.insert(0, {"slot": "base", "words": "", "count": 1, "anchor": "below"})
    if not any(n["slot"] == "floor" for n in needs):
        needs.insert(1, {"slot": "floor", "words": "", "count": 1, "anchor": "below"})
    return {
        "name": str(raw.get("name") or "tile")[:40],
        "w": _snap(raw.get("w") or 3),
        "d": _snap(raw.get("d") or 2),
        "needs": needs,
    }


_SIZES = {}


def _mesh_size(key):
    """(width_mm, depth_mm) from the mesh, cached."""
    if key in _SIZES:
        return _SIZES[key]
    item = mlib.item_of(key)
    size = (0, 0)
    if item:
        try:
            from mcp.stl import read_stl_body, stl_bbox
            import os as _os
            body = read_stl_body(_os.path.join(mlib.BASE, "tiles", item["p"]))
            if body:
                lo, hi = stl_bbox(*body)
                size = (hi[0] - lo[0], hi[1] - lo[1])
        except Exception:
            size = (0, 0)
    if not size[0]:
        fp = mlib.footprint(key)               # name-derived fallback
        size = (fp[0] * 12.7, fp[1] * 12.7)
    _SIZES[key] = size
    return size


def _face_of(key, rot):
    edge = mlib.wall_strength(key)
    if not edge:
        return None
    strongest = max(edge, key=lambda k: edge[k])
    return mlib.rot_side(strongest, int(rot) % 360)


def _anchors(kind, count, W, D):
    """Generic placement: (x_mm, z_mm, rotation_hint_side) per instance."""
    inset = 12.7                      # 0.5 inch from the edge
    half_w = (W * 25.4) / 2
    half_d = (D * 25.4) / 2
    out = []
    if kind == "below":
        return [(0.0, 0.0, None)]
    if kind == "center":
        if count <= 1:
            return [(0.0, 0.0, None)]
        long_x = W >= D
        span = (max(W, D) - 1.0) * 25.4 / 2
        step = (2 * span) / (count - 1)
        return [(-span + i * step if long_x else 0.0,
                 0.0 if long_x else -span + i * step, None) for i in range(count)]
    if kind == "edge":
        # walls run along the corridor, so start on the pair that faces it
        sides = (["z-", "z+", "x-", "x+"] if W >= D else ["x-", "x+", "z-", "z+"])
        return [(0.0, 0.0, sides[i % 4]) for i in range(count)]
    if kind == "corner":
        pts = [(-1, -1), (1, -1), (-1, 1), (1, 1)]
        return [(sx * (half_w - inset), sz * (half_d - inset), None)
                for sx, sz in (pts[i % 4] for i in range(count))]
    # grid: near-square lattice over the tile
    import math
    cols = max(1, math.ceil(math.sqrt(count)))
    rows = max(1, math.ceil(count / cols))
    for i in range(count):
        cx = i % cols
        cz = i // cols
        fx = (cx + 1) / (cols + 1)
        fz = (cz + 1) / (rows + 1)
        out.append((-half_w + 2 * half_w * fx, -half_d + 2 * half_d * fz, None))
    return out


_CACHE = {}


def _search_cached(slot, words, fit=None, limit=20):
    key = (slot, words, fit, limit)
    if key not in _CACHE:
        args = {"slot": slot, "query": words or "", "limit": limit}
        if fit:
            args["footprint_inches"] = fit
        _CACHE[key] = _search_parts(args)["parts"]
    return _CACHE[key]


def _by_name_plan(slot, w_in, d_in, words=""):
    """Exact-size parts straight from the names (no STL opened)."""
    want = sorted((round(w_in * 2), round(d_in * 2)))
    words = [w for w in (words or "").lower().split() if len(w) > 2]
    hits = []
    for item in mlib.index():
        if item.get("r") != "tiles":
            continue
        key = "tiles/" + item["p"]
        role = mlib.role_of(item)
        if slot == "base":
            if not key.lower().startswith("tiles/bases/"):
                continue
        elif role != slot:
            continue
        fp = mlib.footprint(key)
        if sorted(fp) != want:
            continue
        low = item["n"].lower()
        tags = item.get("t") or []
        shape = 0 if "square" in low else (1 if "plain" in low else 2)
        if any(x in low for x in ("angled", "curved", "hex", "round", "diagonal")):
            shape = 3
        score = (0 if "openlock" in tags else 1, shape,
                 0 if any(x in low for x in words) else 1, len(item["n"]))
        hits.append((score, {"id": key, "name": item["n"], "role": role,
                             "size_in": [fp[0] * 0.5, fp[1] * 0.5]}))
    hits.sort(key=lambda h: h[0])
    return [h[1] for h in hits]


def _pick(need, W, D, nth, attempt=0):
    """One concrete part for a need, preferring exact size then the words."""
    slot, words = need["slot"], need["words"]
    if slot == "base":
        hits = _by_name_plan("base", W, D) or _by_name_plan("base", D, W)
        return hits[0] if hits else (_search_cached("base", "", None, 8) or [None])[0]
    if slot == "floor":
        hits = (_by_name_plan("floor", W, D, words) or _by_name_plan("floor", W, D, "")
                or _by_name_plan("floor", D, W, words) or _by_name_plan("floor", D, W, ""))
        return hits[0] if hits else (_search_cached("floor", words, None, 8) or [None])[0]
    cands = _search_cached(slot, words, None, 16) or _search_cached(slot, "", None, 16)
    if not cands:
        return None
    long_in = max(W, D)
    fits = [c for c in cands
            if abs(sorted(c["size_in"])[1] - long_in) <= 0.35
            or abs(sorted(c["size_in"])[0] - long_in) <= 0.35]
    pool = fits or cands
    return pool[min(nth + attempt, len(pool) - 1)]


KIND_BY_SLOT = (("door", "Gated"), ("corner", "Corner"), ("pillar", "Column"),
                ("wall", "Hall"), ("extra", "Chamber"))


def _kind_name(spec):
    """Name the tile from what it actually contains, not from the model's prose."""
    slots = {n["slot"] for n in spec["needs"] if n["count"] > 0}
    for slot, word in KIND_BY_SLOT:
        if slot in slots:
            return word
    return "Floor"


def build_from_spec(spec, attempts=4):
    """Needs -> placed parts via the grid placer, retrying with other candidates."""
    W, D = spec["w"], spec["d"]
    cells = [int(round(W * 2)), int(round(D * 2))]
    log = []
    last = None
    for attempt in range(attempts):
        picked = {}

        def pick(need, nth):
            key = f"{need['slot']}:{need['anchor']}:{nth}"
            if key in picked:
                return picked[key]
            part = _pick(need, W, D, nth, attempt)
            picked[key] = part["id"] if part else None
            return picked[key]

        placed = placer.place(spec["needs"], cells[0], cells[1], pick, log)
        placed = placer.y_offsets(placed)
        if not placed:
            last = {"error": "no matching library parts", "log": log}
            continue
        parts = [{"model": p["key"], "role": p["role"],
                  "offset": [round(p["x"], 2), p["y"], round(p["z"], 2)],
                  "rot": p["rot"]} for p in placed]
        norm, err = mtile.norm_parts({"parts": parts})
        if err:
            last = {"error": err, "log": log}
            continue
        warnings = mtile.tile_warnings(norm, cells)

        def num(v):
            return int(v) if abs(v - int(v)) < 1e-6 else v

        out = {
            "ok": not warnings,
            "name": "%s %sx%s" % (_kind_name(spec), num(W), num(D)),
            "fp_cells": cells,
            "parts": [{"model": "tiles/" + r["p"], "role": r["role"],
                       "offset": r["o"], "rot": r["ry"]} for r in norm],
            "warnings": warnings,
            "log": log,
            "spec": spec,
        }
        if out["ok"]:
            return out
        last = out
    return last


def generate_tile(prompt, st):
    """Prompt -> spec (one LLM call) -> deterministic tile."""
    if not st.get("apiKey"):
        return {"error": "no API key saved (Ctrl+P)"}
    if not (st.get("modelTile") or st.get("model")):
        return {"error": "no tile model selected (Ctrl+P)"}
    t0 = time.time()
    try:
        spec = parse_spec(prompt, st)
    except Exception as exc:
        return {"error": str(exc)}
    t1 = time.time()
    out = build_from_spec(spec)
    out["ms"] = {"spec": int((t1 - t0) * 1000), "build": int((time.time() - t1) * 1000)}
    return out


PLAN_SYSTEM = """You design tabletop dungeon layouts for a local editor.

Reply with JSON only:
{"name": "<short dungeon name>",
 "rooms": [{"parts": [{"x": <col>, "z": <row>, "w": <cells>, "h": <cells>}, ...]}],
 "corridors": [{"x": <col>, "z": <row>, "w": <cells>, "h": <cells>}],
 "dividers": [{"x": <col>, "z": <row>, "w": <cells>, "h": <cells>}],
 "theme": "<piece family, e.g. cut stone / dungeon_stone / cavern>",
 "props": <how many scatter props>,
 "minis": <how many monsters>}

A room is a union of 1-4 overlapping rectangles, so L, T and plus shapes are easy:
give two rectangles for an L, three for a T. Use that for every room — plain
squares are boring.

The board is 128 x 128 half-inch cells (64 x 64 inches). Use multiples of 4 cells
(2 inches) and keep everything inside 8..120 on both axes.

Rooms: SMALL. Each rectangle 8 to 16 cells per side (4 to 8 inches); never above
20. Make 8 to 12 rooms — many small chambers beat a few big halls. A rectangle
bigger than 16x16 cells is wrong: split it or make it a separate room.

Shape interest (use most of these every time):
- build rooms from 2-4 overlapping rectangles (L/T/plus), not one box
- add 1-2 tiny rooms or cubbies: 8x8 to 12x12 cells, tucked against a big room
  and joined by a 4-cell gap so they open into it
- add 1-2 "dividers": straight strips of 8 cells thickness inside the biggest room
  (not touching its outer wall by 8+ cells on the open sides) — interior walls
- at least one short dead-end corridor (4 wide, 8-16 long) ending away from rooms
Corridors: exactly 4 cells wide, at least 8 long. Give roughly one corridor per
room (8-12 corridors) so everything is well connected, plus 1-2 dead ends. Leave
at least 4 cells of solid wall between separate rooms and do not overlap rooms.

Props and minis: give a count that matches the size — about one prop per 6 tiles
and one monster per 20 tiles (a 12-room crypt ends up with 40-80 props, 10-20
monsters). Do not explain, just the JSON."""


def _dungeon_model(st):
    return st.get("modelDungeon") or st.get("modelTile") or st.get("model")


def parse_plan(prompt, st):
    model = _dungeon_model(st)
    if not model:
        raise ValueError("no dungeon model selected (Ctrl+P)")
    raw = None
    for attempt in range(3):
        nudge = "" if attempt == 0 else (
            "\n\nReturn ONLY the JSON object, nothing else."
            if attempt == 1 else
            "\n\nReturn ONLY the JSON object with keys name, rooms, corridors, theme, "
            "props, minis. No prose, no markdown.")
        raw = _extract_json(_json_call_plan(st, model, PLAN_SYSTEM, prompt + nudge))
        if isinstance(raw, dict):
            break
    if not isinstance(raw, dict):
        raise ValueError("the model did not return usable JSON")
    def block(b):
        out = []
        for r in b or []:
            try:
                out.append({"x": int(r["x"]), "z": int(r["z"]),
                            "w": int(r["w"]), "h": int(r["h"])})
            except (KeyError, TypeError, ValueError):
                continue
        return out
    def clamp_rect(r):
        return {"x": max(4, min(120, r["x"])), "z": max(4, min(120, r["z"])),
                "w": max(8, min(20, r["w"])), "h": max(8, min(20, r["h"]))}

    rooms = []
    for raw_room in (raw.get("rooms") or [])[:14]:
        if not isinstance(raw_room, dict):
            continue
        parts = raw_room.get("parts")
        if isinstance(parts, list) and parts:
            rects = [clamp_rect(r) for r in block(parts)]
            if rects:
                rooms.append({"parts": rects[:4]})
        else:
            rect = _rect_of(raw_room)
            if rect:
                rooms.append(clamp_rect({"x": rect[0], "z": rect[1],
                                         "w": rect[2], "h": rect[3]}))
    dividers = [clamp_rect(r) for r in block(raw.get("dividers"))][:6]
    if not rooms:
        raise ValueError("the plan had no usable rooms")
    return {
        "name": str(raw.get("name") or "ai dungeon")[:48],
        "rooms": rooms,
        "corridors": block(raw.get("corridors")),
        "dividers": dividers,
        "theme": str(raw.get("theme") or "cut stone"),
        "props": max(0, min(40, int(raw.get("props") or 0))),
        "minis": max(0, min(20, int(raw.get("minis") or 0))),
    }


def _json_call_plan(st, model, system, user, max_tokens=2000):
    return _chat(st, model,
                 [{"role": "system", "content": system},
                  {"role": "user", "content": user}], max_tokens)



def _room_rects(plan):
    """Every room rectangle, so dressing can be spread room by room."""
    rects = []
    for room in plan.get("rooms") or []:
        parts = room.get("parts") if isinstance(room, dict) else None
        if parts:
            for p in parts:
                if isinstance(p, dict):
                    rects.append({"x": p["x"], "z": p["z"], "w": p["w"], "h": p["h"]})
        elif isinstance(room, dict) and "x" in room:
            rects.append({"x": room["x"], "z": room["z"],
                          "w": room["w"], "h": room["h"]})
    return rects


def _dress(layout, models, total, rects, wall_every=3, face_around=False):
    """Place `total` standees, round-robin over models AND rooms."""
    from mcp import layout as mplay
    from mcp import storage as mstore

    if total <= 0 or not models or not rects:
        return []
    tiles, sds, _u = mstore.layout_from_args(
        {"name": layout["name"],
         "tiles": [{"model": t["model"], "x": t["x"], "z": t["z"], "rot": t.get("rot", 0)}
                   for t in layout["tiles"]],
         "standees": [{"model": s2["model"], "x": s2["x"], "z": s2["z"], "rot": s2.get("rot", 0)}
                      for s2 in layout.get("standees") or []]})
    scene = {"name": layout["name"], "tiles": tiles, "standees": sds}
    placed = []
    for i in range(total):
        key = models[i % len(models)]
        rect = rects[i % len(rects)]
        wall = (i % wall_every) == 0
        box = [rect["x"], rect["z"], rect["x"] + rect["w"], rect["z"] + rect["h"]]
        try:
            spots = mplay.find_spots(scene, key, count=16, against_wall=wall, bounds=box)
        except Exception:
            spots = []
        if not spots:                              # this room is full, try the others
            for other in rects:
                ob = [other["x"], other["z"], other["x"] + other["w"], other["z"] + other["h"]]
                try:
                    spots = mplay.find_spots(scene, key, count=8, against_wall=False, bounds=ob)
                except Exception:
                    spots = []
                if spots:
                    break
        if not spots:
            continue
        spot = _spread(spots, scene["standees"])
        fp = mlib.footprint(key) or [2, 2]
        rot = 0
        if face_around:
            rot = (i % 4) * 90                      # minis face different ways
        elif max(fp) > min(fp):                     # long props follow the room
            rot = 0 if rect["w"] >= rect["h"] else 90
        item = {"model": key, "x": spot["x"], "z": spot["z"], "rot": rot}
        placed.append(item)
        scene["standees"].append(dict(item, fp=mlib.footprint(key) or [2, 2]))
    return placed


def generate_dungeon(prompt, st, current=None):
    """Prompt -> plan (one LLM call) -> layout built by the MCP, unsaved."""
    from mcp import layout as mplay
    from mcp import storage as mstore
    if not st.get("apiKey"):
        return {"error": "no API key saved (Ctrl+P)"}
    t0 = time.time()
    if current:
        return _modify_dungeon(prompt, st, current, t0)
    try:
        plan = parse_plan(prompt, st)
    except Exception as exc:
        return {"error": str(exc)}
    t1 = time.time()
    # a theme without a complete set is not an error: fall back to the one the
    # library can actually build, and say so
    log = []
    tiles, problems = [], []
    for theme in [plan["theme"], "cut stone"]:
        tiles, problems = mplay.compose(plan["rooms"], plan.get("corridors") or [],
                                        plan.get("dividers") or [], theme=theme)
        if tiles:
            if theme != plan["theme"]:
                log.append("theme '%s' has no complete set, used '%s'" % (plan["theme"], theme))
            plan["theme"] = theme
            break
    if not tiles:
        return {"error": "; ".join(problems[:3]) if problems else "nothing composed",
                "plan": plan}
    # make sure the shell is one connected area before dressing it
    _bridge_cells = {"%d,%d" % (t["x"], t["z"]): {"k": t["model"], "r": t.get("rot", 0)}
                     for t in tiles}
    _bridge(_bridge_cells, plan["theme"], log)
    tiles = [{"model": v["k"], "x": int(k.split(",")[0]), "z": int(k.split(",")[1]),
              "rot": v.get("r", 0), "name": v["k"].split("/")[-1]}
             for k, v in _bridge_cells.items()]
    layout = {"name": plan["name"], "tiles": tiles, "standees": []}
    try:
        layout = _add_dressing(layout, plan)
    except Exception as exc:
        log.append("dressing failed: %s" % exc)
    cells = {"%d,%d" % (t["x"], t["z"]): {"k": t["model"], "r": t["rot"]} for t in tiles}
    # a standee can end up inside a wall band once doorways are punched: drop it
    v_tiles, v_standees, _unknown = mstore.layout_from_args(
        {"name": layout["name"], "tiles": tiles,
         "standees": layout.get("standees") or []})
    roles, _detail = mplay.cell_roles({"name": layout["name"], "tiles": v_tiles,
                                       "standees": v_standees})
    cleaned = []
    for sd in v_standees:
        fp = sd.get("fp") or [2, 2]
        sd_cells = [(sd["x"] + dx, sd["z"] + dz) for dx in range(fp[0]) for dz in range(fp[1])]
        if any(roles.get(c) == "solid" for c in sd_cells):
            continue
        cleaned.append(sd)
    if len(cleaned) != len(v_standees):
        log.append("dropped %d standees stuck in walls" % (len(v_standees) - len(cleaned)))
    standees = [{"k": s2["model"], "r": s2.get("rot", 0), "x": s2["x"], "z": s2["z"]}
                for s2 in cleaned]
    v_tiles, v_standees, _unknown = mstore.layout_from_args(
        {"name": layout["name"], "tiles": tiles, "standees": layout.get("standees") or []})
    problems = mplay.validate({"name": layout["name"], "tiles": v_tiles,
                               "standees": v_standees})
    return {
        "ok": not problems,
        "name": layout["name"],
        "plan": plan,
        "log": log,
        "cells": cells,
        "standees": standees,
        "problems": problems,
        "ms": {"plan": int((t1 - t0) * 1000), "build": int((time.time() - t1) * 1000)},
    }


PROP_WORDS = ("barrel", "crate", "chest", "brazier", "torch", "table", "chair",
              "sack", "coffin", "altar", "cauldron", "bookshelf", "bookcase",
              "basket", "pot", "urn", "skull", "bone", "rubble", "bed")
MINI_WORDS = ("goblin", "skeleton", "rat", "wolf", "orc", "zombie", "bandit", "spider")


BAD_WORDS = ("wall", "floor", "stairs", "door", "set", "sticks", "adjustable",
             "arch", "archway", "shrine", "platform", "bridge", "gate", "window",
             "column", "pillar", "statue", "roof", "rack", "stand")


def _pick_models(words, kinds, limit=6, max_fp=2):
    """A *varied* set of loose, small props: one or two per name family."""
    fam_count = {}
    out = []
    for item in mlib.index():
        name = item["n"].lower()
        if item.get("k") not in kinds:
            continue
        if any(w in name for w in BAD_WORDS):
            continue
        if words and not any(w in name for w in words):
            continue
        key = item["r"] + "/" + item["p"]
        fp = mlib.footprint(key)
        if not fp or max(fp) > max_fp:
            continue
        family = name.split("#")[0].split(".")[0][:18]
        if fam_count.get(family, 0) >= 2:
            continue
        fam_count[family] = fam_count.get(family, 0) + 1
        out.append(key)
        if len(out) >= limit:
            break
    return out


def _spread(spots, standees):
    """Of the free spots, take the one furthest from what is already placed."""
    if not standees:
        return spots[0]
    best, best_d = spots[0], -1
    for sp in spots:
        d = min((sp["x"] - o["x"]) ** 2 + (sp["z"] - o["z"]) ** 2 for o in standees)
        if d > best_d:
            best, best_d = sp, d
    return best


def _add_dressing(layout, plan):
    """Props and minis, spread room by room; counts scale with the map size."""
    rects = _room_rects(plan)
    tiles = len(layout.get("tiles") or [])
    props = min(max(int(plan.get("props") or 0), round(tiles / 6)), 120)
    minis = min(max(int(plan.get("minis") or 0), round(tiles / 20)), 40)
    standees = []
    prop_models = _pick_models(PROP_WORDS, ("terrain",), limit=14, max_fp=2)
    standees += _dress(layout, prop_models, props, rects)
    mini_models = (_pick_models(MINI_WORDS, ("mini",), limit=14)
                   or _pick_models((), ("mini",), limit=14))
    standees += _dress(dict(layout, standees=standees), mini_models, minis, rects,
                       face_around=True)
    layout["standees"] = standees
    return layout


OPS_SYSTEM = """You edit a tabletop dungeon that already exists.

Reply with JSON only:
{"name": "<kept or improved name>", "ops": [ <operations, in order> ]}

Operations (every rect is {x,z,w,h} in half-inch cells):
 {"op":"add_room","rect":{"x":..,"z":..,"w":..,"h":..}}
 {"op":"add_corridor","rect":{...}}
 {"op":"remove","rect":{...}}
 {"op":"add_divider","rect":{...}}
 {"op":"add_props","count":<n>,"rect":{...}}
 {"op":"add_minis","count":<n>,"rect":{...}}

The message includes:
- "map": a coarse grid, each character an 8x8 cell block ('#' built, '.' empty)
- "bounds": [x0, z0, x1, z1] of everything built
- "rooms": every connected area with its bounding box {room, x, z, w, h, cells},
  numbered left to right, top to bottom. "The middle room" is the room whose
  centre is closest to the bounds centre; "the east room" has the largest x.

To extend a room, keep its box and grow it by 4-16 cells on the asked side: for
example add_room with x = room.x + room.w, z = room.z, w = 12, h = room.h. Only
add things where the map shows '.', never rebuild what exists, use multiples of 4
cells and corridors 4 cells wide. Do exactly what the user asks."""


def _coarse_map(cells, step=None):
    xs, zs = [], []
    for k in cells:
        try:
            x, z = (int(v) for v in k.split(","))
        except ValueError:
            continue
        xs.append(x); zs.append(z)
    if not xs:
        return "", []
    if step is None:
        span = max(max(xs) - min(xs), max(zs) - min(zs))
        step = 4 if span <= 64 else 8        # finer map while it still fits the budget
    x0, x1, z0, z1 = min(xs), max(xs), min(zs), max(zs)
    w = (x1 - x0) // step + 1
    h = (z1 - z0) // step + 1
    grid = [["." for _ in range(w)] for _ in range(h)]
    for k in cells:
        try:
            x, z = (int(v) for v in k.split(","))
        except ValueError:
            continue
        grid[(z - z0) // step][(x - x0) // step] = "#"
    return "\n".join("".join(r) for r in grid), [x0, z0, x1, z1]


def _rect_of(rect):
    try:
        return (int(rect["x"]), int(rect["z"]), int(rect["w"]), int(rect["h"]))
    except (KeyError, TypeError, ValueError):
        return None


def _inside(cell_key, rect):
    x0, z0, w, h = rect
    try:
        x, z = (int(v) for v in cell_key.split(","))
    except ValueError:
        return False
    return x0 <= x < x0 + w and z0 <= z < z0 + h


def _walk_cells(cells):
    """Walkable cells of the current board (walls excluded)."""
    from mcp import layout as mplay
    from mcp import storage as mstore

    prepared, _sd, _u = mstore.layout_from_args(
        {"name": "x",
         "tiles": [{"model": v["k"], "x": int(k.split(",")[0]), "z": int(k.split(",")[1]),
                    "rot": v.get("r", 0)} for k, v in cells.items()],
         "standees": []})
    roles, _d = mplay.cell_roles({"name": "x", "tiles": prepared, "standees": []})
    return {c for c, r in roles.items() if r == "walk"}


def _bridge(cells, theme, log, rounds=8, max_len=90):
    """Guarantee the board is one connected area: floor a 4-wide path between the
    two nearest areas, replacing whatever wall tiles stand in the way."""
    from mcp import layout as mplay
    from mcp import storage as mstore

    floor_key = (mplay.find_model([theme, "floor", "2x2"])
                 or mplay.find_model(["cut stone", "floor", "2x2"]))
    if not floor_key:
        return 0

    def snapshot(cell_map):
        prep, _sd, _u = mstore.layout_from_args(
            {"name": "x",
             "tiles": [{"model": v["k"], "x": int(k.split(",")[0]), "z": int(k.split(",")[1]),
                        "rot": v.get("r", 0)} for k, v in cell_map.items()],
             "standees": []})
        roles, _d = mplay.cell_roles({"name": "x", "tiles": prep, "standees": []})
        return prep, mplay.connectivity(roles)

    total = 0
    for _ in range(rounds):
        prep, areas = snapshot(cells)
        if len(areas) <= 1:
            break
        small, large = (areas[1], areas[0]) if len(areas[1]) <= len(areas[0]) else (areas[0], areas[1])
        pair = None
        for radius in range(1, max_len):
            for (cx, cz) in small:
                for dx in range(-radius, radius + 1):
                    for dz in ((radius,) if abs(dx) == radius else (-radius, radius)):
                        if (cx + dx, cz + dz) in large:
                            pair = ((cx, cz), (cx + dx, cz + dz))
                            break
                    if pair:
                        break
                if pair:
                    break
            if pair:
                break
        if not pair:
            log.append("no nearby area to join")
            break
        (ax, az), (bx, bz) = pair
        path = {(x, az) for x in range(min(ax, bx), max(ax, bx) + 1)}
        path |= {(bx, z) for z in range(min(az, bz), max(az, bz) + 1)}
        want = set()
        for (px, pz) in path:                    # widen to a 4-cell corridor
            for dx in range(-1, 3):
                for dz in range(-1, 3):
                    want.add((px + dx, pz + dz))

        removed = 0
        for t in list(prep):
            fp = t.get("fp") or [2, 2]
            cells_t = {(t["x"] + dx, t["z"] + dz) for dx in range(fp[0]) for dz in range(fp[1])}
            if cells_t & want:
                cells.pop("%d,%d" % (t["x"], t["z"]), None)
                removed += 1

        added = 0
        taken = set()
        for t in snapshot(cells)[0]:
            fp = t.get("fp") or [2, 2]
            for dx in range(fp[0]):
                for dz in range(fp[1]):
                    taken.add((t["x"] + dx, t["z"] + dz))
        xs = [c[0] for c in want]; zs = [c[1] for c in want]
        for x in range(min(xs) // 4 * 4, max(xs) + 1, 4):
            for z in range(min(zs) // 4 * 4, max(zs) + 1, 4):
                block = {(x + dx, z + dz) for dx in range(4) for dz in range(4)}
                if not (block & want) or (block & taken):
                    continue
                cells["%d,%d" % (x, z)] = {"k": floor_key, "r": 0}
                taken |= block
                added += 1
        total += added
        log.append("bridged areas: cleared %d, floored %d" % (removed, added))
        if not added and not removed:
            break
    return total


def _carve_doorway(cells, room_anchors, theme, log):
    """Open the new room to the rest of the map by replacing a wall with floor.

    A room composed on its own arrives with four walls; composing a corridor next
    to it does not remove them. So: find the wall tile of the new room that faces
    walkable floor outside it, delete it and drop a floor tile in its place.
    """
    from mcp import layout as mplay
    from mcp import storage as mstore

    floor_key = (mplay.find_model([theme, "floor", "2x2"])
                 or mplay.find_model(["cut stone", "floor", "2x2"]))
    if not floor_key:
        return 0
    prepared, _sd, _u = mstore.layout_from_args(
        {"name": "x",
         "tiles": [{"model": v["k"], "x": int(k.split(",")[0]), "z": int(k.split(",")[1]),
                    "rot": v.get("r", 0)} for k, v in cells.items()],
         "standees": []})
    roles, _d = mplay.cell_roles({"name": "x", "tiles": prepared, "standees": []})

    def fp_cells(t):
        fp = t.get("fp") or [2, 2]
        return [(t["x"] + dx, t["z"] + dz) for dx in range(fp[0]) for dz in range(fp[1])]

    room_cells = set()
    for t in prepared:
        if "%d,%d" % (t["x"], t["z"]) in room_anchors:
            room_cells |= set(fp_cells(t))
    outside = {c for c, r in roles.items() if r == "walk"} - room_cells
    if not outside:
        return 0

    cands = []
    for t in prepared:
        anchor = "%d,%d" % (t["x"], t["z"])
        if anchor not in room_anchors:
            continue
        item = mlib.item_of("tiles/" + t["model"])
        if not item or mlib.role_of(item) not in ("wall", "corner"):
            continue
        cells_t = fp_cells(t)
        touch = [c for c in cells_t
                 for nb in ((c[0] + 1, c[1]), (c[0] - 1, c[1]), (c[0], c[1] + 1), (c[0], c[1] - 1))
                 if nb in outside]
        if touch:
            cands.append((len(touch), anchor))
    if not cands:
        return 0
    cands.sort()
    opened = 0
    for _n, anchor in cands[:2]:
        cells.pop(anchor, None)
        cells[anchor] = {"k": floor_key, "r": 0}
        opened += 1
    log.append("opened %d doorway(s) into the new room" % opened)
    return opened


def _link_rects(cells, rect):
    """Two 4-wide strips joining a new room to the nearest walkable cell."""
    walk = _walk_cells(cells)
    if not walk:
        return []
    cx, cz = rect["x"] + rect["w"] // 2, rect["z"] + rect["h"] // 2
    wx, wz = min(walk, key=lambda c: (c[0] - cx) ** 2 + (c[1] - cz) ** 2)
    if abs(wx - cx) + abs(wz - cz) > 48:
        return []                                   # too far, do not snake everywhere
    # nearest cells of the room towards that walkable cell
    rx = rect["x"] + (0 if wx < cx else rect["w"] - 1)
    rz = rect["z"] + (0 if wz < cz else rect["h"] - 1)
    x0, x1 = sorted((rx, wx))
    z0, z1 = sorted((rz, wz))
    h = {"x": max(4, x0 - 2), "z": max(4, wz - 2), "w": max(4, x1 - x0 + 5), "h": 4}
    v = {"x": max(4, wx - 2), "z": max(4, z0 - 2), "w": 4, "h": max(4, z1 - z0 + 5)}
    return [h, v]


def _merge_tiles(cells, new_tiles):
    """Add tiles, replacing only wall pieces that stand where the new work goes."""
    from mcp import storage as mstore

    prepared, _sd, _u = mstore.layout_from_args(
        {"name": "x",
         "tiles": [{"model": v["k"], "x": int(k.split(",")[0]), "z": int(k.split(",")[1]),
                    "rot": v.get("r", 0)} for k, v in cells.items()],
         "standees": []})
    owner = {}
    for t in prepared:
        fp = t.get("fp") or [2, 2]
        for dx in range(fp[0]):
            for dz in range(fp[1]):
                owner[(t["x"] + dx, t["z"] + dz)] = "%d,%d" % (t["x"], t["z"])

    def is_wall(key):
        cell = cells.get(key)
        if not cell:
            return False
        item = mlib.item_of("tiles/" + cell["k"])
        return bool(item) and mlib.role_of(item) in ("wall", "corner")

    added = 0
    for t in new_tiles:
        fp = t.get("fp") or [2, 2]
        block = {(t["x"] + dx, t["z"] + dz) for dx in range(fp[0]) for dz in range(fp[1])}
        hits = {owner[c] for c in block if c in owner}
        if any(not is_wall(h) for h in hits):
            continue                        # would land on floor: skip
        for h in hits:                      # replace the wall that was there
            cells.pop(h, None)
        for c in block:
            owner.pop(c, None)
        key = "%d,%d" % (t["x"], t["z"])
        cells[key] = {"k": t["model"], "r": t.get("rot", 0)}
        for c in block:
            owner[c] = key
        added += 1
    return added


def _modify_dungeon(prompt, st, current, t0):
    """Apply the model's ops to the layout the editor currently has open."""
    from mcp import layout as mplay
    from mcp import storage as mstore

    cells = dict(current.get("cells") or {})
    standees = list(current.get("standees") or [])
    name = current.get("name") or "dungeon"
    if not st.get("apiKey"):
        return {"error": "no API key saved (Ctrl+P)"}
    model = _dungeon_model(st)
    if not model:
        return {"error": "no dungeon model selected (Ctrl+P)"}

    grid, bounds = _coarse_map(cells)
    tiles, sds, _u = mstore.layout_from_args(
        {"name": name,
         "tiles": [{"model": v["k"], "x": int(k.split(",")[0]), "z": int(k.split(",")[1]),
                    "rot": v.get("r", 0)} for k, v in cells.items()],
         "standees": [{"model": s2["k"], "x": s2["x"], "z": s2["z"], "rot": s2.get("r", 0)}
                      for s2 in standees]})
    # real rooms, so "the middle room" means something
    roles, _detail = mplay.cell_roles({"name": name, "tiles": tiles, "standees": sds})
    areas = mplay.connectivity(roles)
    rooms = []
    for area in areas[:12]:
        if not area:
            continue
        xs = [c[0] for c in area]
        zs = [c[1] for c in area]
        rooms.append({"x": min(xs), "z": min(zs),
                      "w": max(xs) - min(xs) + 1, "h": max(zs) - min(zs) + 1,
                      "cells": len(area)})
    rooms.sort(key=lambda r: (r["z"], r["x"]))
    for n, r in enumerate(rooms, start=1):
        r["room"] = n
    summary = {
        "name": name,
        "cells": len(cells),
        "standees": len(standees),
        "bounds": bounds,
        "map_legend": {"step": 8, "top_left": [bounds[0], bounds[1]],
                       "#": "built", ".": "empty"},
        "map": grid,
        "rooms": rooms,
        "areas": len(areas),
    }
    user = prompt + "\n\nCURRENT DUNGEON\n" + json.dumps(summary)[:12000]

    raw = None
    for attempt in range(3):
        nudge = "" if attempt == 0 else "\n\nReturn ONLY the JSON object."
        raw = _extract_json(_json_call_plan(st, model, OPS_SYSTEM, user + nudge))
        if isinstance(raw, dict):
            break
    if not isinstance(raw, dict):
        return {"error": "the model did not return usable JSON"}

    ops = []
    for key in ("ops", "operations", "actions", "changes"):
        if isinstance(raw.get(key), list):
            ops = raw[key]
            break
    if not ops:
        # the model may have answered with a *plan* instead of ops: convert it
        if isinstance(raw.get("rooms"), list):
            ops = [{"op": "add_room", "rect": r} for r in raw["rooms"]
                   if isinstance(r, dict) and "x" in r]
            ops += [{"op": "add_corridor", "rect": r} for r in (raw.get("corridors") or [])
                    if isinstance(r, dict) and "x" in r]
        still_empty = not ops
        if still_empty:
            # ask once more, plainly
            nudge2 = ("\n\nReturn JSON with a non-empty \"ops\" array. If the request cannot "
                      "be done with add_room/add_corridor/remove/add_divider/add_props/"
                      "add_minis, still return the closest op you can do.")
            second = _extract_json(_json_call_plan(st, model, OPS_SYSTEM, user + nudge2))
            if isinstance(second, dict):
                for key in ("ops", "operations", "actions", "changes"):
                    if isinstance(second.get(key), list) and second[key]:
                        ops = second[key]
                        raw = second
                        break
    if not ops:
        preview = json.dumps(raw)[:200] if isinstance(raw, dict) else str(raw)[:200]
        return {"error": "the model returned no operations (it answered: %s)" % preview}
    name = str(raw.get("name") or name)[:48]

    log = []
    theme = "cut stone"
    for op in ops[:12]:
        kind = str(op.get("op") or "").lower()
        rect = _rect_of(op.get("rect")) if op.get("rect") else None
        if kind in ("add_divider", "add_dividers"):
            if not rect:
                log.append("skipped divider: bad rect")
                continue
            new_tiles, _p = mplay.compose([], [], [{"x": rect[0], "z": rect[1],
                                                    "w": rect[2], "h": rect[3]}], theme=theme)
            added = _merge_tiles(cells, new_tiles)
            log.append("divider at %d,%d: %d pieces" % (rect[0], rect[1], added))
        elif kind in ("add_room", "add_corridor"):
            if not rect:
                log.append("skipped %s: bad rect" % kind)
                continue
            x, z, w, h = rect
            box = {"x": x, "z": z, "w": w, "h": h}
            new_tiles, _p = mplay.compose(
                [box] if kind == "add_room" else [],
                [box] if kind == "add_corridor" else [],
                [], theme=theme)
            known = set(cells)
            added = _merge_tiles(cells, new_tiles)
            room_anchors = {k for k in cells if k not in known}
            linked = 0
            if kind == "add_room" and added:
                linked = _carve_doorway(cells, room_anchors, theme, log)
            log.append("%s at %d,%d: %d pieces" % (kind, x, z, added))
        elif kind == "remove":
            if not rect:
                log.append("skipped remove: bad rect")
                continue
            before = len(cells)
            cells = {k: v for k, v in cells.items() if not _inside(k, rect)}
            standees = [s2 for s2 in standees if not _inside("%d,%d" % (s2["x"], s2["z"]), rect)]
            log.append("remove: %d pieces gone" % (before - len(cells)))
        elif kind in ("add_props", "add_minis"):
            want = max(1, min(20, int(op.get("count") or 1)))
            words = PROP_WORDS if kind == "add_props" else MINI_WORDS
            kinds = ("terrain",) if kind == "add_props" else ("mini",)
            models = _pick_models(words, kinds) or _pick_models((), kinds)
            if not models:
                log.append("%s: no candidate models" % kind)
                continue
            key = models[0]
            dressed, v_sd, _uu = mstore.layout_from_args(
                {"name": name,
                 "tiles": [{"model": v["k"], "x": int(k.split(",")[0]), "z": int(k.split(",")[1]),
                            "rot": v.get("r", 0)} for k, v in cells.items()],
                 "standees": [{"model": s2["k"], "x": s2["x"], "z": s2["z"], "rot": s2.get("r", 0)}
                              for s2 in standees]})
            layout = {"name": name, "tiles": dressed, "standees": v_sd}
            placed = 0
            for _ in range(want):
                spots = mplay.find_spots(layout, key, count=1, bounds=rect)
                if not spots:
                    break
                sp = spots[0]
                standees.append({"k": key, "r": 0, "x": sp["x"], "z": sp["z"]})
                layout["standees"].append({"model": key, "x": sp["x"], "z": sp["z"],
                                           "rot": 0, "fp": mlib.footprint(key) or [2, 2]})
                placed += 1
            log.append("%s: %d placed" % (kind, placed))
        else:
            log.append("skipped unknown op %r" % kind)

    _bridge(cells, "cut stone", log)
    v_tiles, v_standees, _u = mstore.layout_from_args(
        {"name": name,
         "tiles": [{"model": v["k"], "x": int(k.split(",")[0]), "z": int(k.split(",")[1]),
                    "rot": v.get("r", 0)} for k, v in cells.items()],
         "standees": [{"model": s2["k"], "x": s2["x"], "z": s2["z"], "rot": s2.get("r", 0)}
                      for s2 in standees]})
    problems = mplay.validate({"name": name, "tiles": v_tiles, "standees": v_standees})
    return {
        "ok": not problems,
        "name": name,
        "mode": "modify",
        "cells": cells,
        "standees": standees,
        "problems": problems,
        "log": log,
        "ms": {"plan": int((time.time() - t0) * 1000), "build": 0},
    }
