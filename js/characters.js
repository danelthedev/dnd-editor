// Characters tab: 5.5e (2024) sheets, mini picker, features, inventory.
// The server validates and stores; this module is list + form + import.
import { $, esc } from './util.js';
import { state } from './state.js';
import { ensureItems, getItems } from './itemdb.js';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { geomFor, matFor } from './three-view.js';
import { printSheet } from './chprint.js';
import { extractFields, extractLines, sheetFromLines, sheetFromFields, looksLikeLabel } from './chpdf.js';
import { ALIGNMENTS, BACKGROUNDS, LEGACY_BACKGROUNDS, LEGACY_SPECIES, CLASSES, HIT_DICE,
  SPELL_LEVELS, CASTING_TIMES, COMPONENTS, WEAPONS, speciesNames, lineagesOf, classInfo,
  subclassesOf, hitDieOf, spellAbilityOf, maxSpellLevel, weaponInfo, resolveDamage,
  withValue } from './dnddata.js';

const ABIL = ["str", "dex", "con", "int", "wis", "cha"];
const ABIL_LABEL = {str: "STR", dex: "DEX", con: "CON", int: "INT", wis: "WIS", cha: "CHA"};
const SKILLS = {
  acrobatics: "dex", "animal-handling": "wis", arcana: "int", athletics: "str",
  deception: "cha", history: "int", insight: "wis", intimidation: "cha",
  investigation: "int", medicine: "wis", nature: "int", perception: "wis",
  performance: "cha", persuasion: "cha", religion: "int", "sleight-of-hand": "dex",
  stealth: "dex", survival: "wis",
};

let chars = [];
let spellBook = null;          // SRD spells from /api/spells, loaded once
let spellPromise = null;
let loaded = false;
let selId = null;
let draft = null;
let filter = "";

const opt = (v, label, cur) =>
  `<option value="${esc(v)}"${v === (cur || "") ? " selected" : ""}>${esc(label == null ? v : label)}</option>`;

// A <select> for official values; whatever the sheet already holds is kept as an
// option so imports and homebrew never disappear.
function picker(id, values, current, blank = "—"){
  const list = withValue(values.map(v => (typeof v === "string" ? v : v.name)), current);
  return `<select id="${id}">${opt("", blank, current || "")}` +
    list.map(v => opt(v, v, current)).join("") + `</select>`;
}

const mod = score => Math.floor((score - 10) / 2);
const sign = n => (n >= 0 ? "+" + n : String(n));
const profBonus = lvl => 2 + Math.floor((Math.max(1, lvl) - 1) / 4);

function blank(){
  return {
    id: "", name: "", player: "", species: "", lineage: "", background: "", align: "",
    klass: "", subclass: "", level: 1,
    abilities: {str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10},
    saves: [], skills: {},
    hp: {max: 0, cur: 0, temp: 0},
    ac: 10, speed: 30, init: 0, hitDice: "", spellAbility: "", spellSlots: "",
    features: [], attacks: [], spells: [], inv: [], gold: "", notes: "", mini: "", cl: "",
  };
}

function ensureSpells(){
  if (spellPromise) return spellPromise;
  spellPromise = fetch("/api/spells")
    .then(r => r.ok ? r.json() : {spells: []})
    .then(j => { spellBook = (j.spells || []).map(s => ({...s, cls: s.classes || []})); })
    .catch(() => { spellBook = []; })
    .then(() => { if (draft && spellBookOr().length) renderCharPane(); });
  return spellPromise;
}

const spellBookOr = () => spellBook || [];

// spells this class can cast at this level; no class chosen -> every level-N spell
// Spells this sheet can actually cast: class list, the row's level ("" = any
// level up to the character's maximum) and the caster progression for the level.
function spellsFor(klass, level){
  const lv = String(level == null ? "" : level).trim();
  const cap = klass ? maxSpellLevel(klass, draft.level) : 9;
  return spellBookOr().filter(s => {
    const lvl = Number(s.lvl);
    if (klass && Number.isFinite(lvl) && lvl > cap) return false;
    if (lv !== "" && s.lvl !== lv) return false;
    if (!klass || !s.cls.length) return true;
    return s.cls.some(c => c.toLowerCase() === klass.toLowerCase());
  });
}

// level options for a spell row: cantrips plus everything up to the class cap
function spellLevelOptions(klass){
  const cap = klass ? maxSpellLevel(klass, draft.level) : 9;
  return SPELL_LEVELS.filter(l => l === "0" || Number(l) <= cap);
}

// The dungeon editor places characters as tokens, so it needs the list.
export function getChars(){ return chars; }

export async function ensureChars(){
  if (!loaded) await loadChars();
  return chars;
}

export async function loadChars(){
  if (loaded) return;
  loaded = true;
  try {
    const j = await (await fetch("/api/characters")).json();
    chars = j.characters || [];
  } catch (e){ chars = []; loaded = false; }
  renderCharList();
}

function visible(){
  const q = filter.trim().toLowerCase();
  return chars
    .filter(c => !q || (c.name + " " + c.klass + " " + c.species).toLowerCase().includes(q))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function miniName(key){
  if (!key) return "";
  const it = state.items.find(x => x.p === key || x.r + "/" + x.p === key);
  return it ? (it._label || it.n) : key;
}

const miniKey = it => it.r + "/" + it.p;

// Miniature preview: a real 3D view like the Inventory tab — lit, shaded with
// the model's own material, auto-rotating, and draggable to inspect. One small
// WebGL context, created on demand and torn down when the pane goes away.
let pv = null, pvToken = 0;
// if the print dialog is dismissed without an afterprint event, coming back to
// the window is enough to let the preview animate again
window.addEventListener("focus", () => { if (pv) pv.paused = false; });

function pvDispose(){
  if (!pv) return;
  cancelAnimationFrame(pv.raf);
  try { pv.controls.dispose(); } catch (e) {}
  try { pv.renderer.dispose(); pv.renderer.forceContextLoss(); } catch (e) {}
  pv = null;
}

// The preview wears the character's colour, exactly like the dungeon token.
function pvApplyTint(){
  if (!pv || !pv.mesh) return;
  const tint = draft && draft.cl;
  if (!tint){
    if (pv.baseMat) pv.mesh.material = pv.baseMat;
    return;
  }
  if (!pv.tint) pv.tint = (pv.baseMat || pv.mesh.material).clone();
  pv.tint.color.set(tint);
  pv.mesh.material = pv.tint;
}

async function drawMini(){
  const cv = $("chminiPrev");
  const sel = $("chmini");
  if (!cv || !sel) return;
  const key = draft && draft.mini;
  if (!key){ pvDispose(); return; }

  const wrap = cv.parentElement;

  // pane rebuilt => the canvas changed => the renderer is stale
  if (pv && pv.renderer.domElement !== cv) pvDispose();

  const token = ++pvToken;
  wrap.dataset.state = "loading";
  let g = null;
  try { g = await geomFor(key); } catch (e){ g = null; }
  if (token !== pvToken || !$("chminiPrev")) return;
  if (!g){ wrap.dataset.state = "failed"; return; }

  if (!pv){
    let renderer = null;
    try { renderer = new THREE.WebGLRenderer({canvas: cv, antialias: true, alpha: true}); }
    catch (e){ wrap.dataset.state = "failed"; return; }
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    const scene = new THREE.Scene();
    const cam = new THREE.PerspectiveCamera(38, 1, 0.1, 100000);
    scene.add(new THREE.AmbientLight(0xffffff, 1.15));
    const key3 = new THREE.DirectionalLight(0xffffff, 1.6);
    key3.position.set(3, 6, 4);
    scene.add(key3);
    const rim = new THREE.DirectionalLight(0x9fc6ff, 0.55);
    rim.position.set(-4, 3, -5);
    scene.add(rim);
    const controls = new OrbitControls(cam, cv);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.enablePan = false;
    controls.autoRotate = true;
    controls.autoRotateSpeed = 2.2;
    controls.minDistance = 1;
    pv = {renderer, scene, cam, controls, mesh: null, raf: 0};
  }

  const {renderer, scene, cam, controls} = pv;
  if (pv.mesh) scene.remove(pv.mesh);
  const it = state.items.find(x => x.r + "/" + x.p === key) || state.items.find(x => x.p === key);
  const mat = it ? matFor(it).clone() : new THREE.MeshLambertMaterial({color: 0xa8bccf});
  const mesh = new THREE.Mesh(g, mat);
  scene.add(mesh);
  pv.mesh = mesh;
  pv.baseMat = mat;
  pv.tint = null;
  pvApplyTint();

  const w = cv.clientWidth || 132, h = cv.clientHeight || 132;
  renderer.setSize(w, h, false);
  cam.aspect = w / h;
  cam.updateProjectionMatrix();
  g.computeBoundingBox();
  const size = g.boundingBox.getSize(new THREE.Vector3());
  const ctr = g.boundingBox.getCenter(new THREE.Vector3());
  controls.target.copy(ctr);
  const rad = Math.max(size.x, size.y, size.z) / 2 || 1;
  const dist = rad / Math.tan((cam.fov * Math.PI) / 360) * 1.5;
  cam.position.set(ctr.x + dist * 0.7, ctr.y + dist * 0.45, ctr.z + dist * 0.7);
  controls.update();
  wrap.dataset.state = "ready";

  const loop = () => {
    if (!pv || pv.renderer.domElement !== cv) return;
    // nothing to draw while the tab is hidden or a print dialog is open, but
    // keep the loop alive so the preview resumes by itself afterwards
    if (cv.offsetParent && !pv.paused){
      pv.controls.update();
      pv.renderer.render(pv.scene, pv.cam);
    }
    pv.raf = requestAnimationFrame(loop);
  };
  cancelAnimationFrame(pv.raf);
  pv.raf = requestAnimationFrame(loop);
}

function renderCharList(){
  const list = $("charList");
  if (!list) return;
  const rows = visible();
  if (!rows.length){
    list.innerHTML = `<div class="nh" style="padding:8px">${chars.length ? "nothing matches" : "no characters yet"}</div>`;
    return;
  }
  list.innerHTML = rows.map(c =>
    `<div class="ir${c.id === selId ? " on" : ""}" data-id="${esc(c.id)}">` +
    `<span class="inm">${esc(c.name)}</span>` +
    `<span class="ic">${esc([c.klass, c.level ? "lvl " + c.level : ""].filter(Boolean).join(" · "))}</span></div>`).join("");
  list.querySelectorAll(".ir").forEach(r => r.onclick = () => selectChar(r.dataset.id));
}

function selectChar(id){
  const c = chars.find(x => x.id === id);
  if (!c) return;
  selId = id;
  draft = JSON.parse(JSON.stringify(c));
  renderCharList();
  renderCharPane();
}

export function newChar(){
  selId = null;
  draft = blank();
  renderCharList();
  renderCharPane();
  const n = $("chname");
  if (n) n.focus();
}

function abilGrid(){
  const b = profBonus(draft.level);
  return `<div id="abgrid">` + ABIL.map(a => {
    const score = draft.abilities[a] | 0;
    const m = mod(score);
    return `<div class="abcell"><label>${ABIL_LABEL[a]}</label>` +
      `<input type="number" min="1" max="40" data-ab="${a}" value="${score}">` +
      `<span class="abmod">${sign(m)}</span>` +
      `<label class="abprof"><input type="checkbox" data-save="${a}"${draft.saves.includes(a) ? " checked" : ""}> save ${sign(m + (draft.saves.includes(a) ? b : 0))}</label></div>`;
  }).join("") + `</div>`;
}

function skillsBlock(){
  const b = profBonus(draft.level);
  return `<div id="sklist">` + Object.entries(SKILLS).map(([k, a]) => {
    const rank = draft.skills[k] | 0;
    const bonus = mod(draft.abilities[a] | 0) + rank * b;
    const mark = rank === 2 ? "E" : rank === 1 ? "P" : "·";
    return `<div class="skrow${rank ? " prof" : ""}" data-sk="${k}" data-rank="${rank}">` +
      `<span class="skmark">${mark}</span>` +
      `<span class="sknm">${esc(k.replace(/-/g, " "))}</span>` +
      `<span class="skab">${a.toUpperCase()}</span>` +
      `<span class="skbon">${sign(bonus)}</span></div>`;
  }).join("") + `</div>`;
}

// Features are grouped by the sheet section they came from ("Bard Features",
// "Species Traits", "Feats", "Traits" …), each group a block of its own.
function featureGroups(){
  const map = new Map();
  for (const f of (draft.features || [])){
    const g = (f.g || "").trim();
    if (!map.has(g)) map.set(g, []);
    map.get(g).push(f);
  }
  return map;
}

function featureRow(f, idx){
  return `<div class="rep feat" data-i="${idx}">` +
    `<input type="text" data-k="features" data-i="${idx}" data-f="n" maxlength="80" value="${esc(f.n || "")}" placeholder="name">` +
    `<textarea data-k="features" data-i="${idx}" data-f="d" rows="2" maxlength="2000" placeholder="what it does">${esc(f.d || "")}</textarea>` +
    `<button class="repx" data-del="features" data-i="${idx}" title="remove">×</button></div>`;
}

function featureSections(){
  const groups = featureGroups();
  const order = [...groups.keys()].sort((a, b) => {
    if (!a) return 1;
    if (!b) return -1;
    return a.localeCompare(b);
  });
  if (!order.length){
    return `<div class="csec">features &amp; abilities</div>` +
      `<div class="reps"><button class="repadd" data-add="features" data-g="">＋ feature</button></div>`;
  }
  let i = -1;
  return order.map(g => {
    const rows = (groups.get(g) || []).map(f => { i++; return featureRow(f, i); }).join("");
    const title = g ? g.toLowerCase() : "features & abilities";
    return `<div class="csec">${esc(title)}<span>${groups.get(g).length}</span></div>` +
      `<div class="reps">${rows}<button class="repadd" data-add="features" data-g="${esc(g)}">＋ ${g ? esc(g.toLowerCase()) : "feature"}</button></div>`;
  }).join("");
}

// spell names already known to the app (saved sheets + this draft) feed the
// spell-name suggestions; there is no bundled compendium
function spellNames(){
  const set = new Set();
  for (const c of chars) for (const sp of (c.spells || [])) if (sp.n) set.add(sp.n);
  for (const sp of (draft.spells || [])) if (sp.n) set.add(sp.n);
  return [...set].sort();
}

// damage a weapon or attack spell implies; null for a custom attack
function atkInfo(name){
  const w = weaponInfo(name);
  if (w) return {d: resolveDamage(`${w.dmg} ${w.type}`, draft && draft.abilities)};
  const rec = spellBookOr().find(sp => sp.n === name && sp.atk);
  return rec ? {d: rec.dmg || ""} : null;
}

function rowsBlock(kind){
  const list = draft[kind] || [];
  const isAtk = kind === "attacks";
  const isSpell = kind === "spells";
  // The printed sheet's attack table lists weapons *and* attack cantrips, so the
  // picker offers both: official weapons plus every spell on this sheet/others.
  const atkNames = [...new Set([
    ...WEAPONS.map(w => w.name),
    ...spellBookOr().filter(sp => sp.atk).map(sp => sp.n),
    ...(draft.spells || []).map(s => s.n),
    ...(draft.attacks || []).map(a => a.n),
    ...chars.flatMap(c => (c.attacks || []).map(a => a.n)),
  ].filter(Boolean))].sort((a, b) => a.localeCompare(b));
  return `<div class="reps" id="rep-${kind}">` + list.map((r, i) => {
    const name = isSpell
      ? (r.__other
          ? `<input type="text" data-k="${kind}" data-i="${i}" data-f="n" maxlength="80" value="${esc(r.n || "")}" placeholder="spell name" autocomplete="off">`
          : (() => {
              const list = spellsFor(draft.klass, r.lvl);
              const listed = list.some(sp => sp.n === r.n);
              return `<select data-spell="${i}" class="wspell" title="spell">` +
                opt("", "— spell —", r.n || "") +
                (r.n && !listed ? opt(r.n, r.n + " (not in the list)", r.n) : "") +
                list.map(sp => opt(sp.n, String(r.lvl || "").trim() === ""
                  ? `${sp.n} (${sp.lvl === "0" ? "cantrip" : sp.lvl})` : sp.n, r.n)).join("") +
                `<option value="__other">＋ other…</option></select>`;
            })())
      : isAtk
        ? picker(`wname-${i}`, atkNames, r.n, "— weapon or spell —").replace("<select", '<select class="wsel"')
        : `<input type="text" data-k="${kind}" data-i="${i}" data-f="n" maxlength="80" value="${esc(r.n || "")}" placeholder="name">`;
    // a weapon or attack spell knows its own damage: show it as text, and only
    // ask for input on a custom attack (or after pressing ✎)
    const known = isAtk ? atkInfo(r.n) : null;
    const dmgCell = !isAtk ? null
      : (known && !r.__edit
          ? `<span class="dmgro" title="${esc(known.d || "")}">${esc(r.d || known.d || "—")}</span>` +
            `<button class="dmgx" data-editd="${i}" title="edit damage">✎</button>`
          : `<input type="text" class="wdam" data-k="${kind}" data-i="${i}" data-f="d" maxlength="80" value="${esc(r.d || "")}" placeholder="damage, e.g. 1d8 Slashing" title="damage or effect">`);
    const rest = isAtk
      ? `<input type="text" data-k="${kind}" data-i="${i}" data-f="b" maxlength="20" class="w60" value="${esc(r.b || "")}" placeholder="+5" title="attack bonus">` +
        dmgCell
      : isSpell
        ? `<select data-k="${kind}" data-i="${i}" data-f="lvl" class="w40" title="spell level">` +
            opt("", "—", r.lvl) +
            withValue(spellLevelOptions(draft.klass), r.lvl)
              .map(l => opt(l, l === "0" ? "cantrip" : l, r.lvl)).join("") + `</select>` +
          `<select data-k="${kind}" data-i="${i}" data-f="time" class="w70" title="casting time">` +
            opt("", "—", r.time || "") + withValue(CASTING_TIMES, r.time).map(v => opt(v, v, r.time)).join("") + `</select>` +
          `<select data-k="${kind}" data-i="${i}" data-f="comp" class="w80" title="components">` +
            opt("", "—", r.comp || "") + withValue(COMPONENTS, r.comp).map(v => opt(v, v, r.comp)).join("") + `</select>` +
          `<input type="text" data-k="${kind}" data-i="${i}" data-f="d" maxlength="240" value="${esc(r.d || "")}" placeholder="range · duration · source · page">`
        : `<textarea data-k="${kind}" data-i="${i}" data-f="d" rows="3" maxlength="2000" placeholder="what it does">${esc(r.d || "")}</textarea>`;
    return `<div class="rep${isAtk || isSpell ? "" : " feat"}" data-i="${i}">` +
      (isAtk ? name.replace(`id="wname-${i}"`, `id="wname-${i}" data-wpn="${i}"`) : name) +
      rest +
      `<button class="repx" data-del="${kind}" data-i="${i}" title="remove">×</button></div>`;
  }).join("") +
    `<button class="repadd" data-add="${kind}">＋ ${isAtk ? "attack" : isSpell ? "spell" : "feature"}</button></div>`;
}

function invBlock(){
  const list = draft.inv || [];
  const names = getItems();
  return `<div class="obinv" id="chinv">` + (list.length ? list.map((t, i) => {
    const isRef = typeof t !== "string";
    const it = isRef ? names.find(x => x.id === t.id) : null;
    const label = isRef ? (it ? it.name : (t.n || "(deleted item)")) : t;
    return `<div class='obinvRow${isRef ? " ref" : ""}'>` +
      `<span class='otag'>${isRef ? "item" : "text"}</span>` +
      `<span class='obinm' title="${esc(label)}">${esc(label)}</span>` +
      `<button data-inv="${i}" title="remove">×</button></div>`;
  }).join("") : `<div class='obinvNone'>nothing carried</div>`) + `</div>` +
    `<div class='obadd'><input type="text" id="chinvNew" list="chinvOpts" maxlength="120" placeholder="add text, or pick an item…" autocomplete="off" spellcheck="false">` +
    `<button id="chinvAdd">add</button></div><datalist id="chinvOpts">` +
    names.map(it => `<option value="${esc(it.name)}">${esc(it.cat)}</option>`).join("") + `</datalist>`;
}

// only actual miniatures are offered (the scanner tags them k: "mini")
function miniModels(){
  return state.items.filter(i => i.e === ".stl" && i.k === "mini");
}

function miniChoices(){
  return miniModels().map(i => i._label || i.n);
}

function renderCharPane(){
  const pane = $("charPane");
  if (!pane) return;
  if (!draft){
    pvDispose();
    pane.innerHTML = `<div class="nh">pick a character, create one, or import from DnD Beyond</div>`;
    return;
  }
  const c = draft;
  pane.innerHTML =
    `<div id="chhead"><div class="ctitle">${esc(c.name || "new character")}</div>` +
      `<div id="chrow"><button id="chsave">Save</button>` +
      `<button id="chprint" title="print a 2-page quick sheet">Print</button>` +
      `<button id="chdel"${selId ? "" : " disabled"}>Delete</button></div>` +
      `<span id="chmsg"></span></div>` +
    `<div id="chident">` +
    `<div class="cgrid">` +
      `<div class="ifield"><label>name</label><input id="chname" type="text" maxlength="120" value="${esc(c.name)}" autocomplete="off"></div>` +
      `<div class="ifield"><label>player</label><input id="chplayer" type="text" maxlength="80" value="${esc(c.player)}" autocomplete="off"></div>` +
      `<div class="ifield"><label>species</label>` + picker("chspecies", [...speciesNames(), ...LEGACY_SPECIES], c.species) + `</div>` +
      `<div class="ifield"><label>lineage</label>` + (lineagesOf(c.species).length || c.lineage
        ? picker("chlineage", lineagesOf(c.species), c.lineage)
        : `<select id="chlineage" disabled><option value="">no lineage for ${esc(c.species || "this species")}</option></select>`) + `</div>` +
      `<div class="ifield"><label>background</label>` + picker("chbackground", [...BACKGROUNDS, ...LEGACY_BACKGROUNDS], c.background) + `</div>` +
      `<div class="ifield"><label>class</label>` + picker("chklass", CLASSES.map(x => x.name), c.klass) + `</div>` +
      `<div class="ifield"><label>subclass</label>` + picker("chsubclass", subclassesOf(c.klass), c.subclass) + `</div>` +
      `<div class="ifield"><label>level</label><input id="chlevel" type="number" min="1" max="20" value="${c.level}"></div>` +
      `<div class="ifield"><label>alignment</label>` + picker("chalign", ALIGNMENTS.filter(Boolean), c.align) + `</div>` +
      `<div class="ifield"><label>colour</label><div class="obcolorRow"><input type="color" id="chcl" value="${c.cl || "#7cc4ff"}">` +
        `<button id="chclX" title="no colour">clear</button></div></div>` +
    `</div>` +
    `<div id="chminiCol">` +
      `<label>miniature</label>` +
      picker("chmini", miniChoices(), miniName(c.mini), "— no miniature —") +
      (c.mini ? `<div id="chminiPrevWrap"><canvas id="chminiPrev"></canvas></div>` : "") +
    `</div>` +
    `</div>` +
    `<div class="csec">abilities <span>prof ${sign(profBonus(c.level))}</span></div>` + abilGrid() +
    `<div class="csec">skills <span>click to cycle · P proficient · E expertise</span></div>` + skillsBlock() +
    `<div class="csec">combat</div><div class="cgrid">` +
      `<div class="ifield"><label>HP max</label><input id="chhpmax" type="number" min="0" max="9999" value="${c.hp.max}"></div>` +
      `<div class="ifield"><label>HP current</label><input id="chhpcur" type="number" min="-999" max="9999" value="${c.hp.cur}"></div>` +
      `<div class="ifield"><label>HP temp</label><input id="chhptmp" type="number" min="0" max="9999" value="${c.hp.temp}"></div>` +
      `<div class="ifield"><label>AC</label><input id="chac" type="number" min="0" max="99" value="${c.ac}"></div>` +
      `<div class="ifield"><label>speed (ft)</label><input id="chspeed" type="number" min="0" max="999" value="${c.speed}"></div>` +
      `<div class="ifield"><label>initiative</label><input id="chinit" type="number" min="-20" max="20" value="${c.init || mod(c.abilities.dex | 0)}"></div>` +
      `<div class="ifield"><label>hit dice</label>` +
        picker("chhd", HIT_DICE.map(d => `${c.level}${d}`), c.hitDice) + `</div>` +
      `<div class="ifield"><label>spell ability</label>` +
        `<select id="chspellab"><option value=""${c.spellAbility ? "" : " selected"}>—</option>` +
        ABIL.map(a => `<option value="${a}"${a === c.spellAbility ? " selected" : ""}>${ABIL_LABEL[a]}</option>`).join("") +
      `</select></div>` +
      `<div class="ifield"><label>spell slots</label><input id="chslots" type="text" maxlength="200" value="${esc(c.spellSlots)}" placeholder="1:4, 2:2"></div>` +
      `<div class="ifield"><label>gold</label><input id="chgold" type="text" maxlength="40" value="${esc(c.gold)}" placeholder="15 gp"></div>` +
    `</div>` +
    `<div class="csec">attacks</div>` + rowsBlock("attacks") +
    featureSections() +
    `<div class="csec">spells</div><datalist id="chspellOpts">` +
      spellNames().map(n => `<option value="${esc(n)}"></option>`).join("") + `</datalist>` + rowsBlock("spells") +
    `<div class="csec">inventory</div>` + invBlock() +
    `<div class="ifield"><label>notes</label><textarea id="chnotes" rows="5" maxlength="6000">${esc(c.notes)}</textarea></div>` +
    ``;

  wirePane(pane);
  // Only re-render if the fetch actually produced items: on a fresh install the
  // item library is legitimately empty, and re-rendering unconditionally looped
  // forever (the "new character" click froze the app on the hosted build).
  if (!getItems().length){
    ensureItems().then(list => {
      if (list && list.length && !pane.hidden && draft) renderCharPane();
    });
  }
  if (!spellBook) ensureSpells();
  drawMini();
}

function wirePane(pane){
  const bind = (id, fn) => { const el = $(id); if (el) fn(el); };
  const textFields = ["name", "player"];
  const mapText = {name: "name", player: "player"};
  for (const f of textFields){
    bind("ch" + f, el => el.oninput = () => { draft[mapText[f]] = el.value; titleRefresh(); });
  }
  bind("chlevel", el => el.onchange = () => {
    draft.level = Math.max(1, Math.min(20, +el.value || 1));
    const die = hitDieOf(draft.klass) || (draft.hitDice || "").replace(/^\d+/, "");
    if (die) draft.hitDice = draft.level + die;
    renderCharPane();
  });
  bind("chalign", el => el.onchange = () => { draft.align = el.value; });
  bind("chhd", el => el.onchange = () => { draft.hitDice = el.value; });

  // official pickers that gate other fields
  bind("chspecies", el => el.onchange = () => {
    draft.species = el.value;
    const ok = lineagesOf(draft.species);
    if (draft.lineage && !ok.includes(draft.lineage)) draft.lineage = "";
    renderCharPane();
  });
  bind("chlineage", el => el.onchange = () => { draft.lineage = el.value; });
  bind("chbackground", el => el.onchange = () => { draft.background = el.value; });
  bind("chklass", el => el.onchange = () => {
    draft.klass = el.value;
    const subs = subclassesOf(draft.klass);
    if (draft.subclass && !subs.includes(draft.subclass)) draft.subclass = "";
    const die = hitDieOf(draft.klass);
    if (die) draft.hitDice = draft.level + die;
    const ab = spellAbilityOf(draft.klass);
    if (ab) draft.spellAbility = ab;
    renderCharPane();
  });
  bind("chsubclass", el => el.onchange = () => { draft.subclass = el.value; });
  bind("chslots", el => el.oninput = () => { draft.spellSlots = el.value; });
  bind("chgold", el => el.oninput = () => { draft.gold = el.value; });
  bind("chnotes", el => el.oninput = () => { draft.notes = el.value; });
  bind("chspellab", el => el.onchange = () => { draft.spellAbility = el.value; });
  bind("chac", el => el.oninput = () => { draft.ac = +el.value || 0; });
  bind("chspeed", el => el.oninput = () => { draft.speed = +el.value || 0; });
  bind("chinit", el => el.oninput = () => { draft.init = +el.value || 0; });
  bind("chhpmax", el => el.oninput = () => { draft.hp.max = +el.value || 0; });
  bind("chhpcur", el => el.oninput = () => { draft.hp.cur = +el.value || 0; });
  bind("chhptmp", el => el.oninput = () => { draft.hp.temp = +el.value || 0; });
  bind("chcl", el => el.oninput = () => { draft.cl = el.value; pvApplyTint(); });
  bind("chclX", el => el.onclick = e => { e.stopPropagation(); draft.cl = ""; renderCharPane(); });

  // mini: friendly name in the picker, model key in the sheet, preview beside it
  bind("chmini", el => el.onchange = () => {
    const t = el.value.trim();
    const hit = t && miniModels().find(i => (i._label || i.n) === t || i.p === t || miniKey(i) === t);
    draft.mini = hit ? miniKey(hit) : "";
    renderCharPane();
  });

  pane.querySelectorAll("[data-ab]").forEach(el => el.oninput = () => {
    draft.abilities[el.dataset.ab] = Math.max(1, Math.min(40, +el.value || 10));
    refreshDerived();
  });
  pane.querySelectorAll("[data-save]").forEach(el => el.onchange = () => {
    const a = el.dataset.save;
    draft.saves = el.checked ? [...new Set([...draft.saves, a])] : draft.saves.filter(x => x !== a);
    refreshDerived();
  });
  pane.querySelectorAll("[data-sk]").forEach(row => row.onclick = () => {
    const k = row.dataset.sk;
    const next = ((draft.skills[k] | 0) + 1) % 3;
    if (next) draft.skills[k] = next; else delete draft.skills[k];
    refreshDerived();
  });

  pane.querySelectorAll("[data-k]").forEach(el => {
    const kind = el.dataset.k, i = +el.dataset.i, f = el.dataset.f;
    el.oninput = el.onchange = () => { draft[kind][i][f] = el.value; };
  });
  // spell dropdown: class+level filtered; fills time/components/range/duration
  pane.querySelectorAll("[data-spell]").forEach(el => el.onchange = () => {
    const i = +el.dataset.spell, row = draft.spells[i];
    if (el.value === "__other"){ row.__other = true; row.n = ""; renderCharPane(); return; }
    row.n = el.value;
    const rec = spellBookOr().find(sp => sp.n === el.value);
    if (rec){
      row.time = rec.time || row.time || "";
      row.comp = rec.comp || row.comp || "";
      row.d = [rec.range, rec.dur, rec.school].filter(Boolean).join(" · ").slice(0, 240) || row.d;
      if (!row.lvl) row.lvl = rec.lvl;
    }
    renderCharPane();
  });
  pane.querySelectorAll("[data-editd]").forEach(b => b.onclick = e => {
    e.stopPropagation();
    draft.attacks[+b.dataset.editd].__edit = true;
    renderCharPane();
  });
  // picking a weapon fills its damage and type, keeping any note after "·"
  pane.querySelectorAll("[data-wpn]").forEach(el => {
    el.onchange = () => {
      const i = +el.dataset.wpn, row = draft.attacks[i], w = weaponInfo(el.value);
      row.n = el.value;
      if (!w){
        // a spell used as an attack (cantrip): use its damage when known
        const rec = spellBookOr().find(sp => sp.n === el.value);
        if (rec){
          row.d = rec.dmg || row.d || "";
          if (!row.b && rec.dmg) row.b = "";
        }
      }
      if (w){
        const note = (row.d || "").includes("·") ? " · " + row.d.split("·").slice(1).join("·").trim() : "";
        row.d = resolveDamage(`${w.dmg} ${w.type}`, draft.abilities) + note;
      }
      renderCharPane();
    };
  });
  pane.querySelectorAll(".repx").forEach(b => b.onclick = e => {
    e.stopPropagation();
    draft[b.dataset.del].splice(+b.dataset.i, 1);
    renderCharPane();
  });
  pane.querySelectorAll(".repadd").forEach(b => b.onclick = e => {
    e.stopPropagation();
    const k = b.dataset.add, g = b.dataset.g || "";
    draft[k].push(k === "attacks" ? {n: "", b: "", d: ""}
      : k === "spells" ? {n: "", lvl: "", time: "", comp: "", d: ""}
      : {n: "", g, d: ""});
    renderCharPane();
  });

  const invAdd = $("chinvAdd"), invIn = $("chinvNew");
  const addInv = () => {
    const t = invIn.value.trim();
    if (!t) return;
    const hit = getItems().find(x => x.name.toLowerCase() === t.toLowerCase());
    if (!draft.inv) draft.inv = [];
    draft.inv.push(hit ? {id: hit.id, n: hit.name} : t.slice(0, 80));
    invIn.value = "";
    invAdd.textContent = "add";
    renderCharPane();
  };
  if (invIn){
    invIn.onkeydown = e => { if (e.key === "Enter"){ e.preventDefault(); addInv(); } };
    invIn.oninput = () => {
      const t = invIn.value.trim().toLowerCase();
      invAdd.textContent = (t && getItems().find(x => x.name.toLowerCase() === t)) ? "add item" : "add";
    };
  }
  if (invAdd) invAdd.onclick = e => { e.stopPropagation(); addInv(); };
  pane.querySelectorAll("[data-inv]").forEach(b => b.onclick = e => {
    e.stopPropagation();
    draft.inv.splice(+b.dataset.inv, 1);
    renderCharPane();
  });

  $("chsave").onclick = saveChar;
  $("chprint").onclick = printChar;
  if (selId) $("chdel").onclick = deleteChar;
}

function titleRefresh(){
  const t = document.querySelector("#charPane .ctitle");
  if (t) t.textContent = draft.name || "new character";
}

// Recompute the numbers that depend on scores / level without rebuilding inputs.
function refreshDerived(){
  const b = profBonus(draft.level);
  document.querySelectorAll("#charPane [data-ab]").forEach(el => {
    const a = el.dataset.ab;
    const cell = el.closest(".abcell");
    if (cell) cell.querySelector(".abmod").textContent = sign(mod(draft.abilities[a] | 0));
  });
  document.querySelectorAll("#charPane [data-save]").forEach(el => {
    const a = el.dataset.save;
    const lab = el.closest(".abprof");
    if (lab) lab.lastChild.textContent = " save " + sign(mod(draft.abilities[a] | 0) + (draft.saves.includes(a) ? b : 0));
  });
  document.querySelectorAll("#charPane [data-sk]").forEach(row => {
    const k = row.dataset.sk, rank = draft.skills[k] | 0;
    row.dataset.rank = rank;
    row.classList.toggle("prof", !!rank);
    row.querySelector(".skmark").textContent = rank === 2 ? "E" : rank === 1 ? "P" : "·";
    row.querySelector(".skbon").textContent = sign(mod(draft.abilities[SKILLS[k]] | 0) + rank * b);
  });
  const prof = document.querySelector("#charPane .csec span");
  if (prof && prof.textContent.startsWith("prof")) prof.textContent = "prof " + sign(b);
}

// what is on screen (including unsaved tweaks) is what gets printed
function printChar(){
  if (!draft) return;
  if (!draft.name.trim()){
    const m = $("chmsg");
    if (m) m.textContent = "name the character before printing";
    $("chname") && $("chname").focus();
    return;
  }
  // a live WebGL canvas behind the print preview can wedge the GPU process
  if (pv) pv.paused = true;
  const ok = printSheet(draft, {spells: spellBookOr(), onDone: () => { if (pv) pv.paused = false; }});
  if (!ok){
    if (pv) pv.paused = false;
    const m = $("chmsg");
    if (m) m.textContent = "could not open the print view";
  }
}

async function saveChar(){
  const msg = $("chmsg");
  if (!draft.name.trim()){ msg.textContent = "name required"; $("chname").focus(); return; }
  msg.textContent = "saving…";
  try {
    const r = await fetch("/api/characters", {
      method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(draft),
    });
    if (!r.ok) throw new Error();
    const saved = (await r.json()).character;
    const i = chars.findIndex(x => x.id === saved.id);
    if (i >= 0) chars[i] = saved; else chars.push(saved);
    selId = saved.id;
    draft = JSON.parse(JSON.stringify(saved));
    msg.textContent = "saved";
    setTimeout(() => { if ($("chmsg") === msg) msg.textContent = ""; }, 1200);
    renderCharList();
  } catch (e){ msg.textContent = "save failed"; }
}

async function deleteChar(){
  if (!selId || !confirm("Delete this character?")) return;
  try {
    const r = await fetch("/api/characters/" + encodeURIComponent(selId), {method: "DELETE"});
    if (!r.ok) throw new Error();
    chars = chars.filter(x => x.id !== selId);
    selId = null;
    draft = null;
    renderCharList();
    renderCharPane();
  } catch (e){ const m = $("chmsg"); if (m) m.textContent = "delete failed"; }
}

function mergeSheet(sheet){
  const d = blank();
  for (const k of Object.keys(sheet || {})){
    if (k === "abilities") Object.assign(d.abilities, sheet.abilities || {});
    else if (k === "skills") d.skills = Object.assign({}, sheet.skills || {});
    else if (k === "saves") d.saves = [...(sheet.saves || [])];
    else if (Array.isArray(sheet[k])) d[k] = JSON.parse(JSON.stringify(sheet[k]));
    else if (sheet[k] !== undefined) d[k] = sheet[k];
  }
  d.id = "";
  return d;
}

// DnD Beyond PDF export: read the text layer, map it, then let the DM review.
export async function importPdf(file){
  const msg = $("chmsg");
  if (!file) return;
  if (msg) msg.textContent = "reading pdf…";
  try {
    const buf = await file.arrayBuffer();
    // Preferred: the sheet is a fillable form -> read the values directly.
    let sheet = null, found = [];
    const {fields, pos} = await extractFields(buf);
    const nFields = Object.keys(fields || {}).length;
    if (nFields){
      const r = sheetFromFields(fields, pos);
      const core = ["name", "klass", "species", "background"]
        .some(k => r.sheet[k]) || Object.keys(r.sheet.abilities || {}).length > 0;
      if (core){ sheet = r.sheet; found = r.found; }
    }
    if (!sheet){
      const lines = await extractLines(buf);
      if (!lines.length) throw new Error("no form fields or text in that PDF (scanned image?)");
      const r = sheetFromLines(lines);
      sheet = r.sheet;
      found = r.found;
      // the scrape only found the printed labels: keep a blank sheet rather
      // than a page full of "CHARACTER NAME SPECIES …"
      if (r.labelJunk || looksLikeLabel(sheet.name)){
        sheet.name = "";
        sheet.features = (sheet.features || []).filter(f => !looksLikeLabel(f.n));
        sheet.inv = (sheet.inv || []).filter(x => typeof x !== "string" || !looksLikeLabel(x));
        sheet.attacks = [];
        sheet.spells = [];
        found = [];
        if (msg) msg.textContent = "that PDF has no form fields — open it in a viewer that saves them, or fill the sheet by hand";
      }
    }
    draft = mergeSheet(sheet);
    selId = null;
    renderCharList();
    renderCharPane();
    const m = $("chmsg");
    if (m) m.textContent = (found.length
      ? "imported " + found.length + " fields (" + found.slice(0, 8).join(", ") + ") — review, then Save"
      : "nothing recognisable in that PDF — fill it in by hand").slice(0, 200);
  } catch (e){
    const raw = String(e && e.message || e);
    const m = $("chmsg");
    if (m) m.textContent = /import|module|fetch/i.test(raw) && /pdf/i.test(raw)
      ? "could not load the PDF reader (pdf.js from the CDN) — check the connection"
      : (raw.length > 160 ? raw.slice(0, 160) : raw);
  }
}

// Older path: paste the character-service JSON, or give the sheet URL.
export async function importChar(){
  const msg = $("chmsg");
  const input = prompt("DnD Beyond character URL (https://www.dndbeyond.com/characters/1234567)\nor paste the character JSON:", "");
  if (!input) return;
  if (msg) msg.textContent = "importing…";
  try {
    const body = input.trim().startsWith("{") ? {json: JSON.parse(input)} : {url: input.trim()};
    const r = await fetch("/api/characters/import", {
      method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(body),
    });
    const j = await r.json();
    if (!r.ok || !j.character) throw new Error(j.error || "import failed");
    draft = j.character;
    draft.id = "";
    selId = null;
    renderCharList();
    renderCharPane();
    if (msg) msg.textContent = "imported — review, then Save";
  } catch (e){
    if (msg) msg.textContent = String(e.message || e).slice(0, 120);
  }
}

export function refreshCharFilters(){
  const q = $("charQ");
  if (q) q.oninput = () => { filter = q.value; renderCharList(); };
  const n = $("charNew");
  if (n) n.onclick = newChar;
  const pdf = $("chpdf");
  const im = $("charImport");
  if (im && pdf) im.onclick = () => { pdf.value = ""; pdf.click(); };
  if (pdf) pdf.onchange = () => { const f = pdf.files && pdf.files[0]; if (f) importPdf(f); };
  const js = $("charJson");
  if (js) js.onclick = importChar;
}
