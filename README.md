# dnd-editor — terrain library, inventory & dungeon designer

Local web app for a D&D DM: browse a 3D-printable terrain library, track how many of
each piece you own, and design dungeons on a grid.

## Tabs
- **Tile editor** — tiles only: type/connector/footprint filters + the custom tile builder.
  Click the active row again (or press Esc) to drop the brush.
- **Model viewer** — every model: collection pills, connector, footprint, favorites and owned filters.
- **Dungeon editor** — place tiles, props and minis on a grid and see what you're missing.

## Features
- **Inventory** — select any model and set how many you physically printed with the −/+ stepper in
  the bottom bar. Owned rows show a green `×N` badge. Counts persist server-side in `inventory.json`
  (`GET/POST /api/inventory`, count 0 removes the entry).
- **Dungeon editor** — 64×64 inch build area (4096 in²) drawn on an infinite-feeling grid (dim ½″, brighter 1″ lines that follow the camera; the blue outline marks the actual buildable board). Half-inch resolution, footprints measured from real geometry
  and scaled to print size. Click any tree row to load the brush; a semi-transparent ghost follows the
  cursor (red = blocked). Left-click paints, right-click deletes (a white wireframe previews the target,
  no brush needed), R rotates, overlapping placements are refused. Minis snap to whole inches and need a
  tile underneath; props place freely; both sit at measured height. Ctrl+Z / Ctrl+R (or Ctrl+Shift+Z /
  Ctrl+Y) undo/redo. With no brush selected, click a placed piece to select it (green outline) and press
  **X** to delete it. Ctrl+click adds pieces to the selection, and dragging on empty grid draws a
  selection rectangle. Drag a piece to move the whole selection (Shift locks the axis, Alt duplicates,
  Esc cancels); R rotates the selection around its centre, arrows nudge it. Every move/rotate is one
  undo step and is refused — with a red flash — if the result would overlap, leave the board, or drop a
  mini off a tile. Right-click drops the brush. **Esc** clears both the selection and the brush.
  Moving a piece means delete + re-place. Layouts live in `~/Dungeons&Dragons/dungeons/<id>/design.json`
  (`GET/POST/DELETE /api/dungeons`, v2 half-cell coords; older layouts auto-migrate). The top-right
  overlay lists need vs inventory with missing highlighted, plus an OpenLock clip estimate shown as
  in-scene clip markers (toggleable, shaped like the real `OpenLOCK_Clip_v5.4`).
- **Mini scale** — minis over 100mm tall auto-normalize to 30mm (fixes wrong-unit imports); any
  mini/prop gets a size stepper in the bottom bar, persisted in `scales.json` (`GET/POST /api/scales`).
- **Perf guard** — meshes over 120k triangles are vertex-cluster decimated to ~60k on load, so 40MB+
  minis stay interactive. Print files are untouched; only the viewer copy is simplified.
- **Custom tiles** — `+ Custom tile` builder (base + floor + optional wall, stacked 3D preview,
  drag-to-move). Saved in `~/Dungeons&Dragons/custom/<id>/` as `tile.json` (recipe) **and** `tile.stl`
  (merged, print-ready). API: `GET/POST /api/customs`, `PUT/GET /api/customs/<id>/stl`,
  `DELETE /api/customs/<id>`. Edit via ✎, download via ⤓, delete via ✕.

## Controls
| Input | Action |
|---|---|
| Left click | Paint with the current brush, or select a placed piece when no brush is active |
| Ctrl + click | Add/remove that piece from the selection |
| Drag empty grid (no brush) | Rectangle select — everything the box touches |
| Drag a piece (no brush) | Move the whole selection; Shift locks the axis, Alt duplicates, Esc cancels. A blocked spot holds the piece at its last valid position and tints the outline red |
| Arrow keys | Nudge selection ½″ (Shift = 1″) |
| R / Shift+R | Rotate selection 90° CW / CCW (rotates the brush when nothing is selected) |
| X | Delete every selected piece |
| Middle-drag | Orbit the camera |
| Mouse wheel | Zoom in / out |
| W A S D | Pan the camera laterally (speed scales with zoom) |
| R | Rotate the brush 90° |
| Right click | Drop the current brush |
| Esc | Clear selection and brush |
| Ctrl+Z / Ctrl+R | Undo / redo (also Ctrl+Shift+Z, Ctrl+Y) |

Click the active row in the tree again (or press Esc) to drop the brush.

## Stack (deliberately boring)
- Frontend: static HTML + vanilla ES modules in `js/`, Three.js via CDN importmap (pinned 0.160.0).
  No npm, no build, no bundler — the browser loads the modules directly.
- Backend: Python stdlib `server.py` (ThreadingHTTPServer). Serves the UI, `/js/*`, `/api/*`, `/src/*`.
- Index: `scan.py` auto-discovers every top-level folder under `~/Dungeons&Dragons` holding STLs
  (except `custom`) → `index.json` (~11.7k models with collection/kind/connector metadata). The server
  rebuilds it on start and whenever `/api/index` is requested with an index older than 2s, so dropping
  new models/folders only needs a page refresh.
- Assets served per root: `/src/<root>/<path>`; `/tiles/...` kept as an alias.

### Frontend modules
| File | Responsibility |
|---|---|
| `app.js` (root) | Entry point — just `import "./js/main.js"`. |
| `js/config.js` | Grid units (`DU`, `DGRID`, `HU`, `HGRID`), labels, connector lists. No imports. |
| `js/util.js` | `$`, `escA`, `fmt`, `showInfo`, grid math (`key2rc`, `covers`, `cellPos`, `rotFP`). |
| `js/items.js` | Pure model metadata: `fpOf`, `labelOf`, `pillsOf`, `nameHTML`, `isStandee`. |
| `js/state.js` | All mutable app state (library, filters, inventory, scales, customs, selection) + setters, so no module ever reassigns an imported binding. |
| `js/api.js` | Thin `fetch` wrappers for every endpoint. |
| `js/three-view.js` | Three.js scene/camera/controls, STL loading + decimation, geometry caches, custom-tile assembly, render loop (`tickHooks`). |
| `js/library.js` | Tree, faceted filters, inventory counts, bottom detail bar, `pick()`. |
| `js/dungeon.js` | Grid painting, ghost preview, clip markers, needs panel, undo/redo, persistence. |
| `js/custom.js` | Custom tile builder modal, picklists, stacked preview, STL export. |
| `js/main.js` | Boot: tab switching, global shortcuts, index load, first render. |

Two deliberate import cycles (`library ↔ dungeon`, `library ↔ custom`) are safe because every
cross-module call happens inside an event handler, never at module top level.

Skipped: React/Vite/Next, FastAPI, DB, thumbnail pipeline. Add when a phase needs it.

## Run / close
```bash
./run.sh        # http://localhost:8099
./stop.sh
./run.sh 8100   # custom port
```
Delete `index.json` to force a full rescan after adding models.
Needs network for the Three.js CDN on first load.
