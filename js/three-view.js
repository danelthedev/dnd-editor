// Three.js scene, geometry cache, STL loading/decimation, preview.
// Imports state read-only; dungeon drives refreshes via primeGeometry wrapper.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { showInfo, $ } from './util.js';
import { customs, dItem, scales } from './state.js';
import { DU, HU } from './config.js';

const sizeCache = new Map();

export function geomSize(key, g){
  if (key && sizeCache.has(key)) return sizeCache.get(key);
  const geo = g || (key && geomReady.get(key));
  if (!geo) return null;
  geo.computeBoundingBox();
  const b = geo.boundingBox.getSize(new THREE.Vector3());
  const s = [b.x, b.y, b.z];
  if (key) sizeCache.set(key, s);
  return s;
}

export function modelScale(key, g){
  if (scales[key]) return scales[key];
  const it = dItem(key);
  if (it && it.k === "mini"){
    const s = geomSize(key, g);
    if (s && s[1] > 100) return Math.round(30 / s[1] * 1000) / 1000;
  }
  return 1;
}

const view = $("view");

// WebGL is not guaranteed (GPU disabled, remote desktop, old browser). Creating
// the renderer throws in that case, which used to kill the whole module graph and
// leave every tab dead — so it is optional: without it the lists, items,
// characters and printing still work.
export let renderer = null;
export let webglOK = false;
try {
  renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  view.appendChild(renderer.domElement);
  webglOK = true;
} catch (err){
  console.warn("[dnd-editor] WebGL unavailable — 3D views are disabled:", err && err.message);
  renderer = null;
}

// a canvas that exists even without a renderer, so pointer code can attach
const canvasEl = renderer ? renderer.domElement : document.createElement("canvas");
if (!renderer){
  canvasEl.id = "nogl";
  canvasEl.style.cssText = "display:none";
  view.appendChild(canvasEl);
  const note = document.createElement("div");
  note.id = "noglNote";
  note.textContent = "3D view needs WebGL — this browser has it disabled.";
  view.appendChild(note);
}
export const domElement = canvasEl;

export const scene = new THREE.Scene();

scene.background = new THREE.Color(0x14161a);

export const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100000);

camera.position.set(60, 50, 80);

export const ctl = new OrbitControls(camera, canvasEl);

ctl.enableDamping = true;
// Camera scheme: middle-drag orbits, wheel zooms, WASD pans laterally.
// Left button is reserved for painting/selecting, right button does nothing.
ctl.mouseButtons = { LEFT: null, MIDDLE: THREE.MOUSE.ROTATE, RIGHT: null };
ctl.enableZoom = true;
ctl.enablePan = false;

// --- WASD lateral pan ---
const _keys = new Set();
const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();
const _move = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

function typing(){
  const a = document.activeElement;
  return !!a && (a.tagName === "INPUT" || a.tagName === "SELECT" || a.tagName === "TEXTAREA");
}

document.addEventListener("keydown", e => {
  if (typing() || e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k === "w" || k === "a" || k === "s" || k === "d") _keys.add(k);
});
document.addEventListener("keyup", e => _keys.delete(e.key.toLowerCase()));
window.addEventListener("blur", () => _keys.clear());

function panStep(){
  if (!_keys.size) return;
  // Pan basis from the camera orientation, flattened to the ground plane.
  // A straight-down view has no horizontal "into the screen" direction, so fall
  // back to the camera's up axis (which is what reads as screen-up when top-down).
  const q = camera.quaternion;
  _fwd.set(0, 0, -1);
  if (q) _fwd.applyQuaternion(q);
  _fwd.y = 0;
  if (_fwd.lengthSq() < 1e-6){
    _fwd.set(0, 1, 0);
    if (q) _fwd.applyQuaternion(q);
    _fwd.y = 0;
  }
  if (_fwd.lengthSq() < 1e-6) _fwd.subVectors(ctl.target, camera.position);
  _fwd.y = 0;
  if (_fwd.lengthSq() < 1e-6) _fwd.set(0, 0, -1);
  _fwd.normalize();

  _right.set(1, 0, 0);
  if (q) _right.applyQuaternion(q);
  _right.y = 0;
  if (_right.lengthSq() < 1e-6) _right.set(-_fwd.z, 0, _fwd.x);
  _right.normalize();

  _move.set(0, 0, 0);
  if (_keys.has("w")) _move.add(_fwd);
  if (_keys.has("s")) _move.sub(_fwd);
  if (_keys.has("d")) _move.add(_right);
  if (_keys.has("a")) _move.sub(_right);
  if (_move.lengthSq() === 0) return;
  // speed scales with zoom so it feels the same near and far
  const step = camera.position.distanceTo(ctl.target) * 0.005;
  _move.normalize().multiplyScalar(step);
  camera.position.add(_move);
  ctl.target.add(_move);
}

scene.add(new THREE.HemisphereLight(0xffffff, 0x334, 1.1));

const sun = new THREE.DirectionalLight(0xffffff, 1.4);

sun.position.set(80, 120, 60);

scene.add(sun);

export const grid = new THREE.GridHelper(200, 40, 0x3a4150, 0x242932);

scene.add(grid);

let mesh = null;

function size(){ const r = view.getBoundingClientRect();
  if (renderer) renderer.setSize(r.width, r.height);
  camera.aspect = (r.width || 1) / (r.height || 1);
  camera.updateProjectionMatrix(); }

new ResizeObserver(size).observe(view); size();

export const loader = new STLLoader();

export function clearMesh(){ if (mesh){ scene.remove(mesh); mesh.traverse(o => { if (o.geometry && !o.userData.shared) o.geometry.dispose(); }); mesh = null; } }

export function fitTo(obj){
  const s = new THREE.Box3().setFromObject(obj).getSize(new THREE.Vector3());
  const m = Math.max(s.x, s.y, s.z) || 1;         // a flat/empty mesh would put the camera inside it
  camera.position.set(m * 0.9, m * 0.8, m * 1.2);
  ctl.target.set(0, 0, 0); ctl.update();
  return s;
}

function triCount(g){ const p = g.attributes.position; return g.index ? g.index.count / 3 : p.count / 3; }

function cluster(geom, cell){
  const pos = geom.attributes.position, n = pos.count;
  const srcIndex = geom.index ? geom.index.array : null;
  const triTotal = srcIndex ? srcIndex.length / 3 : n / 3;
  const map = new Map(), idx = new Uint32Array(n), verts = [];
  for (let i = 0; i < n; i++){
    const k = Math.floor(pos.getX(i) / cell) + "," + Math.floor(pos.getY(i) / cell) + "," + Math.floor(pos.getZ(i) / cell);
    let vi = map.get(k);
    if (vi === undefined){ vi = verts.length / 3; map.set(k, vi); verts.push(pos.getX(i), pos.getY(i), pos.getZ(i)); }
    idx[i] = vi;
  }
  const index = [];
  for (let t = 0; t < triTotal; t++){
    const a = idx[srcIndex ? srcIndex[t * 3] : t * 3], b = idx[srcIndex ? srcIndex[t * 3 + 1] : t * 3 + 1], c = idx[srcIndex ? srcIndex[t * 3 + 2] : t * 3 + 2];
    if (a !== b && b !== c && a !== c) index.push(a, b, c);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
  g.setIndex(index);
  return g;
}

function decimate(geom, maxTris = 60000){
  if (!geom.attributes.position || triCount(geom) <= 120000) return geom;
  geom.computeBoundingBox();
  const dim = geom.boundingBox.getSize(new THREE.Vector3());
  let cell = Math.max(dim.x, dim.y, dim.z) / 120, out = geom;
  for (let i = 0; i < 6; i++){
    const nx = cluster(out, cell);
    if (triCount(nx) < 2000) break;
    out = nx;
    if (triCount(out) <= maxTris) break;
    cell *= 1.7;
  }
  out.computeVertexNormals();
  return out;
}

import { localMode, readModel, usingSample, fetchSample } from './local-lib.js';

// Bytes for one model: the picked local folder first, then the server's /src.
async function fileBytes(key){
  if (localMode()){
    const buf = await readModel(key);
    if (buf) return buf;
  }
  if (usingSample()){
    const buf = await fetchSample(key);
    if (buf) return buf;
  }
  const it = dItem(key);
  if (!it || it.e !== ".stl") return null;
  const url = "/src/" + it.r + "/" + encodeURI(it.p).replace(/#/g, "%23");
  const r = await fetch(url);
  if (!r.ok) return null;
  return r.arrayBuffer();
}



export async function loadSTLModel(key){
  const buf = await fileBytes(key);
  if (!buf) throw new Error("model not available");
  // three r160's STLLoader.parse() is synchronous and *returns* the geometry —
  // passing callbacks made the promise hang forever, so locally read models
  // (picked folder / samples) never appeared in the scene.
  const g = new STLLoader().parse(buf);
  if (!g || !g.isBufferGeometry) throw new Error("not an STL");
  return g;
}

// Inventory preview: one model, full resolution.
export function loadSTL(url, meta){
  $("load").style.display = "block";
  $("preview").style.display = "none";
  const done = g => {
    $("load").style.display = "none";
    g.rotateX(-Math.PI / 2); // STLs are Z-up (print orientation), scene is Y-up
    // no decimation here: this view is one model and should show the real mesh
    g.computeBoundingBox();
    clearMesh();
    const c = g.boundingBox.getCenter(new THREE.Vector3());
    const s = g.boundingBox.getSize(new THREE.Vector3());
    g.translate(-c.x, -c.y, -c.z);
    const mat = new THREE.MeshStandardMaterial({ color: 0x9fb4cc, metalness: 0.05, roughness: 0.7 });
    mesh = new THREE.Mesh(g, mat);
    mesh.scale.setScalar(modelScale(meta.r + "/" + meta.p, g));
    scene.add(mesh);
    fitTo(mesh);
    const mb = (meta.s/1048576);
    showInfo(`${meta.n} \u2014 ${mb < 1 ? Math.round(meta.s/1024)+" KB" : mb.toFixed(1)+" MB"} \u00b7 ` +
      `${(g.attributes.position.count/3).toLocaleString()} tris \u00b7 ` +
      `${s.x.toFixed(0)}\u00d7${s.y.toFixed(0)}\u00d7${s.z.toFixed(0)} mm`);
  };
  const fail = () => { $("load").style.display = "none"; showInfo("load failed: " + meta.n); };
  const key = meta && meta.r ? meta.r + "/" + meta.p : null;
  // locally read models (picked folder *or* the bundled samples) come as bytes,
  // not from /src/, so they must not go through loader.load(url)
  if (key && (localMode() || usingSample())){
    loadSTLModel(key).then(done).catch(fail);
    return;
  }
  loader.load(url, done, undefined, fail);
}

export async function loadCustom(it){
  const c = customs.find(c => "custom/" + [...new Set(c.parts.map(r => r.role))].join("+") + "/" + c.id === it.p);
  if (!c) return;
  $("load").style.display = "block";
  clearMesh();
  const pal = [0x9fb4cc, 0xd9a066, 0x8fd18f, 0xd18fc9, 0x9c9ce0, 0x7cc4ff];
  let asm;
  try {
    asm = await assemble(c.parts, i => new THREE.MeshStandardMaterial({
      color: pal[i % pal.length], metalness: 0.05, roughness: 0.7 }));
  } catch (e){ $("load").style.display = "none"; showInfo("load failed: " + it.n); return; }
  $("load").style.display = "none";
  mesh = asm.group;
  scene.add(mesh);
  fitTo(mesh);
  let tris = 0;
  mesh.traverse(o => { if (o.geometry) tris += o.geometry.attributes.position.count / 3; });
  const s = asm.size;
  showInfo(`${it.n} \u2014 custom, ${c.parts.length} parts: ` +
    c.parts.map(r => r.role + "=" + r.p.split("/").pop()).join(" \u00b7 ") +
    ` \u2014 ${Math.round(tris).toLocaleString()} tris \u00b7 ${s.x.toFixed(0)}\u00d7${s.y.toFixed(0)}\u00d7${s.z.toFixed(0)} mm`);
}

function tick(){ requestAnimationFrame(tick);
  panStep();
  ctl.update();
  if (renderer) renderer.render(scene, camera);
  for (const fn of tickHooks){ try { fn(); } catch (e) { console.debug("[dnd-editor] tick hook failed", e); } }
}
export const tickHooks = [];

tick();

export const geomCache = new Map();

export const geomReady = new Map();

const dmat = new THREE.MeshStandardMaterial({color: 0x9fb4cc, metalness: 0.05, roughness: 0.7});

const miniMat = new THREE.MeshStandardMaterial({color: 0xe07856, metalness: 0.05, roughness: 0.7});

const propMat = new THREE.MeshStandardMaterial({color: 0x7fc97f, metalness: 0.05, roughness: 0.7});

export function matFor(it){ if (!it) return dmat; if (it.k === "mini") return miniMat; if (it.k === "terrain") return propMat; return dmat; }

export function kindColor(it){ if (!it) return 0x9fb4cc; if (it.k === "mini") return 0xe07856; if (it.k === "terrain") return 0x7fc97f; return 0x9fb4cc; }

export function fpCells(it, key){
  let sx = 0, sz = 0;
  const s = key ? geomSize(key) : null;
  if (s){ sx = s[0]; sz = s[2]; } else if (it && it._fp){
    sx = it._fp[0] * DU; sz = it._fp[1] * DU;
  } else return [2, 2];
  const sc = key ? modelScale(key) : 1;
  const cells = [Math.max(1, Math.round(sx * sc / HU)), Math.max(1, Math.round(sz * sc / HU))];
  // A miniature occupies a 1 inch square (2 half-cells) on the grid, even when
  // its mesh is small: the model is drawn at 30 mm and miniatures are placed on
  // whole inches, so a 1-cell footprint made them hard to click and inconsistent
  // with the whole-inch placement rule.
  if (it && it.k === "mini") return [Math.max(2, cells[0]), Math.max(2, cells[1])];
  return cells;
}

export function geomFor(key){
  if (!geomCache.has(key)){
    geomCache.set(key, (async () => {
      const it = dItem(key);
      let g;
      if (it && it.r === "custom"){
        if (!it._cid) return null;
        const url = "/api/customs/" + encodeURIComponent(it._cid) + "/stl";
        g = await new Promise((res, rej) => new STLLoader().load(url, res, undefined, rej));
      } else {
        if (!it || it.e !== ".stl") return null;
        g = await loadSTLModel(key);       // local folder when one is picked
      }
      g.rotateX(-Math.PI / 2);
      g.computeBoundingBox();
      const bc = g.boundingBox.getCenter(new THREE.Vector3());
      g.translate(-bc.x, -g.boundingBox.min.y, -bc.z);
      return decimate(g);
    })().then(g => { geomReady.set(key, g); return g; }).catch(() => null));
  }
  return geomCache.get(key);
}

const geoCache = new Map();

export function getGeo(p){
  // custom-tile assembly (builder preview + STL export) is full resolution too;
  // only the dungeon grid simplifies, because it holds hundreds of tiles
  if (!geoCache.has(p)) geoCache.set(p, loader.loadAsync("/tiles/" + encodeURI(p).replace(/#/g, "%23")).then(g => { g.rotateX(-Math.PI / 2); g.computeBoundingBox(); return g; }));
  return geoCache.get(p);
}

export async function assemble(parts, matFn){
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
    m.userData.uid = parts[i].uid;          // builder row identity for dragging
    m.userData.auto = {x: -(bb.max.x + bb.min.x) / 2, yb: y - bb.min.y, z: -(bb.max.z + bb.min.z) / 2};
    y += bb.max.y - bb.min.y;
    group.add(m);
  });
  const box = new THREE.Box3().setFromObject(group);
  group.position.sub(box.getCenter(new THREE.Vector3()));
  return {group, size: box.getSize(new THREE.Vector3())};
}
