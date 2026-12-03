// Server API wrappers (fetch).
import { inv, scales } from './state.js';

export async function apiSetInv(key, count){
  const r = await fetch("/api/inventory", {method: "POST",
    headers: {"Content-Type": "application/json"}, body: JSON.stringify({key, count})});
  if (!r.ok) throw new Error("save failed (" + r.status + ")");
  const d = await r.json();
  if (d.count > 0) inv[key] = d.count; else delete inv[key];
}

export async function apiSetScale(key, scale){
  const r = await fetch("/api/scales", {method: "POST",
    headers: {"Content-Type": "application/json"}, body: JSON.stringify({key, scale})});
  if (!r.ok) throw new Error("scale save failed");
  const d = await r.json();
  if (d.scale > 0) scales[key] = d.scale; else delete scales[key];
}

export async function apiListCustoms(){
  const r = await fetch("/api/customs");
  if (!r.ok) throw new Error("list failed");
  return (await r.json()).customs || [];
}

export async function apiSaveCustom(c){
  const r = await fetch("/api/customs", {method: "POST",
    headers: {"Content-Type": "application/json"}, body: JSON.stringify(c)});
  if (!r.ok) throw new Error("save failed (" + r.status + ")");
  return (await r.json()).id;
}

export async function apiDeleteCustom(id){
  const r = await fetch("/api/customs/" + encodeURIComponent(id), {method: "DELETE"});
  if (!r.ok) throw new Error("delete failed (" + r.status + ")");
}

export async function apiListDungeons(){
  const r = await fetch("/api/dungeons");
  if (!r.ok) throw new Error("list failed");
  return (await r.json()).dungeons || [];
}
export async function apiGetDungeon(id){
  const r = await fetch("/api/dungeons/" + encodeURIComponent(id));
  if (!r.ok) throw new Error("load failed");
  return r.json();
}
export async function apiSaveDungeon(d){
  const r = await fetch("/api/dungeons", {method: "POST",
    headers: {"Content-Type": "application/json"}, body: JSON.stringify(d)});
  if (!r.ok) throw new Error("save failed (" + r.status + ")");
  return (await r.json()).id;
}
export async function apiDeleteDungeon(id){
  const r = await fetch("/api/dungeons/" + encodeURIComponent(id), {method: "DELETE"});
  if (!r.ok) throw new Error("delete failed");
}
export async function apiGetInventory(){
  const r = await fetch("/api/inventory");
  if (!r.ok) throw new Error("load failed");
  return (await r.json()).counts || {};
}
export async function apiGetScales(){
  const r = await fetch("/api/scales");
  if (!r.ok) throw new Error("load failed");
  return (await r.json()).scales || {};
}
