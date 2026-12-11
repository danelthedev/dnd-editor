#!/usr/bin/env python3
"""Self-check for mcp_server.py: speaks MCP over stdio and exercises every tool.

Run: python3 mcp_selftest.py
"""
import json
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
PROC = [sys.executable, HERE + "/mcp_server.py"]


class Client:
    def __init__(self):
        self.p = subprocess.Popen(PROC, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  stderr=subprocess.PIPE, text=True, bufsize=1)
        self.n = 0

    def rpc(self, method, params=None):
        self.n += 1
        msg = {"jsonrpc": "2.0", "id": self.n, "method": method}
        if params is not None:
            msg["params"] = params
        self.p.stdin.write(json.dumps(msg) + "\n")
        self.p.stdin.flush()
        line = self.p.stdout.readline()
        if not line:
            raise RuntimeError("server closed: " + self.p.stderr.read())
        return json.loads(line)

    def notify(self, method):
        self.p.stdin.write(json.dumps({"jsonrpc": "2.0", "method": method}) + "\n")
        self.p.stdin.flush()

    def tool(self, name, args=None):
        res = self.rpc("tools/call", {"name": name, "arguments": args or {}})
        assert "result" in res, res
        out = res["result"]
        text = out["content"][0]["text"]
        try:
            return json.loads(text), out.get("isError", False)
        except ValueError:
            return text, out.get("isError", False)

    def close(self):
        self.p.stdin.close()
        self.p.wait(timeout=10)


def main():
    c = Client()
    checks = 0

    init = c.rpc("initialize", {"protocolVersion": "2024-11-05", "capabilities": {},
                                "clientInfo": {"name": "selftest", "version": "0"}})
    assert init["result"]["serverInfo"]["name"] == "dnd-editor", init
    assert "tools" in init["result"]["capabilities"], init
    c.notify("notifications/initialized")
    checks += 1
    print("ok  initialize")

    ping = c.rpc("ping")
    assert ping["result"] == {}, ping
    checks += 1
    print("ok  ping")

    tools = c.rpc("tools/list")["result"]["tools"]
    names = [t["name"] for t in tools]
    expect = {"library_search", "library_stats", "dungeon_list", "dungeon_get",
              "dungeon_create", "dungeon_update", "dungeon_delete", "dungeon_validate",
              "compose_rooms", "layout_insights", "find_spot"}
    assert expect <= set(names), names
    for t in tools:
        assert t["description"] and t["inputSchema"]["type"] == "object", t
    checks += 1
    print("ok  tools/list (%d tools, all schemas present)" % len(names))

    stats, err = c.tool("library_stats")
    assert not err and stats["models"] > 1000, stats
    print("ok  library_stats: %d models, kinds=%d" % (stats["models"], len(stats["by_kind"])))
    checks += 1

    found, err = c.tool("library_search", {"query": "floor", "kind": "floor", "limit": 5})
    assert not err and found["count"] >= 1, found
    model = found["models"][0]
    assert model["model"] and model["footprint_cells"], model
    print("ok  library_search: %d hits, first=%s fp=%s" % (
        found["count"], model["name"], model["footprint_cells"]))
    checks += 1

    mini, err = c.tool("library_search", {"kind": "mini", "limit": 3})
    assert not err and mini["count"] >= 1, mini
    print("ok  library_search minis: %s" % ", ".join(m["name"] for m in mini["models"][:2]))
    checks += 1

    # a 3x3 block of 2x2 tiles
    tiles = []
    fp = model["footprint_cells"]
    for i in range(3):
        for j in range(3):
            tiles.append({"model": model["model"], "x": i * fp[0], "z": j * fp[1], "rot": 0})

    bad, err = c.tool("dungeon_validate", {"tiles": tiles + [
        {"model": model["model"], "x": 0, "z": 0}]})       # deliberate overlap
    assert not err and bad["valid"] is False and bad["problems"], bad
    print("ok  dungeon_validate rejects overlap: %s" % bad["problems"][0][:60])
    checks += 1

    good, err = c.tool("dungeon_validate", {"tiles": tiles})
    assert not err and good["valid"] is True, good
    print("ok  dungeon_validate accepts a clean 3x3 room (%d pcs, %d clips)"
          % (good["analysis"]["piece_count"], good["analysis"]["clips"]))
    checks += 1

    outside, err = c.tool("dungeon_validate", {"tiles": [
        {"model": model["model"], "x": 127, "z": 0}]})
    assert not err and outside["valid"] is False, outside
    print("ok  dungeon_validate rejects off-board placement")
    checks += 1

    name = "mcp selftest room"
    created, err = c.tool("dungeon_create", {"name": name, "tiles": tiles})
    assert not err and created["saved"] is True, created
    did = created["id"]
    print("ok  dungeon_create -> %s (%d pcs, %d missing)" % (
        did, created["analysis"]["piece_count"], created["analysis"]["missing_total"]))
    checks += 1

    listed, err = c.tool("dungeon_list")
    assert any(d["id"] == did for d in listed["dungeons"]), listed
    print("ok  dungeon_list sees it")
    checks += 1

    got, err = c.tool("dungeon_get", {"id": did})
    assert not err and got["valid"] is True and got["tiles"] == 9, got
    print("ok  dungeon_get round-trips %d tiles" % got["tiles"])
    checks += 1

    updated, err = c.tool("dungeon_update", {"id": did, "add_tiles": [
        {"model": model["model"], "x": 3 * fp[0], "z": 0}]})
    assert not err and updated["saved"] is True and updated["tiles"] == 10, updated
    print("ok  dungeon_update appended a tile (%d -> %d)" % (9, updated["tiles"]))
    checks += 1

    removed, err = c.tool("dungeon_update", {"id": did, "remove": [{"x": 3 * fp[0], "z": 0}]})
    assert not err and removed["tiles"] == 9, removed
    print("ok  dungeon_update removed it again")
    checks += 1

    # the saved file must be in the app's v2 format, or the web app would rescale it
    from mcp import config as _cfg
    path = os.path.join(_cfg.DUNGEONS, did, "design.json")
    raw = json.load(open(path))
    assert raw["v"] == 2 and raw["name"] == name, raw
    assert all("k" in v and "r" in v for v in raw["cells"].values()), raw
    print("ok  saved file is app-compatible (v=2, %d cells)" % len(raw["cells"]))
    checks += 1

    bad_call, err = c.tool("dungeon_get", {"id": "../etc"})
    assert err, bad_call
    print("ok  invalid id rejected")
    checks += 1

    dele, err = c.tool("dungeon_delete", {"id": did})
    assert not err and dele["deleted"] == did, dele
    gone, err = c.tool("dungeon_get", {"id": did})
    assert err, gone
    assert os.path.isdir(dele["recoverable_at"]), dele
    import shutil
    shutil.rmtree(dele["recoverable_at"])
    print("ok  dungeon_delete removes it (kept in .trash, then cleaned)")
    checks += 1

    # --- awareness layer ---
    wall, err = c.tool("library_search", {"query": "cut stone wall 2x2", "limit": 1})
    assert not err and wall["count"] == 1, wall
    w = wall["models"][0]
    assert w["role"] == "wall" and w["tall_sides"] and w["height_mm"] > 30, w
    print("ok  wall piece reports role=%s tall=%s h=%.0fmm" % (w["role"], w["tall_sides"], w["height_mm"]))
    checks += 1

    low, err = c.tool("library_search", {"query": "low wall", "role": "wall", "limit": 1})
    assert not err and low["count"] == 1 and low["models"][0]["height_mm"] < 30, low
    print("ok  role/height distinguishes low walls (%.0fmm)" % low["models"][0]["height_mm"])
    checks += 1

    shell, err = c.tool("compose_rooms", {"rooms": [
        {"x": 8, "z": 8, "w": 24, "h": 24}, {"x": 48, "z": 8, "w": 24, "h": 24}],
        "corridors": [{"x": 32, "z": 18, "w": 16, "h": 4}]})
    assert not err and shell["problems"] == [], shell
    roles_ok = shell["walkable_sq_inches"] > 100
    print("ok  compose_rooms: %d tiles, %.0f in² walkable, no problems"
          % (shell["tile_count"], shell["walkable_sq_inches"]))
    checks += 1

    ins, err = c.tool("layout_insights", {"tiles": shell["tiles"], "limit": 3})
    assert not err and ins["connected"] is True, ins
    assert ins["prop_anchors"], ins
    print("ok  layout_insights: connected=%s, %d wall-adjacent anchors"
          % (ins["connected"], len(ins["prop_anchors"])))
    checks += 1

    spot, err = c.tool("find_spot", {"model": model["model"], "tiles": shell["tiles"], "count": 3})
    assert not err and spot["spots"], spot
    print("ok  find_spot for %s: %d valid anchors" % (spot["name"], len(spot["spots"])))
    checks += 1

    # ---- custom tile builder ----
    parts, err = c.tool("custom_parts", {"slot": "base", "footprint_inches": 2, "limit": 5})
    assert not err and parts["count"] > 0, parts
    base = parts["parts"][0]["model"]
    print("ok  custom_parts base 2in: %d candidates (%s)" % (parts["count"], parts["parts"][0]["name"]))
    checks += 1

    floors, err = c.tool("custom_parts", {"slot": "floor", "footprint_inches": 2, "limit": 5})
    assert not err and floors["count"] > 0, floors
    floor = floors["parts"][0]["model"]
    print("ok  custom_parts floor 2in: %d candidates" % floors["count"])
    checks += 1

    made, err = c.tool("custom_create", {"name": "selftest tile", "parts": [
        {"model": base, "role": "base"},
        {"model": floor, "role": "floor"},
        {"model": floor, "role": "floor", "offset": [25.4, 0, 0], "rot": 90},
    ]})
    assert not err and made["ok"] and made["hasStl"], made
    cid = made["id"]
    print("ok  custom_create: %s, fp %s, %d parts, stl %.1f MB"
          % (cid, made["fp"], made["parts"], made["stlBytes"] / 1048576.0))
    checks += 1

    listed, err = c.tool("custom_list", {})
    assert not err and any(t["id"] == cid for t in listed["tiles"]), listed
    entry = next(t for t in listed["tiles"] if t["id"] == cid)
    assert len(entry["parts"]) == 3 and entry["hasStl"], entry
    print("ok  custom_list shows it with %d parts" % len(entry["parts"]))
    checks += 1

    upd, err = c.tool("custom_update", {"id": cid, "name": "selftest tile v2",
                                        "parts": [{"model": base, "role": "base"}]})
    assert not err and upd["ok"] and upd["parts"] == 1, upd
    after, err = c.tool("custom_list", {})
    assert next(t for t in after["tiles"] if t["id"] == cid)["name"] == "selftest tile v2"
    print("ok  custom_update rewrote the tile")
    checks += 1

    bad, err = c.tool("custom_create", {"name": "nope", "parts": [{"model": "nope/nope.stl"}]})
    assert err, bad
    print("ok  custom_create rejects unknown models")
    checks += 1

    gone, err = c.tool("custom_delete", {"id": cid})
    assert not err and gone["ok"], gone
    after, err = c.tool("custom_list", {})
    assert not any(t["id"] == cid for t in after["tiles"]), after
    print("ok  custom_delete moved it to custom/.trash")
    checks += 1

    c.close()
    print("\n%d checks passed" % checks)


if __name__ == "__main__":
    main()
