# dnd-editor — phase 1: content viewer

Two tabs over one 3D viewer:
- **Tile editor** — tiles only: type/connector/footprint filters + the custom tile builder.
- **Model viewer** — every model: collection pills, kind, connector, footprint, size, favorites and owned filters.
- **Inventory** — select any model, set how many you physically printed with the −/+ stepper in the bottom bar. Owned rows show a green `×N` badge. Counts persist server-side in `inventory.json` (API: `GET/POST /api/inventory`, zero removes). Ready for the designer to compute `need − have`.
Later: dungeon designer.
- **Dungeon** — third tab: 32×32 1-inch grid, full model filters in the left panel, click any tree row to load the brush, semi-transparent model ghost under the cursor (red = blocked), left-click paints, right-click deletes, R rotates, overlapping placements refused. Layouts save server-side in `~/Dungeons&Dragons/dungeons/<id>/design.json` (`GET/POST/DELETE /api/dungeons`). Pieces list lives in a collapsible top-right overlay: need vs inventory with missing highlighted, OpenLock clip estimate with in-scene clip markers (toggleable, shaped like real `OpenLOCK_Clip_v5.4`).

## Stack (deliberately boring)
- Frontend: static HTML + vanilla JS, Three.js via CDN importmap (pinned 0.160.0). No npm, no build.
- Backend: Python stdlib `server.py` (ThreadingHTTPServer). Serves UI, `/api/index`, `/tiles/*`.
- Index: `scan.py` auto-discovers every top-level folder under `~/Dungeons&Dragons` that contains STLs (except `custom`) → `index.json` (~11.7k models with collection/kind/connector metadata). The server rebuilds it on start and whenever `/api/index` is requested with an index older than 2s, so dropping new models/folders just needs a page refresh.
- Assets served per root: `/src/<root>/<path>`. `/tiles/...` kept as an alias.
- Customs: `+ Custom tile` builder (base + floor + optional wall, stacked 3D preview, drag-to-move). Saved server-side in `~/Dungeons&Dragons/custom/<id>/` as `tile.json` (recipe) **and** `tile.stl` (merged, print-ready binary STL, Z-up). API: `GET/POST /api/customs`, `PUT/GET /api/customs/<id>/stl`, `DELETE /api/customs/<id>`. Edit via ✎, download via ⤓, delete via ✕. Older tiles get their STL auto-generated on next load.

Skipped: React/Vite/Next, FastAPI, DB, thumbnail pipeline. Add when phase 2 needs it.

## Run / close
```bash
./run.sh        # http://localhost:8099
./stop.sh
./run.sh 8100   # custom port
```
`scan.py` reruns only if `index.json` missing; delete it to rescan after adding models.
Needs net for Three.js CDN on first load.
