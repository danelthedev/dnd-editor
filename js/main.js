// Boot + top-level wiring: tabs, global shortcuts, index load.
import { $ } from './util.js';
import { CONN, CONN_NAMES } from './config.js';
import { fpOf, labelOf, pillsOf } from './items.js';
import { state, customs, byPath, setCustoms, setColOrder, setInv, setScales } from './state.js';
import { apiListCustoms, apiSaveCustom, apiGetInventory, apiGetScales } from './api.js';
import { exportSTL } from './custom.js';
import { render } from './library.js';
import { enterDungeon, exitDungeon, rotateBrush, rotateSelection, deleteSelected, nudgeSelection, cancelDrag, clearSelection, clearBrush, undoDungeon, redoDungeon } from './dungeon.js';

apiGetInventory().then(counts => { setInv(counts); render(); }).catch(() => {});

apiGetScales().then(sc => { setScales(sc); }).catch(() => {});

document.addEventListener("keydown", e => {
  if (state.tab !== "dungeon") return;
  const a = document.activeElement;
  if (a && (a.tagName === "INPUT" || a.tagName === "SELECT" || a.tagName === "TEXTAREA")) return;
  if (e.ctrlKey || e.metaKey){
    const k = e.key.toLowerCase();
    if (k === "z" && !e.shiftKey){ e.preventDefault(); undoDungeon(); return; }
    if ((k === "z" && e.shiftKey) || k === "y" || k === "r"){ e.preventDefault(); redoDungeon(); return; }
  }
  const k = e.key.toLowerCase();
  const arrows = {arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1]};
  if (arrows[k]){
    e.preventDefault();
    nudgeSelection(arrows[k][0], arrows[k][1], e.shiftKey);
    return;
  }
  if (k === "r"){ if (!rotateSelection(e.shiftKey ? -1 : 1)) rotateBrush(); return; }
  if (k === "x"){ deleteSelected(); return; }
  if (k === "escape"){
    if (!cancelDrag()){ clearSelection(); clearBrush(); }
    return;
  }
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

fetch("/api/index").then(r => r.json()).then(async j => {
  if (j.error){ $("stats").textContent = j.error; return; }
  state.items = j.items.filter(i => i.e === ".stl");
  state.items.forEach(i => { i._fp = fpOf(i.n); if (i.r === "tiles") byPath.set(i.p, i); i._label = labelOf(i.n); i._pills = pillsOf(i); });

  { const cc0 = {}; state.items.forEach(i => cc0[i.c] = (cc0[i.c] || 0) + 1);
    setColOrder(["all", ...Object.keys(cc0).sort((a, b) => cc0[b] - cc0[a])]); }
  $("ccon").innerHTML = '<option value="all">Any lock</option>' +
    CONN.map(t => `<option value="${t}">${CONN_NAMES[t]}</option>`).join("");
  const ds = {};
  state.items.forEach(i => { if (i._fp) i._fp.forEach(v => ds[v] = 1); });
  const dopts = '<option value="all">Any $</option>' +
    Object.keys(ds).sort((a, b) => a - b).map(v => `<option value="${v}">${v}″</option>`).join("");
  $("cfx").innerHTML = dopts.replaceAll("Any $", "Any X");
  $("cfy").innerHTML = dopts.replaceAll("Any $", "Any Y");
  try { setCustoms(await apiListCustoms()); }
  catch (e) { setCustoms([]); }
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
