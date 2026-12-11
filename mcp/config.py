"""Paths, grid units and shared magic values for the dnd-editor MCP server."""
import json
import os
import re


# project root: generated JSON (index.json, inventory.json, …) lives next to the
# web app, one level above this package
HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


# the model library lives outside the repo; point DND_BASE at it if it is not
# in the home folder
BASE = os.environ.get("DND_BASE") or os.path.expanduser("~/Dungeons&Dragons")


DUNGEONS = os.path.join(BASE, "dungeons")


CUSTOM = os.path.join(BASE, "custom")


INDEX = os.path.join(HERE, "index.json")


INVENTORY = os.path.join(HERE, "inventory.json")


FOOTPRINT_CACHE = os.path.join(HERE, "footprints.json")


SCALES = os.path.join(HERE, "scales.json")


DU = 25.4


HU = DU / 2


HGRID = 128


CELL_LIMIT = 5000


STD_LIMIT = 2000


CID = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")


CELLKEY = re.compile(r"^\d+,\d+$")


LOCK_TAGS = ("openlock", "dragonlock", "dragonbite", "infinitylock", "magnetic")


TILE_KINDS = ("tile", "floor", "wall", "door", "base", "clip")


PROTOCOL = "2024-11-05"


def load_json(path, default):
    try:
        with open(path) as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return default
