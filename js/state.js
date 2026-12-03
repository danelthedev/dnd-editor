// App state: library index, filters, inventory, customs, selection.
// Setters exist so other modules never reassign imported bindings.
import { pillsOf } from './items.js';

export const state = { items: [], q: "", tab: "tiles", type: "all", ol: "all", ol2: "all",
  fx: "all", fy: "all", mfx: "all", mfy: "all", col: "all",
  favOnly: false, invOnly: false };

export function curFx(){ return state.tab === "tiles" ? state.fx : state.mfx; }

export function curFy(){ return state.tab === "tiles" ? state.fy : state.mfy; }

export let favs = new Set();

try { favs = new Set(JSON.parse(localStorage.getItem("dndedit:favs") || "[]")); } catch (e) {}

export function saveFavs(){ try { localStorage.setItem("dndedit:favs", JSON.stringify([...favs])); } catch (e) {} }

export let inv = {};

export function invKey(it){ return it.r + "/" + it.p; }

export function invCount(it){ return inv[invKey(it)] | 0; }

export function invBadge(f){ const n = inv[invKey(f)] | 0; return n ? `<span class="inv">×${n}</span>` : ""; }

export let scales = {};

export let sel = null;

export let customs = [];

export const byPath = new Map();

export function customItems(){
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

export function keyOf(it){ return it.p; }

export function inTab(it){
  if (state.tab !== "tiles") return true;
  return it.r === "tiles" || it.r === "custom";
}

export let colOrder = ["all"];

// Index ~12k models once; `dItem` used to linear-scan the whole library on
// every call, which made layout validation cost ~30 ms per drag event.
let itemIndex = new Map(), itemIndexSrc = null;
function buildItemIndex(){
  itemIndex.clear();
  for (const it of state.items) itemIndex.set(it.r + "/" + it.p, it);
  itemIndexSrc = state.items;
}
export function dItem(key){
  const i = key.indexOf("/");
  const r = key.slice(0, i), p = key.slice(i + 1);
  if (r === "custom") return customItems().find(c => c.p === p) || null;
  if (itemIndexSrc !== state.items) buildItemIndex();
  return itemIndex.get(r + "/" + p) || null;
}

export function setItems(v){ state.items = v; itemIndexSrc = null; }
export function setCustoms(v){ customs = v; }
export function setColOrder(v){ colOrder = v; }
export function setInv(v){ inv = v; }
export function setScales(v){ scales = v; }
export function setSel(v){ sel = v; }
