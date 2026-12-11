// Local model library: the browser reads your STL folder directly with the File
// System Access API. Nothing is uploaded and nothing is hosted — the server only
// keeps the small JSON state (inventory, items, characters, dungeons).
//
// The scan mirrors scan.py, so a library picked here produces the same keys the
// server would ("tiles/floor/foo.stl"), which keeps inventory counts and saved
// dungeons interchangeable between the two modes.

const DB = "dndedit-lib", STORE = "handles", KEY = "dir";

// subfolders that are not model roots
const SKIP_ROOTS = new Set(["custom"]);
const TAGS = ["openlock", "openforge", "dragonlock", "dragonbite", "magnetic",
  "infinitylock", "plain", "flex", "unsupported", "topless",
  "snap", "filament", "side", "low", "s2w"];

export let dirHandle = null;      // chosen library folder (directory picker)
export let isLocal = false;       // true once the user picked a folder
export const localMode = () => isLocal;   // live-binding getter for other modules
// the five sample pieces shipped with the app (served from /sample/…)
export let sampleMode = false;
export const usingSample = () => sampleMode;

// server-hosted models (or the bundled samples): neither local folder nor sample
export function useServerMode(){
  sampleMode = false;
  isLocal = false;
}

export function useSample(items){
  sampleMode = true;
  isLocal = false;
  files.clear();
  handles.clear();
  dirHandle = null;
  if (onStateChange) onStateChange(items);
}
const handles = new Map();        // "root/rel/path" -> FileSystemFileHandle
let files = new Map();            // "root/rel/path" -> File (folder-input fallback)
let onStateChange = null;

export function onLibraryChange(fn){ onStateChange = fn; }

// ---------- IndexedDB: remember the folder between visits ----------------
function openDb(){
  return new Promise((res, rej) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
}

async function dbGet(key){
  try {
    const db = await openDb();
    return await new Promise((res, rej) => {
      const tx = db.transaction(STORE, "readonly").objectStore(STORE).get(key);
      tx.onsuccess = () => res(tx.result || null);
      tx.onerror = () => rej(tx.error);
    });
  } catch (e){ return null; }
}

async function dbPut(key, value){
  try {
    const db = await openDb();
    await new Promise((res, rej) => {
      const tx = db.transaction(STORE, "readwrite").objectStore(STORE).put(value, key);
      tx.onsuccess = () => res();
      tx.onerror = () => rej(tx.error);
    });
  } catch (e){ /* private mode etc. — the picker just asks again next time */ }
}

async function dbDel(key){
  try {
    const db = await openDb();
    await new Promise((res) => {
      const tx = db.transaction(STORE, "readwrite").objectStore(STORE).delete(key);
      tx.onsuccess = () => res();
      tx.onerror = () => res();
    });
  } catch (e){}
}

// ---------- the picker ---------------------------------------------------
export const supported = () => typeof window !== "undefined" && "showDirectoryPicker" in window;

export async function pickLibrary(){
  if (!supported()) throw new Error("this browser cannot read local folders");
  const h = await window.showDirectoryPicker({ id: "dnd-library", mode: "read", startIn: "documents" });
  dirHandle = h;
  isLocal = true;
  await dbPut(KEY, h);
  return h;
}

// A remembered folder needs permission again on most browsers; this is the one
// call that may show a prompt, and it must run from a user gesture.
export async function ensurePermission(h){
  const opts = { mode: "read" };
  if (!h) return false;
  if ((await h.queryPermission(opts)) === "granted") return true;
  return (await h.requestPermission(opts)) === "granted";
}

export async function savedHandle(){
  const h = await dbGet(KEY);
  if (!h) return null;
  dirHandle = h;
  return h;
}

export function forgetLibrary(){
  dirHandle = null;
  handles.clear();
  files.clear();
  isLocal = false;
  dbDel(KEY);
}

// ---------- scanning (mirrors scan.py) -----------------------------------
const syskey = pl => {
  if (pl.includes("/bases/")) return "bases";
  if (pl.includes("separate_wall")) return "separate_wall";
  if (pl.includes("/s2w/")) return "s2w";
  if (pl.includes("s_system") || pl.includes("s-system")) return "s_system";
  if (pl.includes("wall_on_tile")) return "wall_on_tile";
  if (pl.includes("thick_wall")) return "thick_wall";
  if (pl.includes("/floors/")) return "floors";
  return "misc";
};

export function kindOf(root, pl){
  if (root === "miniatures") return pl.includes("miniature_bases") ? "base" : "mini";
  if (root === "tools") return "tool";
  if (pl.includes("miniature_bases") || pl.startsWith("bases/")) return "base";
  if (root === "tiles"){
    if (pl.includes("/clips/") || pl.startsWith("clips/")) return "clip";
    if (pl.includes("bases/")) return "base";
    if (pl.includes("separate_wall") || pl.includes("wall_on_tile") || pl.includes("thick_wall")){
      return pl.includes("door") ? "door" : "wall";
    }
    if (pl.includes("floor")) return "floor";
    if (pl.includes("door")) return "door";
    return "tile";
  }
  return "terrain";
}

export function makeItem(root, rel, size){
  const pl = rel.toLowerCase();
  const parts = rel.split("/");
  return {
    p: rel, r: root, n: parts[parts.length - 1], s: size, e: ".stl",
    c: root, g: parts.length > 1 ? parts[0] : root,
    k: kindOf(root, pl),
    t: TAGS.filter(t => pl.includes(t)),
    y: root === "tiles" ? syskey(pl) : "misc",
  };
}

// Depth-first walk of the picked folder. `onCount` lets the UI show progress.
export async function scanLibrary(h, onCount){
  handles.clear();
  const root = h || dirHandle;
  if (!root) return [];
  const items = [];
  const dirs = [];
  for await (const [name, entry] of root.entries()){
    if (name.startsWith(".") || (SKIP_ROOTS.has(name) && entry.kind === "directory")) continue;
    if (entry.kind === "directory") dirs.push([name, entry]);
  }
  dirs.sort((a, b) => a[0].localeCompare(b[0]));

  for (const [rootName, rootDir] of dirs){
    const found = [];
    await walk(rootDir, rootName, "", found);
    if (!found.length) continue;
    for (const it of found){
      items.push(it);
      if (onCount && items.length % 200 === 0) onCount(items.length);
    }
  }
  if (onCount) onCount(items.length);
  items.sort((a, b) => (a.c === b.c ? a.p.toLowerCase().localeCompare(b.p.toLowerCase())
                                    : a.c.localeCompare(b.c)));
  isLocal = true;
  if (onStateChange) onStateChange(items);
  return items;

  async function walk(dir, rootId, prefix, out){
    const subdirs = [];
    for await (const [name, entry] of dir.entries()){
      if (name.startsWith(".")) continue;
      if (entry.kind === "file"){
        if (!name.toLowerCase().endsWith(".stl")) continue;
        const rel = prefix ? prefix + "/" + name : name;
        let size = 0;
        try { size = (await entry.getFile()).size; } catch (e){ continue; }
        out.push(makeItem(rootId, rel, size));
        handles.set(rootId + "/" + rel, entry);
      } else if (entry.kind === "directory"){
        subdirs.push([name, entry]);
      }
    }
    for (const [name, entry] of subdirs) await walk(entry, rootId, prefix ? prefix + "/" + name : name, out);
  }
}

// ---------- reading a model ---------------------------------------------
export function localHandleFor(key){
  if (handles.has(key)) return handles.get(key);
  // custom tiles live on the server, everything else comes from the folder
  const root = key.slice(0, key.indexOf("/"));
  const rel = key.slice(key.indexOf("/") + 1);
  return handles.get(root + "/" + rel) || null;
}

export async function fetchSample(key){
  try {
    const r = await fetch("/sample/" + key.split("/").map(encodeURIComponent).join("/"));
    return r.ok ? await r.arrayBuffer() : null;
  } catch (e){ return null; }
}

export async function readModel(key){
  const f = files.get(key);
  if (f){
    try { return await f.arrayBuffer(); } catch (e){ return null; }
  }
  const h = localHandleFor(key);
  if (!h) return null;
  try { return await (await h.getFile()).arrayBuffer(); }
  catch (e){ return null; }
}

// ---------- fallback: <input webkitdirectory> ---------------------------
// Some folders cannot be opened with the directory picker (Chrome refuses ones
// it considers system folders, e.g. under a home directory). A folder input has
// no such restriction and works in every browser; it is session-only, because
// plain File objects cannot be remembered across reloads.
export function pickFolderInput(){
  return new Promise((resolve, reject) => {
    const inp = document.createElement("input");
    inp.type = "file";
    inp.multiple = true;
    inp.webkitdirectory = true;
    inp.style.cssText = "position:fixed;left:-9999px;top:0";
    document.body.appendChild(inp);
    let settled = false;
    const done = () => { if (!settled){ settled = true; inp.remove(); } };
    inp.onchange = () => {
      const list = [...(inp.files || [])];
      done();
      if (!list.length){ reject(Object.assign(new Error("no folder chosen"), {name: "AbortError"})); return; }
      resolve(list);
    };
    inp.oncancel = () => { done(); reject(Object.assign(new Error("cancelled"), {name: "AbortError"})); };
    // Not every browser fires "cancel" on a file input: if focus comes back and
    // nothing was chosen, treat it as a cancel so the dialog never stays stuck.
    const bail = () => { setTimeout(() => {
      if (!settled && !(inp.files && inp.files.length)){
        done(); reject(Object.assign(new Error("cancelled"), {name: "AbortError"}));
      }
    }, 400); };
    window.addEventListener("focus", bail, {once: true});
    const hard = setTimeout(() => {
      if (settled) return;
      done(); reject(Object.assign(new Error("cancelled"), {name: "AbortError"}));
    }, 180000);
    inp.addEventListener("change", () => clearTimeout(hard), {once: true});
    inp.click();
  });
}

// Build the same items from a list of File objects (webkitRelativePath keeps the
// picked folder name as the first segment, so it is dropped).
export function scanFiles(list, onCount){
  files = new Map();
  handles.clear();
  const items = [];
  const roots = new Set();
  for (const f of list){
    const rel = String(f.webkitRelativePath || f.name || "");
    const parts = rel.split("/");
    if (parts.length < 3) continue;                     // "<folder>/<file>" only: no root dir
    const root = parts[1];
    if (!root || root.startsWith(".") || SKIP_ROOTS.has(root)) continue;
    const inside = parts.slice(2);
    if (inside.some(seg => seg.startsWith("."))) continue;
    if (!parts[parts.length - 1].toLowerCase().endsWith(".stl")) continue;
    roots.add(root);
    const key = root + "/" + inside.join("/");
    const it = makeItem(root, inside.join("/"), f.size);
    items.push(it);
    files.set(key, f);
    if (onCount && items.length % 200 === 0) onCount(items.length);
  }
  if (onCount) onCount(items.length);
  items.sort((a, b) => (a.c === b.c ? a.p.toLowerCase().localeCompare(b.p.toLowerCase())
                                    : a.c.localeCompare(b.c)));
  if (items.length) isLocal = true;
  if (onStateChange) onStateChange(items);
  return items;
}
