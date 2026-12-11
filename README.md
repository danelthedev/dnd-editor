# dnd-editor — terrain library, inventory & dungeon designer

Local web app for a D&D DM: browse a 3D-printable terrain library, track how many of
each piece you own, and design dungeons on a grid.

## Tabs
- **Tile editor** — tiles only: type/connector/footprint filters + the custom tile builder.
  Click the active row again (or press Esc) to drop the brush.
- **Model viewer** — every model: collection pills, connector, footprint, favorites and owned filters.
- **Dungeon editor** — place tiles, props and minis on a grid and see what you're missing.

## Features
- **Inventory** — set how many you physically printed with the `− N +` control that appears on each
  row of the library **only in this tab** (there is no bottom bar any more); the
  total lands in the left menu's status line. Counts persist server-side in `inventory.json`
  (`GET/POST /api/inventory`, count 0 removes the entry).
- **Dungeon editor** — 64×64 inch build area (4096 in²) drawn on an infinite-feeling grid (dim ½″, brighter 1″ lines that follow the camera; the blue outline marks the actual buildable board). Half-inch resolution, footprints measured from real geometry
  and scaled to print size. Click any tree row to load the brush; a semi-transparent ghost follows the
  cursor (red = blocked). Left-click paints, right-click deletes (a white wireframe previews the target,
  no brush needed), R rotates, overlapping placements are refused. Minis snap to whole inches and need a
  tile underneath; props place freely — no tile required (they sit on the bare grid if nothing is
  built) — and both sit at measured height. Ctrl+Z / Ctrl+R (or Ctrl+Shift+Z /
  Ctrl+Y) undo/redo. With no brush selected, click a placed piece to select it (green outline) and press
  **X** to delete it. Ctrl+click adds pieces to the selection, and dragging on empty grid draws a
  selection rectangle. Drag a piece to move the whole selection (Shift locks the axis, Alt duplicates,
  Esc cancels); R rotates the selection around its centre, arrows nudge it. Every move/rotate is one
  undo step and is refused — with a red flash — if the result would overlap, leave the board, or drop a
  mini off a tile. Right-click drops the brush. **Esc** clears both the selection and the brush.
  Moving a piece means delete + re-place. Dragging only moves the meshes that are already in the scene
  (a full rebuild happens once, when a duplicate appears or the drop commits), and model lookups go
  through an index, so a drag over a 167-piece layout costs ~2 ms per event instead of ~90.
  Layouts live in `~/Dungeons&Dragons/dungeons/<id>/design.json`
  (`GET/POST/DELETE /api/dungeons`, v2 half-cell coords; older layouts auto-migrate). The top-right
  overlay is a full-height outliner (the right sidebar): **Tiles / Minis / Props** pills filter by kind,
  and every **placement** gets its own row (model name), so the card and the map address the same object. Click a row to select that piece in 3D, Ctrl+click to add, Shift+click to take
  everything between the last click and this row, or pick pieces in the world and the rows light up. Rows live in **your own groups**, which nest: `+` in the pills row adds a
  top-level group, `+` on a group header adds a child, dragging rows onto a header files the whole current
  selection, double-click a group **name** to rename it, `×` deletes (children climb one level, pieces fall
  back to the first group). Pills, groups and collapsed groups persist in `localStorage["dndedit:needs"]`.
  Clips are drawn in the scene — toggled by the **show clips** pill that sits just left of the right panel
(Blender's N-panel spot, repositioned whenever the panels change), shaped like the real
`OpenLOCK_Clip_v5.4`.
- **Mini scale** — minis over 100mm tall auto-normalize to 30mm (fixes wrong-unit imports); the scale is
  applied automatically in the dungeon view and persisted in `scales.json` (`GET/POST /api/scales`). There
  is no manual size widget in the UI.
- **Perf guard** — only the dungeon grid simplifies geometry: meshes over 120k triangles are
  vertex-cluster decimated to ~60k as they enter the grid, so 40MB+ minis stay interactive. The Inventory
  and tile editor always load full resolution, and custom-tile STL export uses the untouched mesh.
- **Tile editor** — `All / Base / Floors / Walls / Clips / Custom` pills (`Custom` lists only your own
  built tiles, where the `✎` edit and `✕` delete buttons live — both are hidden outside this tab), connector filter with live counts
  (`OL supported (n)` / `OL unsupported (n)`), and a tree that merges single-child folder chains, shows a
  file count per folder and hides empty ones. The library ships the same STL in several collections, so
  rows are de-duplicated by name+size (preferring a copy you already counted, then the shallowest path).
- **Custom tiles** — `+ Custom tile` builder (base + floor + optional wall, stacked 3D preview,
  drag-to-move). A tile is a **list of parts**: one base plus any number of floor tops and any number of
  wall/corner/extras, each with its own `+` row, filters, offsets and rotation (`×` removes a row). The
  modal is split in two: the parts list on the left (scrolls on its own) and the 3D preview filling the
  right, so a tile with five floors is still readable.
  **Base, floor and extra are all optional** — pick whichever parts you need, at whatever sizes you like (each slot has its own connector and X/Y filters, so mismatches are your call). The name
  is only checked when you hit save, the option lists overlay the modal instead of stretching it, the
  preview camera frames once per open (picking or hovering never moves it), and the builder has its own
  undo/redo on Ctrl+Z / Ctrl+Shift+Z (Ctrl+Y) while the modal is focused. Dragging a part snaps to
  0.5 mm so edges line up (hold Ctrl for 0.1 mm). Favourited components (★ in the
  library) are listed first in every dropdown, marked with a gold star. Saved in `~/Dungeons&Dragons/custom/<id>/` as
  `tile.json` (recipe) **and** `tile.stl`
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

## AI dungeon generation (MCP)

`mcp_server.py` exposes the app to an MCP client (Claude Desktop/Code, etc.) so an AI can
generate layouts, check them, and report what you still need to print. Stdlib only, no
dependencies, no need for the web app to be running. The code lives in the `mcp/` package;
`mcp_server.py` is a thin entry point (so old client configs keep working), and
`python3 -m mcp` does the same thing.

Register it with your client:
```json
{"mcpServers": {"dnd-editor": {"command": "python3",
  "args": ["/home/danel/Projects/dnd-editor/mcp_server.py"]}}}
```

| Module | Responsibility |
|---|---|
| `mcp/config.py` | Paths, grid units (`DU`, `HU`, `HGRID`), ids and other shared constants |
| `mcp/stl.py` | STL parsing: measuring a print, reading triangles, print↔scene transforms |
| `mcp/library.py` | Model index, lookup, roles, footprints, scale and the measure cache |
| `mcp/layout.py` | Dungeon cells/roles, connectivity, validation, room composition |
| `mcp/storage.py` | Dungeon files, backups, slugs |
| `mcp/custom.py` | Custom tile recipes and the merged print-ready STL |
| `mcp/tools.py` | Tool schemas + dispatch |
| `mcp/server.py` | JSON-RPC stdio loop (`initialize`, `tools/list`, `tools/call`) |

Tools:

| Tool | Purpose |
|---|---|
| `library_search` | find models by name / kind / role / connector / footprint; returns the `model` keys the other tools take |
| `library_stats` | library summary (counts by kind and tile size) for planning |
| `compose_rooms` | **build the shell**: rooms + corridors in → floored rooms with wall-on-tile walls, auto-rotated outward, doorways opened where corridors join. `theme` picks the piece family (`cut stone` by default) instead of ignoring everything else |
| `layout_insights` | walkable vs solid cells, connectivity, doorway cells, ranked prop anchors |
| `find_spot` | where a *specific* model fits: footprint-checked, wall-adjacent, unoccupied |
| `dungeon_list` / `dungeon_get` | list saved dungeons; read one with problems and a needs list |
| `custom_list` / `custom_parts` | list built custom tiles; find base/floor/extra parts that fit a slot |
| `custom_create` / `custom_update` / `custom_delete` | build a custom tile from parts (writes the recipe **and** the merged print-ready STL), rewrite one, or trash it. `save_custom` returns `warnings` when a wall/corner part ends up facing the interior (a corner needs **two** walled sides on the tile edge) or when the assembled mesh is bigger than the tile |
| `dungeon_create` | create + save (refuses and explains if invalid) |
| `dungeon_update` | replace/append tiles or minis, or remove tiles by cell |
| `dungeon_delete` | delete — moved to `dungeons/.trash/<id>-<ts>`, never hard-deleted (the web UI's Delete button does the same now) |
| `dungeon_validate` | dry-run check without saving |

What the tools now *understand* about the models (all measured from the meshes and cached in
`modelmeta.json`/`footprints.json`):

- **Footprint** in half-cells, including the editor's auto-scale for oversized minis and any
  per-model scale from `scales.json` — so the AI and the 3D editor agree on sizes.
- **Height**, which is how a 25 mm "low wall" is told apart from a 50 mm wall.
- **Which sides are tall / open** (`tall_sides`, `open_sides`) — this is what makes orientation
  possible: a wall-on-tile has its wall on one edge, a corridor has two open ends. `compose_rooms`
  uses it to auto-rotate every wall outward; `rot_side()` converts that to any rotation.
- **Walled sides** (`wall_sides`) measured at the model boundary — separate from `tall_sides`, which
  describes where the mesh is high and is mirrored in depth. Placement (and the custom-tile validator)
  uses the measured walls, because a mirrored/interior corner otherwise reads as a plain wall.
- **Role** (`floor`, `wall`, `corner`, `corridor`, `door`, `pillar`, `grate`, `stairs`, `hazard`,
  `prop`, `mini`) inferred from names, so "wall" never accidentally resolves to "low wall". Role, not the
  scanner's `kind`, decides tile vs prop: a floor/grate/door piece filed under `scatter/` is tagged
  `terrain` by `scan.py` yet is still a tile you place in the grid — `isStandee()` in `js/items.js` and
  `is_standee()` in `mcp/library.py` apply the same rule, which is what keeps editor and validator agreeing.
- **Per-cell semantics**: wall-on-tile pieces contribute walkable floor plus a 1-cell solid band on
  their wall side, so minis and props can still stand in the corner of a wall tile but never inside
  the sculpted wall.

Validation mirrors the editor and adds: nothing may sit inside a wall/pillar, minis need walkable
floor (not just "a tile"), and `layout_insights` reports whether the dungeon is actually connected.

Custom tiles built through MCP land in `custom/<id>/tile.json` + `tile.stl`, the same place the modal
writes, so they show up in the tile editor straight away. Building one takes ~1.5 s: footprints come from
file names (never from opening the STL), the measured geometry cache is flushed on exit so nothing is ever
parsed twice, and the merge rewrites raw 50-byte triangle records in one pass (90° steps are coordinate
permutations, not matrix maths) — ~0.6 s per 350k triangles. The merge is a Python port of the browser
assembler (rotate to scene space, stack, apply per-part offsets/rotation, centre, flip back to Z-up) and
reproduces editor-built tiles byte-for-byte in bounding box and triangle count.

Turn it inside out with `python3 mcp_selftest.py` (drives every tool over stdio, 29 checks).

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

The dungeon tab also has a **print panel** along the bottom, in three columns: per-model totals for
**Tiles / Minis / Props** (`have/need`, shortfall) plus the clip estimate — the shopping list for a print
run. Each row has an `open` button that hands the STL to your slicer (`/api/open`): `BAMBU_CMD` if set
(supports a `{file}` placeholder), else `bambu-studio`, else `flatpak run com.bambulab.BambuStudio`, else
`xdg-open`. The panel hides itself when the dungeon is empty, resizes by dragging its top handle and
collapses from its header. Filters (search text, connector, size, collection, favorites/owned toggles) are **per tab** — the tile
editor, Inventory and dungeon editor each keep their own and restore them when you come back. Both
sidebars are resizable by dragging their divider, collapsible with the `«`/`»` buttons (the small
`›`/`‹` pills bring them back), and remember their widths in `localStorage["dndedit:layout"]`. The bottom
inventory bar only exists on the **Inventory** tab — the dungeon and tile editors don't do counting.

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

## Running it yourself

```
./run.sh                   # http://localhost:8099
```

**The models come from your disk, not from the server.** On first open a dialog
asks you to point the app at your model folder (the one holding `tiles/`,
`miniatures/`, `scatter/` …). The browser reads the STL files directly with the
File System Access API — nothing is uploaded, nothing is copied, and the folder
is remembered between visits (the browser asks once more for permission).

So the hosted build works with your own library: the server only stores the small
JSON state. `Choose folder…` is also reachable later from the AI settings panel
(Ctrl+P → *Model library…*), and *use the server library instead* falls back to the
old behaviour, scanning a folder on the server:

```
python3 scan.py            # build index.json from $DND_BASE (once)
DND_BASE=/data/minis ./run.sh
```

`run.sh` already runs `scan.py` at startup, so the server library is always in
sync with `$DND_BASE`.

Your model library defaults to `~/Dungeons&Dragons`; set `DND_BASE` to change it.
Chrome/Edge support the folder picker; Firefox/Safari fall back to the server
library. Both modes produce identical keys, so inventory counts and saved
dungeons work either way.

**Use the server library** is one option with two outcomes: on a machine where
the server has models (`$DND_BASE`), it uses those — so locally it *is* your main
library. Where the server has none (a hosted copy), it falls back to five generated
placeholder solids that ship with the app in `sample/` and are served from
`/sample/`: a 2×2 floor, a 2×2 wall, a 2×2 corner, a miniature and a 1×1 prop.
They are hand-built boxes, not library models, so they carry no licence — enough to
try the editor, the outliner, printing and the DM-notes export.

If the browser refuses the folder (*"can't open this folder because it contains
system files"* — Chrome blocks some folders, typically under a home directory),
the dialog falls back to a **folder input** (`webkitdirectory`), which has no such
restriction and works in every browser. That path is session-only: plain File
objects cannot be remembered across reloads, so the folder has to be picked again
after a refresh.

## What is *not* in the repo

Everything you accumulate while using it, because it is either private or rebuildable:

| file | what it is |
|---|---|
| `settings.json` | AI settings **including your API key** |
| `inventory.json` | how many of each model you own |
| `items.json`, `characters.json` | your item library and player characters |
| `index.json`, `footprints.json`, `scales.json` | generated from your models (`python3 scan.py`) |
| `.pid`, `server.log` | runtime leftovers |

Dungeons are stored outside the repo, in `$DND_BASE/dungeons/<id>/design.json`.

## Third-party data

`spells.json` is generated once from **Open5e's WotC SRD** dataset (CC-BY-4.0,
<https://open5e.com>) and contains only spell names, levels, classes, casting
times, components, ranges, durations and descriptions. Regenerate or trim it
freely; the app falls back to an empty list and the spell pickers still accept
free text (`＋ other…`).

## Deploying to Heroku (demo only)

The app ships with a `Procfile` (`web: python3 server.py`) and an empty
`requirements.txt` so the Python buildpack detects it. `server.py` reads `$PORT`
and binds `0.0.0.0` when it is set, so it runs unchanged locally and on a dyno:

```
heroku create <name>
git push heroku master
```

**Heroku has no persistent disk and no model library**, so a dyno runs as a
*demo of the UI*:

- `index.json` is generated from your models and is gitignored, so the dyno has
  no library — set `DND_BASE` to a path inside the slug to ship a small subset,
  or accept the empty board (the API answers with
  "no model library at … — point DND_BASE at it").
- `inventory.json`, `items.json`, `characters.json`, `settings.json` and
  `dungeons/` live on the dyno's filesystem and are **wiped on every restart**
  (at least daily). Anything you build there will disappear.
- `settings.json` also holds your AI key, so never `heroku config:set` it into a
  public app; the AI features are meant for local use.

For real use, run it locally (or on a box with a volume mounted at
`$DND_BASE`); Heroku is fine as a shareable preview of the interface.
