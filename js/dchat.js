// Dungeon generator chat: a floating pill next to the left menu.
import { $ } from './util.js';
import { apiGenerateDungeon } from './api.js';
import { state } from './state.js';
import { loadGenerated, currentLayout } from './dungeon.js';

function msg(text, kind){
  const el = $("dchatMsg");
  el.className = kind || "";
  el.textContent = text || "";
}

function placePill(){
  const left = $("left");
  const r = left.getBoundingClientRect();
  const visible = !document.body.classList.contains("noleft");
  const x = Math.max(10, Math.round((visible ? r.width : 40) + 10));
  $("dchatTog").style.left = x + "px";
  // the card opens to the right of the button, not over the left menu
  const card = $("dchat");
  card.style.left = (x + $("dchatTog").getBoundingClientRect().width + 8) + "px";
}

export function refreshChatPill(){
  const show = state.tab === "dungeon";
  $("dchatTog").hidden = !show;
  if (!show) $("dchat").hidden = true;
  placePill();
}

$("dchatTog").onclick = () => {
  const card = $("dchat");
  card.hidden = !card.hidden;
  if (!card.hidden){ msg(""); placePill(); $("dchatPrompt").focus(); }
};

$("dchatClose").onclick = () => { $("dchat").hidden = true; };

$("dchatGo").onclick = async () => {
  const prompt = $("dchatPrompt").value.trim();
  if (!prompt){ msg("describe the dungeon first", "bad"); return; }
  const btn = $("dchatGo");
  btn.disabled = true;
  msg("generating…");
  try {
    const cur = currentLayout();
    const r = await apiGenerateDungeon(prompt, cur);
    if (r.error){ msg(r.error, "bad"); return; }
    const got = loadGenerated(r);
    const probs = (r.problems || []).length;
    const what = r.mode === "modify" ? "edited" : "built";
    msg(`${what} · ${got.cells} tiles, ${got.standees} minis/props` +
        (probs ? ` · ${probs} warnings` : " · unsaved"), probs ? "bad" : "ok");
  } catch (e){
    msg("generation failed — check the key/model in Ctrl+P", "bad");
  } finally {
    btn.disabled = false;
  }
};

window.addEventListener("resize", placePill);
document.addEventListener("dnd:layout", placePill);
