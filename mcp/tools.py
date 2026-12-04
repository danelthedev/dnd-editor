"""MCP tool schemas and dispatch."""
import json
import os
import re
import shutil
import time
from .config import CID, CUSTOM, DU, DUNGEONS, HGRID
from .stl import name_bounds
from .library import (
    footprint, index, is_standee, item_of, model_brief, role_of, rot_fp, wall_sides,
)
from .layout import (
    cell_roles, compose, connectivity, find_spots,
    prop_anchors, validate, walls_next_to,
)
from .storage import (
    backup_design, layout_from_args, layout_report, list_dungeons,
    load_layout, slug, write_layout,
)
from .custom import custom_dir, list_customs, load_custom, norm_parts, save_custom, slot_of


def ok(text):
    return {"content": [{"type": "text", "text": text}]}


def dump(obj):
    return json.dumps(obj, indent=2)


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
            "name": "custom_list",
            "description": ("List the custom tiles you have built (name, footprint, parts). "
                            "These are single pieces the dungeon editor can place like any tile."),
            "inputSchema": {"type": "object", "properties": {}},
        },
        {
            "name": "custom_parts",
            "description": ("Find parts for a custom tile. slot 'base' = a base you stack on, "
                            "'floor' = a floor top, 'extra' = wall/corner/door detail. Returns "
                            "model keys for custom_create."),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "slot": {"type": "string", "description":
                             "base | floor | wall | corner | extra (default extra). wall/corner select "
                             "by role and report wall_sides, so a real outer corner can be found"},
                    "footprint_inches": {"type": "number", "description": "only parts this size (inches)"},
                    "connector": {"type": "string", "description": "tag filter, e.g. openlock"},
                    "query": {"type": "string", "description": "substring of the name or path"},
                    "limit": {"type": "integer", "description": "max results, default 30"},
                },
            },
        },
        {
            "name": "custom_create",
            "description": ("Build a custom tile from parts and write it to disk (recipe + merged "
                            "print-ready STL). Parts stack in order: base first, then floor tops, "
                            "then walls/corners. Use custom_parts to find them."),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "name": {"type": "string"},
                    "parts": {"type": "array", "items": {"type": "object"}},
                    "footprint_inches": {"type": "number", "description": "override the footprint"},
                },
                "required": ["name", "parts"],
            },
        },
        {
            "name": "custom_update",
            "description": "Rewrite an existing custom tile (same arguments as custom_create).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "id": {"type": "string"},
                    "name": {"type": "string"},
                    "parts": {"type": "array", "items": {"type": "object"}},
                    "footprint_inches": {"type": "number"},
                },
                "required": ["id", "name", "parts"],
            },
        },
        {
            "name": "custom_delete",
            "description": "Delete a custom tile (moved to custom/.trash, not destroyed).",
            "inputSchema": {
                "type": "object",
                "properties": {"id": {"type": "string"}},
                "required": ["id"],
            },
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


def call_tool(name, args):
    args = args or {}
    if name == "custom_list":
        tiles = list_customs()
        return ok(dump({"count": len(tiles), "tiles": tiles}))

    if name == "custom_parts":
        slot = (args.get("slot") or "extra").lower()
        fit = args.get("footprint_inches")
        conn = args.get("connector")
        q = (args.get("query") or "").lower()
        limit = int(args.get("limit") or 30)
        hits = []
        for item in index():
            if item.get("r") != "tiles":
                continue
            key = item["r"] + "/" + item["p"]
            if q and q not in item["n"].lower() and q not in item["p"].lower():
                continue
            if conn and conn not in item.get("t", []):
                continue
            # "wall"/"corner" select by role; base/floor/extra by stacking slot
            if slot in ("wall", "corner", "door"):
                if role_of(item) != slot:
                    continue
            elif slot_of(item) != slot:
                continue
            fp = footprint(key)
            if not fp:
                continue
            if fit is not None and max(fp) != int(round(fit * 2)):
                continue
            brief = model_brief(key, item, measure=True)
            brief["wall_sides"] = wall_sides(key)
            hits.append(brief)

        # usable parts first: a corner needs exactly two walled sides, and roof
        # shingles / decorative bits are never what a tile wall wants
        def rank(p):
            walls = p["wall_sides"]
            junk = any(w in p["name"].lower() for w in ("roof", "shingle", "gable", "chimney", "eave"))
            if slot == "corner":
                shape = 0 if len(walls) == 2 else 1
            elif slot == "wall":
                shape = 0 if 1 <= len(walls) <= 3 else 1
            else:
                shape = 0
            return (junk, shape, -(p["height_mm"] or 0))
        hits.sort(key=rank)
        del hits[limit:]
        return ok(dump({"slot": slot, "count": len(hits), "parts": hits}))

    if name in ("custom_create", "custom_update"):
        tile_name = (args.get("name") or "").strip()
        if not tile_name:
            return ok("name is required")
        parts, err = norm_parts(args)
        if err:
            return {"content": [{"type": "text", "text": err}], "isError": True}
        cid = args.get("id") if name == "custom_update" else None
        if name == "custom_update":
            if not cid or not re.match(r"^[a-z0-9][a-z0-9_-]{0,63}$", str(cid)):
                return {"content": [{"type": "text", "text": "unknown custom tile"}], "isError": True}
            if load_custom(cid) is None:
                return {"content": [{"type": "text", "text": "unknown custom tile"}], "isError": True}
        else:
            cid = "c%d" % int(time.time() * 1000)
        fp = args.get("footprint_inches")
        fp = [int(round(float(fp) * 2))] * 2 if fp else None
        info = save_custom(cid, tile_name, parts, fp)
        return ok(dump({"ok": True, **info}))

    if name == "custom_delete":
        cid = str(args.get("id") or "")
        if not re.match(r"^[a-z0-9][a-z0-9_-]{0,63}$", cid) or load_custom(cid) is None:
            return {"content": [{"type": "text", "text": "unknown custom tile"}], "isError": True}
        try:
            trash = os.path.join(CUSTOM, ".trash")
            os.makedirs(trash, exist_ok=True)
            dest = os.path.join(trash, "%s-%d" % (cid, int(time.time())))
            shutil.move(custom_dir(cid), dest)
        except OSError as exc:
            return {"content": [{"type": "text", "text": "delete failed: %s" % exc}], "isError": True}
        return ok(dump({"ok": True, "id": cid, "restoredFrom": "custom/.trash"}))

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
        tiles, problems = compose(rooms, corridors, args.get("dividers") or [],
                                  theme=args.get("theme"))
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
