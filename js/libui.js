// First-run dialog: point the app at your local model folder. The browser reads
// the STLs straight from disk (File System Access API) — nothing is uploaded, and
// the hosted server never needs to hold the models.
import { $ } from './util.js';
import { supported, pickLibrary, savedHandle, ensurePermission, scanLibrary,
         forgetLibrary, localMode } from './local-lib.js';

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

async function useFolder(h){
  if (!h || busy) return;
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

export async function useServerLibrary(){
  closeLibraryDialog();
  forgetLibrary();
  try { localStorage.setItem("dndedit:libMode", "server"); } catch (e) {}
  if (hooks && hooks.onServer) await hooks.onServer();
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
      // the user closed the picker: nothing to report
      if (!/abort/i.test(String(e && e.name || e))) say(String(e && e.message || e).slice(0, 160));
      setBusy(false);
    }
  };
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
    if (!h && mode === "server"){   // the user chose the server library before
      if (hooks && hooks.onServer) await hooks.onServer();
      return "server";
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
