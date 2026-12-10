// Items tab: a flat library of named items with per-category attributes.
// No 3D here; the server owns the schema (categories + their fields) and the
// validation, this module just renders it.
import { $, esc } from './util.js';

let items = [];
let schema = [];
let filter = {q: "", cat: "all", fav: false};
let loaded = false;
let selId = null;            // null = nothing picked
let draft = null;            // item being edited (new or a copy of the selected one)

const cats = () => schema.map(s => s.cat);

function fieldsOf(cat){
  const s = schema.find(x => x.cat === cat);
  return s ? s.fields : [];
}

function cleanDraft(){
  return {id: "", name: "", cat: schema.length ? schema[0].cat : "Other",
          desc: "", fav: false, attrs: {}};
}

// Other modules (the dungeon inspector) read the library through these.
export function getItems(){ return items; }

export async function ensureItems(){
  if (!loaded) await loadItems();
  return items;
}

export async function loadItems(){
  if (loaded) return;
  loaded = true;
  try {
    const r = await fetch("/api/items");
    const j = await r.json();
    schema = j.schema || [];
    items = j.items || [];
  } catch (e){ items = []; loaded = false; }
  fillCats();
  renderItems();
}

function fillCats(){
  const sel = $("itemCat");
  if (!sel) return;
  const keep = sel.value;
  sel.innerHTML = `<option value="all">All categories</option>` +
    cats().map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join("");
  sel.value = keep && [...sel.options].some(o => o.value === keep) ? keep : filter.cat;
}

function visible(){
  const q = filter.q.trim().toLowerCase();
  return items
    .filter(it => filter.cat === "all" || it.cat === filter.cat)
    .filter(it => !filter.fav || it.fav)
    .filter(it => !q || (it.name + " " + it.cat + " " + (it.desc || "")).toLowerCase().includes(q))
    .sort((a, b) => (b.fav - a.fav) || a.name.localeCompare(b.name));
}

function renderItems(){
  const list = $("itemList");
  if (!list) return;
  const rows = visible();
  const favBtn = $("itemFav");
  if (favBtn) favBtn.classList.toggle("on", filter.fav);
  if (!rows.length){
    list.innerHTML = `<div class="nh" style="padding:8px">${items.length ? "nothing matches" : "no items yet"}</div>`;
    return;
  }
  list.innerHTML = rows.map(it =>
    `<div class="ir${it.id === selId ? " on" : ""}" data-id="${esc(it.id)}">` +
    `<span class="ist${it.fav ? " on" : ""}" data-fav="${esc(it.id)}" title="favorite">★</span>` +
    `<span class="inm">${esc(it.name)}</span>` +
    `<span class="ic">${esc(it.cat)}</span></div>`).join("");
  list.querySelectorAll(".ir").forEach(r => r.onclick = () => selectItem(r.dataset.id));
  list.querySelectorAll(".ist").forEach(st => st.onclick = e => {
    e.stopPropagation();
    toggleFav(st.dataset.fav);
  });
}

function selectItem(id){
  const it = items.find(x => x.id === id);
  if (!it) return;
  selId = id;
  draft = JSON.parse(JSON.stringify(it));
  renderItems();
  renderPane();
}

export function newItem(){
  selId = null;
  draft = cleanDraft();
  renderItems();
  renderPane();
  const name = $("iname");
  if (name) name.focus();
}

function fieldHtml(f, value){
  const v = value == null ? "" : String(value);
  const label = `<label>${esc(f.label || f.key)}</label>`;
  if (f.type === "select"){
    const opts = (f.options || []).map(o =>
      `<option value="${esc(o)}"${o === v ? " selected" : ""}>${esc(o)}</option>`).join("");
    return `<div class="ifield">${label}<select data-attr="${esc(f.key)}">` +
      `<option value=""${v ? "" : " selected"}>—</option>${opts}</select></div>`;
  }
  if (f.type === "area"){
    return `<div class="ifield">${label}<textarea data-attr="${esc(f.key)}" rows="3" ` +
      `placeholder="${esc(f.ph || "")}">${esc(v)}</textarea></div>`;
  }
  return `<div class="ifield">${label}<input type="text" data-attr="${esc(f.key)}" ` +
    `value="${esc(v)}" placeholder="${esc(f.ph || "")}" autocomplete="off"></div>`;
}

function renderPane(){
  const pane = $("itemPane");
  if (!pane) return;
  if (!draft){
    pane.innerHTML = `<div class="nh">pick an item, or create one</div>`;
    return;
  }
  const flds = fieldsOf(draft.cat);
  pane.innerHTML =
    `<div class="ifield"><label>name</label>` +
      `<input id="iname" type="text" maxlength="120" value="${esc(draft.name)}" autocomplete="off"></div>` +
    `<div class="ifield"><label>category</label><select id="icat">` +
      cats().map(c => `<option value="${esc(c)}"${c === draft.cat ? " selected" : ""}>${esc(c)}</option>`).join("") +
      `</select></div>` +
    flds.map(f => fieldHtml(f, draft.attrs[f.key])).join("") +
    `<div class="ifield"><label>description</label>` +
      `<textarea id="idesc" rows="5" maxlength="4000">${esc(draft.desc || "")}</textarea></div>` +
    `<div id="irow"><button id="isave">${selId ? "Save" : "Create"}</button>` +
      `<button id="idel"${selId ? "" : " disabled"}>Delete</button>` +
      `<span id="imsg"></span></div>`;

  $("iname").oninput = e => { draft.name = e.target.value; };
  $("idesc").oninput = e => { draft.desc = e.target.value; };
  $("icat").onchange = e => {
    draft.cat = e.target.value;
    // keep only the attributes this category actually has
    const allowed = new Set(fieldsOf(draft.cat).map(f => f.key));
    for (const k of Object.keys(draft.attrs)) if (!allowed.has(k)) delete draft.attrs[k];
    renderPane();
  };
  pane.querySelectorAll("[data-attr]").forEach(el => {
    el.oninput = el.onchange = () => {
      const k = el.dataset.attr;
      const v = el.value.trim();
      if (v) draft.attrs[k] = v; else delete draft.attrs[k];
    };
  });
  $("isave").onclick = saveItem;
  if (selId) $("idel").onclick = deleteItem;
}

// The star is the only favourite control: flip it and persist straight away.
async function toggleFav(id){
  const it = items.find(x => x.id === id);
  if (!it) return;
  it.fav = !it.fav;
  if (draft && draft.id === id) draft.fav = it.fav;
  renderItems();
  try {
    await fetch("/api/items", {
      method: "POST", headers: {"Content-Type": "application/json"},
      body: JSON.stringify(it),
    });
  } catch (e){ it.fav = !it.fav; renderItems(); }
}

async function saveItem(){
  const msg = $("imsg");
  if (!draft.name.trim()){ msg.textContent = "name required"; $("iname").focus(); return; }
  msg.textContent = "saving…";
  try {
    const r = await fetch("/api/items", {
      method: "POST", headers: {"Content-Type": "application/json"},
      body: JSON.stringify(draft),
    });
    if (!r.ok) throw new Error("save failed");
    const j = await r.json();
    const saved = j.item;
    const i = items.findIndex(x => x.id === saved.id);
    if (i >= 0) items[i] = saved; else items.push(saved);
    selId = saved.id;
    draft = JSON.parse(JSON.stringify(saved));
    msg.textContent = "saved";
    setTimeout(() => { if ($("imsg") === msg) msg.textContent = ""; }, 1200);
    renderItems();
  } catch (e){ msg.textContent = "save failed"; }
}

async function deleteItem(){
  if (!selId || !confirm("Delete this item?")) return;
  const msg = $("imsg");
  try {
    const r = await fetch("/api/items/" + encodeURIComponent(selId), {method: "DELETE"});
    if (!r.ok) throw new Error();
    items = items.filter(x => x.id !== selId);
    selId = null;
    draft = null;
    renderItems();
    renderPane();
  } catch (e){ if (msg) msg.textContent = "delete failed"; }
}

export function refreshItemFilters(){
  $("itemCat").onchange = e => { filter.cat = e.target.value; renderItems(); };
  $("itemFav").onclick = () => { filter.fav = !filter.fav; renderItems(); };
  $("itemQ").oninput = e => { filter.q = e.target.value; renderItems(); };
  $("itemNew").onclick = newItem;
}
