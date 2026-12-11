# Sample pieces

Five placeholder solids so the app is usable (and testable) without a model
library. They are **generated**, not taken from any paid library — no licensing
question, and each file is 1–8 KB.

| file | shape |
|---|---|
| `tiles/floors/sample_floor.2x2.stl` | 2×2 floor plate (50.8 × 50.8 × 7 mm) |
| `tiles/walls/wall_on_tile/sample_wall.2x2.stl` | **wall on tile**: full 2×2 floor plate with a 44 mm wall along one edge |
| `tiles/walls/wall_on_tile/sample_corner.2x2.stl` | **wall on tile** corner: same plate, walls along two edges |
| `miniatures/sample_mini/sample_mini.stl` | 25 mm round base, 33 mm tall |
| `scatter/sample_prop/sample_prop.1x1.stl` | small crate, 1×1 footprint |

The wall pieces carry their own floor plate, so they stand as single tiles — that
is what "wall on tile" means; a *separate* wall is just the wall on a foot.

The app serves these from `/sample/` and the library dialog offers them as
*"use the server library"* when the server has no models of its own.

Folder layout is what matters (`tiles/floors/…`, `tiles/walls/wall_on_tile/…`,
`miniatures/…`, `scatter/…`) because the scanner classifies pieces by path and
name exactly like `scan.py` does. Regenerate shapes with `/tmp/mksample2.py`-style
code; keep the names (`*.2x2.stl`, `*.1x1.stl`) so footprints derive correctly.
