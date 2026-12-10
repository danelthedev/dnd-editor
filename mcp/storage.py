"""On-disk storage: dungeon layouts, backups and slugs."""
import json
import os
import re
import shutil
import time
from .config import CELLKEY, CID, DUNGEONS, HGRID, load_json
from .library import footprint, item_of
from .layout import analyze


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
                      "kind": item.get("k"),
                      # per-object annotations (tag, colour, inventory, notes) ride along
                      "meta": {mk: v[mk] for mk in ("nm", "cl", "inv", "nt", "_id", "ch") if mk in v}})
    for s in (raw.get("standees") or []):
        item = item_of(s.get("k", ""))
        if not item:
            continue
        standees.append({"model": s["k"], "name": item["n"], "x": s["x"] * scale,
                         "z": s["z"] * scale, "rot": s.get("r", 0),
                         "fp": footprint(s["k"]) or [2, 2], "kind": item.get("k"),
                         "meta": {mk: s[mk] for mk in ("nm", "cl", "inv", "nt", "_id", "ch") if mk in s}})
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
        cell = {"k": t["model"], "r": t["rot"]}
        cell.update(t.get("meta") or {})
        cells["%d,%d" % (t["x"], t["z"])] = cell
    sd = []
    for s in standees:
        rec = {"k": s["model"], "r": s["rot"], "x": s["x"], "z": s["z"]}
        rec.update(s.get("meta") or {})
        sd.append(rec)
    payload = {"name": name, "v": 2, "cells": cells, "standees": sd}
    prev = load_json(design_path(did), None) or {}
    if isinstance(prev.get("notes"), str) and prev["notes"].strip():
        payload["notes"] = prev["notes"][:20000]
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
