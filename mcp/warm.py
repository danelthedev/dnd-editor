"""Warm the measurement cache: `python3 -m mcp.warm [roles...]`

Footprints come from names, but heights, tall sides and walled sides need the
mesh. Doing that once up front makes every later query instant.
"""
import sys
import time

from . import library as L

DEFAULT_ROLES = ("corner", "wall", "floor", "base")


def warm(roles=DEFAULT_ROLES, limit=None):
    wanted = set(roles)
    keys = []
    for item in L.index():
        if item.get("r") != "tiles":
            continue
        if L.role_of(item) in wanted:
            keys.append(item["r"] + "/" + item["p"])
    if limit:
        keys = keys[:limit]
    t0 = time.time()
    done = 0
    for key in keys:
        L.footprint(key)
        L.describe(key)
        L.wall_sides(key)
        done += 1
        if done % 100 == 0:
            print("  %d/%d  %.0fs" % (done, len(keys), time.time() - t0), flush=True)
    L.flush_cache()
    return done, round(time.time() - t0, 1)


def main(argv):
    roles = tuple(argv[1:]) or DEFAULT_ROLES
    done, secs = warm(roles)
    print("warmed %d models in %.1fs" % (done, secs))


if __name__ == "__main__":
    main(sys.argv)
