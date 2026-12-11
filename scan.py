#!/usr/bin/env python3
"""Walk every model root once, write index.json (stdlib only).

Item fields:
  p  path relative to its root        r  root id (tiles, miniatures, ...)
  n  basename                         s  size in bytes
  e  extension                        t  connector/pipeline tags from the path
  c  collection (= root)              g  group (top folder inside the root)
  k  kind (tile/mini/terrain/base/tool)  y  tile system (tiles only)
"""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
BASE = os.environ.get("DND_BASE") or os.path.expanduser("~/Dungeons&Dragons")
OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, "index.json")

SKIP_ROOTS = {"custom"}  # written by the app itself


def discover_roots(base=None):
    """Every top-level folder under the library that holds at least one .stl."""
    base = base or BASE
    out = []
    try:
        names = sorted(os.listdir(base))
    except OSError:
        return out
    for name in names:
        if name.startswith(".") or name in SKIP_ROOTS:
            continue
        path = os.path.join(base, name)
        if not os.path.isdir(path):
            continue
        for _dirpath, _ds, fs in os.walk(path):
            if any(f.lower().endswith(".stl") for f in fs):
                out.append(name)
                break
    return out

TAGS = ["openlock", "openforge", "dragonlock", "dragonbite", "magnetic",
        "infinitylock", "plain", "flex", "unsupported", "topless",
        "snap", "filament", "side", "low", "s2w"]


def syskey(pl):
    if "/bases/" in pl: return "bases"
    if "separate_wall" in pl: return "separate_wall"
    if "/s2w/" in pl: return "s2w"
    if "s_system" in pl or "s-system" in pl: return "s_system"
    if "wall_on_tile" in pl: return "wall_on_tile"
    if "thick_wall" in pl: return "thick_wall"
    if "/floors/" in pl: return "floors"
    return "misc"


def kind(root, pl):
    if root == "miniatures":
        return "base" if "miniature_bases" in pl else "mini"
    if root == "tools":
        return "tool"
    if "miniature_bases" in pl or pl.startswith("bases/"):
        return "base"
    if root == "tiles":
        if "/clips/" in pl or pl.startswith("clips/"): return "clip"
        if "bases/" in pl: return "base"
        if "separate_wall" in pl or "wall_on_tile" in pl or "thick_wall" in pl:
            if "door" in pl: return "door"
            return "wall"
        if "floor" in pl: return "floor"
        if "door" in pl: return "door"
        return "tile"
    return "terrain"


def main(out=None):
    out = out or OUT
    payload = build(BASE)
    with open(out, "w") as fh:
        json.dump(payload, fh)
    print(f"{payload['count']} models -> {out}")
    if payload.get("_missing"):
        print("skipped missing roots:", ", ".join(payload["_missing"]))
    payload.pop("_missing", None)


def build(base=None):
    """Index one library folder and return the payload (no file written)."""
    base = base or BASE
    items, missing = [], []
    roots = discover_roots(base)
    for root in roots:
        base_dir = os.path.join(base, root)
        if not os.path.isdir(base_dir):
            missing.append(root)
            continue
        for dirpath, _ds, fs in os.walk(base_dir):
            for f in fs:
                if not f.lower().endswith(".stl"):
                    continue
                ap = os.path.join(dirpath, f)
                try:
                    s = os.path.getsize(ap)
                except OSError:
                    continue
                rel = os.path.relpath(ap, base_dir).replace(os.sep, "/")
                pl = rel.lower()
                parts = rel.split("/")
                items.append({
                    "p": rel,
                    "r": root,
                    "n": f,
                    "s": s,
                    "e": os.path.splitext(f)[1].lower(),
                    "c": root,
                    "g": parts[0] if len(parts) > 1 else root,
                    "k": kind(root, pl),
                    "t": [t for t in TAGS if t in pl],
                    "y": syskey(pl) if root == "tiles" else "misc",
                })
    items.sort(key=lambda d: (d["c"], d["p"].lower()))
    return {"base": base, "roots": [r for r in roots if r not in missing],
            "count": len(items), "items": items, "_missing": missing}


if __name__ == "__main__":
    main()
