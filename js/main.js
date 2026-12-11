// Boot + top-level wiring: tabs, global shortcuts, index load.
import { $ } from './util.js';

import { fpOf, labelOf, pillsOf } from './items.js';
import { state, customs, byPath, setCustoms, setColOrder, setInv, setScales } from './state.js';
import { apiListCustoms, apiSaveCustom, apiGetInventory, apiGetScales } from './api.js';
import { exportSTL } from './custom.js';
import { render, updateMeta } from './library.js';
import './settings.js';
import { refreshChatPill } from './dchat.js';
import { loadItems, refreshItemFilters } from './itemdb.js';
import { initLibrary } from './libui.js';
import { localMode } from './local-lib.js';
import { loadChars, refreshCharFilters } from './characters.js';
import { clearMesh } from './three-view.js';
import { placeNotesPill, enterDungeon, exitDungeon, rotateBrush, rotateSelection, deleteSelected, nudgeSelection, cancelDrag, clearSelection, clearBrush, undoDungeon, redoDungeon } from './dungeon.js';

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

// Each tab keeps its own filters: switching tabs must not carry a search or a
// size/connector filter over to the other editors.
const FILTER_KEYS = ["q", "type", "ol", "ol2", "fx", "fy", "mfx", "mfy", "col", "favOnly", "invOnly"];
const BLANK_FILTERS = {q: "", type: "all", ol: "all", ol2: "all", fx: "all", fy: "all",
  mfx: "all", mfy: "all", col: "all", favOnly: false, invOnly: false};
// every tab owns a full filter set from the start, so nothing leaks across
const tabFilters = {tiles: {...BLANK_FILTERS}, models: {...BLANK_FILTERS}, dungeon: {...BLANK_FILTERS}};

function syncFilterUI(){
  $("favonly").classList.toggle("on", !!state.favOnly);
  $("favonly2").classList.toggle("on", !!state.favOnly);
  $("invonly").classList.toggle("on", !!state.invOnly);
  $("invonly2").classList.toggle("on", !!state.invOnly);
  document.querySelectorAll("#typeseg button").forEach(b =>
    b.classList.toggle("on", b.dataset.type === state.type));
  if (state.tab === "tiles" || state.tab === "models") $("q").value = state.q;
  $("brushQ").value = state.tab === "dungeon" ? state.q : $("brushQ").value;
}

let itemsLoaded = false;
let charsLoaded = false;

function setTab(tab){
  if (state.tab && state.tab !== tab){
    tabFilters[state.tab] = {};
    for (const k of FILTER_KEYS) tabFilters[state.tab][k] = state[k];
  }
  state.tab = tab;
  const saved = tabFilters[tab];
  if (saved) for (const k of FILTER_KEYS) state[k] = saved[k];
  $("tab-tiles").classList.toggle("on", tab === "tiles");
  $("tab-models").classList.toggle("on", tab === "models");
  $("tab-dungeon").classList.toggle("on", tab === "dungeon");
  $("tab-items").classList.toggle("on", tab === "items");
  $("tab-characters").classList.toggle("on", tab === "characters");
  $("itemsTab").hidden = tab !== "items";
  $("itemFilters").hidden = tab !== "items";
  $("charFilters").hidden = tab !== "characters";
  if (tab === "characters" && !charsLoaded){
    charsLoaded = true;
    refreshCharFilters();
    loadChars();
  }
  $("charsTab").hidden = tab !== "characters";
  if (tab === "items" && !itemsLoaded){
    itemsLoaded = true;
    refreshItemFilters();
    loadItems();
  }
  $("tileFilters").hidden = tab !== "tiles";
  $("modelFilters").hidden = tab !== "models" && tab !== "dungeon";
  $("dungeonControls").hidden = tab !== "dungeon";
  $("cnew").hidden = tab !== "tiles";
  if (tab === "dungeon") enterDungeon(); else exitDungeon();
  if (tab === "dungeon") $("brushQ").value = state.q;
  if (tab === "tiles" || tab === "models") $("q").value = state.q;
  if (tab !== "models"){
    clearMesh();
    updateMeta(null);
    $("preview").style.display = "none";
    document.querySelectorAll("#tree .f.sel").forEach(b => b.classList.remove("sel"));
  }
  syncFilterUI();
  refreshChatPill();
  placeClipTab();
  placeNotesPill();
  document.body.dataset.tab = tab;
  document.body.classList.toggle("tabdungeon", tab === "dungeon");
  $("rzR").style.display = tab === "dungeon" ? "" : "none";
  $("printBar").hidden = tab !== "dungeon";
  $("rzB").hidden = tab !== "dungeon";
  render();
}

// ---------- resizable, collapsible sidebars ----------
const LAYOUT = "dndedit:layout";
let layout = {left: 340, right: 400, leftHidden: false, rightHidden: false, print: 190, printClosed: false};
try { layout = Object.assign(layout, JSON.parse(localStorage.getItem(LAYOUT) || "{}")); } catch (e) {}
// Keep the clips label pinned just left of the right panel (Blender's N-tab spot).
function placeClipTab(){
  const w = $("needsWin");
  if (!w) return;
  const r = w.getBoundingClientRect();
  // the panel may be hidden at the moment we run (no layout loaded yet), so
  // fall back to its remembered width instead of measuring 0
  const width = r.width || (layout.rightHidden ? 34 : layout.right) || 400;
  $("clipTog").style.right = Math.max(6, Math.round(width + 12)) + "px";
}
window.addEventListener("resize", () => { placeClipTab(); placeNotesPill(); });
document.addEventListener("dnd:layout", placeClipTab);

function applyLayout(){
  // inline width would beat the collapsed-rail CSS, so only set it when open
  $("left").style.width = layout.leftHidden ? "" : layout.left + "px";
  $("needsWin").style.width = layout.rightHidden ? "" : layout.right + "px";
  $("printBar").style.height = layout.print + "px";
  $("printBar").classList.toggle("collapsed", !!layout.printClosed);
  $("printTog").textContent = layout.printClosed ? "+" : "–";
  document.body.classList.toggle("noleft", !!layout.leftHidden);
  document.body.classList.toggle("noright", !!layout.rightHidden);
  try { localStorage.setItem(LAYOUT, JSON.stringify(layout)); } catch (e) {}
  placeClipTab();
  placeNotesPill();
  document.dispatchEvent(new CustomEvent("dnd:layout"));
}
function dragSplit(handle, side){
  handle.addEventListener("pointerdown", e => {
    e.preventDefault();
    const startX = e.clientX;
    const box = $(side === "left" ? "left" : "needsWin").getBoundingClientRect();
    const from = box.width;
    const move = ev => {
      const d = (side === "left" ? 1 : -1) * (ev.clientX - startX);
      const w = Math.max(200, Math.min(760, from + d));
      layout[side] = Math.round(w);
      applyLayout();
      if (side === "left"){ /* canvas resizes itself on next frame */ }
    };
    function up(){
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      render();
    }
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  });
}
dragSplit($("rzL"), "left");
dragSplit($("rzR"), "right");

$("rzB").addEventListener("pointerdown", e => {
  e.preventDefault();
  const startY = e.clientY;
  const from = $("printBar").getBoundingClientRect().height;
  const move = ev => {
    const h = Math.max(90, Math.min(window.innerHeight * 0.7, from - (ev.clientY - startY)));
    layout.print = Math.round(h);
    layout.printClosed = false;
    applyLayout();
  };
  function up(){
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
  }
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
});
$("printHead").onclick = () => {
  layout.printClosed = !layout.printClosed;
  applyLayout();
  try { localStorage.setItem(LAYOUT, JSON.stringify(layout)); } catch (e) {}
  placeClipTab();
  placeNotesPill();
}
function paintCollapseButtons(){
  $("collapseL").textContent = layout.leftHidden ? "»" : "«";
  $("collapseL").title = layout.leftHidden ? "show library" : "collapse library";
  $("collapseR").textContent = layout.rightHidden ? "‹" : "»";
  $("collapseR").title = layout.rightHidden ? "show outliner" : "collapse outliner";
}
function setLeft(hidden){ layout.leftHidden = hidden; applyLayout(); paintCollapseButtons(); render(); }
function setRight(hidden){
  layout.rightHidden = hidden; applyLayout(); paintCollapseButtons();
  $("needsWin").classList.toggle("rail", hidden);
}
$("collapseL").onclick = (e) => { e.stopPropagation(); setLeft(!layout.leftHidden); };
$("collapseR").onclick = (e) => { e.stopPropagation(); setRight(!layout.rightHidden); };
document.addEventListener("dnd:toggle-right", () => setRight(!layout.rightHidden));
// clicking the collapsed rail itself reopens the panel (the button can be missed)
$("left").addEventListener("click", e => {
  if (!layout.leftHidden) return;
  if (e.target.closest && e.target.closest("#tabs")) return;
  setLeft(false);
});
$("needsWin").addEventListener("click", e => {
  if (!layout.rightHidden) return;
  setRight(false);
});
applyLayout();
paintCollapseButtons();
$("needsWin").classList.toggle("rail", !!layout.rightHidden);

$("tab-tiles").onclick = () => setTab("tiles");

$("tab-models").onclick = () => setTab("models");

$("tab-dungeon").onclick = () => setTab("dungeon");

$("tab-items").onclick = () => setTab("items");

$("tab-characters").onclick = () => setTab("characters");

setTab(state.tab);   // establish body[data-tab], filter UI and panel visibility on boot

// one place for everything that has to happen once the model list is known, no
// matter whether it came from the picked folder or from the server
async function applyItems(items){
  state.items = items.filter(i => i.e === ".stl");
  state.items.forEach(i => {
    i._fp = fpOf(i.n);
    if (i.r === "tiles") byPath.set(i.p, i);
    i._label = labelOf(i.n);
    i._pills = pillsOf(i);
  });
  const cc0 = {};
  state.items.forEach(i => cc0[i.c] = (cc0[i.c] || 0) + 1);
  setColOrder(["all", ...Object.keys(cc0).sort((a, b) => cc0[b] - cc0[a])]);
  try { setCustoms(await apiListCustoms()); } catch (e){ setCustoms([]); }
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
  $("stats").textContent = `${state.items.length.toLocaleString()} files indexed` +
    (localMode() ? " (local folder)" : "");
  render();
}

async function bootFromServer(){
  try {
    const j = await (await fetch("/api/index")).json();
    if (j.error){ $("stats").textContent = j.error; return; }
    await applyItems(j.items);
  } catch (e){
    $("stats").textContent = "could not load the model index";
  }
}

// A picked folder wins; otherwise the remembered one is offered, and the server
// index stays as the fallback for local development.
initLibrary({ onItems: applyItems, onServer: bootFromServer }).then(how => {
  if (how !== "local") setTimeout(() => { $("stats").textContent = "choose your model folder to start"; }, 0);
});


