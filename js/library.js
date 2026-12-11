// Library browser: tree, faceted filters, inventory counts, detail bar, picking.
// NOTE: library <-> dungeon and library <-> custom are deliberate two-way imports.
// All cross-module calls happen inside event handlers (never at module top level),
// so the cycles are safe.
import { $, esc, fmt, showInfo } from './util.js';
import { COL_LABEL, CONN, CONN_NAMES } from './config.js';
import { nameHTML } from './items.js';
import { state, curFx, curFy, colOrder, favs, saveFavs, inv, invKey, invCount, sel, setSel, setCustoms, customItems, keyOf, dItem, customs, inTab } from './state.js';
import { apiSetInv, apiDeleteCustom } from './api.js';
import { loadSTL, loadCustom, clearMesh } from './three-view.js';
import { setBrush } from './dungeon.js';
import { openCustomEditor } from './custom.js';

// The bottom bar is gone; the tree rows carry the inventory controls.
export function updateMeta(it){
  setSel(it);
}

// Row control: - owned +
function invCtl(it){
  const n = invCount(it);
  const key = invKey(it);
  return `<span class="iq${n ? " has" : ""}">` +
    `<span class="ib" data-m="${esc(key)}" title="one fewer">−</span>` +
    `<span class="ic${n ? "" : " zero"}">${n || ""}</span>` +
    `<span class="ib" data-p2="${esc(key)}" title="one more">+</span></span>`;
}

// One row's owned count, straight from the tree.
export async function bumpInv(key, delta){
  const it = dItem(key);
  const cur = it ? invCount(it) : (inv[key] | 0);
  const n = Math.max(0, Math.min(9999, cur + delta));
  try { await apiSetInv(key, n); }
  catch (e){ showInfo("save failed — is the server running?"); return; }
  render();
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

function passScope(it){
  if (!inTab(it)) return false;
  if (state.favOnly && !favs.has(keyOf(it))) return false;
  if (state.invOnly && !(inv[invKey(it)] > 0)) return false;
  if (state.q && !(it.n.toLowerCase().includes(state.q) || it.p.toLowerCase().includes(state.q))) return false;
  if (state.tab === "tiles" && state.type !== "all"){
    const p = it.p.toLowerCase();
    const ok = state.type === "custom" ? it.r === "custom"
      : state.type === "base" ? /(^|\/)bases\//.test(p)
      : p.includes(state.type);
    if (!ok) return false;
  }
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
  if (ol === "unsup") return !hasOl || unsup;   // anything that is not plain OL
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
  const nSup = pool.filter(it => olMatch(it, "sup")).length;
  const nUnsup = pool.filter(it => olMatch(it, "unsup")).length;
  const opts = [{v: "all", l: `Any connector (${pool.length.toLocaleString()})`},
                {v: "sup", l: `OL supported (${nSup.toLocaleString()})`},
                {v: "unsup", l: `OL unsupported (${nUnsup.toLocaleString()})`}]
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

export function pick(it){
  document.querySelectorAll("#tree .f.sel").forEach(b => b.classList.remove("sel"));
  if (state.tab === "dungeon"){ setBrush(it); return; }
  const btn = document.querySelector(`#tree .f[data-p="${CSS.escape(it.p)}"]`);
  if (btn) btn.classList.add("sel");
  if (it.e === "custom") return loadCustom(it);
  const url = "/src/" + it.r + "/" + encodeURI(it.p).replace(/#/g, "%23");
  if (it.e === ".stl") loadSTL(url, it, it.c);
  else if ([".png",".jpg",".jpeg"].includes(it.e)){
    clearMesh();
    const pv = $("preview"); pv.style.display = "flex";
    pv.innerHTML = `<img src="${url}">`;
    showInfo(`${it.n} — ${fmt(it.s)}`);
  } else {
    showInfo(`${it.n} — ${fmt(it.s)} · no 3D preview for ${it.e || "this type"}`);
  }
  updateMeta(it);
}

// The library ships the same STL in several collection folders (clips, torches,
// portcullis parts). Keep one row per (name, size), preferring a copy you
// already counted, then the shallowest path.
function dedupeItems(list){
  const rank = (it) => {
    const counted = inv[invKey(it)] ? 1 : 0;
    return [ -counted, it.p.split("/").length, it.p ];
  };
  const best = new Map();
  for (const it of list){
    const sig = it.n + "|" + it.s;
    const cur = best.get(sig);
    if (!cur){ best.set(sig, it); continue; }
    const a = rank(it), b = rank(cur);
    if (a[1] < b[1] || (a[1] === b[1] && a[2] < b[2])) best.set(sig, it);
  }
  return list.filter(it => best.get(it.n + "|" + it.s) === it);
}

export function render(){
  // dedupe inside the tab's own scope, otherwise a tools/ copy could shadow the
  // tile copy and the model would vanish from the tile editor
  const all = dedupeItems(state.items.concat(customItems()).filter(inTab));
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
  function countIn(n){
    return (n[""] || []).length +
      Object.keys(n).filter(k => k !== "").reduce((a, k) => a + countIn(n[k]), 0);
  }
  function html(node, prefix){
    let h = "";
    const files = node[""] || [];
    files.sort((a,b) => (a._label || a.n).localeCompare(b._label || b.n));
    for (let d of Object.keys(node).filter(k => k !== "").sort()){
      let sub = node[d], full = prefix ? prefix + "/" + d : d;
      let label = d;
      // "openforge_singleprint / OpenForge+Cut+Stone / Walls" reads better merged
      for (;;){
        const kids = Object.keys(sub).filter(k => k !== "");
        if ((sub[""] || []).length || kids.length !== 1) break;
        label += " / " + kids[0];
        full += "/" + kids[0];
        sub = sub[kids[0]];
      }
      const n = countIn(sub);
      if (!n) continue;
      h += `<details data-path="${esc(full)}"><summary>${esc(label)}<span class="cnt">${n.toLocaleString()}</span></summary>${html(sub, full)}</details>`;
    }
    for (const f of files)
      h += `<button class="f" data-p="${esc(f.p)}" title="${esc(f.p)}"><span class="st${favs.has(f.p) ? " on" : ""}" data-s="${esc(f.p)}">${favs.has(f.p) ? "★" : "☆"}</span><span class="fbody">${nameHTML(f)}</span>${invCtl(f)}${f.e === "custom" ? `<span class="edit" data-e="${f._cid}" title="edit custom tile">✎</span><span class="del" data-d="${f._cid}" title="delete custom tile">✕</span>` : ""}</button>`;
    return h;
  }
  const open = new Set([...$("tree").querySelectorAll("details[open]")].map(d => d.dataset.path));
  $("tree").innerHTML = html(root, "") || "<div style='color:var(--dim)'>no match</div>";
  // A short result set is shown expanded: with a handful of pieces (the bundled
  // samples, a saved filter) collapsed folders hid every row behind a summary.
  const autoOpen = items.length > 0 && items.length <= 60;
  $("tree").querySelectorAll("details").forEach(d => {
    if (autoOpen || open.has(d.dataset.path)) d.open = true;
  });
  const scope = state.items.concat(customItems()).filter(inTab).length;
  const _ou = Object.values(inv).reduce((a, b) => a + b, 0);
  $("stats").textContent = `${items.length.toLocaleString()} / ${scope.toLocaleString()} files · ★ ${favs.size} · ${_ou.toLocaleString()} pcs owned (${Object.keys(inv).length.toLocaleString()} types)`;
  $("tree").querySelectorAll(".f").forEach(b => b.onclick = e => {
    const dec = e.target.closest(".ib[data-m]");
    if (dec){ bumpInv(dec.dataset.m, -1); return; }
    const inc = e.target.closest(".ib[data-p2]");
    if (inc){ bumpInv(inc.dataset.p2, 1); return; }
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
        setCustoms(customs.filter(c => c.id !== id));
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
