# Sample pieces

Five placeholder solids so the app is usable (and testable) without a model
library: a 2×2 floor, a 2×2 wall, a 2×2 corner, one miniature and one 1×1 prop.

They are **generated boxes/cylinders**, not models from any library — no
licensing question, and each file is 1–8 KB. The app serves them from `/sample/`
and the library dialog offers them as *“try the sample pieces”*.

Regenerate with `/tmp/mksample.py`-style code if you want different shapes; the
folder layout is what matters (`tiles/floors/…`, `tiles/walls/separate_wall/…`,
`miniatures/…`, `scatter/…`) because the scanner classifies pieces by path and
name exactly like `scan.py` does.
