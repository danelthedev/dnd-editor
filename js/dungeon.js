// Dungeon designer: grid painting, ghost, clips, needs, undo, persistence.
// NOTE: dungeon <-> library is a deliberate two-way import (deferred calls only).
import * as THREE from 'three';
import { DU, DGRID, HU, HGRID, LOCK_TAGS, TILEISH } from './config.js';
import { $, key2rc, covers, cellPos, rotFP } from './util.js';
import { state, inv, setSel, dItem, invKey, sel } from './state.js';
import { scene, camera, ctl, grid, renderer, clearMesh, geomFor, geomCache, geomReady, fpCells, matFor, kindColor, modelScale, tickHooks } from './three-view.js';
import { isStandee } from './items.js';
import { pick, updateMeta, render } from './library.js';
import { apiListDungeons, apiGetDungeon, apiSaveDungeon, apiDeleteDungeon } from './api.js';

const tileTops = new Map();

const _sray = new THREE.Raycaster();

const _sdown = new THREE.Vector3(0, -1, 0);

const _sorg = new THREE.Vector3();

function tileCellMap(){
  // cell -> tile placement, for tiles only (standees do not support anything)
  const map = new Map();
  if (!dcur) return map;
  for (const [k, pl] of Object.entries(dcur.cells)){
    const it = dItem(pl.k);
    if (isStandee(it)) continue;
    const [x, z] = key2rc(k);
    const fp = rotFP(it ? fpCells(it, pl.k) : [2, 2], pl.r);
    for (const c of covers(x, z, fp)) if (!map.has(c)) map.set(c, k);
  }
  return map;
}

function supportInfo(x, z, fp){
  let best = -1, worst = -1;
  if (dcur && dgrp){
    dgrp.updateMatrixWorld(true);
    const tiles = dgrp.children.filter(m => m.userData.tile);
    if (tiles.length){
      for (const [ox, oz] of [[0.5, 0.5], [0.15, 0.15], [0.85, 0.15], [0.15, 0.85], [0.85, 0.85]]){
        _sorg.set((x + fp[0] * ox - HGRID / 2) * HU, 5000, (z + fp[1] * oz - HGRID / 2) * HU);
        _sray.set(_sorg, _sdown);
        const hits = _sray.intersectObjects(tiles, false);
        if (hits.length){
          const h = hits[0].point.y;
          if (best < 0 || h < best) best = h;
          if (worst < 0 || h > worst) worst = h;
        }
      }
    }
  }
  if (best >= 0) return {s: Math.max(0, best), spread: worst - best};

  // Fallback for when nothing is rendered yet (fast clicking, or just after a
  // load): every cell under the footprint must sit on a tile. This is what makes
  // "paint a floor then immediately drop a barrel on it" work.
  const cells = covers(x, z, fp);
  const map = tileCellMap();
  let covered = 0;
  for (const c of cells) if (map.has(c)) covered++;
  if (covered === cells.length) return {s: 8, spread: 0};
  return {s: 0, spread: 0};
}

function supportAt(x, z, fp){ return supportInfo(x, z, fp).s; }

let dungeons = [], dcur = null, brush = null, drot = 0, dirty = false;

let undoStack = [], redoStack = [];

// Load a layout produced elsewhere (the AI generator) as an unsaved board.
export function loadGenerated(layout){
  const cells = layout.cells || {};
  const standees = layout.standees || [];
  dcur = {
    id: null,
    name: layout.name || "AI dungeon",
    cells: {},
    standees: [],
  };
  for (const [k, v] of Object.entries(cells)){
    if (!v || typeof v.k !== "string") continue;
    dcur.cells[k] = {k: v.k, r: v.r || 0};
  }
  for (const s2 of standees){
    if (!s2 || typeof s2.k !== "string") continue;
    dcur.standees.push({k: s2.k, r: s2.r || 0, x: s2.x | 0, z: s2.z | 0});
  }
  undoStack.length = 0;
  redoStack.length = 0;
  selection = [];
  $("dname").value = dcur.name;
  dirty = true;
  $("dsave").textContent = "Save ●";
  renderDungeon();
  focusOnContent();
  return {cells: Object.keys(dcur.cells).length, standees: dcur.standees.length};
}

// What the AI needs to see to modify the open board.
export function currentLayout(){
  if (!dcur) return null;
  return {
    name: dcur.name || "",
    cells: dcur.cells,
    standees: (dcur.standees || []).map(s => ({k: s.k, r: s.r || 0, x: s.x, z: s.z})),
  };
}

export function snapDungeon(){ return JSON.stringify({cells: dcur.cells, standees: dcur.standees || []}); }

function pushHistory(){
  if (!dcur) return;
  undoStack.push(snapDungeon());
  if (undoStack.length > 100) undoStack.shift();
  redoStack.length = 0;
}

function restoreDungeon(s){
  const d = JSON.parse(s);
  dcur.cells = d.cells || {};
  dcur.standees = d.standees || [];
  markDirty(); renderDungeon();
}

export function undoDungeon(){
  if (!dcur || !undoStack.length) return;
  redoStack.push(snapDungeon());
  restoreDungeon(undoStack.pop());
}

export function redoDungeon(){
  if (!dcur || !redoStack.length) return;
  undoStack.push(snapDungeon());
  restoreDungeon(redoStack.pop());
}

let dgrp = null, dgrid = null, dbounds = null, ghostBox = null, ghostMesh = null, hoverBox = null, dLoaded = false, hoverCell = null, dToken = 0;
// placement object -> mesh, so a drag can move existing meshes instead of
// rebuilding the whole scene on every pointer event.
const dmesh = new Map();
const unitBox = new THREE.BoxGeometry(1, 1, 1);

// The visible grid is 8x the buildable board and re-centres on the camera every
// frame (snapped to half-cell steps), so its edges never enter view: it reads as
// infinite. The real buildable area is drawn as an outline instead.
const GRID_CELLS = HGRID * 8;

export function dungeonGrid(){ return dgrid; }

function buildGrid(){
  dgrid = new THREE.Group();
  const minor = new THREE.GridHelper(GRID_CELLS * HU, GRID_CELLS, 0x232b36, 0x232b36);
  const major = new THREE.GridHelper(GRID_CELLS * HU, GRID_CELLS / 2, 0x33414f, 0x33414f);
  major.position.y = 0.2;
  dgrid.add(minor, major);

  const half = HGRID * HU / 2;
  const pts = [
    -half, 0.4, -half, half, 0.4, -half,
    half, 0.4, -half, half, 0.4, half,
    half, 0.4, half, -half, 0.4, half,
    -half, 0.4, half, -half, 0.4, -half,
  ];
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
  dbounds = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({
    color: 0x7cc4ff, transparent: true, opacity: 0.5 }));
  dbounds.visible = false;
  scene.add(dbounds);

  dgrid.visible = false;
  scene.add(dgrid);
  tickHooks.push(() => {
    if (!dgrid || !dgrid.visible) return;
    dgrid.position.x = Math.round(ctl.target.x / HU) * HU;
    dgrid.position.z = Math.round(ctl.target.z / HU) * HU;
  });
}

export const CLIP_KEY = "tiles/bases/clips/OpenLOCK_Clip_v5.4.stl";

export let showClips = true;

export const clipMeshes = [];

const hoverBoxMat = new THREE.MeshBasicMaterial({color: 0xffffff, wireframe: true, transparent: true, opacity: 0.8});

const clipGeo = new THREE.OctahedronGeometry(7);

const clipMat = new THREE.MeshBasicMaterial({color: 0xffb020, transparent: true, opacity: 0.9, depthTest: false});

const ghostBoxMat = new THREE.MeshBasicMaterial({color: 0x7cc4ff, transparent: true, opacity: 0.35, depthWrite: false});

const ghostMeshMat = new THREE.MeshStandardMaterial({color: 0x9fb4cc, transparent: true, opacity: 0.55, depthWrite: false});

// Clip markers depend on the whole layout, so they are rebuilt on their own.
function refreshClips(){
  if (!dgrp || !dcur){ clipMeshes.length = 0; return; }
  for (const m of clipMeshes) dgrp.remove(m);
  clipMeshes.length = 0;
  const {spots} = dungeonStats();
  const cg = geomReady.get(CLIP_KEY);
  let clipLong = "x";
  if (cg){
    cg.computeBoundingBox();
    const csz = cg.boundingBox.getSize(new THREE.Vector3());
    clipLong = csz.x >= csz.z ? "x" : "z";
  }
  const cgeo = cg || clipGeo;
  for (const s of spots){
    const m = new THREE.Mesh(cgeo, clipMat);
    m.position.set(s.x, 4, s.z);
    if (cg && s.nd !== clipLong) m.rotation.y = Math.PI / 2;
    m.renderOrder = 999;
    m.visible = showClips;
    dgrp.add(m);
    clipMeshes.push(m);
  }
}

// Add one placement's mesh without touching the rest of the scene.
async function addPieceMesh(pl, x, z){
  if (!dgrp) return;
  const it = dItem(pl.k);
  const fp = rotFP(it ? fpCells(it, pl.k) : [2, 2], pl.r || 0);
  const [wx, wz] = cellPos(x, z, fp);
  if (!it || (it.e !== ".stl" && it.r !== "custom")){
    const m = new THREE.Mesh(new THREE.BoxGeometry(fp[0] * HU, 8, fp[1] * HU),
      new THREE.MeshBasicMaterial({color: 0xff5c5c, wireframe: true}));
    m.position.set(wx, 4, wz);
    m.userData.pl = pl;
    dmesh.set(pl, m);
    dgrp.add(m);
    return;
  }
  const g = await geomFor(pl.k);
  if (!g || !dgrp || !dcur) return;
  if (dmesh.has(pl)) return;              // a full render got there first
  const m = new THREE.Mesh(g, matFor(it));
  m.rotation.y = -(pl.r || 0) * Math.PI / 180;
  m.scale.setScalar(isStandee(it) ? modelScale(pl.k) : 1);
  let py = 0;
  if (isStandee(it)) py = supportAt(x, z, fp);
  else { g.computeBoundingBox(); tileTops.set(x + "," + z, g.boundingBox.max.y); m.userData.tile = true; }
  m.position.set(wx, py, wz);
  m.userData.pl = pl;
  dmesh.set(pl, m);
  dgrp.add(m);
}

function removePieceMesh(pl){
  const m = dmesh.get(pl);
  if (!m) return;
  dgrp.remove(m);
  dmesh.delete(pl);
}

export async function renderDungeon(){
  const t = ++dToken;
  if (!dgrp){ dgrp = new THREE.Group(); scene.add(dgrp); }
  dgrp.clear();
  tileTops.clear();
  if (!dcur){ renderNeeds(); return; }
  primeGeometry(CLIP_KEY);
  const jobs = [];
  for (const [k, pl] of Object.entries(dcur.cells)){
    const [x, z] = key2rc(k);
    const it = dItem(pl.k);
    const fp = rotFP(it ? fpCells(it, pl.k) : [2, 2], pl.r);
    const [wx, wz] = cellPos(x, z, fp);
    if (!it || (it.e !== ".stl" && it.r !== "custom")){
      const m = new THREE.Mesh(new THREE.BoxGeometry(fp[0] * HU, 8, fp[1] * HU),
        new THREE.MeshBasicMaterial({color: 0xff5c5c, wireframe: true}));
      m.position.set(wx, 4, wz); m.userData.tile = true; dgrp.add(m); continue;
    }
    jobs.push(geomFor(pl.k).then(g => ({g, pl, x, z})));
  }
  for (const s of (dcur.standees || [])){
    const it = dItem(s.k);
    const fp = rotFP(it ? fpCells(it, s.k) : [2, 2], s.r);
    const [wx, wz] = cellPos(s.x, s.z, fp);
    if (!it || it.e !== ".stl"){
      const m = new THREE.Mesh(new THREE.BoxGeometry(fp[0] * HU, 8, fp[1] * HU),
        new THREE.MeshBasicMaterial({color: 0xff5c5c, wireframe: true}));
      m.position.set(wx, supportAt(s.x, s.z, fp) + 4, wz); dgrp.add(m); continue;
    }
    jobs.push(geomFor(s.k).then(g => ({g, pl: s, x: s.x, z: s.z})));
  }
  const built = await Promise.all(jobs);
  if (t !== dToken) return;
  dmesh.clear();
  tileTops.clear();
  for (const {g, pl, x, z} of built){
    if (!g) continue;
    const ti = dItem(pl.k);
    if (!ti || isStandee(ti)) continue;
    g.computeBoundingBox();
    tileTops.set(x + "," + z, g.boundingBox.max.y);
  }
  for (const {g, pl, x, z} of built){
    const it = dItem(pl.k);
    if (!it) continue;
    const fp = rotFP(fpCells(it, pl.k), pl.r);
    const [wx, wz] = cellPos(x, z, fp);
    if (!g){
        const m = new THREE.Mesh(new THREE.BoxGeometry(fp[0] * HU, 8, fp[1] * HU),
        new THREE.MeshBasicMaterial({color: 0xff5c5c, wireframe: true}));
      m.position.set(wx, isStandee(it) ? supportAt(x, z, fp) + 4 : 4, wz);
      if (!isStandee(it)) m.userData.tile = true;
      dgrp.add(m); continue;
    }
    const m = new THREE.Mesh(g, matFor(it));
    m.rotation.y = -pl.r * Math.PI / 180;
    const sc = isStandee(it) ? modelScale(pl.k) : 1;
    m.scale.setScalar(sc);
    let py = 0;
    if (isStandee(it)) py = supportAt(x, z, fp);
    else { g.computeBoundingBox(); tileTops.set(x + "," + z, g.boundingBox.max.y); m.userData.tile = true; }
    m.position.set(wx, py, wz);
    m.userData.pl = pl;
    dmesh.set(pl, m);
    dgrp.add(m);
  }
  refreshClips();
  renderNeeds();
  updateSelection();
  paintSelectionRows();
}

function joinable(it){
  if (!it) return false;
  if (it.t.includes("openlock")) return true;
  if (!TILEISH.includes(it.k)) return false;
  return !it.t.some(t => LOCK_TAGS.includes(t));
}

export function dungeonStats(){
  const need = new Map(), occ = new Map();
  for (const [k, pl] of Object.entries(dcur ? dcur.cells : {})){
    need.set(pl.k, (need.get(pl.k) || 0) + 1);
    const it = dItem(pl.k);
    if (!isStandee(it)){
      const fp = rotFP(it ? fpCells(it, pl.k) : [2, 2], pl.r);
      const [x, z] = key2rc(k);
      for (const c of covers(x, z, fp)) if (!occ.has(c)) occ.set(c, {pl, it, ak: k});
    }
  }
  for (const s of (dcur ? dcur.standees : []) || []) need.set(s.k, (need.get(s.k) || 0) + 1);
  const pairMid = new Map();
  for (const [c, a] of occ){
    const [x, z] = key2rc(c);
    for (const [nk, nrm] of [[(x + 1) + "," + z, "x"], [x + "," + (z + 1), "z"]]){
      const b = occ.get(nk);
      if (!b || b.ak === a.ak) continue;
      if (!joinable(a.it) || !joinable(b.it)) continue;
      const id = a.ak < b.ak ? a.ak + "|" + b.ak : b.ak + "|" + a.ak;
      const [nx, nz] = key2rc(nk);
      const mx = (x + nx + 1) / 2, mz = (z + nz + 1) / 2;
      const s = pairMid.get(id);
      if (s){ s.sx += mx; s.sz += mz; s.n++; }
      else pairMid.set(id, {sx: mx, sz: mz, n: 1, nd: nrm});
    }
  }
  let clips = 0;
  const spots = [];
  for (const [id, s] of pairMid){
    const [a, b] = id.split("|");
    spots.push({x: (s.sx / s.n - HGRID / 2) * HU, z: (s.sz / s.n - HGRID / 2) * HU, a, b, nd: s.nd});
    clips++;
  }
  return {need, clips, spots};
}

// ---------- outliner (right sidebar) ----------
// Rows are individual placements, so the card and the map address the same
// thing. Pieces live in user-made groups, which can nest.
let needsPills = {Tiles: true, Minis: true, Props: true};
let needsGroups = [{id: "all", name: "Pieces", parent: null, keys: []}];
let needsCollapsed = new Set();
let hoveringPid = null;
let dragPids = [];
const PREFS = "dndedit:needs";

try {
  const saved = JSON.parse(localStorage.getItem(PREFS) || "{}");
  if (saved.pills) needsPills = Object.assign(needsPills, saved.pills);
  if (Array.isArray(saved.collapsed)) needsCollapsed = new Set(saved.collapsed);
  if (Array.isArray(saved.groups) && saved.groups.length){
    const gs = saved.groups
      .filter(g => g && typeof g.id === "string" && typeof g.name === "string")
      .map(g => ({
        id: g.id, name: g.name,
        parent: typeof g.parent === "string" ? g.parent : null,
        keys: Array.isArray(g.keys) ? g.keys.filter(k => typeof k === "string") : [],
      }));
    if (gs.length){ needsGroups = gs; }
  }
  // drop dangling parents (a deleted ancestor would orphan the subtree)
  const ids = new Set(needsGroups.map(g => g.id));
  for (const g of needsGroups) if (g.parent && !ids.has(g.parent)) g.parent = null;
} catch (e) {}
function savePrefs(){
  try {
    localStorage.setItem(PREFS, JSON.stringify({
      pills: needsPills, collapsed: [...needsCollapsed],
      groups: needsGroups.map(g => ({id: g.id, name: g.name, parent: g.parent, keys: g.keys})),
    }));
  } catch (e) {}
}

function kindGroup(it){
  if (!it) return "Tiles";
  if (it.k === "mini") return "Minis";
  return isStandee(it) ? "Props" : "Tiles";
}

// Placements carry a small sticky id so groups (and the card) keep pointing at
// the same piece through moves, rotations, undo and saving.
let pidSeq = 0;
function pidOf(pl){
  if (!pl) return null;
  if (typeof pl._id !== "string" || !pl._id) pl._id = "p" + (++pidSeq).toString(36) + Math.random().toString(36).slice(2, 5);
  return pl._id;
}

function placementRows(){
  const rows = [];
  if (!dcur) return rows;
  const need = new Map();      // model key -> how many times it is used
  const push = (pl, x, z) => {
    const it = dItem(pl.k);
    const k = pl.k;
    need.set(k, (need.get(k) || 0) + 1);
    rows.push({
      pid: pidOf(pl), pl, k, it, x, z,
      kind: kindGroup(it),
      label: it ? (it._label || it.n) : pl.k + " (missing file)",
      miss: false,
    });
  };
  for (const [k, pl] of Object.entries(dcur.cells)){
    if (isStandee(dItem(pl.k))) continue;   // props never live in the grid
    const [x, z] = key2rc(k);
    push(pl, x, z);
  }
  for (const s of (dcur.standees || [])) push(s, s.x, s.z);

  // an instance is "missing" once the models before it exhaust the inventory
  const seen = new Map();
  for (const r of rows){
    const i = seen.get(r.k) || 0;
    seen.set(r.k, i + 1);
    r.miss = i >= (inv[r.k] | 0);
    r.n = need.get(r.k);
  }
  rows.sort((a, b) => (b.miss - a.miss) || a.label.localeCompare(b.label) || (a.x - b.x) || (a.z - b.z));
  return rows;
}

function groupOfPid(pid){
  for (const g of needsGroups) if (g.keys.includes(pid)) return g.id;
  return needsGroups[0].id;
}

function movePidsToGroup(pids, id){
  const target = needsGroups.find(g => g.id === id);
  if (!target || !pids.length) return false;
  const set = new Set(pids);
  for (const g of needsGroups) g.keys = g.keys.filter(k => !set.has(k));
  if (id !== needsGroups[0].id) target.keys.push(...pids);
  needsCollapsed.delete(id);
  savePrefs();
  renderNeeds();
  return true;
}

function addNeedsGroup(name, parent){
  const id = "g" + Date.now().toString(36) + Math.random().toString(36).slice(2, 4);
  const siblings = needsGroups.filter(g => (g.parent || null) === (parent || null)).length;
  needsGroups.push({id, name: name || "Group " + (siblings + 1), parent: parent || null, keys: []});
  if (parent) needsCollapsed.delete(parent);
  savePrefs();
  renderNeeds();
  return id;
}

function renameNeedsGroup(id, name){
  const g = needsGroups.find(x => x.id === id);
  if (!g || !name) return false;
  g.name = String(name).slice(0, 40);
  savePrefs();
  renderNeeds();
  return true;
}

function removeNeedsGroup(id){
  const i = needsGroups.findIndex(g => g.id === id);
  if (i < 0) return false;
  const gone = needsGroups[i];
  // children climb to the deleted group's parent, pieces fall back home
  for (const g of needsGroups) if (g.parent === id) g.parent = gone.parent;
  needsGroups.splice(i, 1);
  if (!needsGroups.length) needsGroups.push({id: "all", name: "Pieces", parent: null, keys: []});
  const home = needsGroups[0];
  for (const k of gone.keys) if (!home.keys.includes(k)) home.keys.push(k);
  needsCollapsed.delete(id);
  savePrefs();
  renderNeeds();
  return true;
}

function selectedPids(){
  const out = new Set();
  for (const e of selection){
    const pid = e.kind === "tile" ? pidOf(dcur.cells[e.key]) : pidOf(e.ref);
    if (pid) out.add(pid);
  }
  return out;
}

function paintSelectionRows(){
  const el = $("needs");
  if (!el || !el.querySelectorAll) return;
  const sel = dcur ? selectedPids() : new Set();
  el.querySelectorAll(".nr").forEach(d => {
    d.classList.toggle("on", sel.has(d.dataset.pid));
    d.classList.toggle("hover", d.dataset.pid === hoveringPid);
  });
}

// Called when the map selection changes: mark the rows and bring the first into view.
export function revealSelection(){
  if (state.tab !== "dungeon") return;
  paintSelectionRows();
  const el = $("needs");
  if (!el || !el.querySelector) return;
  const sel = dcur ? selectedPids() : new Set();
  const first = [...sel][0];
  if (!first) return;
  let row = el.querySelector(`.nr[data-pid="${CSS.escape(first)}"]`);
  if (!row){
    // the row is hidden inside a collapsed group: open its ancestors and redraw
    let gid = groupOfPid(first);
    let guard = 0;
    while (gid && guard++ < 20){
      needsCollapsed.delete(gid);
      const g = needsGroups.find(x => x.id === gid);
      gid = g ? g.parent : null;
    }
    renderNeeds();
    row = el.querySelector(`.nr[data-pid="${CSS.escape(first)}"]`);
    if (!row) return;
  }
  row.scrollIntoView({block: "nearest"});
}

// Hovering a piece on the map marks its row here.
export function hoverNeeds(pid){
  if (hoveringPid === pid) return;
  hoveringPid = pid || null;
  if (state.tab !== "dungeon") return;
  paintSelectionRows();
}

const escHTML = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");

let rowOrder = [];
let anchorPid = null;

function renderGroup(g, rows, depth, out){
  const kids = needsGroups.filter(x => x.parent === g.id);
  const mine = rows.filter(r => groupOfPid(r.pid) === g.id);
  const deep = (gid) => {
    // pieces filed in any descendant group
    const ids = [gid];
    for (let i = 0; i < ids.length; i++) for (const x of needsGroups) if (x.parent === ids[i]) ids.push(x.id);
    return rows.filter(r => ids.includes(groupOfPid(r.pid))).length;
  };
  const total = mine.length + kids.reduce((a, k) => a + deep(k.id), 0);
  const missN = rows.filter(r => groupOfPid(r.pid) === g.id && r.miss).length;
  const shut = needsCollapsed.has(g.id);
  const pad = 6 + depth * 12;
  out.push(
    `<div class='nfolder${shut ? " collapsed" : ""}' data-folder="${g.id}">` +
    `<div class='nf' data-g='${g.id}' style='padding-left:${pad}px'>` +
      `<span class='ncaret'>${shut ? "▸" : "▾"}</span>` +
      `<span class='nfn' title="double-click to rename">${escHTML(g.name)}</span>` +
      `<span class='ngc'>${total}</span>` +
      `<span class='ngsub' data-sub='${g.id}' title="new sub-group">+</span>` +
      (needsGroups.length > 1 ? `<span class='ngx' data-del='${g.id}' title="delete group">×</span>` : "") +
    `</div>`
  );
  for (const r of mine){
    rowOrder.push(r.pid);
    out.push(
      `<div class='nr${r.miss ? " missrow" : ""}' data-pid="${escHTML(r.pid)}" draggable='true' ` +
      `title="${escHTML(r.k)}">` +
        `<span class='nm2'>${escHTML(r.label)}</span>` +
      `</div>`);
  }
  if (!mine.length && !kids.length) out.push(`<div class='nh'>drag pieces here</div>`);
  if (!shut) for (const k of kids) renderGroup(k, rows, depth + 1, out);
  out.push(`</div>`);
}

export function renderNeeds(){
  const el = $("needs");
  if (!dcur || (!Object.keys(dcur.cells).length && !(dcur.standees || []).length)){
    $("needsWin").hidden = true;
    $("clipTog").hidden = true;
    renderPrint([]); return;
  }
  $("needsWin").hidden = false;
  $("clipTog").hidden = false;
  $("clipTog").classList.toggle("off", !showClips);
  document.dispatchEvent(new CustomEvent("dnd:layout"));
  const rows = placementRows();

  const pills = `<button class='npill ncol' id='ngCol' title="collapse panel">»</button>` +
    ["Tiles", "Minis", "Props"].map(c => {
    const n = rows.filter(r => r.kind === c).length;
    return `<button class='npill${needsPills[c] ? " on" : ""}' data-cat="${c}">${c}` +
      `<span class='npc'>${n}</span></button>`;
  }).join("") + `<button class='npill nadd' id='ngAdd' title="new group">+</button>`;

  const visible = rows.filter(r => needsPills[r.kind]);
  rowOrder = [];
  const roots = needsGroups.filter(g => !g.parent || !needsGroups.some(x => x.id === g.parent));
  const out = [];
  for (const g of roots) renderGroup(g, visible, 0, out);
  const body = out.join("") || "<div class='nh'>nothing shown</div>";
  el.innerHTML = `<div id='npills'>${pills}</div>` + body;

  el.querySelectorAll(".npill[data-cat]").forEach(b => b.onclick = e => {
    e.stopPropagation();
    toggleNeedsCat(b.dataset.cat);
  });
  const add = el.querySelector("#ngAdd");
  if (add) add.onclick = e => { e.stopPropagation(); addNeedsGroup(); };
  const col = el.querySelector("#ngCol");
  if (col) col.onclick = e => {
    e.stopPropagation();
    document.dispatchEvent(new CustomEvent("dnd:toggle-right"));
  };

  el.querySelectorAll(".ncaret").forEach(c => c.onclick = e => {
    e.stopPropagation();
    toggleNeedsFolder(c.closest(".nf").dataset.g);
  });
  el.querySelectorAll(".nfn").forEach(n => n.ondblclick = e => {
    e.stopPropagation();
    const g = needsGroups.find(x => x.id === n.closest(".nf").dataset.g);
    const name = g && globalThis.prompt("Group name", g.name);
    if (name && name.trim()) renameNeedsGroup(g.id, name.trim());
  });
  el.querySelectorAll(".ngsub").forEach(x => x.onclick = e => {
    e.stopPropagation();
    addNeedsGroup(null, x.dataset.sub);
  });
  el.querySelectorAll(".ngx").forEach(x => x.onclick = e => {
    e.stopPropagation();
    removeNeedsGroup(x.dataset.del);
  });
  el.querySelectorAll(".nf").forEach(h => {
    h.ondragover = e => { e.preventDefault(); h.classList.add("drop"); };
    h.ondragleave = () => h.classList.remove("drop");
    h.ondrop = e => {
      e.preventDefault();
      h.classList.remove("drop");
      let pids = [];
      try { pids = JSON.parse(e.dataTransfer.getData("text/plain") || "[]"); } catch (err) { pids = []; }
      if (pids.length) movePidsToGroup(pids, h.dataset.g);
    };
  });
  // Dragging a row near an edge of the list scrolls it, so pieces can be
  // dropped into a group that is currently off screen.
  el.ondragover = e => {
    const r = el.getBoundingClientRect();
    const edge = Math.min(60, r.height / 3);
    if (e.clientY < r.top + edge) el.scrollTop -= Math.ceil((r.top + edge - e.clientY) / 4);
    else if (e.clientY > r.bottom - edge) el.scrollTop += Math.ceil((e.clientY - (r.bottom - edge)) / 4);
    e.preventDefault();
  };
  el.ondrop = e => e.preventDefault();
  el.ondragleave = () => {
    for (const h of el.querySelectorAll(".nf")) h.classList.remove("drop");
  };

  renderPrint(rows);
  el.querySelectorAll(".nr").forEach(d => {
    d.onclick = e => {
      e.stopPropagation();
      selectPid(d.dataset.pid, !!(e.ctrlKey || e.metaKey), !!e.shiftKey);
    };
    d.ondragstart = e => {
      const sel = selectedPids();
      dragPids = sel.has(d.dataset.pid) ? [...sel] : [d.dataset.pid];
      if (e.dataTransfer){
        e.dataTransfer.setData("text/plain", JSON.stringify(dragPids));
        e.dataTransfer.effectAllowed = "move";
      }
    };
  });
  paintSelectionRows();
}

// Bottom panel: what to print, aggregated per model in three columns.
export function renderPrint(rowsIn){
  const list = $("printList");
  const bar = $("printBar");
  if (!list) return;
  const sum = $("printSum");
  const rows = rowsIn || ((dcur && (Object.keys(dcur.cells).length || (dcur.standees || []).length)) ? placementRows() : []);
  if (!rows.length){
    if (bar && state.tab === "dungeon"){ bar.hidden = true; $("rzB").hidden = true; }
    list.innerHTML = "";
    if (sum) sum.textContent = "print list";
    return;
  }
  if (bar && state.tab === "dungeon"){ bar.hidden = false; $("rzB").hidden = false; }
  const byModel = new Map();
  for (const r of rows){
    let e = byModel.get(r.k);
    if (!e){ e = {k: r.k, label: r.label, kind: r.kind, n: 0, miss: 0}; byModel.set(r.k, e); }
    e.n++;
    if (r.miss) e.miss++;
  }
  const models = [...byModel.values()];
  const totalMiss = models.reduce((a, m) => a + m.miss, 0);
  const {clips} = dungeonStats();
  if (sum) sum.textContent = `${rows.length} pcs · ${models.length} models · ${totalMiss} to print · ~${clips} clips`;

  const cols = [];
  for (const cat of ["Tiles", "Minis", "Props"]){
    const group = models.filter(m => m.kind === cat).sort((a, b) => b.miss - a.miss || a.label.localeCompare(b.label));
    const pcs = group.reduce((a, m) => a + m.n, 0);
    const miss = group.reduce((a, m) => a + m.miss, 0);
    cols.push(`<div class='ppcol' data-cat='${cat}'>` +
      `<div class='ppcat'>${cat} <span>${group.length} models · ${pcs} pcs${miss ? " · " + miss + " to print" : " · all owned"}</span></div>` +
      (group.length ? group.map(m =>
        `<div class='pprow${m.miss ? "" : " done"}'>` +
          `<span class='pn' title="${escHTML(m.k)}">${escHTML(m.label)}</span>` +
          `<span class='pq'>${m.n - m.miss}/${m.n}</span>` +
          `<span class='pm'>${m.miss ? "−" + m.miss : "ok"}</span>` +
          `<button class='popen' data-k="${escHTML(m.k)}" title="open in Bambu Studio">open</button>` +
        `</div>`).join("") : `<div class='nh'>none</div>`) +
      `</div>`);
  }
  list.innerHTML = cols.join("");
  list.querySelectorAll(".popen").forEach(b => b.onclick = e => {
    e.stopPropagation();
    const old = b.textContent;
    b.textContent = "…";
    fetch("/api/open?key=" + encodeURIComponent(b.dataset.k))
      .then(r => r.json())
      .then(j => {
        b.textContent = j.ok ? "sent" : "no slicer";
        setTimeout(() => { b.textContent = old; }, 1600);
      })
      .catch(() => { b.textContent = "failed"; setTimeout(() => { b.textContent = old; }, 1600); });
  });
}

// The card's interactions, shared by the DOM handlers and the tests.
export function toggleNeedsCat(cat){
  needsPills[cat] = !needsPills[cat];
  savePrefs();
  renderNeeds();
}

export function toggleNeedsFolder(id){
  if (needsCollapsed.has(id)) needsCollapsed.delete(id); else needsCollapsed.add(id);
  savePrefs();
  const el = $("needs");
  const folder = el.querySelector(`.nfolder[data-folder="${CSS.escape(id)}"]`);
  if (!folder) return;
  folder.classList.toggle("collapsed", needsCollapsed.has(id));
  folder.querySelector(".ncaret").textContent = needsCollapsed.has(id) ? "▸" : "▾";
}

function entryOfPid(pid){
  if (!dcur) return null;
  for (const [k, pl] of Object.entries(dcur.cells)) if (pl._id === pid) return {kind: "tile", key: k};
  const ref = (dcur.standees || []).find(s => s._id === pid);
  return ref ? {kind: "standee", ref} : null;
}

export function selectPid(pid, additive, shift){
  if (shift && anchorPid && anchorPid !== pid){
    const a = rowOrder.indexOf(anchorPid), b = rowOrder.indexOf(pid);
    if (a >= 0 && b >= 0){
      const span = rowOrder.slice(Math.min(a, b), Math.max(a, b) + 1);
      const picked = span.map(entryOfPid).filter(Boolean);
      selection = additive ? selection.concat(picked.filter(e => !selection.some(x => sameEntry(x, e)))) : picked;
      updateSelection();
      paintSelectionRows();
      revealSelection();
      return true;
    }
  }
  const entry = entryOfPid(pid);
  if (!entry) return false;
  anchorPid = pid;
  if (additive){ toggleEntry(entry); paintSelectionRows(); revealSelection(); return true; }
  selection = [entry];
  updateSelection();
  revealSelection();
  return true;
}

export const needsGroupOps = {addNeedsGroup, renameNeedsGroup, removeNeedsGroup, movePidsToGroup};

export function needsPrefs(){
  return {
    pills: Object.assign({}, needsPills),
    collapsed: [...needsCollapsed],
    groups: needsGroups.map(g => ({id: g.id, name: g.name, parent: g.parent, keys: g.keys.slice()})),
    hover: hoveringPid,
    selected: [...selectedPids()],
  };
}

let brushDeb = 0;

$("brushQ").oninput = e => {
  clearTimeout(brushDeb);
  brushDeb = setTimeout(() => { state.q = e.target.value.trim().toLowerCase(); render(); }, 150);
};

function eventCellRaw(e){
  const r = renderer.domElement.getBoundingClientRect();
  const m = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1,
    -((e.clientY - r.top) / r.height) * 2 + 1);
  const rc = new THREE.Raycaster();
  rc.setFromCamera(m, camera);
  const t = -rc.ray.origin.y / rc.ray.direction.y;
  if (!isFinite(t) || t < 0) return null;
  const p = rc.ray.origin.clone().add(rc.ray.direction.clone().multiplyScalar(t));
  return [Math.floor(p.x / HU + HGRID / 2), Math.floor(p.z / HU + HGRID / 2)];
}

function eventCell(e){
  const r = renderer.domElement.getBoundingClientRect();
  const m = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1,
    -((e.clientY - r.top) / r.height) * 2 + 1);
  const rc = new THREE.Raycaster();
  rc.setFromCamera(m, camera);
  const t = -rc.ray.origin.y / rc.ray.direction.y;
  if (!isFinite(t) || t < 0) return null;
  const p = rc.ray.origin.clone().add(rc.ray.direction.clone().multiplyScalar(t));
  const x = Math.floor(p.x / HU + HGRID / 2), z = Math.floor(p.z / HU + HGRID / 2);
  if (x < 0 || z < 0 || x >= HGRID || z >= HGRID) return null;
  return [x, z];
}

export function updateGhost(){
  if (!ghostBox){
    ghostBox = new THREE.Mesh(new THREE.BoxGeometry(DU, DU, DU), ghostBoxMat);
    ghostBox.visible = false; scene.add(ghostBox);
  }
  if (!ghostMesh){
    ghostMesh = new THREE.Mesh(new THREE.BufferGeometry(), ghostMeshMat);
    ghostMesh.visible = false; scene.add(ghostMesh);
  }
  ghostBox.visible = ghostMesh.visible = false;
  if (hoverBox) hoverBox.visible = false;
  if (state.tab !== "dungeon") return;
  if (hoverCell && dcur && brush){
  const it = dItem(brush);
  if (it && (it.e === ".stl" || it.r === "custom") && !geomCache.has(brush)) primeGeometry(brush);
  const [fx, fz] = rotFP(it ? fpCells(it, brush) : [2, 2], drot);
  const [wx, wz] = cellPos(hoverCell[0], hoverCell[1], [fx, fz]);
  const _st = it && isStandee(it);
  const ok = _st ? standeePlaceOk(hoverCell[0], hoverCell[1], [fx, fz], it) : placeOk(hoverCell[0], hoverCell[1], [fx, fz]);
  const g = geomReady.get(brush);
  if (g){
    ghostMesh.geometry = g;
    ghostMesh.rotation.y = -drot * Math.PI / 180;
    const gsc = _st ? modelScale(brush, g) : 1;
    ghostMesh.scale.setScalar(gsc);
    const gy = _st ? supportAt(hoverCell[0], hoverCell[1], [fx, fz]) : 0;
    ghostMesh.position.set(wx, gy, wz);
    ghostMeshMat.color.setHex(ok ? kindColor(it) : 0xff5c5c);
    ghostMesh.visible = true;
  } else {
    ghostBox.scale.set(fx / 2, 1, fz / 2);
    ghostBox.position.set(wx, (_st ? supportAt(hoverCell[0], hoverCell[1], [fx, fz]) : 0) + DU / 2, wz);
    ghostBoxMat.color.setHex(ok ? kindColor(it) : 0xff5c5c);
    ghostBox.visible = true;
  }
  }
  if (!hoverBox){
    hoverBox = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), hoverBoxMat);
    hoverBox.visible = false; scene.add(hoverBox);
  }
  hoverBox.visible = false;
  if (hoverCell && dcur){
    const hit = findPlacementAt(hoverCell[0], hoverCell[1]);
    if (hit){
      const [hx, hz] = cellPos(hit.ax, hit.az, hit.fp);
      let base = 0, top = 8;
      if (isStandee(hit.it)){
        base = supportAt(hit.ax, hit.az, hit.fp);
        const hg = geomReady.get(hit.pl.k);
        if (hg){ hg.computeBoundingBox(); top = base + (hg.boundingBox.max.y - hg.boundingBox.min.y) * modelScale(hit.pl.k, hg); }
        else top = base + 8;
      } else top = tileTops.get(hit.ax + "," + hit.az) || 8;
      const hh = Math.max(2, top - base);
      hoverBox.scale.set(hit.fp[0] * HU, hh, hit.fp[1] * HU);
      hoverBox.position.set(hx, base + hh / 2, hz);
      hoverBox.visible = true;
    }
  }
}

export function markDirty(){ dirty = true; $("dsave").textContent = "Save ●"; }

function occSet(){
  const occ = new Set();
  if (!dcur) return occ;
  for (const [k, pl] of Object.entries(dcur.cells)){
    const [x, z] = key2rc(k);
    const it = dItem(pl.k);
    if (isStandee(it)) continue;
    const fp = rotFP(it ? fpCells(it, pl.k) : [2, 2], pl.r);
    for (const c of covers(x, z, fp)) occ.add(c);
  }
  return occ;
}

export function placeOk(x, z, fp){
  if (x < 0 || z < 0 || x + fp[0] > HGRID || z + fp[1] > HGRID) return false;
  const occ = occSet();
  return !covers(x, z, fp).some(c => occ.has(c));
}

export function rotateBrush(){
  drot = (drot + 90) % 360;
  updateGhost();
}

export function standeePlaceOk(x, z, fp, it){
  if (it && it.k === "mini" && (x % 2 || z % 2)) return false;
  for (const s of ((dcur && dcur.standees) || [])){
    const it = dItem(s.k);
    const f2 = rotFP(it ? fpCells(it, s.k) : [2, 2], s.r);
    if (x < s.x + f2[0] && s.x < x + fp[0] && z < s.z + f2[1] && s.z < z + fp[1]) return false;
  }
  // minis have to stand on a piece you actually built; props may sit on the
  // bare grid (a barrel in an unfinished room, a tree outside a wall)
  if (it && it.k !== "mini") return true;
  const si = supportInfo(x, z, fp);
  return si.s > 0 && si.spread <= 6;
}

export function paintAt(x, z){
  const it = brush && dItem(brush);
  if (!it) return;
  const fp = rotFP(fpCells(it, brush), drot);
  if (x + fp[0] > HGRID || z + fp[1] > HGRID) return;
  if (isStandee(it)){
    if (!standeePlaceOk(x, z, fp, it)) return;
    pushHistory();
    const pl = {k: brush, r: drot, x, z};
    (dcur.standees ||= []).push(pl);
    markDirty();
    addPieceMesh(pl, x, z).then(() => { refreshClips(); renderNeeds(); updateSelection(); });
    return;
  }
  if (!placeOk(x, z, fp)) return;
  pushHistory();
  const pl = {k: brush, r: drot};
  dcur.cells[x + "," + z] = pl;
  markDirty();
  addPieceMesh(pl, x, z).then(() => { refreshClips(); renderNeeds(); updateSelection(); });
}

export function findPlacementAt(x, z){
  if (!dcur) return null;
  for (let i = (dcur.standees || []).length - 1; i >= 0; i--){
    const s = dcur.standees[i];
    const it = dItem(s.k);
    const fp = rotFP(it ? fpCells(it, s.k) : [2, 2], s.r);
    if (x >= s.x && x < s.x + fp[0] && z >= s.z && z < s.z + fp[1])
      return {standee: i, ax: s.x, az: s.z, pl: s, it, fp};
  }
  const keys = Object.keys(dcur.cells);
  for (let i = keys.length - 1; i >= 0; i--){
    const [ax, az] = key2rc(keys[i]);
    const pl = dcur.cells[keys[i]];
    const it = dItem(pl.k);
    const fp = rotFP(it ? fpCells(it, pl.k) : [2, 2], pl.r);
    if (x >= ax && x < ax + fp[0] && z >= az && z < az + fp[1])
      return {key: keys[i], ax, az, pl, it, fp};
  }
  return null;
}

export function eraseAt(x, z){
  const hit = findPlacementAt(x, z);
  if (!hit) return;
  pushHistory();
  removePieceMesh(hit.pl);
  if (hit.standee !== undefined) dcur.standees.splice(hit.standee, 1);
  else delete dcur.cells[hit.key];
  selection = [];
  markDirty();
  refreshClips(); renderNeeds(); updateSelection();
}

let pdPos = null;

let boxEl = null, boxStart = null, grab = null;

function showBox(x0, y0, x1, y1){
  if (!boxEl){
    boxEl = document.createElement("div");
    boxEl.style.cssText = "position:absolute;border:1px solid #9cff8f;background:rgba(156,255,143,.12);pointer-events:none;z-index:4";
    (renderer.domElement.parentElement || document.body).appendChild(boxEl);
  }
  const r = renderer.domElement.getBoundingClientRect();
  boxEl.style.left = (Math.min(x0, x1) - r.left) + "px";
  boxEl.style.top = (Math.min(y0, y1) - r.top) + "px";
  boxEl.style.width = Math.abs(x1 - x0) + "px";
  boxEl.style.height = Math.abs(y1 - y0) + "px";
  boxEl.style.display = "block";
}
function hideBox(){ if (boxEl) boxEl.style.display = "none"; }

renderer.domElement.addEventListener("pointerdown", e => {
  if (e.button !== 0) return;
  pdPos = [e.clientX, e.clientY];
  if (state.tab !== "dungeon" || !dcur) return;
  if (brush) return;                       // painting, not selecting
  const c = eventCell(e);
  const hit = c ? findPlacementAt(c[0], c[1]) : null;
  if (hit && !(e.ctrlKey || e.metaKey)){
    // grab: dragging this piece moves the whole selection
    const entry = hit.standee !== undefined
      ? {kind: "standee", ref: hit.pl}
      : {kind: "tile", key: hit.key};
    if (!selection.some(x => sameEntry(x, entry))){ selection = [entry]; updateSelection(); }
    grab = {
      start: c,
      snap: snapDungeon(),
      base: grabBase(),
      sel: snapshotSelection(),
      duplicate: !!e.altKey,
      items: placements(),
      last: [0, 0],
      good: [0, 0],          // last delta that produced a valid layout
      moved: false,
      blocked: false,
    };
    return;
  }
  boxStart = [e.clientX, e.clientY];       // rubber band
});

renderer.domElement.addEventListener("pointerup", e => {
  if (state.tab !== "dungeon" || !pdPos) return;
  const dx = e.clientX - pdPos[0], dy = e.clientY - pdPos[1];
  const isDrag = dx * dx + dy * dy > 36;
  const start = boxStart;
  const g = grab;
  pdPos = null; boxStart = null; grab = null;
  hideBox();
  if (e.button !== 0 || !dcur) return;

  if (g){
    selBoxMat.color.setHex(0x9cff8f);
    if (g.moved && stateValid()){
      commit(g.snap);
      renderDungeon();
    } else if (g.blocked){
      flashSelection();
    }
    return;
  }
  if (isDrag && start){
    const a = eventCellRaw({clientX: start[0], clientY: start[1]});
    const b = eventCellRaw(e);
    if (a && b) selectRect(a[0], a[1], b[0], b[1], e.ctrlKey || e.metaKey);
    return;
  }
  const c = eventCell(e);
  if (!c) return;
  if (brush) paintAt(c[0], c[1]);
  else selectAt(c[0], c[1], e.ctrlKey || e.metaKey);
});

// Right-click drops the brush (and never opens the browser menu).
renderer.domElement.addEventListener("contextmenu", e => {
  if (state.tab !== "dungeon") return;
  e.preventDefault();
  clearBrush();
});

renderer.domElement.addEventListener("pointermove", e => {
  if (state.tab !== "dungeon"){
    if (ghostBox) ghostBox.visible = false;
    if (ghostMesh) ghostMesh.visible = false;
    if (hoverBox) hoverBox.visible = false;
    return;
  }
  if (grab){
    const cur = eventCellRaw(e);
    if (!cur) return;
    let dx = cur[0] - grab.start[0], dz = cur[1] - grab.start[1];
    const step = moveStep(grab.items);
    dx = Math.round(dx / step) * step;
    dz = Math.round(dz / step) * step;
    if (e.shiftKey){                       // axis lock
      if (Math.abs(dx) > Math.abs(dz)) dz = 0; else dx = 0;
    }
    if (dx === grab.last[0] && dz === grab.last[1]) return;
    grab.last = [dx, dz];

    const tryDelta = (ddx, ddz) => {
      restoreBase(grab.base);
      restoreSelection(grab.sel);
      const its = placements();
      if (!its.length) return false;
      const ok = grab.duplicate ? applyDuplicate(its, ddx, ddz) : applyTranslate(its, ddx, ddz);
      return ok && stateValid();
    };

    if (tryDelta(dx, dz)){
      grab.good = [dx, dz];
      grab.blocked = false;
    } else {
      // cursor spot is blocked: hold the piece where it last legally fitted
      grab.blocked = true;
      if (grab.good[0] || grab.good[1]) tryDelta(grab.good[0], grab.good[1]);
      else { restoreBase(grab.base); restoreSelection(grab.sel); }
    }
    grab.moved = !!(grab.good[0] || grab.good[1]);
    selBoxMat.color.setHex(grab.blocked ? 0xff5c5c : 0x9cff8f);
    if (syncMeshes()) renderDungeon();     // a duplicate showed up: build it once
    else updateSelection();
    return;
  }
  if (boxStart && pdPos){
    const dx = e.clientX - pdPos[0], dy = e.clientY - pdPos[1];
    if (dx * dx + dy * dy > 36) showBox(boxStart[0], boxStart[1], e.clientX, e.clientY);
  }
  hoverCell = eventCell(e);
  const hp = hoverCell && dcur ? findPlacementAt(hoverCell[0], hoverCell[1]) : null;
  hoverNeeds(hp ? pidOf(hp.pl) : null);
  updateGhost();
});

export async function enterDungeon(){
  if (!dgrid) buildGrid();
  if (!dgrp){ dgrp = new THREE.Group(); scene.add(dgrp); }
  dgrid.visible = true; dbounds.visible = true; grid.visible = false;
  clearMesh(); $("preview").style.display = "none";
  camera.position.set(DGRID * DU * 0.3, DGRID * DU * 0.55, DGRID * DU * 0.3);
  ctl.target.set(0, 0, 0); ctl.update();
  if (!dLoaded){ dLoaded = true; await refreshDungeons(); }
  $("needsWin").hidden = false;
  $("clipTog").hidden = true;        // stays hidden until a layout is shown
  updateGhost(); renderDungeon();
}

export function exitDungeon(){
  dToken++;
  if (dgrid) dgrid.visible = false;
  if (dbounds) dbounds.visible = false;
  grid.visible = true;
  if (ghostBox) ghostBox.visible = false;
  if (ghostMesh) ghostMesh.visible = false;
  if (hoverBox) hoverBox.visible = false;
  if (dgrp) dgrp.clear();
  clearSelection();
  $("needsWin").hidden = true;
  $("clipTog").hidden = true;
  $("printBar").hidden = true;
  $("rzB").hidden = true;
  renderPrint([]);
  updateMeta(sel);
}

export async function refreshDungeons(){
  let ds = [];
  try { ds = (await (await fetch("/api/dungeons")).json()).dungeons || []; } catch (e) {}
  dungeons = ds;
  $("dlist").innerHTML = `<option value="">— pick a dungeon —</option>` +
    ds.map(d => `<option value="${d.id}">${d.name} (${d.ncells})</option>`).join("");
  if (dcur && dcur.id) $("dlist").value = dcur.id;
}

// Centre the view on the layout's content (coordinates are absolute on the
// board, so a layout authored on a smaller board sits off to one side).
function focusOnContent(){
  if (!dcur) return;
  const items = [];
  for (const [k, pl] of Object.entries(dcur.cells)){
    const it = dItem(pl.k);
    const [x, z] = key2rc(k);
    items.push({x, z, fp: rotFP(it ? fpCells(it, pl.k) : [2, 2], pl.r)});
  }
  if (!items.length) return;
  const b = groupBounds(items);
  const wx = ((b.x1 + b.x2) / 2 - HGRID / 2) * HU;
  const wz = ((b.z1 + b.z2) / 2 - HGRID / 2) * HU;
  camera.position.x += wx - ctl.target.x;
  camera.position.z += wz - ctl.target.z;
  ctl.target.set(wx, 0, wz);
  ctl.update();
}

export async function openDungeon(id){
  if (!id){
    dcur = null; undoStack.length = 0; redoStack.length = 0; $("dname").value = "";
    dirty = false; $("dsave").textContent = "Save"; renderDungeon(); return;
  }
  try {
    const d = await (await fetch("/api/dungeons/" + encodeURIComponent(id))).json();
    dcur = {id, name: d.name, cells: d.cells || {}, standees: d.standees || []}; undoStack.length = 0; redoStack.length = 0;
  } catch (e){ dcur = null; }
  clearSelection();
  $("dname").value = dcur ? dcur.name : "";
  dirty = false; $("dsave").textContent = "Save";
  renderDungeon();
  focusOnContent();
}

$("dlist").onchange = e => {
  if (dirty && dcur && !confirm("Discard unsaved changes?")){ e.target.value = dcur.id || ""; return; }
  openDungeon(e.target.value);
};

$("clipTog").onclick = e => {
  e.stopPropagation();
  showClips = !showClips;
  $("clipTog").classList.toggle("off", !showClips);
  clipMeshes.forEach(m => m.visible = showClips);
};

$("dnew").onclick = () => {
  if (dirty && dcur && !confirm("Discard unsaved changes?")) return;
  dcur = {id: null, name: "", cells: {}, standees: []}; undoStack.length = 0; redoStack.length = 0;
  $("dname").value = ""; $("dlist").value = "";
  dirty = false; $("dsave").textContent = "Save"; renderDungeon();
};

$("dname").oninput = e => { if (dcur){ dcur.name = e.target.value; markDirty(); } };

$("dsave").onclick = async () => {
  if (!dcur) return;
  const name = $("dname").value.trim();
  if (!name){ $("dname").focus(); $("dname").style.borderColor = "#ff5c5c"; setTimeout(() => $("dname").style.borderColor = "", 1200); return; }
  dcur.name = name;
  try {
    const r = await fetch("/api/dungeons", {method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({id: dcur.id, name: dcur.name, v: 2, cells: dcur.cells, standees: dcur.standees || []})});
    if (!r.ok) throw new Error();
    dcur.id = (await r.json()).id;
    dirty = false; $("dsave").textContent = "Save";
    await refreshDungeons();
  } catch (e){ const b = $("dsave"), o = b.textContent; b.textContent = "Failed"; setTimeout(() => b.textContent = o, 1400); }
};

$("ddel").onclick = async () => {
  if (!dcur || !dcur.id) return;
  if (!confirm(`Delete "${dcur.name}"?`)) return;
  await fetch("/api/dungeons/" + encodeURIComponent(dcur.id), {method: "DELETE"});
  dcur = null; $("dname").value = ""; dirty = false; $("dsave").textContent = "Save";
  await refreshDungeons(); renderDungeon();
};

export function setBrush(it){
  const key = invKey(it);
  if (brush === key){ clearBrush(); return; }   // clicking the active row unselects
  brush = key;
  const bb = document.querySelector(`#tree .f[data-p="${CSS.escape(it.p)}"]`);
  if (bb) bb.classList.add("sel");
  updateGhost();
}

export function getBrush(){ return brush; }

export function clearBrush(){
  brush = null;
  document.querySelectorAll("#tree .f.sel").forEach(b => b.classList.remove("sel"));
  updateGhost();
}
const primed = new Set();
export function primeGeometry(key){
  // Idempotent: renderDungeon() calls this for the clip, and its callback re-renders.
  // Without the guard that would ping-pong forever.
  if (primed.has(key)) return;
  primed.add(key);
  geomFor(key).then(g => {
    if (!g) return;
    updateGhost();
    if (key === CLIP_KEY) renderDungeon();
  }).catch(() => {});
}

// ---------- selection ----------
// Selections are a list: click replaces it, Ctrl+click toggles one piece,
// dragging a rectangle (with no brush) selects everything it touches.
// X deletes every selected piece.
let selection = [];             // [{kind:'tile', key}] | [{kind:'standee', ref}]
let selGroup = null;

const selBoxMat = new THREE.MeshBasicMaterial({color: 0x9cff8f, wireframe: true, transparent: true, opacity: 0.9});

function selPlacement(entry){
  if (!dcur || !entry) return null;
  if (entry.kind === "tile"){
    const pl = dcur.cells[entry.key];
    if (!pl) return null;
    const [x, z] = key2rc(entry.key);
    const it = dItem(pl.k);
    return {kind: "tile", key: entry.key, pl, it, x, z,
      fp: rotFP(it ? fpCells(it, pl.k) : [2, 2], pl.r)};
  }
  const st = entry.ref;
  if (!st || !(dcur.standees || []).includes(st)) return null;
  const it = dItem(st.k);
  return {kind: "standee", pl: st, it, x: st.x, z: st.z,
    fp: rotFP(it ? fpCells(it, st.k) : [2, 2], st.r)};
}

function placements(){
  return selection.map(selPlacement).filter(Boolean);
}

export function selectionCount(){ return placements().length; }

function entryFor(hit){
  return hit.standee !== undefined
    ? {kind: "standee", ref: hit.pl}
    : {kind: "tile", key: hit.key};
}

function sameEntry(a, b){
  return a.kind === b.kind && (a.kind === "tile" ? a.key === b.key : a.ref === b.ref);
}

function toggleEntry(entry){
  const i = selection.findIndex(x => sameEntry(x, entry));
  if (i >= 0) selection.splice(i, 1);
  else selection.push(entry);
  updateSelection();
}

// Select whatever sits on a grid cell. additive = Ctrl+click (toggle).
export function selectAt(x, z, additive){
  const hit = findPlacementAt(x, z);
  if (!hit){ if (!additive) clearSelection(); return false; }
  const entry = entryFor(hit);
  if (additive) toggleEntry(entry);
  else { selection = [entry]; updateSelection(); }
  revealSelection();
  return true;
}

// Select every placement whose footprint overlaps the cell rectangle.
export function selectRect(ax, az, bx, bz, additive){
  if (!dcur) return 0;
  const x1 = Math.min(ax, bx), x2 = Math.max(ax, bx);
  const z1 = Math.min(az, bz), z2 = Math.max(az, bz);
  const hitsInRect = (fp, x, z) => x < x2 + 1 && x + fp[0] > x1 && z < z2 + 1 && z + fp[1] > z1;
  const found = [];
  for (const [k, pl] of Object.entries(dcur.cells)){
    const it = dItem(pl.k);
    if (isStandee(it)) continue;
    const [x, z] = key2rc(k);
    const fp = rotFP(it ? fpCells(it, pl.k) : [2, 2], pl.r);
    if (hitsInRect(fp, x, z)) found.push({kind: "tile", key: k});
  }
  for (const st of (dcur.standees || [])){
    const it = dItem(st.k);
    const fp = rotFP(it ? fpCells(it, st.k) : [2, 2], st.r);
    if (hitsInRect(fp, st.x, st.z)) found.push({kind: "standee", ref: st});
  }
  if (additive){
    for (const f of found) if (!selection.some(x => sameEntry(x, f))) selection.push(f);
  } else {
    selection = found;
  }
  updateSelection();
  revealSelection();
  return found.length;
}

export function clearSelection(){
  selection = [];
  updateSelection();
  paintSelectionRows();
}

function updateSelection(){
  if (!selGroup){
    selGroup = new THREE.Group();
    scene.add(selGroup);
  }
  selGroup.clear();
  if (state.tab !== "dungeon") return;
  for (const s of placements()){
    const [wx, wz] = cellPos(s.x, s.z, s.fp);
    let base = 0, top = 10;
    if (s.kind === "standee"){
      base = supportAt(s.x, s.z, s.fp);
      const g = geomReady.get(s.pl.k);
      if (g){
        g.computeBoundingBox();
        top = base + (g.boundingBox.max.y - g.boundingBox.min.y) * modelScale(s.pl.k, g);
      } else top = base + 10;
    } else top = Math.max(6, tileTops.get(s.key) || 8);
    const h = Math.max(2, top - base);
    const m = new THREE.Mesh(unitBox, selBoxMat);
    m.scale.set(s.fp[0] * HU, h, s.fp[1] * HU);
    m.position.set(wx, base + h / 2, wz);
    m.renderOrder = 999;
    selGroup.add(m);
  }
}

// ---------- whole-layout validation ----------
// Tiles may not overlap or leave the board; standees may not overlap each other;
// minis must stand on tiles and sit on whole inches. Data-level only.
export function stateValid(){
  if (!dcur) return true;
  const occ = new Set();
  for (const [k, pl] of Object.entries(dcur.cells)){
    const it = dItem(pl.k);
    if (isStandee(it)) continue;
    const [x, z] = key2rc(k);
    const fp = rotFP(it ? fpCells(it, pl.k) : [2, 2], pl.r);
    if (x < 0 || z < 0 || x + fp[0] > HGRID || z + fp[1] > HGRID) return false;
    for (const c of covers(x, z, fp)){
      if (occ.has(c)) return false;
      occ.add(c);
    }
  }
  const sds = dcur.standees || [];
  for (let i = 0; i < sds.length; i++){
    const s = sds[i], it = dItem(s.k);
    const fp = rotFP(it ? fpCells(it, s.k) : [2, 2], s.r);
    if (s.x < 0 || s.z < 0 || s.x + fp[0] > HGRID || s.z + fp[1] > HGRID) return false;
    if (it && it.k === "mini"){
      if (s.x % 2 || s.z % 2) return false;
      for (const c of covers(s.x, s.z, fp)) if (!occ.has(c)) return false;
    }
    for (let j = 0; j < sds.length; j++){
      if (i === j) continue;
      const o = sds[j], it2 = dItem(o.k);
      const f2 = rotFP(it2 ? fpCells(it2, o.k) : [2, 2], o.r);
      if (s.x < o.x + f2[0] && o.x < s.x + fp[0] && s.z < o.z + f2[1] && o.z < s.z + fp[1]) return false;
    }
  }
  return true;
}

// Restores cells/standees only; selection is restored separately because
// previews rewrite selected tile keys.
function loadData(json){
  const d = JSON.parse(json);
  dcur.cells = d.cells || {};
  dcur.standees = d.standees || [];
}

// Selection captured as plain data so it survives a data restore:
// standees are addressed by index (snapshots preserve array order).
function snapshotSelection(){
  return selection.map(e => e.kind === "tile"
    ? {kind: "tile", key: e.key}
    : {kind: "standee", idx: (dcur.standees || []).indexOf(e.ref)});
}

function restoreSelection(list){
  selection = list.map(e => e.kind === "tile"
    ? (dcur.cells[e.key] ? {kind: "tile", key: e.key} : null)
    : (e.idx >= 0 && e.idx < (dcur.standees || []).length
        ? {kind: "standee", ref: dcur.standees[e.idx]} : null)
  ).filter(Boolean);
}

function revertTo(snap, sel){
  loadData(snap);
  restoreSelection(sel);
}

// Cheap drag snapshot: keeps the same placement objects, so meshes stay
// addressable (re-parsing JSON per pointer move allocated a whole new layout).
function grabBase(){
  const sds = dcur.standees || [];
  return {
    cells: Object.assign({}, dcur.cells),
    refs: sds.slice(),
    pos: sds.map(s => ({x: s.x, z: s.z, r: s.r})),
  };
}

function restoreBase(base){
  dcur.cells = Object.assign({}, base.cells);
  base.refs.forEach((s, i) => { const p = base.pos[i]; s.x = p.x; s.z = p.z; s.r = p.r; });
  dcur.standees = base.refs.slice();
}

// Move the meshes that already exist; returns the number of placements without
// a mesh (a duplicate appearing mid-drag), which needs a real rebuild.
function syncMeshes(){
  let missing = 0;
  const live = new Set();
  const place = (pl, x, z, r) => {
    live.add(pl);
    const m = dmesh.get(pl);
    if (!m){ missing++; return; }
    const it = dItem(pl.k);
    const fp = rotFP(it ? fpCells(it, pl.k) : [2, 2], r);
    const [wx, wz] = cellPos(x, z, fp);
    m.position.x = wx; m.position.z = wz;
    m.rotation.y = -r * Math.PI / 180;
  };
  for (const [k, pl] of Object.entries(dcur.cells)){
    if (isStandee(dItem(pl.k))) continue;
    const [x, z] = key2rc(k);
    place(pl, x, z, pl.r || 0);
  }
  for (const s of (dcur.standees || [])) place(s, s.x, s.z, s.r || 0);
  for (const [pl, m] of dmesh){
    const on = live.has(pl);
    m.visible = on;
  }
  return missing;
}

// ---------- group transforms ----------
function groupBounds(items){
  let x1 = Infinity, z1 = Infinity, x2 = -Infinity, z2 = -Infinity;
  for (const s of items){
    x1 = Math.min(x1, s.x); z1 = Math.min(z1, s.z);
    x2 = Math.max(x2, s.x + s.fp[0]); z2 = Math.max(z2, s.z + s.fp[1]);
  }
  return {x1, z1, x2, z2};
}

// Snap step: whole inches when a mini is in the selection, else half cells.
function moveStep(items){
  return items.some(s => s.it && s.it.k === "mini") ? 2 : 1;
}

function tileAt(key){ return dcur.cells[key]; }

// Translate every selected piece. Tiles carry along unselected standees whose
// anchor sits inside the tile's footprint (they are not moved twice).
function applyTranslate(items, dx, dz){
  const chosen = new Set(selection.map(e => e.kind === "standee" ? e.ref : null).filter(Boolean));
  const result = [];
  for (const s of items){
    if (s.kind === "tile"){
      const key = s.key, pl = tileAt(key);
      if (!pl) continue;
      if (dcur.cells[(s.x + dx) + "," + (s.z + dz)] && !selection.some(e => e.kind === "tile" && e.key === (s.x + dx) + "," + (s.z + dz))) return false;
      result.push({from: key, to: (s.x + dx) + "," + (s.z + dz), pl});
      for (const st of (dcur.standees || [])){
        if (chosen.has(st)) continue;
        if (st.x >= s.x && st.x < s.x + s.fp[0] && st.z >= s.z && st.z < s.z + s.fp[1]){
          st.x += dx; st.z += dz;
        }
      }
    }
  }
  for (const m of result){
    delete dcur.cells[m.from];
    dcur.cells[m.to] = m.pl;
  }
  // keep tile selection pointing at the new anchors
  selection = selection.map(e => {
    if (e.kind !== "tile") return e;
    const hit = result.find(r => r.from === e.key);
    return hit ? {kind: "tile", key: hit.to} : e;
  });
  for (const s of items){
    if (s.kind === "standee"){ s.pl.x += dx; s.pl.z += dz; }
  }
  return true;
}

function cloneSelection(){
  const out = [];
  for (const e of selection){
    if (e.kind === "tile"){
      const pl = dcur.cells[e.key];
      if (pl) out.push({kind: "tile", pl: JSON.parse(JSON.stringify(pl))});
    } else {
      out.push({kind: "standee", pl: {k: e.ref.k, r: e.ref.r, x: e.ref.x, z: e.ref.z}});
    }
  }
  return out;
}

function applyDuplicate(items, dx, dz){
  const added = [];
  for (const s of items){
    if (s.kind === "tile"){
      const key = (s.x + dx) + "," + (s.z + dz);
      if (dcur.cells[key]) return false;
      const clone = JSON.parse(JSON.stringify(tileAt(s.key)));
      delete clone._id;                    // a copy is a new piece
      dcur.cells[key] = clone;
      added.push({kind: "tile", key});
    } else {
      if (dcur.standees.some(o => o.x === s.x + dx && o.z === s.z + dz)) return false;
      const copy = {k: s.pl.k, r: s.pl.r, x: s.x + dx, z: s.z + dz};   // fresh id
      dcur.standees.push(copy);
      added.push({kind: "standee", ref: copy});
    }
  }
  selection = added;
  return true;
}

function commit(snap){
  undoStack.push(snap);
  if (undoStack.length > 100) undoStack.shift();
  redoStack.length = 0;
  markDirty();
}

// Move the selection by (dx,dz) cells. Returns true when committed.
export function moveSelection(dx, dz, opts){
  if (!dx && !dz) return false;
  const items = placements();
  if (!items.length) return false;
  const snap = snapDungeon();
  const sel = snapshotSelection();
  const ok = (opts && opts.duplicate) ? applyDuplicate(items, dx, dz) : applyTranslate(items, dx, dz);
  if (!ok || !stateValid()){
    revertTo(snap, sel); renderDungeon(); flashSelection();
    return false;
  }
  commit(snap);
  renderDungeon();
  return true;
}

// Rotate the selection as a rigid group about its bounding-box centre.
export function rotateSelection(dir){
  const items = placements();
  if (!items.length) return false;
  const snap = snapDungeon();
  const sel = snapshotSelection();
  const b = groupBounds(items);
  const cx = (b.x1 + b.x2) / 2, cz = (b.z1 + b.z2) / 2;
  const s = dir < 0 ? -1 : 1;
  const plan = [];
  for (const it of items){
    const px = it.x + it.fp[0] / 2 - cx;
    const pz = it.z + it.fp[1] / 2 - cz;
    // 90 deg step: swap axes, apply direction
    const nx = s > 0 ? -pz : pz;
    const nz = s > 0 ? px : -px;
    const nfp = [it.fp[1], it.fp[0]];
    plan.push({item: it, x: cx + nx - nfp[0] / 2, z: cz + nz - nfp[1] / 2});
  }
  // snap the rotated group back onto the grid (thin odd pieces land on halves)
  const minX = Math.min(...plan.map(p => p.x));
  const minZ = Math.min(...plan.map(p => p.z));
  const shiftX = Math.round(minX) - minX, shiftZ = Math.round(minZ) - minZ;
  for (const p of plan){
    p.x = Math.round(p.x + shiftX);
    p.z = Math.round(p.z + shiftZ);
  }
  // apply: move anchors, swap footprint dims via rotation property
  const movedTiles = [];
  for (const p of plan){
    const it = p.item;
    it.pl.r = (it.pl.r + (s > 0 ? 90 : 270)) % 360;
    if (it.kind === "tile"){
      movedTiles.push({oldKey: it.key, newKey: p.x + "," + p.z, pl: it.pl});
    } else {
      it.pl.x = p.x; it.pl.z = p.z;
    }
  }
  for (const m of movedTiles){
    if (m.oldKey !== m.newKey && dcur.cells[m.newKey] && !selection.some(e => e.kind === "tile" && e.key === m.newKey)) {
      revertTo(snap, sel); renderDungeon(); flashSelection(); return false;
    }
  }
  for (const m of movedTiles) delete dcur.cells[m.oldKey];
  for (const m of movedTiles) dcur.cells[m.newKey] = m.pl;
  selection = selection.map(e => {
    if (e.kind !== "tile") return e;
    const m = movedTiles.find(x => x.oldKey === e.key);
    return m ? {kind: "tile", key: m.newKey} : e;
  });
  if (!stateValid()){
    revertTo(snap, sel); renderDungeon(); flashSelection();
    return false;
  }
  commit(snap);
  renderDungeon();
  return true;
}

// Arrow-key nudge: 1 half cell, or a whole inch with inch=true.
export function nudgeSelection(dx, dz, inch){
  const step = inch ? 2 : 1;
  return moveSelection(dx * step, dz * step);
}

let flashTimer = 0;
function flashSelection(){
  selBoxMat.color.setHex(0xff5c5c);
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => selBoxMat.color.setHex(0x9cff8f), 320);
}

export function deleteSelected(){
  const items = placements();
  if (!items.length) return false;
  pushHistory();
  for (const s of items){
    if (s.kind === "tile") delete dcur.cells[s.key];
    else {
      const i = dcur.standees.indexOf(s.pl);
      if (i >= 0) dcur.standees.splice(i, 1);
    }
  }
  selection = [];
  markDirty(); renderDungeon();
  return true;
}

// Esc during a drag puts everything back.
export function cancelDrag(){
  if (!grab) return false;
  revertTo(grab.snap, grab.sel);
  selBoxMat.color.setHex(0x9cff8f);
  grab = null; pdPos = null; boxStart = null;
  hideBox();
  renderDungeon();
  return true;
}
