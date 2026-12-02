#!/usr/bin/env python3
"""Walk tiles dir, write index.json (stdlib only)."""
import os, json, sys

HERE = os.path.dirname(os.path.abspath(__file__))
TILES = sys.argv[1] if len(sys.argv) > 1 else "/home/danel/Dungeons&Dragons/tiles"
OUT = sys.argv[2] if len(sys.argv) > 2 else os.path.join(HERE, "index.json")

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

def main():
    items = []
    for root, _ds, fs in os.walk(TILES):
        for f in fs:
            ap = os.path.join(root, f)
            try:
                s = os.path.getsize(ap)
            except OSError:
                continue
            rel = os.path.relpath(ap, TILES)
            pl = rel.lower().replace(os.sep, "/")
            items.append({
                "p": rel,
                "n": f,
                "s": s,
                "e": os.path.splitext(f)[1].lower(),
                "t": [t for t in TAGS if t in pl],
                "y": syskey(pl),
            })
    items.sort(key=lambda d: d["p"].lower())
    with open(OUT, "w") as fh:
        json.dump({"root": TILES, "count": len(items), "items": items}, fh)
    print(f"{len(items)} files -> {OUT}")

if __name__ == "__main__":
    main()
