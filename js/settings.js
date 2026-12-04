// AI settings: provider base URL, API key (stored server-side) and model choice.
import { $ } from './util.js';
import { apiGetSettings, apiSaveSettings, apiGetModels } from './api.js';

function msg(text, kind){
  const el = $("smsg");
  el.className = kind || "";
  el.textContent = text || "";
}

function fillModels(list, current, dlId, inputId){
  const dl = $(dlId || "smodellist");
  const opts = (list || []).slice();
  if (current && !opts.includes(current)) opts.unshift(current);
  dl.innerHTML = opts.map(m => `<option value="${m}"></option>`).join("");
  const input = $(inputId || "smodelTile");
  if (current && !input.value) input.value = current;
}

export async function openSettings(){
  $("smodal").classList.add("open");
  msg("");
  try {
    const st = await apiGetSettings();
    $("sbase").value = st.baseUrl || "";
    $("skey").value = "";
    $("skey").placeholder = st.hasKey ? `saved (…${st.keyTail}) — leave blank to keep` : "paste your API key";
    $("smodelTile").value = st.modelTile || "";
    $("smodelDungeon").value = st.modelDungeon || "";
    fillModels([], st.modelTile || "", "smodellist", "smodelTile");
    fillModels([], st.modelDungeon || "", "smodellist2", "smodelDungeon");
  } catch (e){
    msg("could not load settings — is the server running?", "bad");
  }
}

async function refreshModels(){
  msg("fetching models…");
  try {
    const r = await apiGetModels();
    if (r.error){ msg(r.error, "bad"); return; }
    fillModels(r.models, $("smodelTile").value, "smodellist", "smodelTile");
    fillModels(r.models, $("smodelDungeon").value, "smodellist2", "smodelDungeon");
    msg(`${r.models.length} models available`, "ok");
  } catch (e){
    msg("could not reach the provider", "bad");
  }
}

async function save(){
  const body = {baseUrl: $("sbase").value.trim(),
                modelTile: $("smodelTile").value.trim(),
                modelDungeon: $("smodelDungeon").value.trim()};
  const key = $("skey").value.trim();
  if (key) body.apiKey = key;
  try {
    const st = await apiSaveSettings(body);
    $("skey").value = "";
    $("skey").placeholder = st.hasKey ? `saved (…${st.keyTail}) — leave blank to keep` : "paste your API key";
    msg("saved", "ok");
  } catch (e){
    msg("save failed — is the server running?", "bad");
  }
}

// Ctrl+P opens the panel (and swallows the browser's print dialog)
document.addEventListener("keydown", e => {
  if (!(e.ctrlKey || e.metaKey) || String(e.key).toLowerCase() !== "p") return;
  e.preventDefault();
  e.stopImmediatePropagation();
  if ($("smodal").classList.contains("open")) $("smodal").classList.remove("open");
  else openSettings();
}, true);

document.addEventListener("keydown", e => {
  if (e.key === "Escape" && $("smodal").classList.contains("open")){
    e.preventDefault();
    e.stopImmediatePropagation();
    $("smodal").classList.remove("open");
  }
}, true);
$("sclose").onclick = () => $("smodal").classList.remove("open");
$("smodal").addEventListener("click", e => { if (e.target.id === "smodal") $("smodal").classList.remove("open"); });
$("ssave").onclick = save;
$("srefresh").onclick = refreshModels;
$("srefresh2").onclick = refreshModels;
