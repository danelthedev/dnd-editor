# dnd-editor — phase 1: content viewer

3D inspect any model + tree-view w/ filter + sort. Later: piece manager, dungeon designer.

## Stack (deliberately boring)
- Frontend: static HTML + vanilla JS, Three.js via CDN importmap (pinned 0.160.0). No npm, no build.
- Backend: Python stdlib `server.py` (ThreadingHTTPServer). Serves UI, `/api/index`, `/tiles/*`.
- Index: `scan.py` walks tiles once → `index.json` (~20k entries).

Skipped: React/Vite/Next, FastAPI, DB, thumbnail pipeline. Add when phase 2 needs it.

## Run / close
```bash
./run.sh        # http://localhost:8099
./stop.sh
./run.sh 8100   # custom port
```
`scan.py` reruns only if `index.json` missing; delete it to rescan after adding models.
Needs net for Three.js CDN on first load.
