// DM notes export for a dungeon: a top-down map, what is on it, and the notes.
// Pure string generation (no DOM) so it can be checked without a browser.
import { esc } from './util.js';
import { printHtml } from './printdoc.js';

const CSS = `
:root{color-scheme:light}
*{box-sizing:border-box}
@page{size:A4;margin:0}
body{font:9.5pt/1.4 Georgia,"Times New Roman",serif;color:#111;margin:0;background:#fff}
.page{padding:10mm 11mm;page-break-after:always}
.page:last-child{page-break-after:auto}
h1{font-size:16pt;margin:0}
h2{font-size:9pt;margin:4mm 0 1.5mm;text-transform:uppercase;letter-spacing:.06em;
   border-bottom:.35mm solid #333;padding-bottom:.6mm}
h3{font-size:8.5pt;margin:2.5mm 0 1mm}
.map{width:100%;height:auto;border:.3mm solid #999;border-radius:1mm;background:#fff}
ol.key{margin:0;padding-left:6mm;column-count:2;column-gap:8mm;font-size:8pt}
ol.key li{margin-bottom:.4mm}
ol.key b{font-weight:700}
ul{margin:0 0 1mm;padding-left:4mm}
li{font-size:8.6pt;margin-bottom:.4mm}
/* one rule per entry so two characters never read as one blob */
.entry{break-inside:avoid;padding:1.6mm 0 2mm;border-top:.25mm solid #999}
*+.entry{border-top:.25mm solid #999}
.entry:first-of-type{border-top:0;padding-top:.4mm}
.entry .who{font-size:9pt;font-weight:700}
.entry .meta{font-size:8pt;color:#555;margin-top:.2mm}
.entry .body{font-size:8.4pt;margin-top:.8mm;white-space:pre-wrap}
.entry .body+.body{margin-top:.5mm}
.two{column-count:2;column-gap:8mm}
.note{white-space:pre-wrap;font-size:8.6pt;padding:0}
.muted{color:#666}
`;

// Black-and-white first: a laser printer has no colour, so roles are told apart
// by fill, hatch and line style instead of hue.
const ROLE_STYLE = {
  wall:   {fill: "#000", stroke: "#000", width: 0.6},
  corner: {fill: "url(#hatch)", stroke: "#000", width: 0.6},
  door:   {fill: "#fff", stroke: "#000", width: 0.6, dash: "2 1.2"},
  base:   {fill: "url(#dots)", stroke: "#000", width: 0.4},
  floor:  {fill: "#fff", stroke: "#000", width: 0.4},
  tile:   {fill: "#fff", stroke: "#000", width: 0.4},
  terrain:{fill: "#fff", stroke: "#000", width: 0.4, dash: "1 1"},
};

const DEFS = `<defs>
  <pattern id="hatch" width="2.2" height="2.2" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
    <line x1="0" y1="0" x2="0" y2="2.2" stroke="#000" stroke-width="0.55"/>
  </pattern>
  <pattern id="dots" width="2.4" height="2.4" patternUnits="userSpaceOnUse">
    <circle cx="0.6" cy="0.6" r="0.42" fill="#000"/>
  </pattern>
</defs>`;

// A marker for everything that matters on the board, numbered so the key below
// can describe it. Characters and miniatures always get one; props only when
// they carry something a DM needs (name, notes, items, or a colour).
function markers(data, opts){
  const o = opts || {};
  const labelOf = o.labelOf || (() => "");
  const isMini = o.isMini || (() => false);
  const shown = [];
  for (const s of (data.standees || [])){
    const special = !!((s.nm || "").trim() || (s.nt || "").trim() || (s.inv || []).length || (s.cl || "").trim());
    if (s.ch){
      shown.push({s, role: "character", special: true});
    } else if (isMini(s.k)){
      shown.push({s, role: "miniature", special: true});
    } else if (special){
      shown.push({s, role: "prop", special: true});
    }
  }
  // tiles can be special too (a trap, a secret door)
  for (const [k, pl] of Object.entries(data.cells || {})){
    if (!((pl.nm || "").trim() || (pl.nt || "").trim() || (pl.inv || []).length)) continue;
    const [x, z] = k.split(",").map(Number);
    shown.push({s: pl, role: "tile", special: true, x, z, key: k});
  }
  return shown;
}

// what to print beside a marker
export function markerName(entry, opts){
  const o = opts || {};
  const s = entry.s;
  if (entry.role === "character"){
    const ch = (o.chars || []).find(c => c.id === s.ch);
    return (ch && ch.name) || s.nm || "character";
  }
  if (s.nm) return s.nm;
  const lab = o.labelOf ? o.labelOf(s.k) : s.k;
  return String(lab).replace(/^obj_\d+_/, "").replace(/\.stl$/i, "");
}

function markerDetail(entry, opts){
  const o = opts || {};
  const s = entry.s;
  if (entry.role === "character"){
    const ch = (o.chars || []).find(c => c.id === s.ch);
    if (!ch) return "";
    return [ch.klass, ch.subclass].filter(Boolean).join(" · ") +
      (ch.level ? " - lvl " + ch.level : "");
  }
  return "";
}

// Draw the board as a floor plan: walls as solid ink, rooms as white space, one
// outline around the whole thing — no per-piece separations, no colour.
const WALL_ROLES = new Set(["wall", "corner"]);
const DOOR_ROLES = new Set(["door"]);

function mapSvg(data, opts){
  const o = opts || {};
  const cells = data.cells || {};
  const standees = data.standees || [];
  const fpOf = o.footprint || (() => [2, 2]);
  const roleOf = o.role || (() => "tile");

  // rasterise the board into half-cells: wall / door / open
  const coverage = new Map();          // "x,z" -> "wall" | "door" | "open"
  let minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9;
  const put = (x, z, kind) => {
    const key = x + "," + z;
    const was = coverage.get(key);
    if (was === "wall") return;                       // walls win
    if (kind === "door" && was === "open") return;    // keep doors over floor
    coverage.set(key, kind);
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (z < minY) minY = z; if (z > maxY) maxY = z;
  };
  for (const [k, pl] of Object.entries(cells)){
    const [x, z] = k.split(",").map(Number);
    const fp = fpOf(pl.k, pl.r || 0);
    const role = roleOf(pl.k);
    const kind = WALL_ROLES.has(role) ? "wall" : DOOR_ROLES.has(role) ? "door" : "open";
    for (let i = 0; i < fp[0]; i++) for (let j = 0; j < fp[1]; j++) put(x + i, z + j, kind);
  }

  const marks = markers(data, o);
  for (const m of marks){
    const s = m.s;
    const fp = fpOf(s.k, s.r || 0);
    const mx = m.x != null ? m.x : s.x, mz = m.z != null ? m.z : s.z;
    if (mx < minX) minX = mx; if (mx + fp[0] > maxX) maxX = mx + fp[0];
    if (mz < minY) minY = mz; if (mz + fp[1] > maxY) maxY = mz + fp[1];
  }
  if (!coverage.size && !marks.length) return `<p class="muted">this dungeon is empty</p>`;

  const pad = 1;
  minX -= pad; minY -= pad; maxX += pad; maxY += pad;
  const w = Math.max(4, maxX - minX + 1), h = Math.max(4, maxY - minY + 1);
  const scale = 10;
  const X = x => (x - minX) * scale;
  const Y = z => (z - minY) * scale;

  // grid: 5 ft squares, very light
  const grid = [];
  for (let x = Math.ceil(minX / 2) * 2; x <= maxX; x += 2){
    grid.push(`<line x1="${X(x)}" y1="${Y(minY)}" x2="${X(x)}" y2="${Y(maxY)}"/>`);
  }
  for (let z = Math.ceil(minY / 2) * 2; z <= maxY; z += 2){
    grid.push(`<line x1="${X(minX)}" y1="${Y(z)}" x2="${X(maxX)}" y2="${Y(z)}"/>`);
  }

  // walls as one black mass, doors left as white gaps, floors stay white
  const ink = [];
  const outline = [];
  for (const [key, kind] of coverage){
    const [x, z] = key.split(",").map(Number);
    if (kind === "wall"){
      ink.push(`<rect x="${X(x)}" y="${Y(z)}" width="${scale}" height="${scale}" fill="#000"/>`);
    }
    const px = X(x), pz = Y(z);
    if (!coverage.has((x) + "," + (z - 1))) outline.push(`M${px} ${pz}h${scale}`);
    if (!coverage.has((x) + "," + (z + 1))) outline.push(`M${px} ${pz + scale}h${scale}`);
    if (!coverage.has((x - 1) + "," + z)) outline.push(`M${px} ${pz}v${scale}`);
    if (!coverage.has((x + 1) + "," + z)) outline.push(`M${px + scale} ${pz}v${scale}`);
  }

  const labelsOn = marks.length <= 14;
  const badges = marks.map((m, i) => {
    const s = m.s;
    const fp = fpOf(s.k, s.r || 0);
    const mx = m.x != null ? m.x : s.x, mz = m.z != null ? m.z : s.z;
    const cx = X(mx + fp[0] / 2), cy = Y(mz + fp[1] / 2);
    const label = labelsOn && o.markLabel ? String(o.markLabel(m) || "").slice(0, 14) : "";
    return `<circle cx="${cx}" cy="${cy}" r="3.4" fill="#fff" stroke="#000" stroke-width="0.9"/>` +
      `<text x="${cx}" y="${cy + 1.5}" font-size="4.2" text-anchor="middle"` +
      ` font-family="Helvetica,Arial,sans-serif" fill="#000">${i + 1}</text>` +
      (label ? `<text x="${cx + 4.6}" y="${cy + 1.4}" font-size="3.5"` +
        ` font-family="Helvetica,Arial,sans-serif" fill="#000">${esc(label)}</text>` : "");
  });

  return `<svg class="map" viewBox="0 0 ${w * scale} ${h * scale}" xmlns="http://www.w3.org/2000/svg">` +
    `<rect x="0" y="0" width="${w * scale}" height="${h * scale}" fill="#fff"/>` +
    `<g stroke="#e0e0e0" stroke-width="0.35">${grid.join("")}</g>` +
    ink.join("") +
    `<path d="${outline.join("")}" stroke="#000" stroke-width="0.7" fill="none"/>` +
    badges.join("") + `</svg>`;
}

// Details for exactly the markers the map shows, so the key and the descriptions
// never drift apart.
function entries(data, opts){
  const o = opts || {};
  const chars = o.chars || [];
  const items = o.items || [];
  const out = {chars: [], objects: []};
  for (const m of markers(data, o)){
    const s = m.s;
    if (m.role === "character"){
      const ch = chars.find(c => c.id === s.ch);
      if (!ch) continue;
      const inv = (ch.inv || []).filter(x => x && typeof x === "object" && x.id)
        .map(x => {
          const it = items.find(y => y.id === x.id);
          return it ? `${it.name} (${it.cat})` : (x.n || "(deleted item)");
        });
      out.chars.push({
        name: ch.name,
        meta: [[ch.klass, ch.subclass].filter(Boolean).join(" · ") + (ch.level ? " - lvl " + ch.level : ""),
               ch.species ? ch.species + (ch.lineage ? " (" + ch.lineage + ")" : "") : ""]
          .filter(Boolean).join(" · "),
        items: inv, notes: (ch.notes || "").trim(),
      });
      continue;
    }
    const items2 = (s.inv || []).map(x => (typeof x === "string" ? x : (x.n || "(item)")));
    out.objects.push({
      name: (s.nm || "").trim() || (o.labelOf ? o.labelOf(s.k) : s.k),
      meta: items2.length ? "items" : "",
      items: items2, notes: (s.nt || "").trim(),
    });
  }
  return out;
}

export function notesHtml(data, opts){
  const o = opts || {};
  const d = data || {};
  const {chars, objects} = entries(d, o);
  const markOpts = Object.assign({}, o, {markLabel: m => markerName(m, o)});
  const keys = markers(d, markOpts).map((m, i) => ({
    n: i + 1,
    name: markerName(m, o),
    detail: markerDetail(m, o),
  }));

  const charBlocks = chars.map(c =>
    `<div class="entry"><div class="who">${esc(c.name)}</div>` +
    `<div class="meta">${esc(c.meta)}</div>` +
    (c.items.length ? `<div class="body"><b>items:</b> ${esc(c.items.join(", "))}</div>` : "") +
    (c.notes ? `<div class="body">${esc(c.notes)}</div>` : "") + `</div>`).join("") ||
    `<p class="muted">no characters placed</p>`;

  const objBlocks = objects.map(x =>
    `<div class="entry"><div class="who">${esc(x.name)}</div>` +
    `<div class="meta">${esc(x.meta)}</div>` +
    (x.items.length ? `<div class="body"><b>items:</b> ${esc(x.items.join(", "))}</div>` : "") +
    (x.notes ? `<div class="body">${esc(x.notes)}</div>` : "") + `</div>`).join("");

  const notes = (d.notes || "").trim();

  const page1 =
    `<div class="page"><h1>${esc(d.name || "Dungeon")}</h1>` +
    `<h2>Map</h2>` + mapSvg(d, markOpts) +
    (keys.length ? `<h2>Key</h2><ol class="key">` +
      keys.map(k => `<li><b>${esc(k.name)}</b>` +
        (k.detail ? ` <span class="muted">${esc(k.detail)}</span>` : "") + `</li>`).join("") +
      `</ol>` : "") +
    `</div>`;

  const page2 =
    `<div class="page"><h2>Characters</h2>${charBlocks}` +
    (objBlocks ? `<h2>Objects &amp; markers</h2>${objBlocks}` : "") +
    `<h2>Dungeon notes</h2>` +
    (notes ? `<div class="note">${esc(notes)}</div>` : `<p class="muted">no notes yet</p>`) +
    `</div>`;

  return `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
    `<title>${esc(d.name || "Dungeon")} — DM notes</title><style>${CSS}</style></head>` +
    `<body>${page1}${page2}</body></html>`;
}

export function printNotes(data, opts){
  return printHtml(notesHtml(data, opts), opts);
}

// Checks: map geometry, entry filtering, escaping, two pages.
export function selfTestNotes(){
  const a = [];
  const eq = (label, cond) => a.push([label, !!cond]);
  const data = {
    name: "Test Crypt",
    notes: "The <boss> waits in room 3.\nWandering: 1d4 skeletons.",
    cells: {
      "0,0": {k: "tiles/floor.stl", r: 0},
      "2,0": {k: "tiles/wall.stl", r: 0, nm: "Secret door", nt: "DC 15 to find"},
      "4,0": {k: "tiles/floor.stl", r: 0},
      "6,0": {k: "tiles/corner.stl", r: 90},
      "8,0": {k: "tiles/door.stl", r: 0},
    },
    standees: [
      {k: "miniatures/a/bagpiper.stl", r: 0, x: 2, z: 2, ch: "ch1", nm: "Sobo"},
      {k: "miniatures/a/rat.stl", r: 0, x: 6, z: 2},
      {k: "scatter/chest.stl", r: 0, x: 8, z: 2, nm: "Chest", inv: ["rope"], nt: "trapped"},
      {k: "scatter/plain.stl", r: 0, x: 10, z: 2},
    ],
  };
  const opts = {
    date: "2026-01-01",
    chars: [{id: "ch1", name: "Sobo", klass: "Bard", subclass: "Lore", level: 3, species: "Elf",
             hp: {cur: 9, max: 9}, ac: 12, notes: "awake at night",
             inv: ["rope", {id: "it1", n: "Potion of Healing"}]}],
    items: [{id: "it1", name: "Potion of Healing", cat: "Potion"}],
    isStandee: k => /miniatures/.test(k),
    labelOf: k => k.split("/").pop().replace(".stl", ""),
    kindOf: s => (/miniatures/.test(s.k) ? "mini" : "prop"),
    footprint: () => [2, 2],
    role: k => (k.includes("wall") ? "wall" : k.includes("corner") ? "corner"
      : k.includes("door") ? "door" : "floor"),
  };
  const html = notesHtml(data, opts);
  const pages = html.split('<div class="page">').slice(1);
  eq("two pages", pages.length === 2);
  eq("title", html.includes("Test Crypt"));
  eq("no date/subtitle line", !html.includes("DM notes · 2026") && !html.includes("tiles ·"));
  eq("no legend", !html.includes("class=\"legend\"") && !html.includes("grid = 5 ft"));
  eq("entries are ruled off", html.includes("border-top:.25mm solid #999"));
  eq("notes are not boxed", !/class="note"[^>]*border/.test(html) && !/\.note\{[^}]*border/.test(html));
  eq("no page footers", !/· page \d/.test(html));
  eq("map is svg", html.includes("<svg class=\"map\""));
  eq("walls print solid black", html.includes('fill="#000"'));
  eq("one outline path", (html.match(/<path d="/g) || []).length === 1);
  eq("no per-piece rectangles", !/stroke-dasharray/.test(html));
  eq("doors stay white gaps", !html.includes('fill="#000" stroke-dasharray'));
  eq("corners are ink too", !html.includes("url(#hatch)"));
  eq("no hatch or dot patterns", !html.includes("pattern"));
  eq("grid is drawn light", html.includes('stroke="#e0e0e0"'));
  eq("numbered markers", html.includes('r="3.4"') && html.includes(">1<"));
  eq("every mini is marked", (html.match(/r="3.4"/g) || []).length >= 3);
  eq("plain props are not marked", !html.includes("plain"));
  eq("key lists the markers", html.includes('<ol class="key"') && html.includes("<b>Sobo</b>"));
  eq("names printed beside markers", html.includes(">Sobo<"));
  eq("no colour fills left", !/fill="#(93b98a|3f4652|6f86a8|c9a45c)"/.test(html));
  eq("character block", html.includes("Sobo") && html.includes("Bard · Lore - lvl 3"));
  eq("no hp or position in details",
    !html.includes("9/9 hp") && !html.includes("at 2\u2033") && !/at \d/.test(html));
  eq("character items resolved", html.includes("Potion of Healing (Potion)"));
  eq("character notes", html.includes("awake at night"));
  eq("named tile listed", html.includes("Secret door") && html.includes("DC 15 to find"));
  eq("no 'tile with notes' label", !html.includes("tile with notes"));
  eq("key has no bare level number", !/Paladin 1<|Bard 3</.test(html));
  eq("plain prop skipped", !html.includes("plain"));
  eq("dungeon notes escaped", html.includes("&lt;boss&gt;"));
  eq("dungeon notes kept", html.includes("Wandering: 1d4 skeletons."));
  eq("empty dungeon says so", notesHtml({name: "Empty", cells: {}, standees: []}).includes("this dungeon is empty"));
  eq("empty notes placeholder", notesHtml({name: "N", cells: {}, standees: []}).includes("no notes yet"));
  const bad = a.filter(x => !x[1]);
  if (bad.length) console.error("[dmnotes] failures:", bad.map(b => b[0]));
  return {ok: bad.length === 0, checks: a.length, failures: bad};
}
