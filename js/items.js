// Pure model metadata: footprints, labels, pills, kinds.
import { PILL_CONN, STOPWORDS } from './config.js';
import { escA } from './util.js';

export function isStandee(it){ return !!it && (it.k === "mini" || it.k === "terrain"); }

export function fpOf(n){
  const out = [];
  let am;
  if ((am = n.match(/(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)\s*°/)) ||
      (am = n.match(/(\d+(?:\.\d+)?)\s*x\s*\+\s*(\d+)\s*°/))) {
    const a = Math.floor(parseFloat(am[1]));
    return (a && a <= 12) ? [a, a] : null;
  }
  if ((am = n.match(/x(\d+(?:\.\d+)?)\s*°/))) {
    const a = Math.floor(parseFloat(am[1]));
    return (a && a <= 12) ? [a, a] : null;
  }
  const pats = [ /\.([A-Za-z]*)(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)(?!\d)(?!\.\d)/g,
                 /(?:^|[^0-9A-Za-z.])([A-Za-z]*)(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)(?!\d)(?!\.\d)/g ];
  for (const re of pats){
    let m; re.lastIndex = 0;
    while ((m = re.exec(n))){
      let a = parseFloat(m[2]), b = parseFloat(m[3]);
      if (!a || !b) continue;
      if (/^mm(?![A-Za-z_])/i.test(n.slice(m.index + m[0].length))){ a = Math.round(a / 25.4 * 10) / 10; b = Math.round(b / 25.4 * 10) / 10; }
      else if (/^[_A-Za-z]/.test(n.slice(m.index + m[0].length))){ a = Math.floor(a); b = Math.floor(b); }
      if (a && b) out.push([a, b]);
    }
  }
  return out.find(([a, b]) => a <= 12 && b <= 12) || out[0] || null;
}

export function wallLen(n){
  const out = [];
  const res = [ /\.([A-Za-z]*)(\d+(?:\.\d+)?)\s*x(?!\d)(?!\.\d)/g,
                /(?:^|[^0-9A-Za-z.])([A-Za-z]*)(\d+(?:\.\d+)?)\s*x(?!\d)(?!\.\d)/g ];
  for (const re of res){
    let m; re.lastIndex = 0;
    while ((m = re.exec(n))){
      const v = parseFloat(m[2]);
      if (v) out.push(v);
    }
  }
  return out.find(v => v <= 12) ?? out[0] ?? null;
}

export function labelOf(n){
  let s = String(n).replace(/\.[a-z0-9]+$/i, "");
  s = s.replace(/\d+(?:\.\d+)?\s*x(?:\s*\d+(?:\.\d+)?)?/gi, " ");
  const words = s.split(/[\s._%+#,\-()]+/).filter(w => w && !STOPWORDS.has(w.toLowerCase()));
  const out = words.join(" ").replace(/\s+/g, " ").trim();
  return out || s.replace(/[\s._%+#,\-()]+/g, " ").trim();
}

export function pillsOf(it){
  const p = [];
  if (it._fp) p.push(it._fp.join("×"));
  else { const L = wallLen(it.n); if (L !== null) p.push("L" + L); }
  for (const t of it.t || []) if (PILL_CONN.includes(t)) p.push(t);
  return p;
}

export function nameHTML(it){
  const pills = (it._pills || []).map(t => `<i>${escA(t)}</i>`).join("");
  return `<span class="nm">${escA(it._label || it.n)}</span><span class="tags">${pills}</span>`;
}

export function dispLabel(it){ return it._label || it.n; }
