"""JSON-RPC plumbing: stdio loop, initialize/tools/list/tools/call."""
import json
import os
import sys
from .config import DUNGEONS, PROTOCOL
from .library import flush_cache
from .tools import call_tool, tool_defs


def respond(msg):
    sys.stdout.write(json.dumps(msg) + "\n")
    sys.stdout.flush()


def handle(req):
    method = req.get("method")
    rid = req.get("id")
    if method == "initialize":
        return respond({"jsonrpc": "2.0", "id": rid, "result": {
            "protocolVersion": PROTOCOL,
            "capabilities": {"tools": {}},
            "serverInfo": {"name": "dnd-editor", "version": "1.0.0"},
        }})
    if method in ("notifications/initialized", "initialized"):
        return None
    if method == "ping":
        return respond({"jsonrpc": "2.0", "id": rid, "result": {}})
    if method == "tools/list":
        return respond({"jsonrpc": "2.0", "id": rid, "result": {"tools": tool_defs()}})
    if method == "tools/call":
        params = req.get("params") or {}
        try:
            result = call_tool(params.get("name"), params.get("arguments") or {})
        except Exception as exc:                      # never kill the server
            result = {"content": [{"type": "text", "text": "tool failed: %s" % exc}],
                      "isError": True}
        flush_cache()
        return respond({"jsonrpc": "2.0", "id": rid, "result": result})
    if rid is None:
        return None
    return respond({"jsonrpc": "2.0", "id": rid,
                    "error": {"code": -32601, "message": "unknown method: %s" % method}})


def main():
    os.makedirs(DUNGEONS, exist_ok=True)
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except ValueError:
            respond({"jsonrpc": "2.0", "id": None,
                     "error": {"code": -32700, "message": "parse error"}})
            continue
        if isinstance(req, list):
            for r in req:
                handle(r)
        else:
            handle(req)
