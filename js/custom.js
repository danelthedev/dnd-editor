// Custom tile builder: modal, picklists, stacked 3D preview, STL export.
// NOTE: custom <-> library is a deliberate two-way import (deferred calls only).
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { $, escA, showInfo } from './util.js';
import { CONN, CONN_NAMES } from './config.js';
import { state, customs, byPath, dItem, favs } from './state.js';
import { dispLabel, fpOf, nameHTML } from './items.js';
import { apiSaveCustom, apiGenerateTile } from './api.js';
import { assemble, getGeo, tickHooks } from './three-view.js';
import { render } from './library.js';

export let prevR = null, prevS = null, prevC = null, prevCtl = null, prevGroup = null, prevTimer = 0, hoverPick = null;
tickHooks.push(() => { if (prevR && $("cmodal").classList.contains("open")){ prevCtl.update(); prevR.render(prevS, prevC); } });

$("cnew").onclick = () => openCustomEditor(null);

// ---------------------------------------------------------------- rows model
// A tile is a list of parts: one base, any number of floor tops, any number of
// walls/corners/extras. Each row keeps its own pick, filters and offset.
let rows = [];
let uidSeq = 0;
let editId = null;

const ROLE_TITLE = {base: "Base", floor: "Floor top", extra: "Wall / corner / extra"};
const ROLE_ADD = {floor: "+ floor top", extra: "+ wall / corner"};

function newRow(role){
  return {
    uid: "r" + (++uidSeq),
    role,
    p: "", q: "",                     // picked path, text in the box
    o: [0, 0, 0], ry: 0,
    f: {con: "all", x: "all", y: "all"},
  };
}

function rowByUid(uid){ return rows.find(r => r.uid === uid) || null; }

function labelOfPath(p){
  const it = p && byPath.get(p);
  return it ? dispLabel(it) + (it._fp ? " · " + it._fp.join("×") : "") : "";
}

function roleOfPart(row){
  if (row.role === "base") return "base";
  if (row.role === "floor") return "floor";
  const pl = (row.p || "").toLowerCase();
  return pl.includes("wall") ? "wall" : pl.includes("corner") ? "corner" : pl.includes("door") ? "door" : "extra";
}

function rowTitle(row){
  if (row.role === "base") return "Base";
  const same = rows.filter(r => r.role === row.role);
  const n = same.indexOf(row) + 1;
  const extraRole = row.p ? roleOfPart(row) : "";
  const suffix = row.role === "extra" && extraRole && extraRole !== "extra" ? " · " + extraRole : "";
  return `${ROLE_TITLE[row.role]} ${n}${suffix}`;
}

export function builderRows(){
  return rows.map(r => ({uid: r.uid, role: r.role, p: r.p, q: r.q, o: [...r.o], ry: r.ry, f: {...r.f}}));
}

export function openCustomEditor(c){
  editId = c ? c.id : null;
  $("cmodaltitle").textContent = c ? "Edit custom tile" : "New custom tile";
  $("cname").value = c ? c.name : "";
  rows = [];
  uidSeq = 0;
  if (c && Array.isArray(c.parts)){
    for (const part of c.parts){
      const role = part.role === "base" ? "base" : part.role === "floor" ? "floor" : "extra";
      const row = newRow(role);
      row.p = part.p;
      row.q = labelOfPath(part.p) || part.p;
      row.o = Array.isArray(part.o) ? [...part.o] : [0, 0, 0];
      row.ry = part.ry || 0;
      rows.push(row);
    }
  }
  for (const role of ["base", "floor", "extra"])
    if (!rows.some(r => r.role === role)) rows.push(newRow(role));
  rows.sort((a, b) => ["base", "floor", "extra"].indexOf(a.role) - ["base", "floor", "extra"].indexOf(b.role));

  $("cmsg").className = ""; $("cmsg").textContent = "";
  $("cmodal").classList.add("open");
  renderParts();
  hoverPick = null;
  updatePreview.framed = false;
  initPreview();
  updatePreview();
  hist = []; hpos = -1; builderPush();
  $("cname").focus();
}

$("ccancel").onclick = () => { editId = null; $("cmodal").classList.remove("open"); };

$("cmodal").addEventListener("click", e => { if (e.target.id === "cmodal") $("cmodal").classList.remove("open"); });

function resolveItem(q){
  q = (q || "").trim();
  if (!q) return {it: null, hits: 0};
  if (byPath.has(q)) return {it: byPath.get(q), hits: 1};
  const ql = q.toLowerCase();
  const hits = state.items.filter(i => i.r === "tiles" && (i.n.toLowerCase().includes(ql) || i.p.toLowerCase().includes(ql)));
  return {it: hits.length === 1 ? hits[0] : null, hits: hits.length};
}

function mergeGeometry(group){
  const verts = [];
  group.updateMatrixWorld(true);
  const v = new THREE.Vector3();
  group.traverse(o => {
    if (!o.isMesh || !o.geometry) return;
    const g = o.geometry, pos = g.attributes.position;
    if (!pos) return;
    const idx = g.index;
    const tri = (a, b, c) => {
      for (const k of [a, b, c]){
        v.fromBufferAttribute(pos, k).applyMatrix4(o.matrixWorld);
        verts.push(v.x, -v.z, v.y); // scene is Y-up; STL for printing is Z-up
      }
    };
    if (idx) for (let i = 0; i < idx.count; i += 3) tri(idx.getX(i), idx.getX(i + 1), idx.getX(i + 2));
    else for (let i = 0; i + 2 < pos.count; i += 3) tri(i, i + 1, i + 2);
  });
  return verts;
}

function binarySTL(verts){
  const tri = verts.length / 9;
  const buf = new ArrayBuffer(84 + tri * 50);
  const dv = new DataView(buf);
  const enc = new TextEncoder().encode("dnd-editor custom tile");
  new Uint8Array(buf, 0, 80).set(enc.slice(0, 80));
  dv.setUint32(80, tri, true);
  let o = 84;
  for (let t = 0; t < tri; t++){
    const i = t * 9;
    const ax = verts[i], ay = verts[i + 1], az = verts[i + 2];
    const bx = verts[i + 3], by = verts[i + 4], bz = verts[i + 5];
    const cx = verts[i + 6], cy = verts[i + 7], cz = verts[i + 8];
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const wx = cx - ax, wy = cy - ay, wz = cz - az;
    let nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len; ny /= len; nz /= len;
    dv.setFloat32(o, nx, true); dv.setFloat32(o + 4, ny, true); dv.setFloat32(o + 8, nz, true);
    dv.setFloat32(o + 12, ax, true); dv.setFloat32(o + 16, ay, true); dv.setFloat32(o + 20, az, true);
    dv.setFloat32(o + 24, bx, true); dv.setFloat32(o + 28, by, true); dv.setFloat32(o + 32, bz, true);
    dv.setFloat32(o + 36, cx, true); dv.setFloat32(o + 40, cy, true); dv.setFloat32(o + 44, cz, true);
    dv.setUint16(o + 48, 0, true);
    o += 50;
  }
  return buf;
}

export async function exportSTL(parts, id){
  const asm = await assemble(parts, () => new THREE.MeshStandardMaterial());
  const verts = mergeGeometry(asm.group);
  if (!verts.length) throw new Error("empty mesh");
  const buf = binarySTL(verts);
  const r = await fetch("/api/customs/" + encodeURIComponent(id) + "/stl",
    {method: "PUT", headers: {"Content-Type": "model/stl"}, body: buf});
  if (!r.ok) throw new Error("stl upload failed (" + r.status + ")");
}

// --------------------------------------------------------------- AI + clear
function aiMsg(text, kind){
  const el = $("caimsg");
  el.className = kind || "";
  el.textContent = text || "";
}

function clearParts(){
  rows = [newRow("base"), newRow("floor"), newRow("extra")];
  renderParts();
  readBuilder();
  hoverPick = null;
  builderPush();
  updatePreview();
}

// Load a recipe (from the AI) as unsaved rows so it can be tweaked before saving.
export function loadRecipe(recipe){
  if (!recipe || !Array.isArray(recipe.parts) || !recipe.parts.length) return false;
  rows = [];
  for (const p of recipe.parts){
    const role = p.role === "base" ? "base" : p.role === "floor" ? "floor" : "extra";
    const row = newRow(role);
    row.p = String(p.model || p.p || "").replace(/^tiles\//, "");
    row.q = labelOfPath(row.p) || row.p;
    row.o = Array.isArray(p.offset) ? p.offset.map(Number) : [0, 0, 0];
    row.ry = Number(p.rot ?? p.ry ?? 0) || 0;
    rows.push(row);
  }
  for (const role of ["base", "floor", "extra"])
    if (!rows.some(r => r.role === role)) rows.push(newRow(role));
  rows.sort((a, b) => ["base", "floor", "extra"].indexOf(a.role) - ["base", "floor", "extra"].indexOf(b.role));
  if (recipe.name && !$("cname").value.trim()) $("cname").value = recipe.name;
  renderParts();
  readBuilder();
  hoverPick = null;
  builderPush();
  updatePreview();
  return true;
}

$("catrash").onclick = () => { clearParts(); aiMsg("cleared", ""); };

$("caigen").onclick = async () => {
  const prompt = $("caiprompt").value.trim();
  if (!prompt){ aiMsg("describe the tile first", "bad"); $("caiprompt").focus(); return; }
  const btn = $("caigen");
  btn.disabled = true;
  aiMsg("generating…");
  try {
    const r = await apiGenerateTile(prompt);
    if (r.error){ aiMsg(r.error, "bad"); return; }
    if (!loadRecipe(r)){
      aiMsg("the model returned no usable parts", "bad");
      return;
    }
    const warn = (r.warnings || []).length;
    aiMsg(warn ? "loaded with warnings: " + r.warnings.join("; ") : "loaded — tweak it, then Save",
          warn ? "bad" : "ok");
  } catch (e){
    aiMsg("generation failed — check the key/model in Ctrl+P", "bad");
  } finally {
    btn.disabled = false;
  }
};

// ------------------------------------------------------------ row rendering
function conSelect(row){
  return `<select data-f="con" data-row="${row.uid}">` +
    `<option value="all"${row.f.con === "all" ? " selected" : ""}>Any lock</option>` +
    CONN.map(t => `<option value="${escA(t)}"${row.f.con === t ? " selected" : ""}>${escA(CONN_NAMES[t] || t)}</option>`).join("") +
    `</select>`;
}

const DIMS = {all: [0]};
function dimVals(){
  if (DIMS.all.length > 1) return DIMS.all;
  const set = new Set();
  for (const i of state.items) if (i._fp) i._fp.forEach(v => set.add(v));
  DIMS.all = [...set].sort((a, b) => a - b);
  return DIMS.all;
}

function dimSelect(row, axis){
  const cur = row.f[axis];
  return `<select data-f="${axis}" data-row="${row.uid}"><option value="all">Any ${axis.toUpperCase()}</option>` +
    dimVals().map(v => `<option value="${v}"${cur === String(v) ? " selected" : ""}>${v}″</option>`).join("") +
    `</select>`;
}

function rowHTML(row){
  const it = row.p && byPath.get(row.p);
  const adjHtml = !row.p ? "" :
    `<div class="cadjline">` +
      [["X", 0], ["Y", 1], ["Z", 2]].map(([ax, k]) =>
        `<label>${ax}<input type="number" step="0.5" data-a="${k}" data-row="${row.uid}" value="${row.o[k]}"></label>`).join("") +
      `<label>R<select data-a="ry" data-row="${row.uid}">` +
        [0, 90, 180, 270].map(v => `<option value="${v}"${row.ry === v ? " selected" : ""}>${v}</option>`).join("") +
      `</select></label></div>`;
  return `<div class="crow" data-row="${row.uid}">` +
    `<div class="crowhead"><span class="clabel">${escA(rowTitle(row))}</span>` +
      (row.role === "base" ? "" : `<span class="crm" data-rm="${row.uid}" title="remove this part">×</span>`) +
    `</div>` +
    `<div class="pfilt">${conSelect(row)}${dimSelect(row, "x")}${dimSelect(row, "y")}</div>` +
    `<div class="pickrow">` +
      `<input class="cpick" data-row="${row.uid}" placeholder="pick a part…" autocomplete="off" ` +
        `value="${escA(row.q || labelOfPath(row.p))}" title="${escA(row.p)}">` +
      `<button type="button" data-pick="${row.uid}" title="browse options">▾</button>` +
    `</div>` +
    `<div class="picklist" data-lb="${row.uid}" hidden></div>` +
    adjHtml +
  `</div>`;
}

function renderParts(){
  const sec = (role, title) => {
    const list = rows.filter(r => r.role === role);
    const add = ROLE_ADD[role] ? `<button type="button" class="cadd" data-add="${role}">${ROLE_ADD[role]}</button>` : "";
    return `<div class="csec"><div class="csechead"><span>${title}</span>${add}</div>` +
      list.map(rowHTML).join("") + `</div>`;
  };
  $("cparts").innerHTML =
    sec("base", "Base") + sec("floor", "Floor tops") + sec("extra", "Walls / corners / extras");
  bindParts();
}

function bindParts(){
  const el = $("cparts");
  el.querySelectorAll(".cpick").forEach(inp => {
    const row = rowByUid(inp.dataset.row);
    if (!row) return;
    inp.oninput = () => {
      row.q = inp.value;
      row.p = byPath.has(inp.value.trim()) ? inp.value.trim() : "";
      delete inp.dataset.p;
      renderLB(row.uid);
      readBuilder();
      prevDeb();
    };
    inp.onfocus = () => { if (!row.p) renderLB(row.uid); };
  });
  el.querySelectorAll("[data-pick]").forEach(b => b.onclick = e => {
    e.preventDefault();
    const lb = el.querySelector(`.picklist[data-lb="${b.dataset.pick}"]`);
    if (!lb) return;
    if (lb.hidden) renderLB(b.dataset.pick); else lb.hidden = true;
  });
  el.querySelectorAll("[data-rm]").forEach(x => x.onclick = e => {
    e.preventDefault();
    removeRow(x.dataset.rm);
  });
  el.querySelectorAll("[data-add]").forEach(b => b.onclick = e => {
    e.preventDefault();
    addRow(b.dataset.add);
  });
  el.querySelectorAll(".pfilt select").forEach(sel => sel.onchange = () => {
    const row = rowByUid(sel.dataset.row);
    if (!row) return;
    row.f[sel.dataset.f] = sel.value;
    renderLB(row.uid);
  });
  el.querySelectorAll("[data-a]").forEach(inp => inp.onchange = () => {
    const row = rowByUid(inp.dataset.row);
    if (!row) return;
    if (inp.dataset.a === "ry") row.ry = +inp.value || 0;
    else row.o[+inp.dataset.a] = parseFloat(inp.value) || 0;
    builderPush();
    updatePreview();
  });
}

export function addRow(role){
  if (role === "base" && rows.some(r => r.role === "base")) return null;
  const row = newRow(role === "base" ? "base" : role);
  rows.push(row);
  if (role !== "base"){
    const order = {base: 0, floor: 1, extra: 2};
    rows.sort((a, b) => order[a.role] - order[b.role]);
  }
  renderParts();
  builderPush();
  updatePreview();
  return row.uid;
}

export function removeRow(uid){
  const row = rowByUid(uid);
  if (!row || row.role === "base") return false;   // base is a single, permanent slot
  const same = rows.filter(r => r.role === row.role);
  if (same.length <= 1){                            // keep one empty row of each kind
    row.p = ""; row.q = ""; row.o = [0, 0, 0]; row.ry = 0;
    renderParts();
  } else {
    rows = rows.filter(r => r.uid !== uid);
    renderParts();
  }
  builderPush();
  updatePreview();
  return true;
}

// ---------------------------------------------------------------- pick lists
const optCache = new Map();

function optsFor(row){
  const key = [row.role, row.f.con, row.f.x, row.f.y].join("|");
  const hit = optCache.get(key);
  if (hit) return hit;
  const pool = state.items.filter(i => i.r === "tiles");
  const isBase = i => /(^|\/)bases\//.test(i.p.toLowerCase());
  const noBase = p => !p.includes("/floors/") && !p.includes("wall_on_tile") && !p.includes("wall,floor");
  const out = pool.filter(i => {
    const p = i.p.toLowerCase();
    if (row.role === "base"){
      if (!(i._fp && i.p.split("/")[0] === "bases")) return false;
    } else if (row.role === "floor"){
      if (!(p.includes("floor") && noBase(p) && !isBase(i))) return false;
    } else {
      if (isBase(i) || p.includes("floor")) return false;
    }
    if (row.f.con !== "all" && !(i.t || []).includes(row.f.con)) return false;
    const fx = row.f.x, fy = row.f.y;
    if (fx !== "all" || fy !== "all"){
      if (!i._fp) return false;
      const [a, b] = i._fp;
      if (fx !== "all" && fy !== "all"){
        const x = +fx, y = +fy;
        if (x === y) return a === x && b === x;
        return (a === x && b === y) || (a === y && b === x);
      }
      const v = fx !== "all" ? +fx : +fy;
      return a === v || b === v;
    }
    return true;
  });
  optCache.set(key, out);
  return out;
}

export function renderLB(uid){
  const row = rowByUid(uid);
  const box = $("cparts") && $("cparts").querySelector(`.picklist[data-lb="${uid}"]`);
  if (!row || !box) return;
  const opts = optsFor(row);
  const q = (row.q || "").trim().toLowerCase();
  const picked = row.p && row.q === labelOfPath(row.p);
  const hits = (q && !picked)
    ? opts.filter(i => i.n.toLowerCase().includes(q) || i.p.toLowerCase().includes(q))
    : opts;
  // favorites float to the top so the parts you reuse are always first
  const sorted = [...hits].sort((a, b) => (favs.has(a.p) ? 0 : 1) - (favs.has(b.p) ? 0 : 1));
  const cap = sorted.slice(0, 200);
  box.innerHTML = cap.map(i =>
      `<div data-p="${escA(i.p)}" title="${escA(i.p)}"${favs.has(i.p) ? ' class="fav"' : ""}>` +
      `${favs.has(i.p) ? '<span class="favmark">★</span>' : ""}<span class="pfbody">${nameHTML(i)}</span></div>`).join("") +
    (sorted.length > 200 ? `<div class="more">…${(sorted.length - 200).toLocaleString()} more — keep typing</div>`
      : (sorted.length ? "" : `<div class="more">no match</div>`));
  $("cparts").querySelectorAll(".picklist").forEach(l => { if (l !== box) l.hidden = true; });
  // anchor the floating list to its input (the form scrolls, the list does not)
  const anchor = $("cparts").querySelector(`.cpick[data-row="${uid}"]`);
  if (anchor){
    const r = anchor.getBoundingClientRect();
    box.style.left = Math.max(8, Math.round(r.left)) + "px";
    box.style.width = Math.max(280, Math.round(r.width)) + "px";
    const below = Math.round(r.bottom + 3);
    box.style.top = below + "px";
    box.style.maxHeight = Math.max(140, Math.min(340, Math.round(window.innerHeight - below - 12))) + "px";
  }
  box.hidden = false;
  box.querySelectorAll("div[data-p]").forEach(d => {
    d.onclick = () => pickRow(uid, d.dataset.p);
    d.onmouseenter = () => hoverPart(uid, d.dataset.p);
    d.onmouseleave = () => hoverPart(uid, null);
  });
}

// Hover preview (also used by the tests).
export function hoverPart(uid, p){
  hoverPick = p ? {uid, p} : null;
  updatePreview();
}

export function previewPartCount(){
  return currentParts().length;
}

// Choosing a part (also used by the tests).
export function pickRow(uid, p){
  const row = rowByUid(uid);
  if (!row) return false;
  row.p = p;
  row.q = labelOfPath(p) || p;
  row.o = [0, 0, 0];
  row.ry = 0;
  const box = $("cparts").querySelector(`.picklist[data-lb="${uid}"]`);
  if (box) box.hidden = true;
  hoverPick = null;
  renderParts();
  readBuilder();
  prevDeb();
  updatePreview();
  builderPush();
  return true;
}

function hideLists(){
  const parts = $("cparts");
  if (parts) parts.querySelectorAll(".picklist").forEach(l => { l.hidden = true; });
}

document.addEventListener("click", e => {
  if (!e.target.closest("#cparts, .picklist")) hideLists();
});
// a floating list cannot follow a scroll, so close it when the form moves
document.addEventListener("scroll", e => {
  if (e.target && e.target.id === "cform") hideLists();
}, true);

// ------------------------------------------------------------------ reading
export function readBuilder(){
  const msg = $("cmsg"), name = $("cname").value.trim();
  const bad = t => { msg.className = "bad"; msg.textContent = t; return null; };
  const typed = rows.filter(r => (r.q || "").trim() && !r.p);
  if (typed.length){
    const r = typed[0];
    const hits = resolveItem(r.q).hits;
    return bad(`${rowTitle(r)}: ${hits ? hits + " matches — be more specific." : "no match, pick from the list."}`);
  }
  const chosen = rows.filter(r => r.p);
  if (!chosen.length) return bad("pick at least one part.");

  const parts = chosen.map(r => ({p: r.p, role: roleOfPart(r), o: [...r.o], ry: r.ry, uid: r.uid}));
  const fpHit = chosen.map(r => byPath.get(r.p)).find(it => it && it._fp);
  const first = byPath.get(chosen[0].p);
  const fp = (fpHit && fpHit._fp) || (first && fpOf(first.n)) || [2, 2];
  msg.className = "";
  msg.textContent = "";
  return {name, parts, fp: [...fp]};
}

// ------------------------------------------------------------------ preview
let prevRO = null;

function initPreview(){
  const el = $("cprev");
  if (!prevR){
    prevR = new THREE.WebGLRenderer({antialias: true});
    prevR.setPixelRatio(Math.min(devicePixelRatio, 2));
    prevS = new THREE.Scene(); prevS.background = new THREE.Color(0x14161a);
    prevC = new THREE.PerspectiveCamera(45, 1, 0.1, 100000);
    prevCtl = new OrbitControls(prevC, prevR.domElement);
    prevCtl.enableDamping = true;
    prevS.add(new THREE.HemisphereLight(0xffffff, 0x334, 1.1));
    const sun = new THREE.DirectionalLight(0xffffff, 1.4);
    sun.position.set(80, 120, 60); prevS.add(sun);
    el.appendChild(prevR.domElement);
    prevC.position.set(60, 50, 80);
    const cv = prevR.domElement;
    cv.addEventListener("pointerdown", prevDown, true);
    cv.addEventListener("pointermove", prevMove, true);
    cv.addEventListener("pointerup", prevUp, true);
    cv.addEventListener("pointercancel", prevUp, true);
    // the preview fills the modal, so its height is no longer fixed: track the
    // real box instead of assuming 260px (that squashed the model)
    prevRO = new ResizeObserver(resizePreview);
    prevRO.observe(el);
  }
  resizePreview();
}

function resizePreview(){
  const el = $("cprev");
  if (!prevR || !prevC || !el) return;
  const r = el.getBoundingClientRect();
  const w = Math.max(1, Math.round(r.width));
  const h = Math.max(1, Math.round(r.height));
  if (w < 10 || h < 10) return;
  prevR.setSize(w, h);
  prevC.aspect = w / h;
  prevC.updateProjectionMatrix();
}

function currentParts(){
  return rows.filter(r => r.p || (hoverPick && hoverPick.uid === r.uid)).map(r => {
    const hovered = hoverPick && hoverPick.uid === r.uid;
    return {
      p: hovered ? hoverPick.p : r.p,
      role: roleOfPart(r),
      o: hovered ? [0, 0, 0] : [...r.o],
      ry: hovered ? 0 : r.ry,
      uid: r.uid,
    };
  });
}

function prevDeb(){ clearTimeout(prevTimer); prevTimer = setTimeout(updatePreview, 300); }

async function updatePreview(){
  if (!$("cmodal").classList.contains("open") || !prevR) return;
  const seq = (updatePreview.n = (updatePreview.n || 0) + 1);
  const picks = currentParts();
  if (!picks.length){
    if (prevGroup){ prevS.remove(prevGroup); prevGroup = null; }
    prevR.render(prevS, prevC); return;
  }
  let asm;
  try {
    asm = await assemble(picks, i => new THREE.MeshStandardMaterial({
      color: [0x9fb4cc, 0xd9a066, 0x8fd18f][i % 3], metalness: 0.05, roughness: 0.7 }));
  } catch (e){ return; }
  if (seq !== updatePreview.n || !$("cmodal").classList.contains("open")) return;
  if (prevGroup) prevS.remove(prevGroup);
  prevGroup = asm.group; prevS.add(prevGroup);
  if (!updatePreview.framed){
    // frame the very first assembly only: picking or hovering later keeps the
    // camera exactly where the user put it
    updatePreview.framed = true;
    const m = Math.max(asm.size.x, asm.size.y, asm.size.z);
    prevC.position.set(m * 0.9, m * 0.8, m * 1.2);
    prevCtl.target.set(0, 0, 0); prevCtl.update();
  }
  prevR.render(prevS, prevC);
}

// ----------------------------------------------------------------- dragging
let dragMesh = null, dragMode = "xz";

const dragPlane = new THREE.Plane();

const dragOff = new THREE.Vector3();

const dragRay = new THREE.Raycaster();

const dragPtr = new THREE.Vector2();

function prevPtr(e){
  const r = prevR.domElement.getBoundingClientRect();
  dragPtr.x = ((e.clientX - r.left) / r.width) * 2 - 1;
  dragPtr.y = -((e.clientY - r.top) / r.height) * 2 + 1;
}

function prevDown(e){
  if (!prevGroup || e.button !== 0) return;
  prevPtr(e);
  dragRay.setFromCamera(dragPtr, prevC);
  const hits = dragRay.intersectObjects(prevGroup.children, false);
  if (!hits.length) return;
  dragMesh = hits[0].object;
  dragMode = e.shiftKey ? "y" : "xz";
  const p = hits[0].point;
  dragOff.copy(p).sub(dragMesh.position);
  if (dragMode === "y"){
    const n = new THREE.Vector3();
    prevC.getWorldDirection(n); n.y = 0;
    if (n.lengthSq() < 1e-6) n.set(0, 0, 1);
    n.normalize();
    dragPlane.setFromNormalAndCoplanarPoint(n, p);
  } else dragPlane.set(new THREE.Vector3(0, 1, 0), -p.y);
  prevCtl.enabled = false;
  prevR.domElement.style.cursor = "grabbing";
  try { prevR.domElement.setPointerCapture(e.pointerId); } catch (err) {}
  e.stopPropagation();
  e.preventDefault();
}

function prevMove(e){
  if (!dragMesh) return;
  prevPtr(e);
  dragRay.setFromCamera(dragPtr, prevC);
  const p = new THREE.Vector3();
  if (!dragRay.ray.intersectPlane(dragPlane, p)) return;
  // coarse steps by default so parts land on clean edges (Ctrl = fine 0.1 mm)
  const step = (e.ctrlKey || e.metaKey) ? 0.1 : 0.5;
  const snap = v => Math.round(v / step) * step;
  if (dragMode === "y") dragMesh.position.y = snap(p.y - dragOff.y);
  else {
    dragMesh.position.x = snap(p.x - dragOff.x);
    dragMesh.position.z = snap(p.z - dragOff.z);
  }
  const u = dragMesh.userData;
  const row = u.uid && rowByUid(u.uid);
  if (row && u.auto){
    row.o = [snap(dragMesh.position.x - u.auto.x), snap(dragMesh.position.y - u.auto.yb),
             snap(dragMesh.position.z - u.auto.z)];
    dragMesh.position.set(u.auto.x + row.o[0], u.auto.yb + row.o[1], u.auto.z + row.o[2]);
    for (let k = 0; k < 3; k++){
      const inp = document.querySelector(`#cparts input[data-a="${k}"][data-row="${row.uid}"]`);
      if (inp) inp.value = (+row.o[k]).toFixed(1);
    }
  }
}

function prevUp(){
  if (!dragMesh) return;
  dragMesh = null;
  prevCtl.enabled = true;
  if (prevR) prevR.domElement.style.cursor = "";
  builderPush();          // dragging a part is an undoable step too
}

// ------------------------------------------------------------- undo / redo
let hist = [], hpos = -1, histLock = false;

function builderSnap(){
  return {name: $("cname").value, rows: builderRows()};
}

export function builderPush(){
  if (histLock) return;
  const snap = builderSnap();
  if (hpos >= 0 && JSON.stringify(hist[hpos]) === JSON.stringify(snap)) return;
  hist = hist.slice(0, hpos + 1);
  hist.push(snap);
  if (hist.length > 80) hist.shift();
  hpos = hist.length - 1;
}

function builderApply(s){
  histLock = true;
  $("cname").value = s.name || "";
  rows = s.rows.map(r => ({...r, o: [...r.o], f: {...r.f}}));
  histLock = false;
  hoverPick = null;
  renderParts();
  readBuilder();
  prevDeb();
  updatePreview();
}

export function builderUndo(){
  if (hpos <= 0) return false;
  builderApply(hist[--hpos]);
  return true;
}

export function builderRedo(){
  if (hpos + 1 >= hist.length) return false;
  builderApply(hist[++hpos]);
  return true;
}

export function builderHistory(){ return {size: hist.length, pos: hpos}; }

document.addEventListener("keydown", e => {
  if (!$("cmodal").classList.contains("open")) return;
  if (!(e.ctrlKey || e.metaKey)) return;
  const k = String(e.key).toLowerCase();
  if (k !== "z" && k !== "y") return;
  e.preventDefault();
  e.stopImmediatePropagation();
  if (k === "y" || e.shiftKey) builderRedo(); else builderUndo();
}, true);

// -------------------------------------------------------------------- save
$("csave").onclick = () => {
  const name = $("cname").value.trim();
  if (!name){
    const m = $("cmsg");
    m.className = "bad"; m.textContent = "give the tile a name before saving.";
    $("cname").focus();
    return;
  }
  const c = readBuilder();
  if (!c) return;
  c.name = name;
  if (editId){ c.id = editId; }
  apiSaveCustom(c).then(id => {
    c.id = id;
    const t = customs.find(x => x.id === id);
    if (t) Object.assign(t, JSON.parse(JSON.stringify(c)));
    else customs.push(JSON.parse(JSON.stringify(c)));
    return exportSTL(c.parts, id).then(() => {
      hoverPick = null; editId = null;
      $("cmodal").classList.remove("open");
      render();
    }, err => {
      hoverPick = null; editId = null;
      $("cmodal").classList.remove("open");
      render();
      showInfo("saved, but STL export failed: " + err.message);
    });
  }).catch(() => {
    const m = $("cmsg");
    m.className = "bad"; m.textContent = "save failed — is the server running?";
  });
  return;
};
