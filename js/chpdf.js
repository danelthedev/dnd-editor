// DnD Beyond PDF import: pull the text layer with pdf.js, then map it onto a
// 5.5e sheet. The PDF has no machine-readable fields, so this is heuristics on
// the printed layout — whatever it cannot find is simply left blank for review.
// pdf.js is loaded on demand so the mapping half of this file stays testable
// (and the big library only arrives when someone actually imports a PDF).
const PDFJS = "pdfjs";
const PDF_WORKER = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.7.76/build/pdf.worker.min.mjs";
let pdfLib = null;

async function lib(){
  if (!pdfLib){
    pdfLib = await import(PDFJS);
    if (!pdfLib.GlobalWorkerOptions.workerSrc) pdfLib.GlobalWorkerOptions.workerSrc = PDF_WORKER;
  }
  return pdfLib;
}

const CLASSES = ["artificer", "barbarian", "bard", "cleric", "druid", "fighter", "monk",
  "paladin", "ranger", "rogue", "sorcerer", "warlock", "wizard"];
const SPECIES = ["aasimar", "dragonborn", "dwarf", "elf", "gnome", "goliath", "halfling",
  "human", "orc", "tiefling", "half-elf", "half-orc"];
const BACKGROUNDS = ["acolyte", "artisan", "charlatan", "criminal", "entertainer", "farmer",
  "guard", "guide", "hermit", "merchant", "noble", "sage", "sailor", "scribe", "soldier",
  "wayfarer", "urchin", "outlander", "folk hero", "haunted one", "knight", "pirate"];
const SKILLS = ["acrobatics", "animal handling", "arcana", "athletics", "deception", "history",
  "insight", "intimidation", "investigation", "medicine", "nature", "perception",
  "performance", "persuasion", "religion", "sleight of hand", "stealth", "survival"];
const ABIL = ["str", "dex", "con", "int", "wis", "cha"];
const SKILL_ABILITY = {
  acrobatics: "dex", "animal handling": "wis", arcana: "int", athletics: "str",
  deception: "cha", history: "int", insight: "wis", intimidation: "cha",
  investigation: "int", medicine: "wis", nature: "int", perception: "wis",
  performance: "cha", persuasion: "cha", religion: "int", "sleight of hand": "dex",
  stealth: "dex", survival: "wis",
};
const FILLED = "●◉•■⦿◍";
const MARK = "\\u25cf\\u25c9\\u2022\\u25a0\\u29bf\\u25cd";   // escape-safe marks for regex
const HEADINGS = ["class features", "species traits", "feats", "weapon mastery", "actions",
  "attacks", "spells", "equipment", "inventory", "proficiencies", "languages", "notes"];

const skillKey = s => s.toLowerCase().replace(/[^a-z]+/g, "-").replace(/^-|-$/g, "");

// The PDF's little tables print cells as "| text •" — drop those artefacts and
// collapse the double spaces they leave.
function cleanFeatureLine(line){
  return String(line)
    .replace(/^[|\u2502\s]+/, "")
    .replace(/\s*[•·]\s*$/, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

// pdf.js detaches the buffer it is given (it transfers it to the worker), so
// every call gets its own copy: the caller can read fields and text from the
// same ArrayBuffer without the second call blowing up.
function ownCopy(data){
  if (data instanceof Uint8Array) return data.slice();
  if (data instanceof ArrayBuffer) return new Uint8Array(data.slice(0));
  return data;
}

export async function extractLines(data){
  const pdfjs = await lib();
  const doc = await pdfjs.getDocument({data: ownCopy(data), useSystemFonts: true}).promise;
  const out = [];
  for (let p = 1; p <= Math.min(doc.numPages, 12); p++){
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    const rows = new Map();
    for (const it of content.items){
      const str = (it.str || "").trim();
      if (!str) continue;
      const x = it.transform[4], y = it.transform[5];
      const size = Math.abs(it.transform[3]) || it.height || 10;
      const key = Math.round(y / 4);
      let row = rows.get(key);
      if (!row){ row = {y, size: 0, parts: []}; rows.set(key, row); }
      row.parts.push({x, str, size});
      row.size = Math.max(row.size, size);
    }
    for (const row of [...rows.values()].sort((a, b) => b.y - a.y)){
      const parts = row.parts.sort((a, b) => a.x - b.x)
        .filter(p => p.str && p.str.trim())
        .map(p => ({x: p.x, str: p.str.trim()}));
      out.push({
        page: p, y: row.y, size: row.size, items: parts,
        text: parts.map(p => p.str).join(" ").replace(/\s+/g, " ").trim(),
      });
    }
  }
  return out;
}

// DnD Beyond (and Acrobat-printed) sheets are *fillable forms*: every value sits
// in an AcroForm field with a stable name, which is far better than guessing
// from the printed labels. This is the primary import path.
export async function extractFields(data){
  const pdfjs = await lib();
  const doc = await pdfjs.getDocument({data: ownCopy(data), useSystemFonts: true}).promise;
  const fields = {}, pos = {};
  for (let p = 1; p <= Math.min(doc.numPages, 16); p++){
    const page = await doc.getPage(p);
    const anns = await page.getAnnotations();
    for (const a of anns){
      if (!a.fieldName) continue;
      const key = String(a.fieldName).replace(/\s+/g, " ").trim();
      let val = a.fieldValue;
      if (Array.isArray(val)) val = val.join(", ");
      if (val === undefined || val === null) continue;
      const str = String(val).replace(/\r/g, "");
      const r = a.rect || [0, 0, 0, 0];
      if (!(key in pos)) pos[key] = {page: p, x: (r[0] + r[2]) / 2, y: (r[1] + r[3]) / 2};
      if (!str.trim()) continue;
      if (!(key in fields)) fields[key] = str;
    }
  }
  return {fields, pos};
}

const SKILL_FIELD = {
  acrobatics: "AcrobaticsProf", "animal-handling": "AnimalHandlingProf", arcana: "ArcanaProf",
  athletics: "AthleticsProf", deception: "DeceptionProf", history: "HistoryProf",
  insight: "InsightProf", intimidation: "IntimidationProf", investigation: "InvestigationProf",
  medicine: "MedicineProf", nature: "NatureProf", perception: "PerceptionProf",
  performance: "PerformanceProf", persuasion: "PersuasionProf", religion: "ReligionProf",
  "sleight-of-hand": "SleightOfHandProf", stealth: "StealthProf", survival: "SurvivalProf",
};

// Fields -> sheet. Everything is looked up by field name, so a sheet that
// leaves a section blank simply leaves that field empty.
export function sheetFromFields(fields, pos){
  _lastPos = pos || null;
  _lastVals = fields || null;
  const keys = new Map();
  for (const [k, v] of Object.entries(fields || {})){
    keys.set(k.replace(/\s+/g, " ").trim().toLowerCase(), v);
  }
  const get = (...names) => {
    for (const n of names){
      const v = keys.get(n.replace(/\s+/g, " ").trim().toLowerCase());
      if (v !== undefined && String(v).trim()) return String(v).trim();
    }
    return "";
  };
  const firstNum = s => { const m = String(s).match(/-?\d+/); return m ? +m[0] : null; };
  const c = {abilities: {}, saves: [], skills: {}, features: [], attacks: [], inv: [],
             spells: [], name: "", klass: "", species: "", background: ""};

  c.name = get("CharacterName", "CharacterName2", "Name");
  const cls = get("CLASS LEVEL", "CLASS  LEVEL", "CLASS LEVEL2", "Class");
  const lvl = firstNum(cls) ?? firstNum(get("LEVEL", "Level"));
  const clsName = cls.replace(/\s*\d+\s*$/, "").trim();
  if (clsName) c.klass = title(clsName);
  c.level = lvl !== null ? Math.max(1, Math.min(20, lvl)) : 1;
  c.player = get("PLAYER NAME", "PLAYER NAME2", "PlayerName");
  c.species = title(get("RACE", "SPECIES", "RACE2", "SPECIES2", "Species", "Race"));
  c.background = title(get("BACKGROUND", "BACKGROUND2", "Background"));
  const al = get("ALIGNMENT", "Alignment");
  if (al) c.align = al.toLowerCase();

  for (const ab of ABIL){
    const v = firstNum(get(ab.toUpperCase(), ab, ab.toUpperCase() + "SCORE"));
    if (v !== null && v >= 1 && v <= 40) c.abilities[ab] = v;
  }
  const SAVE_FIELD = {str: "StrProf", dex: "DexProf", con: "ConProf",
                      int: "IntProf", wis: "WisProf", cha: "ChaProf"};
  for (const ab of ABIL){
    if (get(SAVE_FIELD[ab])) c.saves.push(ab);
  }
  for (const [skill, field] of Object.entries(SKILL_FIELD)){
    const mark = get(field).toLowerCase();
    if (!mark) continue;
    c.skills[skill] = /e/.test(mark) && mark !== "•" ? 2 : 1;
  }

  const hpMax = firstNum(get("MaxHP", "Max HP", "Hit Point Maximum"));
  if (hpMax !== null){
    const cur = firstNum(get("CurrentHP", "Current HP", "HPCurrent"));
    const tmp = firstNum(get("TempHP", "Temp HP", "HPTemp"));
    c.hp = {max: hpMax, cur: cur !== null ? cur : hpMax, temp: tmp !== null && tmp > 0 ? tmp : 0};
  }
  const ac = firstNum(get("AC", "ArmorClass", "Armor Class"));
  if (ac !== null) c.ac = ac;
  const init = firstNum(get("Init", "Initiative", "InitBonus"));
  if (init !== null) c.init = init;
  const sp = firstNum(get("Speed", "Walking Speed"));
  if (sp !== null) c.speed = sp;
  const hd = get("HD", "HitDice", "Hit Dice");
  const die = get("Total");
  c.hitDice = (hd || (/^\d+d\d+$/i.test(die) ? die : "")).slice(0, 20);

  const money = [];
  for (const [unit, field] of [["pp", "PP"], ["gp", "GP"], ["ep", "EP"], ["sp", "SP"], ["cp", "CP"]]){
    const n = firstNum(get(field));
    if (n) money.push(n + " " + unit);
  }
  if (money.length) c.gold = money.join(", ");

  // weapons: Wpn Name / Wpn1 AtkBonus / Wpn1 Damage, then " 2", " 3", …
  for (let i = 1; i <= 8; i++){
    const suffix = i === 1 ? "" : " " + i;
    const nm = get("Wpn Name" + suffix, "WpnName" + suffix, "Wpn Name " + i);
    if (!nm) continue;
    const bonus = get("Wpn" + i + " AtkBonus", "Wpn" + i + "AtkBonus");
    const dmg = get("Wpn" + i + " Damage", "Wpn" + i + "Damage");
    const note = get("Wpn Notes " + i, "WpnNotes" + i);
    c.attacks.push({n: nm.slice(0, 80), b: bonus.slice(0, 20),
                    d: (dmg + (note ? " · " + note : "")).slice(0, 80)});
  }

  // features: the sheet's text blobs, with "* Name • source" entries. The
  // "Actions" blobs are the standard action list plus repeats, so they are not
  // imported as features.
  const blobState = {group: ""};
  for (let i = 1; i <= 12; i++){
    const blob = get("FeaturesTraits" + i, "Features Traits " + i);
    if (blob) parseFeatureBlob(blob, c.features, blobState);
  }
  // sheet facts that live in single fields
  const lang = get("ProficienciesLang", "Proficiencies Lang", "Proficiencies & Languages");
  if (lang) c.features.push({n: "Proficiencies & Languages", d: lang.slice(0, 1800), g: "Traits"});
  const def = get("Defenses");
  if (def) c.features.push({n: "Defenses", d: def.slice(0, 600), g: "Traits"});
  const savemod = get("SaveModifiers");
  if (savemod) c.features.push({n: "Saving throw modifiers", d: savemod.slice(0, 600), g: "Traits"});
  const senses = get("AdditionalSenses", "Senses");
  if (senses) c.features.push({n: "Senses", d: senses.slice(0, 600), g: "Traits"});
  // keep one entry per name
  const seenNames = new Set();
  c.features = c.features.filter(f => {
    const k = (f.n || "").toLowerCase().replace(/\s*[•·].*$/, "").trim();
    if (k && seenNames.has(k)) return false;
    if (k) seenNames.add(k);
    return true;
  });

  // equipment list
  for (let i = 0; i < 60; i++){
    const nm = get("Eq Name" + i, "EqName" + i);
    if (!nm) continue;
    const qty = firstNum(get("Eq Qty" + i, "EqQty" + i));
    c.inv.push(qty && qty > 1 ? nm + " x" + qty : nm);
  }

  // spells: spellName0…, level from the section header
  const spells = [];
  const slotText = [];
  for (let i = 0; i < 60; i++){
    const head = get("spellHeader" + i);
    const slotHead = get("spellSlotHeader" + i);
    if (head && slotHead && /\d/.test(slotHead)){
      const lvName = (head.match(/level\s*(\d+)/i) || head.match(/(\d+)/) || [])[1] || "";
      const count = (slotHead.match(/(\d+)/) || [])[1];
      if (lvName && count) slotText.push(lvName + ": " + count);
    }
    const nm = get("spellName" + i);
    if (!nm) continue;
    // the section headers are their own boxes, so pair them by position
    const lv = levelAt(pos && pos["spellName" + i], i);
    const sh = get("spellSaveHit" + i);
    const extra = get("Notes" + i) || get("spellNotes" + i);
    // casting time and components have their own fields now: keep the detail
    // free of them so nothing is shown twice
    const bits = [get("spellRange" + i), get("spellDuration" + i),
                  sh && sh !== "--" ? "save/hit " + sh : "",
                  get("spellSource" + i), extra, get("spellPage" + i)]
      .filter(x => x && x !== "--");
    spells.push({n: nm.slice(0, 80), lvl: lv, time: get("spellCastingTime" + i).slice(0, 12),
                 comp: get("spellComponents" + i).slice(0, 12), d: bits.join(" · ").slice(0, 240)});
  }
  if (spells.length) c.spells = spells;
  if (slotText.length) c.spellSlots = slotText.join(", ").slice(0, 200);
  const sc = get("spellCastingAbility0");
  if (ABIL.includes(sc.toLowerCase())) c.spellAbility = sc.toLowerCase();

  const notes = [];
  const xp = get("EXPERIENCE POINTS", "EXPERIENCE POINTS2", "XP");
  if (xp) notes.push("XP " + xp);
  const passives = [];
  for (let i = 1; i <= 3; i++){
    const v = get("Passive" + i);
    if (v) passives.push(v);
  }
  if (passives.length) notes.push("passive Perception / Investigation / Insight: " + passives.join(" / "));
  const insp = get("Inspiration");
  if (insp && !/^(off|false|no)$/i.test(insp)) notes.push("inspiration: " + insp);
  const dc = get("spellSaveDC0"), atk = get("spellAtkBonus0");
  if (dc || atk) notes.push("spell save DC " + (dc || "?") + ", spell attack " + (atk || "?"));
  const carried = get("Weight Carried"), enc = get("Encumbered"), lift = get("PushDragLift");
  if (carried) notes.push("carrying " + carried + (enc ? " (encumbered at " + enc + ")" : "") + (lift ? ", push/drag/lift " + lift : ""));
  // appearance and the sheet's prose sections have no field of their own here
  const look = [["age", "AGE"], ["height", "HEIGHT"], ["weight", "WEIGHT"],
                ["eyes", "EYES"], ["hair", "HAIR"], ["skin", "SKIN"], ["faith", "FAITH"]]
    .map(([label, key]) => { const v = get(key); return v ? label + " " + v : ""; })
    .filter(Boolean);
  if (look.length) notes.push(look.join(" · "));
  const prose = [["Personality traits", "PersonalityTraits"], ["Ideals", "Ideals"],
                 ["Bonds", "Bonds"], ["Flaws", "Flaws"], ["Appearance", "Appearance"],
                 ["Allies & organizations", "AlliesOrganizations"],
                 ["Backstory", "Backstory"],
                 ["Additional notes", "AdditionalNotes1", "AdditionalNotes2", "Notes"]];
  const blocks = [];
  for (const [label, ...keys] of prose){
    const v = get(...keys);
    if (v) blocks.push(label + ":\n" + v);
  }
  if (notes.length || blocks.length){
    c.notes = (notes.join("\n") + (blocks.length ? "\n\n" + blocks.join("\n\n") : "")).slice(0, 6000);
  }

  return {sheet: c, found: fieldsFound(c)};
}

function levelOf(text){
  if (!text) return "";
  if (/cantrip/i.test(text)) return "0";
  return (String(text).match(/level\s*(\d+)/i) || String(text).match(/(\d+)/) || [])[1] || "";
}

// Spell rows and their "=== CANTRIPS ===" boxes are separate fields; pair them by
// where they sit. Without positions, fall back to the nearest header at or
// before that index.
function levelAt(spellPos, i){
  if (spellPos && spellPos.page && _lastPos){
    let above = "", aboveD = 1e9, any = "", anyD = 1e9;
    for (const key of Object.keys(_lastPos)){
      if (!/^spellHeader\d+$/.test(key)) continue;
      const p = _lastPos[key];
      if (p.page !== spellPos.page) continue;
      const dy = p.y - spellPos.y;                 // > 0 when printed above
      const d = Math.abs(dy);
      if (d < anyD){ anyD = d; any = String(_lastVals[key] || ""); }
      if (dy >= -2 && dy < aboveD){ aboveD = dy; above = String(_lastVals[key] || ""); }
    }
    if (above && aboveD <= 240) return levelOf(above);
    if (any && anyD <= 40) return levelOf(any);
  }
  for (let k = i; k >= 0; k--){
    const h = _lastVals && _lastVals["spellHeader" + k];
    if (h) return levelOf(h);
  }
  return "";
}

let _lastPos = null, _lastVals = null;

// "* Bardic Inspiration • PHB-2024 59" then free text -> one feature entry.
// A blob that opens with prose (no "* Name") is a continuation of the feature
// above it, and any "* " entries after that prose still belong to this blob.
// `state.group` survives between blobs: the "=== ELF SPECIES TRAITS ===" header
// is printed once, while its entries can arrive in the next text field.
function parseFeatureBlob(blob, out, state){
  const lines = String(blob).split("\n").map(l => cleanFeatureLine(l));
  let entry = null, i = 0;
  let group = (state && state.group) || "";
  const flush = () => { if (entry && (entry.n || entry.d)) out.push(entry); entry = null; };

  const first = lines.find(l => l && !/^=+.*=+$/.test(l));
  if (first && !first.startsWith("* ") && out.length){
    const prev = out[out.length - 1];
    const prose = first.length > 60 || /\.$/.test(first);
    if (prev && prev.n && prose){
      let body = "";
      for (; i < lines.length; i++){
        const line = lines[i];
        if (!line || /^=+.*=+$/.test(line)) continue;
        if (line.startsWith("* ")) break;
        body = (body ? body + "\n" : "") + line;
      }
      prev.d = ((prev.d ? prev.d + "\n" : "") + body).slice(0, 2000);
    }
  }

  for (; i < lines.length; i++){
    const line = lines[i];
    if (!line) continue;
    if (/^=+.*=+$/.test(line)){
      flush();
      group = line.replace(/^=+\s*/, "").replace(/\s*=+$/, "").replace(/\s+/g, " ").trim();
      if (state) state.group = group;
      continue;
    }
    if (line.startsWith("* ")){
      flush();
      const nm = line.slice(2).replace(/\s*[•·]\s*[A-Za-z].*$/, "").trim();
      entry = {n: nm.slice(0, 80), d: "", g: group};
      continue;
    }
    if (!entry){
      const sentence = line.length > 60 || /\.$/.test(line);
      entry = sentence ? {n: "", d: line, g: group}
        : {n: line.replace(/\s*[•·].*$/, "").slice(0, 60), d: "", g: group};
    } else {
      entry.d = (entry.d ? entry.d + "\n" : "") + line;
      if (entry.d.length > 1800) entry.d = entry.d.slice(0, 1800);
    }
  }
  flush();
}

// A printed label is set in capitals and lives in a row of several boxes;
// real values are either mixed case or a single box. Structural, no word lists.
const capsCell = str => /^[A-Z0-9 &\/.,'()\-]{2,}$/.test(String(str).trim());
export function looksLikeLabel(str){
  const t = String(str || "").trim();
  if (!t) return false;
  const words = t.split(/\s+/);
  if (words.length < 3) return false;
  return capsCell(t) && (words.length >= 3) && /[A-Z]{2}/.test(t);
}

function fieldsFound(c){
  const found = [];
  for (const [k, v] of Object.entries(c)){
    const has = Array.isArray(v) ? v.length > 0
      : (v && typeof v === "object") ? Object.keys(v).length > 0
      : v !== "" && v !== undefined && v !== null;
    if (has) found.push(k);
  }
  return found;
}

// Pure mapping: lines -> partial character sheet. Also returns which fields were
// found so the UI can say what came through.
export function sheetFromLines(rawLines){
  const c = {abilities: {}, saves: [], skills: {}, features: [], attacks: [], inv: [],
             klass: "", species: "", background: "", name: ""};
  const all = rawLines.filter(l => l.text || (l.items && l.items.length));
  const page1 = all.filter(l => l.page === 1);
  const text = all.map(l => l.text).join("\n");
  const put = (key, val) => {
    if (val === undefined || val === null || val === "") return;
    c[key] = val;
  };

  // cells: the printed sheet keeps label and value in separate boxes
  const cellsOf = l => (l.items && l.items.length ? l.items : [{x: 0, str: l.text || ""}]);
  const clean = str => str.toLowerCase().replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim();
  const isNum = str => /^\s*\d{1,2}\s*$/.test(str);
  // A header row is a baseline carrying three or more all-caps boxes
  // ("CLASS AND LEVEL | SPECIES | BACKGROUND"): those boxes are labels.
  const capsCell = str => /^[A-Z0-9 &\/.,'()\-]{2,}$/.test(String(str).trim());
  const isHeaderRow = l => {
    const cs = cellsOf(l);
    return cs.length >= 3 && cs.every(c => capsCell(c.str));
  };
  const vocab = new Set();                 // words that only appear in label rows
  for (const l of all){
    if (!isHeaderRow(l)) continue;
    for (const c of cellsOf(l)) for (const w of clean(c.str).split(" ")) if (w) vocab.add(w);
  }
  const looksLabel = str => {
    const words = clean(str).split(" ").filter(Boolean);
    return words.length > 0 && words.every(w => vocab.has(w));
  };

  // The printed sheet puts the value either to the right of the label or in a
  // box just below it — never above, so only look right and down. That stops a
  // score from stealing its neighbour's number.
  const numNear = (x, y) => {
    let right = null, rightD = 1e9;
    let below = null, belowD = 1e9;
    for (const l of all){
      const dy = y - l.y;                 // positive when the line is below
      if (Math.abs(dy) > 48) continue;
      for (const it of cellsOf(l)){
        if (!isNum(it.str)) continue;
        const dx = it.x - x;
        if (Math.abs(dx) > 36) continue;
        if (Math.abs(dy) <= 2 && dx > 0 && Math.abs(dx) <= 46){
          if (Math.abs(dx) < rightD){ rightD = Math.abs(dx); right = +it.str.trim(); }
        } else if (dy > 2){
          const d = dy + Math.abs(dx);
          if (d < belowD){ belowD = d; below = +it.str.trim(); }
        }
      }
    }
    return right !== null ? right : below;
  };

  // value box: same row to the right, else the row just below in the same column
  const cellValue = (labels) => {
    for (const l of all){
      const cs = cellsOf(l);
      for (let i = 0; i < cs.length; i++){
        if (!labels.includes(clean(cs[i].str))) continue;
        const right = cs[i + 1];
        if (right && right.str.trim() && !looksLabel(right.str) && !isHeaderRow(l)) {
          return right.str.trim().slice(0, 80);
        }
        let best = "", bestD = 1e9;
        for (const l2 of all){
          const dy = l.y - l2.y;
          if (dy <= 0 || dy > 40) continue;
          for (const it of cellsOf(l2)){
            const d = Math.abs(it.x - cs[i].x) + dy;
            if (d < bestD && it.str.trim() && !looksLabel(it.str)){ bestD = d; best = it.str.trim(); }
          }
        }
        if (best) return best.slice(0, 80);
      }
    }
    return "";
  };

  // Name: the biggest type on the first page that actually looks like a name.
  // Rows of label boxes, pure numbers and rows without letters are skipped.
  const nameCandidate = l => l.text.length >= 2 && l.text.length <= 60 &&
    /[A-Za-z]/.test(l.text) && !/^[\d\s.,:/+-]+$/.test(l.text) && !isHeaderRow(l);
  const sizes = page1.map(l => l.size).sort((a, b) => a - b);
  const median = sizes.length ? sizes[Math.floor(sizes.length / 2)] : 0;
  const big = [...page1].filter(nameCandidate).sort((a, b) => b.size - a.size)[0];
  // the name is set noticeably larger than the body; anything else is a guess
  if (big && big.size >= Math.max(median * 1.4, 11) && !looksLikeLabel(big.text)){
    c.name = big.text;
  }
  // only a name that is actually a printed label makes the whole scrape junk
  const labelJunk = !!(big && isHeaderRow(big)) || looksLikeLabel(big ? big.text : "");

  const ABIL_WORDS = {
    str: ["str", "strength"], dex: ["dex", "dexterity"], con: ["con", "constitution"],
    int: ["int", "intelligence"], wis: ["wis", "wisdom"], cha: ["cha", "charisma"],
  };
  for (const ab of ABIL){
    const words = ABIL_WORDS[ab];
    let score = null;
    for (const l of all){
      for (const it of cellsOf(l)){
        if (!words.includes(clean(it.str))) continue;
        const n = numNear(it.x, l.y);
        if (n !== null){ score = n; break; }
      }
      if (score !== null) break;
    }
    if (score === null){
      // "STR 16" printed as one string
      const m = text.match(new RegExp(`\\b(${words.join("|")})\\b[\\s:]{0,3}(\\d{1,2})\\b`, "i"));
      if (m && +m[2] <= 30) score = +m[2];
    }
    if (score !== null) c.abilities[ab] = Math.max(1, Math.min(40, score));
  }

  const known = (val, list) => {
    const low = (val || "").toLowerCase();
    return list.find(w => new RegExp("\\b" + w + "\\b").test(low)) || "";
  };
  const wordIn = (list) => {
    const low = text.toLowerCase();
    return list.find(w => new RegExp("\\b" + w + "\\b").test(low)) || "";
  };

  const clsVal = cellValue(["class and level", "class", "classes"]) || "";
  c.klass = title(known(clsVal, CLASSES) || (clsVal && !/\d/.test(clsVal) && clsVal.length <= 40 ? clsVal : ""));
  const spVal = cellValue(["species", "race"]) || "";
  c.species = title(known(spVal, SPECIES) || (spVal && !/\d/.test(spVal) ? spVal : ""));
  const bgVal = cellValue(["background"]) || "";
  c.background = title(known(bgVal, BACKGROUNDS) || (bgVal && !/\d/.test(bgVal) ? bgVal : ""));
  if (!c.klass) c.klass = title(wordIn(CLASSES));
  if (!c.species) c.species = title(wordIn(SPECIES));
  if (!c.background) c.background = title(wordIn(BACKGROUNDS));

  const lvNum = (clsVal + " " + (cellValue(["level"]) || "")).match(/\b(\d{1,2})\b/);
  const lv = text.match(new RegExp(`\\b(${CLASSES.join("|")})\\b[^\\d]{0,12}(\\d{1,2})\\b`, "i"))
    || text.match(/\b(?:level|lvl)\b[^\d]{0,6}(\d{1,2})\b/i);
  if (lvNum) c.level = Math.max(1, Math.min(20, +lvNum[1]));
  else if (lv) c.level = Math.max(1, Math.min(20, +(lv[2] || lv[1])));
  const prof = 2 + Math.floor(((c.level || 1) - 1) / 4);

  const align = text.match(/\b(lawful|neutral|chaotic)\s+(good|neutral|evil)\b|\btrue neutral\b|\bneutral\b/i);
  if (align) c.align = align[0].toLowerCase();

  const num = (re) => { const m = text.match(re); return m ? +m[1] : null; };
  const hp = num(/\bhit points?\b[^\d]{0,12}(\d{1,4})/i) ?? num(/\bhp\b[^\d]{0,8}(\d{1,4})/i);
  if (hp !== null) c.hp = {max: hp, cur: hp, temp: 0};
  const ac = num(/\barmou?r class\b[^\d]{0,10}(\d{1,2})/i) ?? num(/\bac\b[^\d]{0,6}(\d{1,2})/i);
  if (ac !== null) c.ac = ac;
  const init = text.match(/\binitiative\b[^\d+-]{0,12}([+-]?\d{1,2})/i);
  if (init) c.init = +init[1];
  const speed = num(/\bspeed\b[^\d]{0,12}(\d{1,3})/i) ?? num(/(\d{2,3})\s*ft\.?\s*speed/i);
  if (speed !== null) c.speed = speed;
  const hd = text.match(/\bhit dice\b[^\n]{0,30}?(\d{1,2}d\d{1,2})/i);
  if (hd) c.hitDice = hd[1];
  const gold = text.match(/\b(\d{1,7})\s*(gp|pp|sp|cp|ep)\b/i);
  if (gold) c.gold = gold[1] + " " + gold[2].toLowerCase();

  // Proficiencies: the sheet prints the final bonus next to a marker. Read the
  // bonus and compare with the plain ability modifier — anything above it is
  // proficiency (twice the bonus: expertise). More robust than trusting glyphs.
  const bonusRank = (ability, bonus) => {
    const base = Math.floor(((c.abilities[ability] || 10) - 10) / 2);
    const diff = bonus - base;
    if (diff >= prof * 2) return 2;
    if (diff >= prof) return 1;
    return 0;
  };
  const abilityOf = {
    str: "str", dex: "dex", con: "con", int: "int", wis: "wis", cha: "cha",
    strength: "str", dexterity: "dex", constitution: "con",
    intelligence: "int", wisdom: "wis", charisma: "cha",
  };

  for (const line of all){
    const t = line.text;
    // saving throws: "STR +5" (an ability score line has no sign)
    const sv = t.match(/(?:^|[^a-z])(str|dex|con|int|wis|cha|strength|dexterity|constitution|intelligence|wisdom|charisma)\b[^\d+-]{0,16}([+-]\d{1,2})\b/i);
    const isSkillLine = SKILLS.some(x => new RegExp("\\b" + x.replace(/ /g, "\\s") + "\\b", "i").test(t));
    if (sv && !isSkillLine && t.split(/\s+/).length <= 6 && !/\d{1,2}\s*(ft|feet|gp)/i.test(t)){
      const ab = abilityOf[sv[1].toLowerCase()];
      if (ab && bonusRank(ab, +sv[2]) >= 1 && !c.saves.includes(ab)) c.saves.push(ab);
      continue;
    }
    // skills: "Athletics STR +5" / "● Stealth DEX +7"
    const sk = t.match(new RegExp(`(?:^|\\s)([${MARK}\\u25cb\\u25e6\\u25fb]\\s*)?(${SKILLS.map(x => x.replace(/ /g, "\\s")).join("|")})\\b[^\\d+-]{0,12}([+-]\\d{1,2})\\s*$`, "i"));
    if (sk){
      const bonus = +sk[3];
      const name = sk[2].toLowerCase().replace(/\s+/g, " ");
      const ab = SKILL_ABILITY[name] || "str";
      const rank = Math.max(bonusRank(ab, bonus),
        sk[1] && FILLED.includes(sk[1].trim()) ? 1 : 0);
      const k = skillKey(name);
      if (rank && !c.skills[k]) c.skills[k] = rank;
    }
  }

  // sections: heading line, then entries until the next heading
  const head = (t) => {
    const low = clean(t);
    return HEADINGS.find(h => low === h || low.startsWith(h + " ")) || null;
  };
  let section = null, entry = null;
  const flush = () => { if (entry && entry.d) c.features.push(entry); entry = null; };
  for (const line of all){
    const h = head(line.text);
    if (h){ flush(); section = h; continue; }
    if (!section) continue;
    if (section === "class features" || section === "species traits" || section === "feats"
        || section === "actions"){
      const isHeadingish = line.size >= 9.5
        || (/^[A-Z][^.]{2,48}$/.test(line.text) && line.text.split(" ").length <= 6);
      if (isHeadingish || !entry){
        flush();
        entry = {n: line.text.slice(0, 80), d: ""};
      } else if (entry){
        entry.d = (entry.d ? entry.d + " " : "") + line.text.slice(0, 400);
      }
    } else if (section === "equipment" || section === "inventory"){
      if (!/^[+-]?\d/.test(line.text) && !/\b(gp|pp|sp|cp|ep)\b/i.test(line.text)
          && line.text.length <= 80 && c.inv.length < 60){
        c.inv.push(line.text);
      }
    } else if (section === "attacks"){
      const dmg = line.text.match(/(\d+d\d+(?:\s*[+-]\s*\d+)?)/i);
      const hit = line.text.match(/([+-]\d{1,2})/);
      if (dmg && c.attacks.length < 40){
        const nm = line.text.replace(/([+-]\d{1,2})/g, "").replace(dmg[0], "")
          .replace(/\s+/g, " ").trim().slice(0, 80);
        c.attacks.push({n: nm || line.text.slice(0, 40), b: hit ? hit[1] : "", d: dmg[0]});
      }
    }
  }
  flush();

  const found = [];
  for (const [k, v] of Object.entries(c)){
    const has = Array.isArray(v) ? v.length > 0
      : (v && typeof v === "object") ? Object.keys(v).length > 0
      : v !== "" && v !== undefined && v !== null;
    if (has && typeof v !== "object") found.push(k);
    else if (has) found.push(k);
  }
  for (const k of ["abilities", "saves", "skills", "features", "attacks", "inv"]) c[k] = c[k] || (Array.isArray(c[k]) ? [] : {});
  return {sheet: c, found, labelJunk};
}

function title(s){
  return s ? s.replace(/\b[a-z]/g, ch => ch.toUpperCase()) : "";
}

// Runnable check for the mapping heuristics (no pdf.js needed).
export function selfTestFields(){
  // shape of a real DnD Beyond export: values only live in the form fields
  const f = {
    "CharacterName": "Eadawyn Eelstorm", "CLASS  LEVEL": "Bard 1",
    "PLAYER NAME": "RomBartholomeus", "RACE": "Elf", "BACKGROUND": "Sage",
    "ALIGNMENT": "Neutral Good", "STR": "8", "DEX": "10", "CON": "13",
    "INT": "15", "WIS": "14", "CHA": "15",
    "DexProf": "\u2022", "ChaProf": "\u2022",
    "ArcanaProf": "P", "StealthProf": "", "PerceptionProf": "E",
    "MaxHP": "9", "CurrentHP": "", "TempHP": "--", "AC": "10", "Init": "+0",
    "Speed": "30 ft. (Walking)", "GP": "69", "PP": "0",
    "Wpn Name": "Shocking Grasp", "Wpn1 AtkBonus": "+4", "Wpn1 Damage": "1d8 Lightning",
    "Wpn Name 2": "Unarmed Strike", "Wpn2 AtkBonus ": "+1", "Wpn2 Damage ": "0 Bludgeoning",
    "Eq Name0": "Leather", "Eq Name1": "Oil", "Eq Qty1": "8",
    "FeaturesTraits1": "=== BARD FEATURES ===\n\n* Bardic Inspiration \u2022 PHB-2024 59\nAs a Bonus Action.",
    "spellCastingAbility0": "CHA", "spellHeader0": "=== CANTRIPS ===",
    "spellName0": "Minor Illusion", "spellCastingTime0": "1A", "spellRange0": "30 ft.",
    "spellPage0": "PHB-2024 298",
    "spellName1": "Charm Person",
    "EXPERIENCE POINTS": "(Milestone)", "Passive1": "14", "Passive2": "14", "Passive3": "12",
    "Total": "1d8", "spellHeader1": "=== 1st LEVEL ===", "spellSlotHeader1": "2 Slots OO",
  };
  const a = [];
  const eq = (label, got, want) => a.push([label, JSON.stringify(got) === JSON.stringify(want), got, want]);
  const {sheet} = sheetFromFields(f);
  eq("name", sheet.name, "Eadawyn Eelstorm");
  eq("player", sheet.player, "RomBartholomeus");
  eq("class", sheet.klass, "Bard");
  eq("level", sheet.level, 1);
  eq("species", sheet.species, "Elf");
  eq("background", sheet.background, "Sage");
  eq("align", sheet.align, "neutral good");
  eq("str", sheet.abilities.str, 8);
  eq("cha", sheet.abilities.cha, 15);
  eq("saves", sheet.saves, ["dex", "cha"]);
  eq("arcana P", sheet.skills.arcana, 1);
  eq("perception E", sheet.skills.perception, 2);
  eq("stealth empty", sheet.skills.stealth, undefined);
  eq("hp", sheet.hp, {max: 9, cur: 9, temp: 0});
  eq("ac", sheet.ac, 10);
  eq("speed", sheet.speed, 30);
  eq("gold", sheet.gold, "69 gp");
  eq("attacks", sheet.attacks, [
    {n: "Shocking Grasp", b: "+4", d: "1d8 Lightning"},
    {n: "Unarmed Strike", b: "+1", d: "0 Bludgeoning"},
  ]);
  eq("inv", sheet.inv, ["Leather", "Oil x8"]);
  eq("feature name", sheet.features[0] && sheet.features[0].n, "Bardic Inspiration");
  eq("feature text", sheet.features[0] && sheet.features[0].d, "As a Bonus Action.");
  eq("spell ability", sheet.spellAbility, "cha");
  eq("spell levels", sheet.spells.map(s => s.lvl), ["0", "1"]);
  eq("hit dice from Total", sheet.hitDice, "1d8");
  eq("spell slots", sheet.spellSlots, "1: 2");
  eq("spell page kept", /298/.test((sheet.spells[0] || {}).d || ""), true);
  eq("experience in notes", /XP \(Milestone\)/.test(sheet.notes || ""), true);
  const bad = a.filter(x => !x[1]);
  if (bad.length) console.error("[chpdf/fields] failures:", bad);
  return {ok: bad.length === 0, checks: a.length, failures: bad};
}

export function selfTest(){
  // A two-column layout like the printed sheet: label and number are separate
  // boxes, so the fixture carries x coordinates just like extractLines() does.
  const L = (y, size, str, x) => ({page: 1, y, size, text: str, items: [{x, str}]});
  const lines = [
    L(800, 18, "Sobo", 40),
    L(760, 8, "CLASS AND LEVEL", 40), L(748, 11, "FIGHTER 3", 40),
    L(760, 8, "SPECIES", 200), L(748, 11, "Human", 200),
    L(760, 8, "BACKGROUND", 360), L(748, 11, "Soldier", 360),
    L(700, 8, "STR", 40), L(686, 14, "16", 40),
    L(660, 8, "DEX", 40), L(646, 14, "14", 40),
    L(620, 8, "CON", 40), L(606, 14, "15", 40),
    L(700, 8, "INT", 200), L(686, 14, "8", 200),
    L(660, 8, "WIS", 200), L(646, 14, "12", 200),
    L(620, 8, "CHA", 200), L(606, 14, "10", 200),
    L(560, 8, "HIT POINTS 28", 200),
    L(548, 8, "ARMOR CLASS 16", 200),
    L(536, 8, "INITIATIVE +2", 200),
    L(524, 8, "SPEED 30 ft.", 200),
    L(500, 8, "● Athletics STR +5", 40),
    L(494, 8, "○ Arcana INT +0", 40),
    L(488, 8, "● Perception WIS +3", 40),
    L(480, 8, "● STR +5 saving throw", 200),
    L(450, 8, "CLASS FEATURES", 40),
    L(440, 10, "Action Surge", 40),
    L(430, 8, "Push yourself beyond your normal limits for a moment.", 40),
    L(400, 8, "EQUIPMENT", 40),
    L(390, 8, "Chain Mail", 40),
    L(380, 8, "15 gp", 40),
    L(370, 8, "Longsword", 40),
  ];
  const {sheet, found} = sheetFromLines(lines);
  const a = [];
  const eq = (label, got, want) => a.push([label, JSON.stringify(got) === JSON.stringify(want), got, want]);
  eq("name", sheet.name, "Sobo");
  eq("class", sheet.klass, "Fighter");
  eq("species", sheet.species, "Human");
  eq("background", sheet.background, "Soldier");
  eq("level", sheet.level, 3);
  eq("str", sheet.abilities.str, 16);
  eq("dex", sheet.abilities.dex, 14);
  eq("con", sheet.abilities.con, 15);
  eq("int", sheet.abilities.int, 8);
  eq("hp", sheet.hp && sheet.hp.max, 28);
  eq("ac", sheet.ac, 16);
  eq("init", sheet.init, 2);
  eq("speed", sheet.speed, 30);
  eq("skill athletics", sheet.skills.athletics, 1);
  eq("skill perception", sheet.skills.perception, 1);
  eq("skill arcana skipped", sheet.skills.arcana, undefined);
  eq("saves", sheet.saves, ["str"]);
  eq("feature name", sheet.features[0] && sheet.features[0].n, "Action Surge");
  eq("inv", sheet.inv, ["Chain Mail", "Longsword"]);
  const bad = a.filter(x => !x[1]);
  if (bad.length) console.error("[chpdf] failures:", bad.map(b => b[0]));
  return {ok: bad.length === 0, checks: a.length, failures: bad, found};
}
