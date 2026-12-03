import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';

const $ = id => document.getElementById(id);
const state = { items: [], q: "", tab: "tiles", type: "all", ol: "all", ol2: "all",
  fx: "all", fy: "all", mfx: "all", mfy: "all", col: "all",
  favOnly: false, invOnly: false };
const COL_LABEL = {all: "All", tiles: "Tiles", miniatures: "Minis", scatter: "Scatter",
  buildings: "Buildings", boats: "Boats", landscapes: "Landscapes",
  dungeonsticks: "Dungeon sticks", places_of_power: "Places of power",
  magnetic_wall_hangings: "Wall hangings", tools: "Tools", custom: "Custom"};
function curFx(){ return state.tab === "tiles" ? state.fx : state.mfx; }
function curFy(){ return state.tab === "tiles" ? state.fy : state.mfy; }
let favs = new Set();
try { favs = new Set(JSON.parse(localStorage.getItem("dndedit:favs") || "[]")); } catch (e) {}
function saveFavs(){ try { localStorage.setItem("dndedit:favs", JSON.stringify([...favs])); } catch (e) {} }
let inv = {};
function invKey(it){ return it.r + "/" + it.p; }
function invCount(it){ return inv[invKey(it)] | 0; }
function invBadge(f){ const n = inv[invKey(f)] | 0; return n ? `<span class="inv">×${n}</span>` : ""; }
async function apiSetInv(key, count){
  const r = await fetch("/api/inventory", {method: "POST",
    headers: {"Content-Type": "application/json"}, body: JSON.stringify({key, count})});
  if (!r.ok) throw new Error("save failed (" + r.status + ")");
  const d = await r.json();
  if (d.count > 0) inv[key] = d.count; else delete inv[key];
}
fetch("/api/inventory").then(r => r.json()).then(d => { inv = d.counts || {}; render(); }).catch(() => {});
let sel = null;
function updateMeta(it){
  sel = it || null;
  if (!it){ $("mname").textContent = "select a model…"; $("mcount").value = 0; return; }
  $("mname").textContent = it._label || it.n;
  $("mcount").value = invCount(it);
}
async function setSelCount(n){
  if (!sel) return;
  n = Math.max(0, Math.min(9999, Math.round(+n) || 0));
  $("mcount").value = n;
  try { await apiSetInv(invKey(sel), n); }
  catch (e){ $("mname").textContent = "save failed — is the server running?"; return; }
  render();
  const btn = document.querySelector(`#tree .f[data-p="${CSS.escape(sel.p)}"]`);
  if (btn) btn.classList.add("sel");
  updateMeta(sel);
}
$("mminus").onclick = () => setSelCount((+$("mcount").value || 0) - 1);
$("mplus").onclick = () => setSelCount((+$("mcount").value || 0) + 1);
$("mcount").onchange = e => setSelCount(e.target.value);
let customs = [];
async function apiListCustoms(){
  const r = await fetch("/api/customs");
  if (!r.ok) throw new Error("list failed");
  return (await r.json()).customs || [];
}
async function apiSaveCustom(c){
  const r = await fetch("/api/customs", {method: "POST",
    headers: {"Content-Type": "application/json"}, body: JSON.stringify(c)});
  if (!r.ok) throw new Error("save failed (" + r.status + ")");
  return (await r.json()).id;
}
async function apiDeleteCustom(id){
  const r = await fetch("/api/customs/" + encodeURIComponent(id), {method: "DELETE"});
  if (!r.ok) throw new Error("delete failed (" + r.status + ")");
}
const byPath = new Map();
function customItems(){
  return customs.map(c => {
    const tags = new Set(); let size = 0;
    c.parts.forEach(r => { const it = byPath.get(r.p); if (it){ it.t.forEach(t => tags.add(t)); size += it.s; } });
    const roles = [...new Set(c.parts.map(r => r.role))].join("+");
    const nm = c.name || "Untitled";
    return {p: "custom/" + roles + "/" + c.id, r: "custom", c: "custom", g: "custom", k: "tile",
      n: nm, s: size, e: "custom", t: [...tags], y: "custom", _fp: c.fp, _cid: c.id,
      _label: nm, _pills: pillsOf({n: "", t: [...tags], _fp: c.fp})};
  });
}
function fpOf(n){
  const out = [];
  let am;
  if ((am = n.match(/(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)\s*°/)) ||
      (am = n.match(/(\d+(?:\.\d+)?)\s*x\s*\+\s*(\d+)\s*°/))) {
    const a = Math.floor(parseFloat(am[1]));
    return (a && a <= 12) ? [a, a] : null;
  }
  if ((am = n.match(/x(\d+(?:\.\d+)?)\s*°/))) {
    const a = Math.floor(parseFloat(am[1]));
    return (a && a <= 12) ? [a, a] : null;
  }
  const pats = [ /\.([A-Za-z]*)(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)(?!\d)(?!\.\d)/g,
                 /(?:^|[^0-9A-Za-z.])([A-Za-z]*)(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)(?!\d)(?!\.\d)/g ];
  for (const re of pats){
    let m; re.lastIndex = 0;
    while ((m = re.exec(n))){
      let a = parseFloat(m[2]), b = parseFloat(m[3]);
      if (!a || !b) continue;
      if (/^mm(?![A-Za-z_])/i.test(n.slice(m.index + m[0].length))){ a = Math.round(a / 25.4 * 10) / 10; b = Math.round(b / 25.4 * 10) / 10; }
      else if (/^[_A-Za-z]/.test(n.slice(m.index + m[0].length))){ a = Math.floor(a); b = Math.floor(b); }
      if (a && b) out.push([a, b]);
    }
  }
  return out.find(([a, b]) => a <= 12 && b <= 12) || out[0] || null;
}
function dimOk(d, fx = curFx(), fy = curFy()){
  if (fx === "all" && fy === "all") return true;
  if (!d) return false;
  const a = d[0], b = d[1];
  if (fx !== "all" && a !== +fx && b !== +fx) return false;
  if (fy !== "all" && a !== +fy && b !== +fy) return false;
  if (fx !== "all" && fy !== "all"){
    if (fx === fy) return a === +fx && b === +fx;
    return (a === +fx && b === +fy) || (a === +fy && b === +fx);
  }
  return true; }

// ---------- 3D ----------
const view = $("view");
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
view.appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x14161a);
const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100000);
camera.position.set(60, 50, 80);
const ctl = new OrbitControls(camera, renderer.domElement);
ctl.enableDamping = true;
scene.add(new THREE.HemisphereLight(0xffffff, 0x334, 1.1));
const sun = new THREE.DirectionalLight(0xffffff, 1.4);
sun.position.set(80, 120, 60);
scene.add(sun);
const grid = new THREE.GridHelper(200, 40, 0x3a4150, 0x242932);
scene.add(grid);
let mesh = null;
let prevR = null, prevS = null, prevC = null, prevCtl = null, prevGroup = null, prevTimer = 0, hoverPick = null;
function size(){ const r = view.getBoundingClientRect();
  renderer.setSize(r.width, r.height); camera.aspect = r.width / r.height;
  camera.updateProjectionMatrix(); }
new ResizeObserver(size).observe(view); size();

const loader = new STLLoader();
function clearMesh(){ if (mesh){ scene.remove(mesh); mesh.traverse(o => { if (o.geometry && !o.userData.shared) o.geometry.dispose(); }); mesh = null; } }
function fitTo(obj){ const s = new THREE.Box3().setFromObject(obj).getSize(new THREE.Vector3());
  const m = Math.max(s.x, s.y, s.z);
  camera.position.set(m * 0.9, m * 0.8, m * 1.2); ctl.target.set(0, 0, 0); ctl.update(); return s; }
function showInfo(t){ console.debug("[dnd-editor]", t); }
function loadSTL(url, meta){
  $("load").style.display = "block";
  $("preview").style.display = "none";
  loader.load(url, g => {
    $("load").style.display = "none";
    g.rotateX(-Math.PI / 2); // STLs are Z-up (print orientation), scene is Y-up
    g.computeBoundingBox();
    clearMesh();
    const c = g.boundingBox.getCenter(new THREE.Vector3());
    const s = g.boundingBox.getSize(new THREE.Vector3());
    g.translate(-c.x, -c.y, -c.z);
    const mat = new THREE.MeshStandardMaterial({ color: 0x9fb4cc, metalness: 0.05, roughness: 0.7,
});
    mesh = new THREE.Mesh(g, mat);
    scene.add(mesh);
    fitTo(mesh);
    const mb = (meta.s/1048576);
    showInfo(`${meta.n} — ${mb < 1 ? Math.round(meta.s/1024)+" KB" : mb.toFixed(1)+" MB"} · ` +
      `${(g.attributes.position.count/3).toLocaleString()} tris · ` +
      `${s.x.toFixed(0)}×${s.y.toFixed(0)}×${s.z.toFixed(0)} mm`);
  }, undefined, () => { $("load").style.display = "none"; showInfo("load failed: " + meta.n); });
}
async function loadCustom(it){
  const c = customs.find(c => "custom/" + [...new Set(c.parts.map(r => r.role))].join("+") + "/" + c.id === it.p);
  if (!c) return;
  $("load").style.display = "block";
  clearMesh();
  const pal = [0x9fb4cc, 0xd9a066, 0x8fd18f, 0xd18fc9, 0x9c9ce0, 0x7cc4ff];
  let asm;
  try {
    asm = await assemble(c.parts, i => new THREE.MeshStandardMaterial({
      color: pal[i % pal.length], metalness: 0.05, roughness: 0.7,
}));
  } catch (e){ $("load").style.display = "none"; showInfo("load failed: " + it.n); return; }
  $("load").style.display = "none";
  mesh = asm.group;
  scene.add(mesh);
  fitTo(mesh);
  let tris = 0;
  mesh.traverse(o => { if (o.geometry) tris += o.geometry.attributes.position.count / 3; });
  const s = asm.size;
  showInfo(`${it.n} — custom, ${c.parts.length} parts: ` +
    c.parts.map(r => r.role + "=" + r.p.split("/").pop()).join(" · ") +
    ` — ${Math.round(tris).toLocaleString()} tris · ${s.x.toFixed(0)}×${s.y.toFixed(0)}×${s.z.toFixed(0)} mm`);
}
function tick(){ requestAnimationFrame(tick);
  ctl.update(); renderer.render(scene, camera);
  if (prevR && $("cmodal").classList.contains("open")){ prevCtl.update(); prevR.render(prevS, prevC); } }
tick();

// ---------- tree / filter / sort ----------
function keyOf(it){ return it.p; }
function inTab(it){
  if (state.tab !== "tiles") return true;
  return it.r === "tiles" || it.r === "custom";
}
function passScope(it){
  if (!inTab(it)) return false;
  if (state.favOnly && !favs.has(keyOf(it))) return false;
  if (state.invOnly && !(inv[invKey(it)] > 0)) return false;
  if (state.q && !(it.n.toLowerCase().includes(state.q) || it.p.toLowerCase().includes(state.q))) return false;
  if (state.tab === "tiles" && state.type !== "all" && !it.p.toLowerCase().includes(state.type)) return false;
  return true;
}
function passCol(it){
  if (state.tab === "tiles") return true;
  return state.col === "all" || it.c === state.col;
}
function olVal(){ return state.tab === "tiles" ? state.ol : state.ol2; }
function olMatch(it, ol){
  if (ol === "all") return true;
  const hasOl = it.t.includes("openlock"), unsup = it.t.includes("unsupported");
  if (ol === "sup") return hasOl && !unsup;
  if (ol === "unsup") return hasOl && unsup;
  return it.t.includes(ol);
}
function passOl(it){ return olMatch(it, olVal()); }
function axisVals(pool, other){
  const out = {};
  const o = other === "all" ? null : +other;
  pool.forEach(i => {
    if (!i._fp) return;
    const [a, b] = i._fp;
    if (o === null){ out[a] = (out[a] || 0) + 1; if (b !== a) out[b] = (out[b] || 0) + 1; }
    else if (a === o && b === o){ out[a] = (out[a] || 0) + 1; }
    else if (a === o){ out[b] = (out[b] || 0) + 1; }
    else if (b === o){ out[a] = (out[a] || 0) + 1; }
  });
  return out;
}
function passNoFp(it){ return passScope(it) && passCol(it) && passOl(it); }
function pass(it){ return passNoFp(it) && dimOk(it._fp); }
const CONN = ["openlock", "openforge", "dragonlock", "dragonbite", "magnetic", "infinitylock", "plain", "flex"];
const CONN_NAMES = {openlock: "OpenLock", openforge: "OpenForge", dragonlock: "DragonLock", dragonbite: "DragonBite", magnetic: "Magnetic", infinitylock: "InfinityLock", plain: "Plain", flex: "Flex"};
let colOrder = ["all"];
function olValid(pool, ol){
  if (ol === "all") return true;
  return pool.some(it => olMatch(it, ol));
}
function updateDimSel(id, key, dims, label){
  const vals = Object.keys(dims).map(Number).sort((a, b) => a - b);
  const cur = state[key];
  $(id).innerHTML = `<option value="all">Any ${label}</option>` +
    vals.map(v => `<option value="${v}">${v}″ (${dims[v].toLocaleString()})</option>`).join("");
  if (cur !== "all" && dims[cur]) $(id).value = cur;
  else state[key] = "all";
}
function updateDimUIs(valsX, valsY){
  if (state.tab === "tiles"){ updateDimSel("fpx", "fx", valsX, "X"); updateDimSel("fpy", "fy", valsY, "Y"); }
  else { updateDimSel("mfpx", "mfx", valsX, "X"); updateDimSel("mfpy", "mfy", valsY, "Y"); }
}
function olCounts(items){
  const cc = {};
  items.forEach(i => i.t.forEach(t => { if (CONN.includes(t)) cc[t] = (cc[t] || 0) + 1; }));
  return cc;
}
function updateOlSel(id, key, pool){
  const cc = olCounts(pool);
  const cur = state[key];
  const opts = [{v: "all", l: "Any connector"}, {v: "sup", l: "OL supported"}, {v: "unsup", l: "OL unsupported"}]
    .concat(CONN.filter(t => cc[t]).map(t => ({v: t, l: `${CONN_NAMES[t]} (${cc[t].toLocaleString()})`})));
  $(id).innerHTML = opts.map(o => `<option value="${o.v}">${o.l}</option>`).join("");
  if (opts.some(o => o.v === cur)) $(id).value = cur;
  else state[key] = "all";
}
function updateOlUIs(pool){
  if (state.tab === "tiles") updateOlSel("olsel", "ol", pool);
  else updateOlSel("olsel2", "ol2", pool);
}
function updateCols(colCounts){
  Object.keys(colCounts).forEach(c => { if (!colOrder.includes(c)) colOrder.push(c); });
  $("colseg").innerHTML = colOrder.map(c =>
    `<button data-col="${c}"${c === state.col ? ' class="on"' : (c !== "all" && !(colCounts[c] > 0) ? ' class="zero"' : "")}>${COL_LABEL[c] || c}${c === "all" ? "" : " " + (colCounts[c] || 0).toLocaleString()}</button>`).join("");
}
function fmt(n){ return n > 1048576 ? (n/1048576).toFixed(1)+"M" : Math.round(n/1024)+"K"; }
function pick(it){
  document.querySelectorAll("#tree .f.sel").forEach(b => b.classList.remove("sel"));
  if (state.tab === "dungeon"){
    brush = invKey(it);
    const bb = document.querySelector(`#tree .f[data-p="${CSS.escape(it.p)}"]`);
    if (bb) bb.classList.add("sel");
    updateGhost(); return;
  }
  const btn = document.querySelector(`#tree .f[data-p="${CSS.escape(it.p)}"]`);
  if (btn) btn.classList.add("sel");
  if (it.e === "custom") return loadCustom(it);
  const url = "/src/" + it.r + "/" + encodeURI(it.p).replace(/#/g, "%23");
  if (it.e === ".stl") loadSTL(url, it, it.c);
  else if ([".png",".jpg",".jpeg"].includes(it.e)){
    if (mesh){ scene.remove(mesh); mesh = null; }
    const pv = $("preview"); pv.style.display = "flex";
    pv.innerHTML = `<img src="${url}">`;
    showInfo(`${it.n} — ${fmt(it.s)}`);
  } else {
    showInfo(`${it.n} — ${fmt(it.s)} · no 3D preview for ${it.e || "this type"}`);
  }
  updateMeta(it);
}
function render(){
  const all = state.items.concat(customItems());
  let items = [];
  for (let pass = 0; pass < 5; pass++){
    const scopeAll = all.filter(passScope);
    const poolCol = scopeAll.filter(it => passOl(it) && dimOk(it._fp));
    const colCounts = {};
    poolCol.forEach(it => colCounts[it.c] = (colCounts[it.c] || 0) + 1);
    const poolOl = scopeAll.filter(it => passCol(it) && dimOk(it._fp));
    const poolD = scopeAll.filter(it => passCol(it) && passOl(it));
    const valsX = axisVals(poolD, curFy());
    const valsY = axisVals(poolD, curFx());
    let changed = false;
    if (state.tab !== "tiles" && state.col !== "all" && !(colCounts[state.col] > 0)){ state.col = "all"; changed = true; }
    if (!olValid(poolOl, olVal())){ if (state.tab === "tiles") state.ol = "all"; else state.ol2 = "all"; changed = true; }
    if (curFx() !== "all" && !valsX[curFx()]){ if (state.tab === "tiles") state.fx = "all"; else state.mfx = "all"; changed = true; }
    if (curFy() !== "all" && !valsY[curFy()]){ if (state.tab === "tiles") state.fy = "all"; else state.mfy = "all"; changed = true; }
    if (changed) continue;
    updateCols(colCounts);
    updateOlUIs(poolOl);
    updateDimUIs(valsX, valsY);
    items = scopeAll.filter(it => passCol(it) && passOl(it) && dimOk(it._fp));
    break;
  }
  const byId = new Map(items.map(i => [i.p, i]));
  // nest: top/…/file
  const root = {};
  for (const it of items){
    const parts = state.tab === "models"
      ? [COL_LABEL[it.c] || it.c, ...(it.c === "custom" ? it.p.split("/").slice(1) : it.p.split("/"))]
      : it.p.split("/");
    let node = root;
    for (let i = 0; i < parts.length - 1; i++) node = node[parts[i]] ??= {};
    (node[""] ??= []).push(it);
  }
  const esc = s => s.replace(/&/g,"&amp;").replace(/</g,"&lt;");
  function html(node, prefix){
    let h = "";
    const files = node[""] || [];
    files.sort((a,b) => (a._label || a.n).localeCompare(b._label || b.n));
    for (const d of Object.keys(node).filter(k => k !== "").sort()){
      const full = prefix ? prefix + "/" + d : d;
      h += `<details data-path="${esc(full)}"${prefix ? "" : " open"}><summary>${esc(d)}</summary>${html(node[d], full)}</details>`;
    }
    for (const f of files)
      h += `<button class="f" data-p="${esc(f.p)}" title="${esc(f.p)}"><span class="st${favs.has(f.p) ? " on" : ""}" data-s="${esc(f.p)}">${favs.has(f.p) ? "★" : "☆"}</span>${invBadge(f)}${nameHTML(f)}${f.e === "custom" ? `<span class="dl" data-g="${f._cid}" title="download STL">⤓</span><span class="edit" data-e="${f._cid}" title="edit custom tile">✎</span><span class="del" data-d="${f._cid}" title="delete custom tile">✕</span>` : ""}</button>`;
    return h;
  }
  const open = new Set([...$("tree").querySelectorAll("details[open]")].map(d => d.dataset.path));
  $("tree").innerHTML = html(root, "") || "<div style='color:var(--dim)'>no match</div>";
  $("tree").querySelectorAll("details").forEach(d => { if (open.has(d.dataset.path)) d.open = true; });
  const scope = state.items.concat(customItems()).filter(inTab).length;
  const _ou = Object.values(inv).reduce((a, b) => a + b, 0);
  $("stats").textContent = `${items.length.toLocaleString()} / ${scope.toLocaleString()} files · ★ ${favs.size} · ${_ou.toLocaleString()} pcs owned (${Object.keys(inv).length.toLocaleString()} types)`;
  $("tree").querySelectorAll(".f").forEach(b => b.onclick = e => {
    const dl = e.target.closest(".dl");
    if (dl){
      const a = document.createElement("a");
      a.href = "/api/customs/" + encodeURIComponent(dl.dataset.g) + "/stl";
      a.download = dl.dataset.g + ".stl";
      document.body.appendChild(a); a.click(); a.remove();
      return;
    }
    const ed = e.target.closest(".edit");
    if (ed){
      const c = customs.find(x => x.id === ed.dataset.e);
      if (c) openCustomEditor(c);
      return;
    }
    const del = e.target.closest(".del");
    if (del){
      const id = del.dataset.d;
      apiDeleteCustom(id).then(() => {
        customs = customs.filter(c => c.id !== id);
        [...favs].forEach(p => { if (p.startsWith("custom/") && p.endsWith("/" + id)) favs.delete(p); });
        saveFavs(); render();
      }).catch(() => showInfo("delete failed — is the server running?"));
      return;
    }
    const st = e.target.closest(".st");
    if (st){
      const p = st.dataset.s;
      if (favs.has(p)) favs.delete(p); else favs.add(p);
      saveFavs();
      if (state.favOnly) render();
      else { const on = favs.has(p); st.classList.toggle("on", on); st.textContent = on ? "★" : "☆"; }
      $("stats").textContent = $("stats").textContent.replace(/★ \d+/, "★ " + favs.size);
      return;
    }
    pick(byId.get(b.dataset.p));
  });
  ["favonly", "favonly2"].forEach(id => $(id).onclick = e => {
    state.favOnly = !state.favOnly;
    $("favonly").classList.toggle("on", state.favOnly);
    $("favonly2").classList.toggle("on", state.favOnly);
    render(); });
}
["invonly", "invonly2"].forEach(id => $(id).onclick = () => {
  state.invOnly = !state.invOnly;
  $("invonly").classList.toggle("on", state.invOnly);
  $("invonly2").classList.toggle("on", state.invOnly);
  render();
});
// ---------- dungeon ----------
const DU = 25.4, DGRID = 32;
let dungeons = [], dcur = null, brush = null, drot = 0, dirty = false;
let dgrp = null, dgrid = null, ghostBox = null, ghostMesh = null, dLoaded = false, hoverCell = null, dToken = 0;
const geomCache = new Map();
const CLIP_KEY = "tiles/bases/clips/OpenLOCK_Clip_v5.4.stl";
let showClips = true;
const clipMeshes = [];
const geomReady = new Map();
const dmat = new THREE.MeshStandardMaterial({color: 0x9fb4cc, metalness: 0.05, roughness: 0.7});
const clipGeo = new THREE.OctahedronGeometry(7);
const clipMat = new THREE.MeshBasicMaterial({color: 0xffb020, transparent: true, opacity: 0.9, depthTest: false});
const ghostBoxMat = new THREE.MeshBasicMaterial({color: 0x7cc4ff, transparent: true, opacity: 0.35, depthWrite: false});
const ghostMeshMat = new THREE.MeshStandardMaterial({color: 0x9fb4cc, transparent: true, opacity: 0.55, depthWrite: false});
function dItem(key){
  const i = key.indexOf("/");
  const r = key.slice(0, i), p = key.slice(i + 1);
  if (r === "custom") return customItems().find(c => c.p === p) || null;
  return state.items.find(it => it.r === r && it.p === p) || null;
}
function fpOf2(it){
  const fp = it._fp || null;
  if (!fp) return [1, 1];
  return [Math.max(1, Math.round(fp[0])), Math.max(1, Math.round(fp[1]))];
}
function rotFP(fp, r){ return (r % 180) ? [fp[1], fp[0]] : [fp[0], fp[1]]; }
function key2rc(k){ const [x, z] = k.split(",").map(Number); return [x, z]; }
function covers(x, z, fp){
  const cells = [];
  for (let i = 0; i < fp[0]; i++) for (let j = 0; j < fp[1]; j++) cells.push((x + i) + "," + (z + j));
  return cells;
}
function cellPos(x, z, fp){ return [(x + fp[0] / 2 - DGRID / 2) * DU, (z + fp[1] / 2 - DGRID / 2) * DU]; }
function geomFor(key){
  if (!geomCache.has(key)){
    geomCache.set(key, (async () => {
      const it = dItem(key);
      if (!it || it.e !== ".stl") return null;
      const url = "/src/" + it.r + "/" + encodeURI(it.p).replace(/#/g, "%23");
      const g = await new Promise((res, rej) => new STLLoader().load(url, res, undefined, rej));
      g.rotateX(-Math.PI / 2);
      g.computeBoundingBox();
      const bc = g.boundingBox.getCenter(new THREE.Vector3());
      g.translate(-bc.x, -g.boundingBox.min.y, -bc.z);
      return g;
    })().then(g => { geomReady.set(key, g); if (state.tab === "dungeon"){ updateGhost(); if (key === CLIP_KEY) renderDungeon(); } return g; }).catch(() => null));
  }
  return geomCache.get(key);
}
async function renderDungeon(){
  const t = ++dToken;
  if (!dgrp){ dgrp = new THREE.Group(); scene.add(dgrp); }
  dgrp.clear();
  if (!dcur){ renderNeeds(); return; }
  geomFor(CLIP_KEY);
  const jobs = [];
  for (const [k, pl] of Object.entries(dcur.cells)){
    const [x, z] = key2rc(k);
    const it = dItem(pl.k);
    const fp = rotFP(it ? fpOf2(it) : [1, 1], pl.r);
    const [wx, wz] = cellPos(x, z, fp);
    if (!it || it.e !== ".stl"){
      const m = new THREE.Mesh(new THREE.BoxGeometry(fp[0] * DU, 8, fp[1] * DU),
        new THREE.MeshBasicMaterial({color: 0xff5c5c, wireframe: true}));
      m.position.set(wx, 4, wz); dgrp.add(m); continue;
    }
    jobs.push(geomFor(pl.k).then(g => ({g, pl, x, z})));
  }
  const built = await Promise.all(jobs);
  if (t !== dToken) return;
  for (const {g, pl, x, z} of built){
    if (!g) continue;
    const it = dItem(pl.k);
    if (!it) continue;
    const fp = rotFP(fpOf2(it), pl.r);
    const [wx, wz] = cellPos(x, z, fp);
    const m = new THREE.Mesh(g, dmat);
    m.rotation.y = -pl.r * Math.PI / 180;
    m.position.set(wx, 0, wz);
    dgrp.add(m);
  }
  const {spots} = dungeonStats();
  const tops = new Map();
  for (const {g, pl, x, z} of built){
    if (!g || !dItem(pl.k)) continue;
    g.computeBoundingBox();
    tops.set(x + "," + z, g.boundingBox.max.y);
  }
  clipMeshes.length = 0;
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
    const h = Math.min(tops.get(s.a) ?? 8, tops.get(s.b) ?? 8);
    m.position.set(s.x, Math.max(3, h * 0.5), s.z);
    if (cg && s.nd !== clipLong) m.rotation.y = Math.PI / 2;
    m.renderOrder = 999;
    m.visible = showClips;
    dgrp.add(m);
    clipMeshes.push(m);
  }
  renderNeeds();
}
const LOCK_TAGS = ["openlock", "dragonlock", "dragonbite", "infinitylock", "magnetic"];
const TILEISH = ["tile", "floor", "wall", "door", "base"];
function joinable(it){
  if (!it) return false;
  if (it.t.includes("openlock")) return true;
  if (!TILEISH.includes(it.k)) return false;
  return !it.t.some(t => LOCK_TAGS.includes(t));
}
function dungeonStats(){
  const need = new Map(), occ = new Map();
  for (const [k, pl] of Object.entries(dcur ? dcur.cells : {})){
    need.set(pl.k, (need.get(pl.k) || 0) + 1);
    const it = dItem(pl.k);
    const fp = rotFP(it ? fpOf2(it) : [1, 1], pl.r);
    const [x, z] = key2rc(k);
    for (const c of covers(x, z, fp)) if (!occ.has(c)) occ.set(c, {pl, it, ak: k});
  }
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
    spots.push({x: (s.sx / s.n - DGRID / 2) * DU, z: (s.sz / s.n - DGRID / 2) * DU, a, b, nd: s.nd});
    clips++;
  }
  return {need, clips, spots};
}
function renderNeeds(){
  const sum = $("needsSum"), el = $("needs");
  if (!dcur || !Object.keys(dcur.cells).length){
    $("needsWin").hidden = true; return;
  }
  $("needsWin").hidden = false;
  const {need, clips} = dungeonStats();
  let have = 0, miss = 0;
  const rows = [...need.entries()].map(([k, n]) => {
    const h = inv[k] | 0, m = Math.max(0, n - h);
    have += Math.min(n, h); miss += m;
    const it = dItem(k);
    return {k, n, h, m, label: it ? (it._label || it.n) : k + " (missing file)"};
  }).sort((a, b) => b.m - a.m || b.n - a.n);
  const total = [...need.values()].reduce((a, b) => a + b, 0);
  sum.textContent = `${total} pcs · have ${have} · missing ${miss} · ~${clips} clips`;
  el.innerHTML = rows.map(r => `<div class='nr' data-k="${r.k.replace(/"/g, "&quot;")}"><span class='nm2'>${r.label} ×${r.n}</span><span class='${r.m ? "miss" : "ok"}'>${r.m ? "missing " + r.m : "have " + r.h}</span></div>`).join("");
  el.querySelectorAll(".nr").forEach(d => d.onclick = () => { const it = dItem(d.dataset.k); if (it) pick(it); });
}
let brushDeb = 0;
$("brushQ").oninput = e => {
  clearTimeout(brushDeb);
  brushDeb = setTimeout(() => { state.q = e.target.value.trim().toLowerCase(); render(); }, 150);
};
function eventCell(e){
  const r = renderer.domElement.getBoundingClientRect();
  const m = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1,
    -((e.clientY - r.top) / r.height) * 2 + 1);
  const rc = new THREE.Raycaster();
  rc.setFromCamera(m, camera);
  const t = -rc.ray.origin.y / rc.ray.direction.y;
  if (!isFinite(t) || t < 0) return null;
  const p = rc.ray.origin.clone().add(rc.ray.direction.clone().multiplyScalar(t));
  const x = Math.floor(p.x / DU + DGRID / 2), z = Math.floor(p.z / DU + DGRID / 2);
  if (x < 0 || z < 0 || x >= DGRID || z >= DGRID) return null;
  return [x, z];
}
function updateGhost(){
  if (!ghostBox){
    ghostBox = new THREE.Mesh(new THREE.BoxGeometry(DU, DU, DU), ghostBoxMat);
    ghostBox.visible = false; scene.add(ghostBox);
  }
  if (!ghostMesh){
    ghostMesh = new THREE.Mesh(new THREE.BufferGeometry(), ghostMeshMat);
    ghostMesh.visible = false; scene.add(ghostMesh);
  }
  ghostBox.visible = ghostMesh.visible = false;
  if (state.tab !== "dungeon" || !hoverCell || !dcur || !brush) return;
  const it = dItem(brush);
  if (it && it.e === ".stl" && !geomCache.has(brush)) geomFor(brush);
  const [fx, fz] = rotFP(it ? fpOf2(it) : [1, 1], drot);
  const [wx, wz] = cellPos(hoverCell[0], hoverCell[1], [fx, fz]);
  const ok = placeOk(hoverCell[0], hoverCell[1], [fx, fz]);
  const g = geomReady.get(brush);
  if (g){
    ghostMesh.geometry = g;
    ghostMesh.rotation.y = -drot * Math.PI / 180;
    ghostMesh.position.set(wx, 0, wz);
    ghostMeshMat.color.setHex(ok ? 0x9fb4cc : 0xff5c5c);
    ghostMesh.visible = true;
  } else {
    ghostBox.scale.set(fx, 1, fz);
    ghostBox.position.set(wx, DU / 2, wz);
    ghostBoxMat.color.setHex(ok ? 0x7cc4ff : 0xff5c5c);
    ghostBox.visible = true;
  }
}
function markDirty(){ dirty = true; $("dsave").textContent = "Save ●"; }
function occSet(){
  const occ = new Set();
  if (!dcur) return occ;
  for (const [k, pl] of Object.entries(dcur.cells)){
    const [x, z] = key2rc(k);
    const it = dItem(pl.k);
    const fp = rotFP(it ? fpOf2(it) : [1, 1], pl.r);
    for (const c of covers(x, z, fp)) occ.add(c);
  }
  return occ;
}
function placeOk(x, z, fp){
  if (x < 0 || z < 0 || x + fp[0] > DGRID || z + fp[1] > DGRID) return false;
  const occ = occSet();
  return !covers(x, z, fp).some(c => occ.has(c));
}
function rotateBrush(){
  drot = (drot + 90) % 360;
  updateGhost();
}
function paintAt(x, z){
  const it = brush && dItem(brush);
  if (!it) return;
  const fp = rotFP(fpOf2(it), drot);
  if (x + fp[0] > DGRID || z + fp[1] > DGRID) return;
  if (!placeOk(x, z, fp)) return;
  dcur.cells[x + "," + z] = {k: brush, r: drot};
  markDirty(); renderDungeon();
}
function eraseAt(x, z){
  const keys = Object.keys(dcur.cells);
  for (let i = keys.length - 1; i >= 0; i--){
    const [ax, az] = key2rc(keys[i]);
    const pl = dcur.cells[keys[i]];
    const it = dItem(pl.k);
    const fp = rotFP(it ? fpOf2(it) : [1, 1], pl.r);
    if (x >= ax && x < ax + fp[0] && z >= az && z < az + fp[1]){
      delete dcur.cells[keys[i]];
      markDirty(); renderDungeon(); return;
    }
  }
}
let pdPos = null;
renderer.domElement.addEventListener("pointerdown", e => { if (e.button === 0) pdPos = [e.clientX, e.clientY]; });
renderer.domElement.addEventListener("pointerup", e => {
  if (state.tab !== "dungeon" || !pdPos) return;
  const dx = e.clientX - pdPos[0], dy = e.clientY - pdPos[1];
  pdPos = null;
  if (e.button !== 0 || dx * dx + dy * dy > 36 || !dcur) return;
  const c = eventCell(e);
  if (!c) return;
  paintAt(c[0], c[1]);
});
renderer.domElement.addEventListener("contextmenu", e => {
  if (state.tab !== "dungeon" || !dcur) return;
  e.preventDefault();
  const c = eventCell(e);
  if (c) eraseAt(c[0], c[1]);
});
renderer.domElement.addEventListener("pointermove", e => {
  if (state.tab !== "dungeon"){ if (ghostBox) ghostBox.visible = false; if (ghostMesh) ghostMesh.visible = false; return; }
  hoverCell = eventCell(e); updateGhost();
});
async function enterDungeon(){
  if (!dgrid){
    dgrid = new THREE.GridHelper(DGRID * DU, DGRID, 0x7cc4ff, 0x2a3340);
    dgrid.visible = false; scene.add(dgrid);
  }
  if (!dgrp){ dgrp = new THREE.Group(); scene.add(dgrp); }
  dgrid.visible = true; grid.visible = false;
  clearMesh(); $("preview").style.display = "none";
  camera.position.set(DGRID * DU * 0.3, DGRID * DU * 0.55, DGRID * DU * 0.3);
  ctl.target.set(0, 0, 0); ctl.update();
  if (!dLoaded){ dLoaded = true; await refreshDungeons(); }
  $("needsWin").hidden = false;
  updateGhost(); renderDungeon();
}
function exitDungeon(){
  dToken++;
  if (dgrid) dgrid.visible = false;
  grid.visible = true;
  if (ghostBox) ghostBox.visible = false;
  if (ghostMesh) ghostMesh.visible = false;
  if (dgrp) dgrp.clear();
  $("needsWin").hidden = true;
  updateMeta(sel);
}
async function refreshDungeons(){
  let ds = [];
  try { ds = (await (await fetch("/api/dungeons")).json()).dungeons || []; } catch (e) {}
  dungeons = ds;
  $("dlist").innerHTML = `<option value="">— pick a dungeon —</option>` +
    ds.map(d => `<option value="${d.id}">${d.name} (${d.ncells})</option>`).join("");
  if (dcur && dcur.id) $("dlist").value = dcur.id;
}
async function openDungeon(id){
  if (!id){
    dcur = null; $("dname").value = "";
    dirty = false; $("dsave").textContent = "Save"; renderDungeon(); return;
  }
  try {
    const d = await (await fetch("/api/dungeons/" + encodeURIComponent(id))).json();
    dcur = {id, name: d.name, cells: d.cells || {}};
  } catch (e){ dcur = null; }
  $("dname").value = dcur ? dcur.name : "";
  dirty = false; $("dsave").textContent = "Save";
  renderDungeon();
}
$("dlist").onchange = e => {
  if (dirty && dcur && !confirm("Discard unsaved changes?")){ e.target.value = dcur.id || ""; return; }
  openDungeon(e.target.value);
};
$("needsHead").onclick = () => {
  const w = $("needsWin");
  w.classList.toggle("closed");
  $("needsTog").textContent = w.classList.contains("closed") ? "+" : "–";
};
$("clipTog").onclick = e => {
  e.stopPropagation();
  showClips = !showClips;
  $("clipTog").classList.toggle("off", !showClips);
  clipMeshes.forEach(m => m.visible = showClips);
};
$("dnew").onclick = () => {
  if (dirty && dcur && !confirm("Discard unsaved changes?")) return;
  dcur = {id: null, name: "", cells: {}};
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
      body: JSON.stringify({id: dcur.id, name: dcur.name, cells: dcur.cells})});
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
document.addEventListener("keydown", e => {
  if (state.tab !== "dungeon") return;
  const a = document.activeElement;
  if (a && (a.tagName === "INPUT" || a.tagName === "SELECT" || a.tagName === "TEXTAREA")) return;
  if (e.key === "r" || e.key === "R") rotateBrush();
});
let deb = 0;
$("q").oninput = e => { clearTimeout(deb);
  deb = setTimeout(() => { state.q = e.target.value.trim().toLowerCase(); render(); }, 150); };
$("typeseg").querySelectorAll("button").forEach(b => b.onclick = () => {
  $("typeseg").querySelectorAll("button").forEach(x => x.classList.remove("on"));
  b.classList.add("on"); state.type = b.dataset.type; render(); });
$("olsel").onchange = e => { state.ol = e.target.value; render(); };
$("olsel2").onchange = e => { state.ol2 = e.target.value; render(); };
$("fpx").onchange = e => { state.fx = e.target.value; render(); };
$("fpy").onchange = e => { state.fy = e.target.value; render(); };
$("mfpx").onchange = e => { state.mfx = e.target.value; render(); };
$("mfpy").onchange = e => { state.mfy = e.target.value; render(); };
$("colseg").addEventListener("click", e => {
  const b = e.target.closest("button[data-col]");
  if (!b) return;
  $("colseg").querySelectorAll("button").forEach(x => x.classList.remove("on"));
  b.classList.add("on"); state.col = b.dataset.col; render();
});
function setTab(tab){
  state.tab = tab;
  $("tab-tiles").classList.toggle("on", tab === "tiles");
  $("tab-models").classList.toggle("on", tab === "models");
  $("tab-dungeon").classList.toggle("on", tab === "dungeon");
  $("tileFilters").hidden = tab !== "tiles";
  $("modelFilters").hidden = tab !== "models" && tab !== "dungeon";
  $("dungeonControls").hidden = tab !== "dungeon";
  $("cnew").hidden = tab !== "tiles";
  if (tab === "dungeon") enterDungeon(); else exitDungeon();
  if (tab === "dungeon") $("brushQ").value = state.q;
  if (tab === "tiles") $("q").value = state.q;
  render();
}
$("tab-tiles").onclick = () => setTab("tiles");
$("tab-models").onclick = () => setTab("models");
$("tab-dungeon").onclick = () => setTab("dungeon");
$("cnew").onclick = () => openCustomEditor(null);
function openCustomEditor(c){
  editId = c ? c.id : null;
  $("cmodaltitle").textContent = c ? "Edit custom tile" : "New custom tile";
  const set = (id, p) => {
    const it = p && byPath.get(p);
    $(id).value = it ? dispLabel(it) + (it._fp ? " · " + it._fp.join("×") : "") : "";
    if (it){ $(id).dataset.p = p; $(id).title = p; }
    else { delete $(id).dataset.p; $(id).title = ""; }
  };
  $("cname").value = c ? c.name : "";
  set("cbase", c && c.parts[0] && c.parts[0].p);
  set("cfloor", c && c.parts[1] && c.parts[1].p);
  set("cextra", c && c.parts[2] && c.parts[2].p);
  $("cmsg").className = ""; $("cmsg").textContent = "";
  lastListKey = "§"; lastBaseKey = "§";
  Object.keys(adj).forEach(k => { adj[k] = {o: [0, 0, 0], ry: 0}; adjFor[k] = ""; });
  if (c) c.parts.forEach((r, i) => {
    const k = ["base", "floor", "extra"][i];
    if (r.o) adj[k].o = [...r.o];
    if (r.ry) adj[k].ry = r.ry;
    adjFor[k] = r.p;
  });
  $("cmodal").classList.add("open");
  fillLists(true); hideLBs(); hoverPick = null; updatePreview.fit = null; refreshAdj(); initPreview(); updatePreview();
  $("cname").focus();
}
$("ccancel").onclick = () => { editId = null; $("cmodal").classList.remove("open"); };
$("cmodal").addEventListener("click", e => { if (e.target.id === "cmodal") $("cmodal").classList.remove("open"); });
function wallLen(n){
  const out = [];
  const res = [ /\.([A-Za-z]*)(\d+(?:\.\d+)?)\s*x(?!\d)(?!\.\d)/g,
                /(?:^|[^0-9A-Za-z.])([A-Za-z]*)(\d+(?:\.\d+)?)\s*x(?!\d)(?!\.\d)/g ];
  for (const re of res){
    let m; re.lastIndex = 0;
    while ((m = re.exec(n))){
      const v = parseFloat(m[2]);
      if (v) out.push(v);
    }
  }
  return out.find(v => v <= 12) ?? out[0] ?? null;
}
function fpEq(a, b){ if (!a || !b) return false;
  const s = x => [...x].sort((m, n) => m - n).join("x"); return s(a) === s(b); }
const PILL_CONN = ["openlock", "openforge", "dragonlock", "dragonbite", "magnetic", "infinitylock", "plain", "flex", "unsupported", "topless", "filament", "snap"];
const STOPWORDS = new Set([...PILL_CONN, "side", "low"]);
function labelOf(n){
  let s = String(n).replace(/\.[a-z0-9]+$/i, "");
  s = s.replace(/\d+(?:\.\d+)?\s*x(?:\s*\d+(?:\.\d+)?)?/gi, " ");
  const words = s.split(/[\s._%+#,\-()]+/).filter(w => w && !STOPWORDS.has(w.toLowerCase()));
  const out = words.join(" ").replace(/\s+/g, " ").trim();
  return out || s.replace(/[\s._%+#,\-()]+/g, " ").trim();
}
function pillsOf(it){
  const p = [];
  if (it._fp) p.push(it._fp.join("×"));
  else { const L = wallLen(it.n); if (L !== null) p.push("L" + L); }
  for (const t of it.t || []) if (PILL_CONN.includes(t)) p.push(t);
  return p;
}
function nameHTML(it){
  const pills = (it._pills || []).map(t => `<i>${escA(t)}</i>`).join("");
  return `<span class="nm">${escA(it._label || it.n)}</span><span class="tags">${pills}</span>`;
}
const escA = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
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
async function exportSTL(parts, id){
  const asm = await assemble(parts, () => new THREE.MeshStandardMaterial());
  const verts = mergeGeometry(asm.group);
  if (!verts.length) throw new Error("empty mesh");
  const buf = binarySTL(verts);
  const r = await fetch("/api/customs/" + encodeURIComponent(id) + "/stl",
    {method: "PUT", headers: {"Content-Type": "model/stl"}, body: buf});
  if (!r.ok) throw new Error("stl upload failed (" + r.status + ")");
}
function dispLabel(it){ return it._label || it.n; }
function resolveInput(id){
  const el = $(id);
  if (el.dataset.p && byPath.has(el.dataset.p)) return {it: byPath.get(el.dataset.p), hits: 1};
  return resolveItem(el.value);
}
let editId = null;
let lastListKey = "§", lastBaseKey = "§";
const listOpts = {cbase: [], cfloor: [], cextra: []};
const LB = {cbase: "lb-base", cfloor: "lb-floor", cextra: "lb-extra"};
function fillLists(all){
  const mfx = $("cfx").value, mfy = $("cfy").value, mcon = $("ccon").value;
  const pokon = i => mcon === "all" || i.t.includes(mcon);
  const pokfp = i => {
    if (mfx === "all" && mfy === "all") return true;
    if (!i._fp) return false;
    const a = i._fp[0], b = i._fp[1], x = +mfx, y = +mfy;
    if (mfx !== "all" && mfy !== "all"){
      if (mfx === mfy) return a === x && b === x;
      return (a === x && b === y) || (a === y && b === x);
    }
    const v = mfx !== "all" ? x : y;
    return a === v || b === v;
  };
  const pool = state.items.filter(i => i.r === "tiles");
  const isBase = i => /(^|\/)bases\//.test(i.p.toLowerCase());
  const noBase = p => !p.includes("/floors/") && !p.includes("wall_on_tile") && !p.includes("wall,floor");
  const baseKey = [mfx, mfy, mcon].join("|");
  if (all || baseKey !== lastBaseKey){ lastBaseKey = baseKey; listOpts.cbase = pool.filter(i => i._fp && i.p.split("/")[0] === "bases" && pokon(i) && pokfp(i)); }
  const b = resolveInput("cbase").it;
  const bfp = b && b._fp, key = [bfp ? bfp.join("x") : "", mfx, mfy, mcon].join("|");
  if (key !== lastListKey){
    lastListKey = key;
    listOpts.cfloor = pool.filter(i => {
      const p = i.p.toLowerCase();
      return p.includes("floor") && noBase(p) && !isBase(i) && pokon(i) && pokfp(i) && (!bfp || fpEq(i._fp, bfp));
    });
    listOpts.cextra = pool.filter(i => {
      const p = i.p.toLowerCase();
      if (isBase(i) || p.includes("floor")) return false;
      if (!pokon(i) || !pokfp(i)) return false;
      if (!bfp) return true;
      if (i._fp){
        if (fpEq(i._fp, bfp)) return true;
        return bfp.includes(Math.max(...i._fp));
      }
      const L = wallLen(i.n);
      if (L === null) return true;
      return L === bfp[0] || L === bfp[1];
    });
  }
  ["cbase", "cfloor", "cextra"].forEach(id => { if (!$(LB[id]).hidden) renderLB(id); });
}
function renderLB(id){
  const q = $(id).value.trim();
  const all = listOpts[id];
  hoverPick = null;
  const hits = (q && !resolveItem(q).it) ? all.filter(i => i.n.toLowerCase().includes(q.toLowerCase()) || i.p.toLowerCase().includes(q.toLowerCase())) : all;
  const cap = hits.slice(0, 200);
  const box = $(LB[id]);
  box.innerHTML = cap.map(i => `<div data-p="${escA(i.p)}" title="${escA(i.p)}">${nameHTML(i)}</div>`).join("") +
    (hits.length > 200 ? `<div class="more">…${(hits.length - 200).toLocaleString()} more — keep typing</div>` : (hits.length ? "" : `<div class="more">no match</div>`));
  box.hidden = false;
  box.querySelectorAll("div[data-p]").forEach(d => {
    d.onclick = () => {
      const it = byPath.get(d.dataset.p);
      $(id).value = it ? dispLabel(it) + (it._fp ? " · " + it._fp.join("×") : "") : d.dataset.p;
      $(id).dataset.p = d.dataset.p;
      $(id).title = d.dataset.p;
      box.hidden = true; hoverPick = null;
      fillLists(false); refreshAdj(); readBuilder(); prevDeb();
    };
    d.onmouseenter = () => { hoverPick = {slot: id.replace(/^c/, ""), p: d.dataset.p}; updatePreview(); };
    d.onmouseleave = () => { if (hoverPick && hoverPick.p === d.dataset.p){ hoverPick = null; updatePreview(); } };
  });
}
function hideLBs(){ ["lb-base", "lb-floor", "lb-extra"].forEach(l => $(l).hidden = true); }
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
  }
  const r = el.getBoundingClientRect();
  if (r.width > 10){ prevR.setSize(r.width, 260); prevC.aspect = r.width / 260; prevC.updateProjectionMatrix(); }
}
const geoCache = new Map();
function getGeo(p){
  if (!geoCache.has(p)) geoCache.set(p, loader.loadAsync("/tiles/" + encodeURI(p).replace(/#/g, "%23")).then(g => { g.rotateX(-Math.PI / 2); g.computeBoundingBox(); return g; }));
  return geoCache.get(p);
}
async function assemble(parts, matFn){
  const geos = await Promise.all(parts.map(r => getGeo(r.p)));
  const group = new THREE.Group();
  let y = 0;
  geos.forEach((g, i) => {
    const m = new THREE.Mesh(g, matFn(i));
    m.userData.shared = true;
    m.rotation.y = ((parts[i].ry || 0) * Math.PI) / 180;
    m.updateMatrix();
    const bb = new THREE.Box3().setFromObject(m);
    const o = parts[i].o || [0, 0, 0];
    m.position.set(-(bb.max.x + bb.min.x) / 2 + o[0], y - bb.min.y + o[1], -(bb.max.z + bb.min.z) / 2 + o[2]);
    m.userData.slot = parts[i].role;
    m.userData.auto = {x: -(bb.max.x + bb.min.x) / 2, yb: y - bb.min.y, z: -(bb.max.z + bb.min.z) / 2};
    y += bb.max.y - bb.min.y;
    group.add(m);
  });
  const box = new THREE.Box3().setFromObject(group);
  group.position.sub(box.getCenter(new THREE.Vector3()));
  return {group, size: box.getSize(new THREE.Vector3())};
}
const adj = {base: {o: [0, 0, 0], ry: 0}, floor: {o: [0, 0, 0], ry: 0}, extra: {o: [0, 0, 0], ry: 0}};
const adjFor = {base: "", floor: "", extra: ""};
function refreshAdj(){
  const slots = [["base", "cbase", "Base"], ["floor", "cfloor", "Floor"], ["extra", "cextra", "Extra"]];
  let html = "";
  slots.forEach(([slot, id, label]) => {
    const r = resolveInput(id);
    const key = r.it ? r.it.p : "";
    if (key !== adjFor[slot]){ adjFor[slot] = key; adj[slot] = {o: [0, 0, 0], ry: 0}; }
    if (!r.it) return;
    const a = adj[slot], nm = dispLabel(r.it);
    html += `<div class="arow"><span>${label} · ${nm}</span>` +
      [["X", 0], ["Y", 1], ["Z", 2]].map(([ax, k]) => `<label>${ax}<input type="number" step="0.5" data-slot="${slot}" data-k="${k}" value="${a.o[k]}"></label>`).join("") +
      `<label>R<select data-slot="${slot}">${[0, 90, 180, 270].map(v => `<option${v === a.ry ? " selected" : ""}>${v}</option>`).join("")}</select></label></div>`;
  });
  const el = $("cadj");
  el.innerHTML = html;
  el.querySelectorAll("input").forEach(inp => inp.onchange = () => {
    adj[inp.dataset.slot].o[+inp.dataset.k] = parseFloat(inp.value) || 0;
    updatePreview();
  });
  el.querySelectorAll("select").forEach(sel => sel.onchange = () => {
    adj[sel.dataset.slot].ry = +sel.value || 0;
    updatePreview();
  });
}
function prevDeb(){ clearTimeout(prevTimer); prevTimer = setTimeout(updatePreview, 300); }
async function updatePreview(){
  if (!$("cmodal").classList.contains("open") || !prevR) return;
  const seq = (updatePreview.n = (updatePreview.n || 0) + 1);
  const picks = [["base", "cbase"], ["floor", "cfloor"], ["extra", "cextra"]].map(([slot, id]) => {
    if (hoverPick && hoverPick.slot === slot) return {p: hoverPick.p, role: slot, o: [0, 0, 0], ry: 0};
    const r = resolveInput(id);
    return r.it ? {p: r.it.p, role: slot, o: [...adj[slot].o], ry: adj[slot].ry} : null;
  }).filter(Boolean);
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
  const fkey = picks.map(r => r.p + "|" + (r.ry || 0)).join(";");
  if (fkey !== updatePreview.fit){
    updatePreview.fit = fkey;
    const m = Math.max(asm.size.x, asm.size.y, asm.size.z);
    prevC.position.set(m * 0.9, m * 0.8, m * 1.2);
    prevCtl.target.set(0, 0, 0); prevCtl.update();
  }
  prevR.render(prevS, prevC);
}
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
  if (dragMode === "y") dragMesh.position.y = p.y - dragOff.y;
  else { dragMesh.position.x = p.x - dragOff.x; dragMesh.position.z = p.z - dragOff.z; }
  const u = dragMesh.userData, slot = u.slot;
  if (slot && adj[slot] && u.auto){
    const q = v => Math.round(v * 10) / 10;
    adj[slot].o = [q(dragMesh.position.x - u.auto.x), q(dragMesh.position.y - u.auto.yb), q(dragMesh.position.z - u.auto.z)];
    dragMesh.position.set(u.auto.x + adj[slot].o[0], u.auto.yb + adj[slot].o[1], u.auto.z + adj[slot].o[2]);
    for (let k = 0; k < 3; k++){
      const inp = document.querySelector(`#cadj input[data-slot="${slot}"][data-k="${k}"]`);
      if (inp) inp.value = (+adj[slot].o[k]).toFixed(1);
    }
  }
}
function prevUp(){
  if (!dragMesh) return;
  dragMesh = null;
  prevCtl.enabled = true;
  if (prevR) prevR.domElement.style.cursor = "";
}
function readBuilder(){
  const rB = resolveInput("cbase"), rF = resolveInput("cfloor"), rX = resolveInput("cextra");
  const base = rB.it, floor = rF.it, extra = ($("cextra").value.trim() || $("cextra").dataset.p) ? rX.it : null;
  const msg = $("cmsg");
  const name = $("cname").value.trim();
  const bad = t => { msg.className = "bad"; msg.textContent = t; return null; };
  const nohit = (r, what) => r.hits ? `${what}: ${r.hits} matches — be more specific.` : `${what}: no match, pick from the list.`;
  if (!name) return bad("name it first.");
  if (!base) return bad(nohit(rB, "base"));
  if (!floor) return bad(nohit(rF, "floor"));
  if ($("cextra").value.trim() && !extra) return bad(nohit(rX, "extra"));
  if (base.p.split("/")[0] !== "bases") return bad("base must come from the bases/ group.");
  if (!floor.p.toLowerCase().includes("floor")) return bad("floor must be a floor piece.");
  if (!base._fp) return bad("base has no footprint in its name — pick another.");
  if (!floor._fp) return bad("floor has no footprint in its name — pick another.");
  if (!fpEq(base._fp, floor._fp)) return bad(`mismatch: base ${base._fp.join("×")} vs floor ${floor._fp.join("×")}.`);
  const A = s => ({o: [...adj[s].o], ry: adj[s].ry});
  const parts = [{p: base.p, role: "base", ...A("base")}, {p: floor.p, role: "floor", ...A("floor")}];
  const conn = it => [...new Set((it.t || []).filter(t => t !== "unsupported"))].join("+") || "no tags";
  let note = `base ${base._fp.join("×")} [${conn(base)}] + floor ${floor._fp.join("×")} [${conn(floor)}] ✓`;
  if (extra){
    if (extra._fp){
      if (fpEq(base._fp, extra._fp)) note += ` + extra ${extra._fp.join("×")} ✓`;
      else {
        const L = Math.max(...extra._fp);
        if (!base._fp.includes(L)) return bad(`extra ${extra._fp.join("×")} fits neither base side ${base._fp.join("×")}.`);
        note += ` + extra length ${L} on ${base._fp.join("×")} base ✓`;
      }
    } else {
      const L = wallLen(extra.n);
      if (L === null) note += `\nnote: extra size unknown (${extra.n}) — saved anyway.`;
      else if (L !== base._fp[0] && L !== base._fp[1]) return bad(`wall length ${L} fits neither base side ${base._fp.join("×")}.`);
      else note += ` + wall length ${L} ✓`;
    }
    const pl = extra.p.toLowerCase();
    const role = pl.includes("wall") ? "wall" : pl.includes("corner") ? "corner" : pl.includes("door") ? "door" : "extra";
    parts.push({p: extra.p, role, o: [...adj.extra.o], ry: adj.extra.ry});
  }
  msg.className = "ok"; msg.textContent = note + "\nready to save.";
  return {name, parts, fp: [...base._fp]};
}
["cbase", "cfloor", "cextra"].forEach(id => $(id).addEventListener("input", () => {
  delete $(id).dataset.p; $(id).title = "";
  if ($("cname").value.trim() || $("cbase").value || $("cfloor").value) readBuilder();
  fillLists(false); refreshAdj(); renderLB(id); prevDeb();
}));
["ccon", "cfx", "cfy"].forEach(id => $(id).addEventListener("change", () => fillLists(false)));
["cbase", "cfloor", "cextra"].forEach(id => {
  $(id).addEventListener("focus", () => { if (!$(id).value) showLB(id); });
});
function showLB(id){
  ["lb-base", "lb-floor", "lb-extra"].forEach(l => { if (l !== LB[id]) $(l).hidden = true; });
  renderLB(id);
}
document.querySelectorAll("[data-pick]").forEach(b => b.onclick = e => {
  e.preventDefault();
  const id = b.dataset.pick, lb = $(LB[id]);
  if (lb.hidden) showLB(id); else lb.hidden = true;
});
document.addEventListener("click", e => {
  if (!e.target.closest(".pickrow,.picklist,[data-pick],label")) hideLBs();
});
$("csave").onclick = () => {
  const c = readBuilder();
  if (!c) return;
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

fetch("/api/index").then(r => r.json()).then(async j => {
  if (j.error){ $("stats").textContent = j.error; return; }
  state.items = j.items.filter(i => i.e === ".stl");
  state.items.forEach(i => { i._fp = fpOf(i.n); if (i.r === "tiles") byPath.set(i.p, i); i._label = labelOf(i.n); i._pills = pillsOf(i); });

  { const cc0 = {}; state.items.forEach(i => cc0[i.c] = (cc0[i.c] || 0) + 1);
    colOrder = ["all", ...Object.keys(cc0).sort((a, b) => cc0[b] - cc0[a])]; }
  $("ccon").innerHTML = '<option value="all">Any lock</option>' +
    CONN.map(t => `<option value="${t}">${CONN_NAMES[t]}</option>`).join("");
  const ds = {};
  state.items.forEach(i => { if (i._fp) i._fp.forEach(v => ds[v] = 1); });
  const dopts = '<option value="all">Any $</option>' +
    Object.keys(ds).sort((a, b) => a - b).map(v => `<option value="${v}">${v}″</option>`).join("");
  $("cfx").innerHTML = dopts.replaceAll("Any $", "Any X");
  $("cfy").innerHTML = dopts.replaceAll("Any $", "Any Y");
  try { customs = await apiListCustoms(); }
  catch (e) { customs = []; }
  // backfill STL exports for older customs saved before STL export existed
  customs.filter(c => !c.hasStl && Array.isArray(c.parts)).forEach(c => {
    exportSTL(c.parts, c.id).catch(() => {});
  });
  try {
    const ls = JSON.parse(localStorage.getItem("dndedit:customs") || "[]");
    const have = new Set(customs.map(c => c.id));
    for (const c of Array.isArray(ls) ? ls : []){
      if (!c || !c.id || have.has(c.id)) continue;
      try { const id = await apiSaveCustom(c); c.id = id; customs.push(c); have.add(id); }
      catch (e) {}
    }
    localStorage.removeItem("dndedit:customs");
  } catch (e) {}
  $("stats").textContent = `${state.items.length.toLocaleString()} files indexed`;
  render();
});
