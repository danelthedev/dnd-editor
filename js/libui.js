// First-run dialog: point the app at your local model folder. The browser reads
// the STLs straight from disk (File System Access API) — nothing is uploaded, and
// the hosted server never needs to hold the models.
import { $ } from './util.js';
import { supported, pickLibrary, pickFolderInput, scanLibrary, scanFiles, savedHandle,
         ensurePermission, forgetLibrary, localMode, useSample, useServerMode } from './local-lib.js';

let hooks = null;            // {onItems(items), onServer()}
let busy = false;

const say = text => { const el = $("libMsg"); if (el) el.textContent = text || ""; };

function setBusy(on, label){
  busy = on;
  const b = $("libPick");
  if (b){ b.disabled = on; b.textContent = on ? (label || "reading…") : "Choose folder…"; }
  const r = $("libUse");
  if (r) r.disabled = on;
}

export function folderName(h){
  return h && h.name ? h.name : "";
}

export function openLibraryDialog(h){
  const modal = $("libModal");
  if (!modal) return;
  const have = h || null;
  $("libUse").hidden = !have;
  if (have) $("libUse").textContent = `Reconnect to “${folderName(have)}”`;
  $("libName").textContent = have
    ? `last used: ${folderName(have)}`
    : (supported() ? "" : "this browser cannot read local folders — use Firefox/Chrome, or the server library");
  $("libModal").classList.add("on");
  if (!supported()){ $("libPick").disabled = true; }
  modal.dataset.ready = "1";
}

export function closeLibraryDialog(){
  const modal = $("libModal");
  if (modal) modal.classList.remove("on");
}

// The directory picker refuses some folders ("contains system files", typically
// under a home directory). A folder input has no such rule — same result, only for
// this session, so the dialog reappears next time.
async function useFolderInput(){
  if (busy) return false;                  // it is not covered by setBusy's disable
  setBusy(true, "choosing…");
  let list;
  try {
    list = await pickFolderInput();
  } catch (e){
    setBusy(false);
    say("");
    return false;                       // cancelled
  }
  say("reading…");
  try {
    const items = scanFiles(list, count => say(`reading… ${count.toLocaleString()} models`));
    if (!items.length){
      say("no .stl files found in that folder");
      setBusy(false);
      return false;
    }
    say(`using ${items.length.toLocaleString()} models for this session (browser limit) — pick the folder again after a reload`);
    if (hooks && hooks.onItems) await hooks.onItems(items);
    setTimeout(closeLibraryDialog, 1200);
    return true;
  } catch (err){
    say(String(err && err.message || err).slice(0, 160));
    return false;
  } finally {
    setBusy(false);
  }
}

async function useFolder(h){
  // No busy-guard here: the caller has already disabled the buttons, and the
  // click handler sets busy before the picker opens — checking it here made the
  // whole "Choose folder…" path return immediately and do nothing.
  if (!h) return;
  setBusy(true, "reading folder…");
  try {
    const ok = await ensurePermission(h);
    if (!ok){ say("permission denied — pick the folder again"); setBusy(false); return; }
    let n = 0;
    const items = await scanLibrary(h, count => say(`reading… ${count.toLocaleString()} models`));
    n = items.length;
    if (!n){
      say("no .stl files found in that folder");
      setBusy(false);
      return;
    }
    closeLibraryDialog();
    say("");
    if (hooks && hooks.onItems) await hooks.onItems(items);
    try {
      localStorage.setItem("dndedit:lib", folderName(h));
      localStorage.setItem("dndedit:libMode", "local");
    } catch (e) {}
    console.info("[dnd-editor] local library:", n, "models from", folderName(h));
  } catch (err){
    say(String(err && err.message || err).slice(0, 160));
  } finally {
    setBusy(false);
  }
}

// The server library: your real models when the server has them (local run with
// DND_BASE), otherwise the five sample pieces that ship with the app. One option,
// two outcomes, chosen by what the server actually has.
async function loadServerOrSample(){
  let j = null;
  try { j = await (await fetch("/api/index")).json(); } catch (e){ j = null; }
  if (j && !j.error && Array.isArray(j.items) && j.items.length){
    useServerMode();
    if (hooks && hooks.onItems) await hooks.onItems(j.items);
    return "server";
  }
  try {
    const s = await (await fetch("/api/sample")).json();
    if (s && Array.isArray(s.items) && s.items.length){
      useSample(s.items);
      if (hooks && hooks.onItems) await hooks.onItems(s.items);
      return "sample";
    }
  } catch (e){}
  return "none";
}

export async function useServerLibrary(){
  closeLibraryDialog();
  forgetLibrary();
  try { localStorage.setItem("dndedit:libMode", "server"); } catch (e) {}
  setBusy(true, "loading…");
  try {
    const how = await loadServerOrSample();
    if (how === "sample"){
      // the hosting has no model library: the bundled pieces keep the app usable
      setTimeout(() => say(""), 0);
      console.info("[dnd-editor] no server library — using the sample pieces");
    } else if (how === "none"){
      say("no models available from the server");
    }
  } finally { setBusy(false); }
}

export function initLibrary(opts){
  hooks = opts || {};
  if ($("libPick")) $("libPick").onclick = async () => {
    if (busy) return;
    setBusy(true, "choosing…");
    try {
      const h = await pickLibrary();
      await useFolder(h);
    } catch (e){
      setBusy(false);
      const why = String(e && e.message || e);
      if (/abort/i.test(String(e && e.name || ""))){ say(""); return; }   // cancelled
      // blocked folder / unsupported picker: fall back to a folder input
      say("using the folder input instead — " + why.slice(0, 120));
      await useFolderInput();
    }
  };
  // dedicated button for browsers/folders where the directory picker refuses
  if ($("libInput")) $("libInput").onclick = () => useFolderInput();
  if ($("libUse")) $("libUse").onclick = async () => {
    const h = await savedHandle();
    await useFolder(h);
  };
  if ($("libServer")) $("libServer").onclick = () => useServerLibrary();

  if ($("libForget")) $("libForget").onclick = () => {
    forgetLibrary();
    say("forgotten — pick a folder to use your models again");
    $("libUse").hidden = true;
    $("libName").textContent = "";
  };
  // reopen from the settings panel
  if ($("libOpen")) $("libOpen").onclick = async () => openLibraryDialog(await savedHandle());
  // Esc / backdrop closes it, but only once a library is in place
  const modal = $("libModal");
  if (modal) modal.addEventListener("click", e => {
    if (e.target === modal && localMode()) closeLibraryDialog();
  });
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && modal && modal.classList.contains("on") && localMode()) closeLibraryDialog();
  });

  // boot: reuse the remembered choice (folder, or the server library) when possible
  return (async () => {
    let mode = "";
    try { mode = localStorage.getItem("dndedit:libMode") || ""; } catch (e) {}
    const h = await savedHandle();
    if (!h && (mode === "server" || mode === "sample")){
      // "sample" here is the old label for the same thing: server library first,
      // bundled samples when the server has none
      return await loadServerOrSample() === "sample" ? "sample" : "server";
    }
    if (h){
      const opts = { mode: "read" };
      let state = "prompt";
      try { state = await h.queryPermission(opts); } catch (e){ state = "prompt"; }
      if (state === "granted"){
        await useFolder(h);
        return "local";
      }
      openLibraryDialog(h);        // one click re-grants permission
      return "prompt";
    }
    openLibraryDialog(null);
    return "first-run";
  })();
}
