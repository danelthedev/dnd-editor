// Printable character sheet: at most two A4 pages, built for scanning at the
// table — what you can do, what you have, and the numbers you roll with. The
// DnD Beyond export is the source of truth; this is the quick-reference version.
//
// Pure HTML generation (no DOM) so it can be checked without a browser.
import { esc } from './util.js';
import { maxSpellLevel } from './dnddata.js';

const ABIL = ["str", "dex", "con", "int", "wis", "cha"];
const ABIL_LABEL = {str: "STR", dex: "DEX", con: "CON", int: "INT", wis: "WIS", cha: "CHA"};
const SKILLS = {
  acrobatics: "dex", "animal handling": "wis", arcana: "int", athletics: "str",
  deception: "cha", history: "int", insight: "wis", intimidation: "cha",
  investigation: "int", medicine: "wis", nature: "int", perception: "wis",
  performance: "cha", persuasion: "cha", religion: "int", "sleight of hand": "dex",
  stealth: "dex", survival: "wis",
};

const mod = score => Math.floor(((score | 0) - 10) / 2);
const sign = n => (n >= 0 ? "+" + n : String(n));
const profBonus = lvl => 2 + Math.floor((Math.max(1, lvl | 0) - 1) / 4);
const cut = (s, n) => {
  const t = String(s || "").trim();
  return t.length > n ? t.slice(0, n - 1).trimEnd() + "…" : t;
};
const multi = s => esc(String(s || "")).replace(/\n/g, "<br>");

const SHEET_CSS = `
:root{color-scheme:light}
*{box-sizing:border-box}
@page{size:A4;margin:0}
body{font:9pt/1.3 Georgia,"Times New Roman",serif;color:#111;margin:0;background:#fff}
.page{page-break-after:always;padding:9mm 10mm;box-sizing:border-box}
.page:last-child{page-break-after:auto}
h1{font-size:15.5pt;margin:0;letter-spacing:.01em}
.sub{font-size:8.6pt;color:#444;margin-top:.6mm}
h2{font-size:8.6pt;margin:3.2mm 0 1.2mm;text-transform:uppercase;letter-spacing:.06em;
   border-bottom:.35mm solid #333;padding-bottom:.5mm}
h3{font-size:8pt;margin:2.2mm 0 .8mm;color:#333;text-transform:uppercase;letter-spacing:.04em}
table{width:100%;border-collapse:collapse;margin:0}
th,td{text-align:left;padding:.8mm 1.2mm;border-bottom:.18mm solid #c8c8c8;font-size:8.2pt;vertical-align:top}
th{font-size:7pt;text-transform:uppercase;letter-spacing:.05em;color:#555;border-bottom:.3mm solid #666}
tr:last-child td{border-bottom:0}
.num{text-align:right;font-variant-numeric:tabular-nums}
.row{display:flex;gap:4mm;align-items:flex-start}
.row>*{min-width:0}
.w1{flex:1}.w2{flex:2}.w3{flex:3}
.stat{display:flex;gap:2mm;flex-wrap:wrap;margin-top:2mm}
.box{border:.3mm solid #777;border-radius:1mm;padding:1mm 2mm;text-align:center;min-width:13mm}
.box b{display:block;font-size:11.5pt;line-height:1.05}
.box i{font-style:normal;font-size:6.6pt;text-transform:uppercase;letter-spacing:.05em;color:#555}
table.abs{margin-top:1mm}
table.abs th:first-child{font-weight:400;text-transform:none;letter-spacing:0;font-size:7pt;color:#666}
table.abs td,table.abs th{padding:.6mm 1.2mm}
.eq{font-size:8pt;line-height:1.32}
ul{margin:0;padding-left:3.6mm}
li{font-size:8.2pt;margin-bottom:.4mm}
.prof{font-weight:700}
.skillgap{color:#bbb}
.note{white-space:pre-wrap;font-size:7.8pt;line-height:1.28}
.cols2{column-count:2;column-gap:7mm}
.cols2 h3{break-after:avoid}
.cols2 ul.feats li{break-inside:avoid}
ul.feats{margin:0;padding-left:3.4mm;list-style:disc}
ul.feats li{font-size:7.9pt;line-height:1.26;margin:0 0 .7mm;break-inside:avoid}
ul.feats li b{font-weight:700}
ul.feats li::marker{color:#999}
ul.feats dl{margin:.2mm 0 0;display:grid;grid-template-columns:auto 1fr;gap:0 2mm;font-size:7.6pt}
ul.feats dt{color:#555;white-space:nowrap}
ul.feats dd{margin:0}
.facts{font-size:7.9pt;line-height:1.3;color:#222}
ul.inv{margin:0;padding-left:3.4mm;columns:1;column-gap:4mm}
ul.inv li{font-size:8pt;margin:0 0 .3mm}
ul.inv.two{columns:2}
h3{margin:1.8mm 0 .6mm}
.muted{color:#666}
.legend{margin-top:1.4mm;font-size:6.8pt;line-height:1.3;color:#555}
.foot{margin-top:2mm;font-size:6.8pt;color:#777;border-top:.18mm solid #ccc;padding-top:1mm}
@media print{ body{margin:0} }
`;

const sheetCss = () => SHEET_CSS;

function header(c){
  const cls = [c.klass, c.subclass].filter(Boolean).join(" · ");
  const bits = [
    cls && `${esc(cls)} ${c.level ? "level " + (c.level | 0) : ""}`,
    c.species && esc(c.species + (c.lineage ? ` (${c.lineage})` : "")),
    c.background && esc(c.background + " background"),
    c.align && esc(c.align),
    c.player && "player: " + esc(c.player),
  ].filter(Boolean).join(" · ");
  return `<h1>${esc(c.name || "Unnamed character")}</h1><div class="sub">${bits}</div>`;
}

function statBoxes(c){
  const b = profBonus(c.level);
  const boxes = [
    ["Hit points", `${c.hp ? c.hp.cur : 0}/${c.hp ? c.hp.max : 0}${c.hp && c.hp.temp ? " +" + c.hp.temp : ""}`],
    ["Armour class", c.ac],
    ["Initiative", sign(c.init || mod(c.abilities.dex))],
    ["Speed", (c.speed || 30) + " ft"],
    ["Hit dice", c.hitDice || "—"],
    ["Proficiency", sign(b)],
  ];
  return `<div class="stat">` + boxes.map(([label, v]) =>
    `<div class="box"><b>${esc(v)}</b><i>${esc(label)}</i></div>`).join("") + `</div>`;
}

function abilityBlock(c){
  const b = profBonus(c.level);
  const cell = (a, fn) => ABIL.map(x => `<td class="num">${fn(x, c.abilities[x] | 0)}</td>`).join("");
  return `<table class="abs"><thead><tr><th></th>` +
    ABIL.map(a => `<th class="num">${ABIL_LABEL[a]}</th>`).join("") + `</tr></thead><tbody>` +
    `<tr><th>Score</th>${cell(null, (a, s) => s)}</tr>` +
    `<tr><th>Modifier</th>${cell(null, (a, s) => sign(mod(s)))}</tr>` +
    `<tr><th>Save</th>${cell(null, (a, s) =>
      sign(mod(s) + ((c.saves || []).includes(a) ? b : 0)) +
      ((c.saves || []).includes(a) ? " •" : ""))}</tr>` +
    `</tbody></table>`;
}

function skillList(c){
  const b = profBonus(c.level);
  const rows = Object.entries(SKILLS).map(([k, a]) => {
    const rank = (c.skills || {})[k] | 0;
    const bonus = mod(c.abilities[a] | 0) + rank * b;
    return {k, a, rank, bonus};
  }).sort((x, y) => y.bonus - x.bonus || x.k.localeCompare(y.k));
  return `<table><thead><tr><th>Skill</th><th>Ab</th><th class="num">Bonus</th></tr></thead><tbody>` +
    rows.map(r => `<tr class="${r.rank ? "prof" : ""}">` +
      `<td>${r.rank ? (r.rank === 2 ? "◆ " : "• ") : ""}${esc(r.k)}</td>` +
      `<td class="muted">${r.a.toUpperCase()}</td>` +
      `<td class="num">${sign(r.bonus)}</td></tr>`).join("") + `</tbody></table>`;
}

const CAP = {attacks: 12, spells: 48, features: 30, inv: 44, skills: 18};

const more = (n, cap, what) => n > cap ? `<div class="muted">… ${n - cap} more ${what}</div>` : "";

function attackTable(c){
  const all = (c.attacks || []).filter(a => (a.n || "").trim() || (a.d || "").trim());
  const rows = all.slice(0, CAP.attacks);
  if (!rows.length) return `<div class="muted">no attacks recorded</div>`;
  return `<table><thead><tr><th>Attack</th><th class="num">To hit</th><th>Damage</th></tr></thead><tbody>` +
    rows.map(a => `<tr><td>${esc(a.n || "")}</td>` +
      `<td class="num">${esc(a.b || "")}</td><td>${esc(a.d || "")}</td></tr>`).join("") + `</tbody></table>` +
    more(all.length, CAP.attacks, "attacks");
}

// "30 ft. · 1 hour · Magic Initiate · D: 1h, V/S · PHB-2024 298" is longer than
// a table cell needs: drop the shorthand duplicate and keep the useful bits.
function spellSummary(d){
  const parts = String(d || "").split("·").map(x => x.trim()).filter(Boolean);
  const seen = new Set();
  const keep = [];
  for (const p of parts){
    if (/^D:/i.test(p)) continue;                       // duplicated shorthand
    const key = p.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (seen.has(key)) continue;
    seen.add(key);
    keep.push(p);
  }
  const page = keep.filter(p => /^[A-Za-z]+-?\d{4}\s+\d+$/.test(p)).map(p => {
    const m = p.match(/^([A-Za-z]+)-?(\d{4})\s+(\d+)$/);
    return m ? `${m[1].toUpperCase()} ${m[2]}, p. ${m[3]}` : p;
  });
  const rest = keep.filter(p => !/^[A-Za-z]+-?\d{4}\s+\d+$/.test(p));
  return cut([...rest.slice(0, 2), ...page].join(" · "), 62);
}

// Spell effect text comes from the SRD book the app already loads; the sheet
// generator stays pure by taking it as an argument.
function spellEffects(spells, book, budget){
  const list = (spells || []).filter(s => (s.n || "").trim());
  if (!list.length) return "";
  const byName = new Map((book || []).map(s => [String(s.n).toLowerCase(), s]));
  const rows = list.slice(0, 30).map(sp => {
    const rec = byName.get(String(sp.n).toLowerCase());
    const text = rec ? rec.desc : "";
    const lvl = String(sp.lvl || (rec && rec.lvl) || "");
    const tag = lvl === "0" ? "cantrip" : lvl ? "lvl " + lvl : "";
    const head = `${esc(sp.n)}${tag ? ` <span class="muted">(${esc(tag)})</span>` : ""}`;
    const extra = [rec && rec.up ? "At higher levels: " + rec.up : "", rec && rec.dmg ? "Damage: " + rec.dmg : ""]
      .filter(Boolean).join(" ");
    const body = cut((text + (extra ? " " + extra : "")) || "no description in the SRD list", budget);
    return `<li><b>${head}.</b> ${esc(body)}</li>`;
  }).join("");
  return `<h3>Spell effects</h3><ul class="feats">${rows}</ul>` +
    more(list.length, 30, "spells");
}

function spellTable(c){
  const every = (c.spells || []).filter(s => (s.n || "").trim());
  const spells = every.slice(0, CAP.spells);
  if (!spells.length) return "";
  const levelName = l => (String(l) === "0" || l === 0) ? "Cantrips" : `Level ${l}`;
  const groups = new Map();
  for (const s of spells){
    const key = String(s.lvl == null ? "" : s.lvl);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(s);
  }
  const order = [...groups.keys()].sort((a, b) => (Number(a) || 0) - (Number(b) || 0));
  const cap = c.klass ? maxSpellLevel(c.klass, c.level) : 9;
  const head = `<tr><th>Spell</th><th>Time</th><th>Range · duration</th><th>Comp</th></tr>`;
  return order.map(lv => {
    const known = Number(lv);
    const over = Number.isFinite(known) && known > cap ? ` <span class="muted">(above level)</span>` : "";
    return `<h3>${esc(levelName(lv))}${over}</h3><table><thead>${head}</thead><tbody>` +
      groups.get(lv).map(s => `<tr><td><b>${esc(s.n)}</b></td>` +
        `<td>${esc(s.time || "")}</td>` +
        `<td>${esc(spellSummary(s.d))}</td>` +
        `<td>${esc(s.comp || "")}</td></tr>`).join("") + `</tbody></table>`;
  }).join("") + more(every.length, CAP.spells, "spells");
}

// A description that carries "=== ARMOR === / Light Armor" style sections reads
// far better as a definition list than as a wall of text.
function defRows(text){
  const lines = String(text).split("\n").map(l => l.trim()).filter(Boolean);
  const rows = [];
  let key = "";
  for (const line of lines){
    const head = line.match(/^=+\s*(.+?)\s*=+$/);
    if (head){ key = head[1]; continue; }
    if (key){ rows.push([key, line]); key = ""; }
    else rows.push(["", line]);
  }
  if (key) rows.push([key, ""]);
  return rows;
}

const hasSections = text => /(^|\n)\s*=+[^=\n]+=+\s*(\n|$)/.test(String(text));

function featureBlocks(c, limit){
  const budget = Math.max(160, Math.min(limit, Math.floor(5200 / Math.max(1, (c.features || []).length))));
  const every = (c.features || []).filter(f => (f.n || f.d || "").trim());
  const feats = every.slice(0, CAP.features);
  if (!feats.length) return `<div class="muted">no features recorded</div>`;

  const groups = new Map();
  for (const f of feats){
    const g = (f.g || "").trim() || "Features";
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(f);
  }

  const out = [...groups.entries()].map(([g, list]) => {
    // every entry is a short fact -> one compact reference line
    const allShort = list.every(f => (f.d || "").trim().length <= 42 && (f.n || "").trim());
    let body;
    if (allShort){
      body = `<div class="facts">` + list.map(f =>
        `${esc(f.n)}${f.d ? ": " + esc(f.d.trim()) : ""}`).join(" · ") + `</div>`;
    } else {
      body = `<ul class="feats">` + list.map(f => {
        const d = String(f.d || "").trim();
        if (!d) return `<li><b>${esc(f.n || "")}.</b></li>`;
        if (hasSections(d)){
          const rows = defRows(cut(d, Math.max(budget, 220)));
          return `<li><b>${esc(f.n || "")}.</b><dl>` + rows.map(([k, v]) =>
            `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("") + `</dl></li>`;
        }
        return `<li><b>${esc(f.n || "")}${/[.!?]$/.test(f.n || "") ? "" : "."}</b> ` +
          `${multi(cut(d, budget))}</li>`;
      }).join("") + `</ul>`;
    }
    return `<h3>${esc(g)}</h3>${body}`;
  }).join("");

  return out + more(every.length, CAP.features, "features");
}

function inventoryBlock(c){
  const items = (c.inv || []).map(x => (typeof x === "string" ? x : (x.n || ""))).filter(Boolean);
  if (!items.length) return `<div class="muted">nothing carried</div>`;
  const shown = items.slice(0, CAP.inv);
  return `<div class="eq">${shown.map(i => esc(i)).join(" · ")}` +
    (items.length > CAP.inv ? ` · … ${items.length - CAP.inv} more` : "") +
    `</div>`;
}

export function sheetHtml(c, opts){
  const dc = (c.notes || "").match(/spell save DC (\d+)[^\d]*spell attack ([+-]?\d+)/i);
  const meta = [c.spellAbility && "spell ability " + String(c.spellAbility).toUpperCase(),
    dc && `spell DC ${dc[1]} · attack ${dc[2]}`, c.spellSlots && "slots " + c.spellSlots]
    .filter(Boolean).join(" · ");

  const page1 =
    `<div class="page">${header(c)}${statBoxes(c)}` +
    `<h2>Abilities &amp; saves</h2>${abilityBlock(c)}` +
    `<div class="row" style="margin-top:2mm">` +
      `<div class="w1"><h2>Skills</h2>${skillList(c)}</div>` +
      `<div class="w1"><h2>Attacks</h2>${attackTable(c)}` +
        (meta ? `<h2>Spellcasting</h2><div class="sub">${esc(meta)}</div>` : "") +
        `<h2>Equipment</h2>${inventoryBlock(c)}` +
        (c.gold ? `<div class="sub" style="margin-top:1mm">money: ${esc(c.gold)}</div>` : "") +
      `</div>` +
    `</div>` +
    `<h2>Spells</h2>${spellTable(c) || `<div class="muted">no spells recorded</div>`}` +
    (spellTable(c) ? `<div class="legend">Time: 1A = one action · 1BA = bonus action · 1R = reaction — ` +
      `Comp: V = verbal (must be able to speak) · S = somatic (a free hand) · M = material (a component or focus)</div>` : "") +
    `<div class="foot">page 1 of 2</div></div>`;

  const book = (opts && opts.spells) || [];
  const spellCount = (c.spells || []).filter(s => (s.n || "").trim()).length;
  // both long lists share one page-2 budget so the sheet stays two pages
  const share = 5200 / Math.max(1, (c.features || []).length + spellCount * 1.4);
  const effectBudget = Math.max(120, Math.min(260, Math.floor(share * 1.4)));
  const page2 =
    `<div class="page"><h2>Features &amp; abilities</h2>` +
    `<div class="cols2">${featureBlocks(c, 420)}${spellEffects(c.spells, book, effectBudget)}</div>` +
    (c.notes ? `<h2>Notes</h2><div class="note">${multi(cut(c.notes, 2600))}</div>` : "") +
    `<div class="foot">${esc(c.name || "character")} · page 2 of 2</div></div>`;

  return `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
    `<title>${esc(c.name || "character")} — sheet</title><style>${SHEET_CSS}</style></head>` +
    `<body>${page1}${page2}</body></html>`;
}

// Print from a hidden iframe inside the page instead of a popup window: no
// extra window to leave behind, no "about:blank" in the print header, and the
// app keeps its focus (a stray print window is what made the app look frozen).
export function printSheet(c, opts){
  const o = opts || {};
  const html = sheetHtml(c, o);
  let frame = document.getElementById("sheetprint");
  if (frame) frame.remove();
  frame = document.createElement("iframe");
  frame.id = "sheetprint";
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
  document.body.appendChild(frame);

  const win = frame.contentWindow;
  if (!win){ frame.remove(); return false; }
  const doc = win.document;
  doc.open();
  doc.write(html);
  doc.close();

  let finished = false;
  const done = () => {
    if (finished) return;
    finished = true;
    try { frame.remove(); } catch (e) {}
    if (typeof o.onDone === "function") o.onDone();
  };
  win.addEventListener("afterprint", done, {once: true});
  setTimeout(() => { if (!finished){ try { win.focus(); win.print(); } catch (e) {} } }, 150);
  // the dialog can be cancelled without an afterprint event in some browsers
  setTimeout(done, 90000);
  return true;
}

export function selfTestPrint(){
  const CSS = sheetCss();
  const c = {
    name: "Eadawyn Eelstorm", player: "Rom", species: "Elf", lineage: "High Elf",
    background: "Sage", klass: "Bard", subclass: "College of Lore", level: 3,
    align: "neutral good", abilities: {str: 8, dex: 14, con: 13, int: 15, wis: 12, cha: 16},
    saves: ["dex", "cha"], skills: {perception: 2, stealth: 1},
    hp: {max: 21, cur: 14, temp: 3}, ac: 14, init: 2, speed: 30, hitDice: "3d8",
    spellAbility: "cha", spellSlots: "1: 4, 2: 2",
    attacks: [{n: "Rapier", b: "+5", d: "1d8 Piercing"}],
    spells: [{n: "Charm Person", lvl: "1", time: "1A", comp: "V,S", d: "30 ft. · 1 hour"},
             {n: "Vicious Mockery", lvl: "0", time: "1A", comp: "V", d: "60 ft. instant"}],
    features: [
      {n: "Bardic Inspiration", d: "Bonus action, d6 <b>", g: "BARD FEATURES"},
      {n: "Spellcasting", g: "BARD FEATURES",
       d: "Charisma is your spellcasting ability for your bard spells (Spell DC 13, Spell Attack +5), and a musical instrument is your focus."},
      {n: "Proficiencies & Languages", g: "Traits",
       d: "=== ARMOR ===\nLight Armor\n=== WEAPONS ===\nSimple Weapons\n=== LANGUAGES ===\nCommon, Elvish"}],
    inv: ["Leather", "Lute", {id: "it1", n: "Potion of Healing"}],
    gold: "15 gp", notes: "spell save DC 14, spell attack +6\nXP (Milestone)",
  };
  const html = sheetHtml(c);
  const a = [];
  const eq = (label, cond) => a.push([label, !!cond]);
  eq("has doctype", html.startsWith("<!doctype html>"));
  eq("two pages", (html.match(/class="page"/g) || []).length === 2);
  eq("name in header", html.includes("Eadawyn Eelstorm"));
  eq("class + level", html.includes("Bard · College of Lore level 3"));
  eq("lineage shown", html.includes("Elf (High Elf)"));
  eq("hp current over max", html.includes("14/21 +3"));
  eq("proficiency badge", html.includes("+2"));
  eq("abilities are a table", html.includes('<table class="abs"') && html.includes("<th>Save</th>"));
  eq("equipment is one line", html.includes('<div class="eq">Leather · Lute'));
  eq("spell shorthand dropped",
    !sheetHtml({...c, spells: [{n: "X", lvl: "0", time: "1A", comp: "V",
      d: "60 ft. · Instantaneous · D: 1m, 60 ft. · PHB-2024 298"}]}).includes("D: 1m"));
  eq("spell page kept as a citation", sheetHtml({...c, spells: [{n: "X", lvl: "0", time: "1A", comp: "V",
      d: "60 ft. · Instantaneous · PHB-2024 298"}]}).includes("PHB 2024, p. 298"));
  eq("page margin box is zero", CSS.includes("@page{size:A4;margin:0}"));
  eq("casting-time legend printed", html.includes("1BA = bonus action"));
  eq("component legend printed", html.includes("V = verbal"));
  const book = [{n: "Charm Person", lvl: "1", desc: "One humanoid you can see must make a Wisdom save."}];
  const withEffects = sheetHtml(c, {spells: book});
  eq("spell effect text appears", withEffects.includes("One humanoid you can see must make a Wisdom save."));
  eq("spell effect heading", withEffects.includes("Spell effects"));
  eq("missing description is called out", sheetHtml({...c, spells: [{n: "Unknown Thing", lvl: "1"}]})
    .includes("no description in the SRD list"));
  const longFeat = {n: "Long", g: "G", d: "x".repeat(900)};
  const rich = {...c, features: Array.from({length: 24}, (_, i) => ({...longFeat, n: "F" + i}))};
  const one = sheetHtml(rich).split('class="page"')[1] || "";
  eq("long text is trimmed instead of overflowing",
    (one.match(/x{100,}/g) || []).every(run => run.length <= 260));
  eq("section blocks keep a minimum length",
    sheetHtml({...c, features: [{n: "Sec", g: "G", d: "=== A ===\n" + "y".repeat(600)}]})
      .includes("y".repeat(220)));
  eq("expertise marker", html.includes("◆ perception"));
  eq("attack row", html.includes("Rapier") && html.includes("1d8 Piercing"));
  eq("spell level heading", html.includes("Level 1") && html.includes("Cantrips"));
  eq("spell detail", html.includes("30 ft. · 1 hour"));
  eq("feature group heading", html.includes("BARD FEATURES"));
  eq("feature sections become a definition list",
    html.includes("<dt>ARMOR</dt><dd>Light Armor</dd>"));
  eq("sections keep their headings", html.includes("<dt>LANGUAGES</dt><dd>Common, Elvish</dd>"));
  eq("short traits collapse into one line", sheetHtml({...c, features: [
      {n: "Creature Type", d: "Humanoid", g: "Traits"},
      {n: "Size", d: "Medium", g: "Traits"},
      {n: "Speed", d: "30 ft.", g: "Traits"}]}).includes("Creature Type: Humanoid · Size: Medium · Speed: 30 ft."));
  eq("feature name sits inline with its text", html.includes("<b>Spellcasting.</b> Charisma"));
  eq("html in feature escaped", html.includes("d6 &lt;b&gt;"));
  eq("inventory includes reference", html.includes("Potion of Healing"));
  eq("money", html.includes("15 gp"));
  eq("notes preserved", html.includes("XP (Milestone)"));
  eq("page footer", html.includes("page 1 of 2") && html.includes("page 2 of 2"));
  eq("story over level capped", sheetHtml({...c, klass: "Fighter", level: 1}).includes("above level"));
  const many = {n: `F${1}`, d: "text", g: "G"};
  const busy = {...c, features: Array.from({length: 34}, (_, i) => ({...many, n: "F" + i}))};
  eq("features capped", sheetHtml(busy).includes("4 more features"));
  const lots = {...c, inv: Array.from({length: 50}, (_, i) => "item " + i)};
  eq("inventory capped", sheetHtml(lots).includes("… 6 more"));
  const bad = a.filter(x => !x[1]);
  if (bad.length) console.error("[chprint] failures:", bad.map(b => b[0]));
  return {ok: bad.length === 0, checks: a.length, failures: bad};
}
