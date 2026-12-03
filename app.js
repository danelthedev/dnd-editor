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
  $("mname").textContent = `${it._label || it.n} · ${fmt(it.s)}`;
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
  const pats = [ /\.([A-Za-z]*)(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)(?!\d)(?!\.\d)/g,
                 /(?:^|[^0-9A-Za-z.])([A-Za-z]*)(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)(?!\d)(?!\.\d)/g ];
  for (const re of pats){
    let m; re.lastIndex = 0;
    while ((m = re.exec(n))){
      const a = parseFloat(m[2]), b = parseFloat(m[3]);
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
  if (state.tab === "models") return true;
  return it.r === "tiles" || it.r === "custom";
}
function passNoFp(it){
  if (!inTab(it)) return false;
  if (state.favOnly && !favs.has(keyOf(it))) return false;
  if (state.invOnly && !(inv[invKey(it)] > 0)) return false;
  if (state.q && !(it.n.toLowerCase().includes(state.q) || it.p.toLowerCase().includes(state.q))) return false;
  const ol = state.tab === "tiles" ? state.ol : state.ol2;
  const hasOl = it.t.includes("openlock"), unsup = it.t.includes("unsupported");
  if (ol === "ol" && !hasOl) return false;
  if (ol === "sup" && !(hasOl && !unsup)) return false;
  if (ol === "unsup" && !(hasOl && unsup)) return false;
  if (!["all", "ol", "sup", "unsup"].includes(ol) && !it.t.includes(ol)) return false;
  if (state.tab === "tiles"){
    if (state.type !== "all" && !it.p.toLowerCase().includes(state.type)) return false;
  } else {
    if (state.col !== "all" && it.c !== state.col) return false;
  }
  return true;
}
function pass(it){ return passNoFp(it) && dimOk(it._fp); }
function updateDimSelects(base){
  const dims = {};
  base.forEach(i => { if (i._fp) i._fp.forEach(v => dims[v] = (dims[v] || 0) + 1); });
  const ids = state.tab === "tiles"
    ? [["fpx", "fx", "X"], ["fpy", "fy", "Y"]]
    : [["mfpx", "mfx", "X"], ["mfpy", "mfy", "Y"]];
  for (const [id, key, label] of ids){
    const sel = $(id), cur = state[key];
    sel.innerHTML = `<option value="all">Any ${label}</option>` +
      Object.keys(dims).sort((a, b) => a - b)
        .map(v => `<option value="${v}">${v}″ (${dims[v].toLocaleString()})</option>`).join("");
    if (cur !== "all" && dims[cur]) sel.value = cur;
    else state[key] = "all";
  }
}
function fmt(n){ return n > 1048576 ? (n/1048576).toFixed(1)+"M" : Math.round(n/1024)+"K"; }
function pick(it){
  document.querySelectorAll("#tree .f.sel").forEach(b => b.classList.remove("sel"));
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
  const base = state.items.concat(customItems()).filter(passNoFp);
  const items = base.filter(it => dimOk(it._fp));
  updateDimSelects(base);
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
  $("stats").textContent = `${items.length.toLocaleString()} / ${scope.toLocaleString()} files · ★ ${favs.size} · 📦 ${_ou.toLocaleString()} pcs (${Object.keys(inv).length.toLocaleString()} types)`;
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
        buildCols();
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
function buildCols(){
  const colCount = {};
  state.items.concat(customItems()).forEach(i => colCount[i.c] = (colCount[i.c] || 0) + 1);
  const cols = ["all", ...Object.keys(colCount).sort((a, b) => colCount[b] - colCount[a])];
  $("colseg").innerHTML = cols.map(c =>
    `<button data-col="${c}"${c === state.col ? ' class="on"' : ""}>${COL_LABEL[c] || c}${c === "all" ? "" : " " + colCount[c].toLocaleString()}</button>`).join("");
  if (!cols.includes(state.col)) state.col = "all";
}
function setTab(tab){
  state.tab = tab;
  $("tab-tiles").classList.toggle("on", tab === "tiles");
  $("tab-models").classList.toggle("on", tab === "models");
  $("tileFilters").hidden = tab !== "tiles";
  $("modelFilters").hidden = tab !== "models";
  $("cnew").hidden = tab !== "tiles";
  render();
}
$("tab-tiles").onclick = () => setTab("tiles");
$("tab-models").onclick = () => setTab("models");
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
    buildCols();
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
  const CONN = ["openlock", "openforge", "dragonlock", "dragonbite", "magnetic", "infinitylock", "plain", "flex"];
  const names = {openlock: "OpenLock", openforge: "OpenForge", dragonlock: "DragonLock", dragonbite: "DragonBite", magnetic: "Magnetic", infinitylock: "InfinityLock", plain: "Plain", flex: "Flex"};
  const cc = {};
  state.items.forEach(i => i.t.forEach(t => { if (CONN.includes(t)) cc[t] = (cc[t] || 0) + 1; }));
  const connOpts = (withCounts, allLabel) => `<option value="all">${allLabel}</option>` +
    '<option value="sup">OL supported</option><option value="unsup">OL unsupported</option>' +
    CONN.filter(t => cc[t]).map(t => `<option value="${t}">${names[t]}${withCounts ? " (" + cc[t].toLocaleString() + ")" : ""}</option>`).join("");
  $("olsel").innerHTML = connOpts(true, "Any connector");
  $("olsel2").innerHTML = connOpts(true, "Any connector");

  buildCols();
  $("ccon").innerHTML = '<option value="all">Any lock</option>' +
    CONN.filter(t => cc[t]).map(t => `<option value="${t}">${names[t]}</option>`).join("");
  const ds = {};
  state.items.forEach(i => { if (i._fp) i._fp.forEach(v => ds[v] = 1); });
  const dopts = '<option value="all">Any $</option>' +
    Object.keys(ds).sort((a, b) => a - b).map(v => `<option value="${v}">${v}″</option>`).join("");
  $("cfx").innerHTML = dopts.replaceAll("Any $", "Any X");
  $("cfy").innerHTML = dopts.replaceAll("Any $", "Any Y");
  updateDimSelects(state.items.filter(i => i.t.length >= 0 && (state.tab === "models" || i.r === "tiles")));
  try { customs = await apiListCustoms(); }
  catch (e) { customs = []; }
  buildCols();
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
