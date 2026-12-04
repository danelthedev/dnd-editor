"""dnd-editor MCP server: dungeon + custom-tile tooling for local AI clients.

Run with `python3 -m mcp` (or the root `mcp_server.py` shim) and speak JSON-RPC
over stdio. The package is split by concern:

    config   paths, grid units, shared constants
    stl      STL parsing, measuring and the print/scene transforms
    library  model index, roles, footprints, measure cache
    layout   dungeon cells, connectivity, validation, room composition
    storage  dungeon files, backups, slugs
    custom   custom tile recipes and the merged print-ready STL
    tools    tool schemas + dispatch
    server   JSON-RPC stdio loop
"""
