// Custom tile builder: modal, picklists, stacked 3D preview, STL export.
// NOTE: custom <-> library is a deliberate two-way import (deferred calls only).
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { $, escA, showInfo } from './util.js';
import { state, customs, byPath, dItem } from './state.js';
import { dispLabel, nameHTML, wallLen } from './items.js';
import { apiSaveCustom } from './api.js';
import { assemble, getGeo, tickHooks } from './three-view.js';
import { render } from './library.js';

export let prevR = null, prevS = null, prevC = null, prevCtl = null, prevGroup = null, prevTimer = 0, hoverPick = null;
tickHooks.push(() => { if (prevR && $("cmodal").classList.contains("open")){ prevCtl.update(); prevR.render(prevS, prevC); } });

$("cnew").onclick = () => openCustomEditor(null);

export function openCustomEditor(c){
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

function fpEq(a, b){ if (!a || !b) return false;
  const s = x => [...x].sort((m, n) => m - n).join("x"); return s(a) === s(b); }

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

function resolveInput(id){
  const el = $(id);
  if (el.dataset.p && byPath.has(el.dataset.p)) return {it: byPath.get(el.dataset.p), hits: 1};
  return resolveItem(el.value);
}

let editId = null;

let lastListKey = "§", lastBaseKey = "§";

const listOpts = {cbase: [], cfloor: [], cextra: []};

const LB = {cbase: "lb-base", cfloor: "lb-floor", cextra: "lb-extra"};

export function fillLists(all){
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

export function renderLB(id){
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

export function readBuilder(){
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
