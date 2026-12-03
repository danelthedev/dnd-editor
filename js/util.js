// Small shared helpers: DOM, text, geometry math.
import { HU, HGRID } from './config.js';

export const $ = id => document.getElementById(id);

export function showInfo(t){ console.debug("[dnd-editor]", t); }

export function fmt(n){ return n > 1048576 ? (n/1048576).toFixed(1)+"M" : Math.round(n/1024)+"K"; }

export function rotFP(fp, r){ return (r % 180) ? [fp[1], fp[0]] : [fp[0], fp[1]]; }

export function key2rc(k){ const [x, z] = k.split(",").map(Number); return [x, z]; }

export function covers(x, z, fp){
  const cells = [];
  for (let i = 0; i < fp[0]; i++) for (let j = 0; j < fp[1]; j++) cells.push((x + i) + "," + (z + j));
  return cells;
}

export function cellPos(x, z, fp){ return [(x + fp[0] / 2 - HGRID / 2) * HU, (z + fp[1] / 2 - HGRID / 2) * HU]; }

export const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export const escA = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
