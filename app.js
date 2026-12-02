import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';

const $ = id => document.getElementById(id);
const state = { items: [], q: "", sort: "name", type: "all", ol: "all", fx: "all", fy: "all", favOnly: false };
let favs = new Set();
try { favs = new Set(JSON.parse(localStorage.getItem("dndedit:favs") || "[]")); } catch (e) {}
function saveFavs(){ try { localStorage.setItem("dndedit:favs", JSON.stringify([...favs])); } catch (e) {} }
function fpOf(n){ const m = n.match(/(\d+)\s*x\s*(\d+)/i);
  if (!m || !+m[1] || !+m[2]) return null;
  return [+m[1], +m[2]]; }
function dimOk(d){
  if (state.fx === "all" && state.fy === "all") return true;
  if (!d) return false;
  const fx = state.fx, fy = state.fy, a = d[0], b = d[1];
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
let mesh = null, autoRot = false;
function size(){ const r = view.getBoundingClientRect();
  renderer.setSize(r.width, r.height); camera.aspect = r.width / r.height;
  camera.updateProjectionMatrix(); }
new ResizeObserver(size).observe(view); size();

const loader = new STLLoader();
function showInfo(t){ $("info").textContent = t; }
function loadSTL(url, meta){
  $("load").style.display = "block";
  $("preview").style.display = "none";
  loader.load(url, g => {
    $("load").style.display = "none";
    g.rotateX(-Math.PI / 2); // STLs are Z-up (print orientation), scene is Y-up
    g.computeBoundingBox();
    if (mesh){ scene.remove(mesh); mesh.geometry.dispose(); }
    const c = g.boundingBox.getCenter(new THREE.Vector3());
    const s = g.boundingBox.getSize(new THREE.Vector3());
    g.translate(-c.x, -c.y, -c.z);
    const mat = new THREE.MeshStandardMaterial({ color: 0x9fb4cc, metalness: 0.05, roughness: 0.7,
      wireframe: $("b-wire").classList.contains("on") });
    mesh = new THREE.Mesh(g, mat);
    scene.add(mesh);
    const m = Math.max(s.x, s.y, s.z);
    camera.position.set(m*0.9, m*0.8, m*1.2);
    ctl.target.set(0, 0, 0); ctl.update();
    const mb = (meta.s/1048576);
    showInfo(`${meta.n} — ${mb < 1 ? Math.round(meta.s/1024)+" KB" : mb.toFixed(1)+" MB"} · ` +
      `${(g.attributes.position.count/3).toLocaleString()} tris · ` +
      `${s.x.toFixed(0)}×${s.y.toFixed(0)}×${s.z.toFixed(0)} mm`);
  }, undefined, () => { $("load").style.display = "none"; showInfo("load failed: " + meta.n); });
}
function tick(){ requestAnimationFrame(tick);
  if (autoRot && mesh) mesh.rotation.y += 0.008;
  ctl.update(); renderer.render(scene, camera); }
tick();
$("b-wire").onclick = e => { e.target.classList.toggle("on");
  if (mesh) mesh.material.wireframe = e.target.classList.contains("on"); };
$("b-rot").onclick = e => { autoRot = !autoRot; e.target.classList.toggle("on", autoRot); };
$("b-reset").onclick = () => { if (!mesh) return;
  const s = mesh.geometry.boundingBox.getSize(new THREE.Vector3());
  const m = Math.max(s.x, s.y, s.z);
  mesh.rotation.set(0,0,0); camera.position.set(m*0.9, m*0.8, m*1.2);
  ctl.target.set(0,0,0); ctl.update(); };

// ---------- tree / filter / sort ----------
function passNoFp(it){
  if (state.favOnly && !favs.has(it.p)) return false;
  if (state.type !== "all" && !it.p.toLowerCase().includes(state.type)) return false;
  const hasOl = it.t.includes("openlock"), unsup = it.t.includes("unsupported");
  if (state.ol === "ol" && !hasOl) return false;
  if (state.ol === "sup" && !(hasOl && !unsup)) return false;
  if (state.ol === "unsup" && !(hasOl && unsup)) return false;
  if (!["all", "ol", "sup", "unsup"].includes(state.ol) && !it.t.includes(state.ol)) return false;
  if (state.q && !(it.n.toLowerCase().includes(state.q) || it.p.toLowerCase().includes(state.q))) return false;
  return true;
}
function pass(it){ return passNoFp(it) && dimOk(it._fp); }
function updateDimSelects(base){
  const dims = {};
  base.forEach(i => { if (i._fp) i._fp.forEach(v => dims[v] = (dims[v] || 0) + 1); });
  for (const [id, key, label] of [["fpx", "fx", "X"], ["fpy", "fy", "Y"]]){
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
  if (it.e === ".stl") loadSTL("/tiles/" + encodeURI(it.p).replace(/#/g, "%23"), it);
  else if ([".png",".jpg",".jpeg"].includes(it.e)){
    if (mesh){ scene.remove(mesh); mesh = null; }
    const pv = $("preview"); pv.style.display = "flex";
    pv.innerHTML = `<img src="/tiles/${encodeURI(it.p).replace(/#/g, "%23")}">`;
    showInfo(`${it.n} — ${fmt(it.s)}`);
  } else {
    showInfo(`${it.n} — ${fmt(it.s)} · no 3D preview for ${it.e || "this type"}`);
  }
}
function render(){
  const base = state.items.filter(passNoFp);
  const items = base.filter(it => dimOk(it._fp));
  updateDimSelects(base);
  const byId = new Map(items.map(i => [i.p, i]));
  if (state.sort !== "name") items.sort((a,b) => state.sort === "size-desc" ? b.s - a.s : a.s - b.s);
  // nest: top/…/file
  const root = {};
  for (const it of items){
    const parts = it.p.split("/");
    let node = root;
    for (let i = 0; i < parts.length - 1; i++) node = node[parts[i]] ??= {};
    (node[""] ??= []).push(it);
  }
  const esc = s => s.replace(/&/g,"&amp;").replace(/</g,"&lt;");
  function html(node, prefix){
    let h = "";
    const files = node[""] || [];
    if (state.sort === "name") files.sort((a,b) => a.n.localeCompare(b.n));
    for (const d of Object.keys(node).filter(k => k !== "").sort()){
      const full = prefix ? prefix + "/" + d : d;
      h += `<details data-path="${esc(full)}"${prefix ? "" : " open"}><summary>${esc(d)}</summary>${html(node[d], full)}</details>`;
    }
    for (const f of files)
      h += `<button class="f" data-p="${esc(f.p)}" title="${esc(f.p)}"><span class="st${favs.has(f.p) ? " on" : ""}" data-s="${esc(f.p)}">${favs.has(f.p) ? "★" : "☆"}</span>${esc(f.n)}<span class="s">${fmt(f.s)}</span></button>`;
    return h;
  }
  const open = new Set([...$("tree").querySelectorAll("details[open]")].map(d => d.dataset.path));
  $("tree").innerHTML = html(root, "") || "<div style='color:var(--dim)'>no match</div>";
  $("tree").querySelectorAll("details").forEach(d => { if (open.has(d.dataset.path)) d.open = true; });
  $("stats").textContent = `${items.length.toLocaleString()} / ${state.items.length.toLocaleString()} files · ★ ${favs.size}`;
  $("tree").querySelectorAll(".f").forEach(b => b.onclick = e => {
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
  $("favonly").onclick = e => { state.favOnly = !state.favOnly;
    e.target.classList.toggle("on", state.favOnly); render(); };
}
let deb = 0;
$("q").oninput = e => { clearTimeout(deb);
  deb = setTimeout(() => { state.q = e.target.value.trim().toLowerCase(); render(); }, 150); };
$("sortseg").querySelectorAll("button").forEach(b => b.onclick = () => {
  $("sortseg").querySelectorAll("button").forEach(x => x.classList.remove("on"));
  b.classList.add("on"); state.sort = b.dataset.sort; render(); });
$("typeseg").querySelectorAll("button").forEach(b => b.onclick = () => {
  $("typeseg").querySelectorAll("button").forEach(x => x.classList.remove("on"));
  b.classList.add("on"); state.type = b.dataset.type; render(); });
$("olsel").onchange = e => { state.ol = e.target.value; render(); };
$("fpx").onchange = e => { state.fx = e.target.value; render(); };
$("fpy").onchange = e => { state.fy = e.target.value; render(); };

fetch("/api/index").then(r => r.json()).then(j => {
  if (j.error){ $("stats").textContent = j.error; return; }
  state.items = j.items.filter(i => i.e === ".stl");
  state.items.forEach(i => i._fp = fpOf(i.n));
  const CONN = ["openlock", "openforge", "dragonlock", "dragonbite", "magnetic", "infinitylock", "plain", "flex"];
  const names = {openlock: "OpenLock", openforge: "OpenForge", dragonlock: "DragonLock", dragonbite: "DragonBite", magnetic: "Magnetic", infinitylock: "InfinityLock", plain: "Plain", flex: "Flex"};
  const cc = {};
  state.items.forEach(i => i.t.forEach(t => { if (CONN.includes(t)) cc[t] = (cc[t] || 0) + 1; }));
  $("olsel").innerHTML = '<option value="all">Any connector</option>' +
    '<option value="sup">OL supported</option><option value="unsup">OL unsupported</option>' +
    CONN.filter(t => cc[t]).map(t => `<option value="${t}">${names[t]} (${cc[t].toLocaleString()})</option>`).join("");
  $("stats").textContent = `${state.items.length.toLocaleString()} files indexed`;
  render();
});
