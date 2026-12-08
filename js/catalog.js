// In-app catalogue: a native plugin some builds of the Android app carry. It searches songs and fetches
// their audio to the phone, so they get the same analysis and beat-locked mixing as every mixable song.
// On the web (or in builds without it) `catalog.available` is false and nothing here runs.
import { native } from './native.js';

const P = native.catalogPlugin;
const C = window.Capacitor;
export const available = !!P;
let blocked = 0; // when the catalogue last refused (rest a little before trying again)
export const ok = () => available && Date.now() - blocked > 120000;

const kept = []; // tracks holding their audio in memory, oldest first
const KEEP = 8;
function keep(t) {
  const i = kept.indexOf(t); if (i >= 0) kept.splice(i, 1);
  kept.push(t);
  while (kept.length > KEEP) { const o = kept.shift(); if (o._deck && o._deck.track === o) { kept.push(o); if (kept.every(x => x._deck && x._deck.track === x)) break; continue; } release(o); }
}
function release(t) { try { if (t.src && t.src.startsWith('blob:')) URL.revokeObjectURL(t.src); } catch (e) {} t.src = null; t.file = null; t._prep = null; }

async function prep(t) {
  if (t.file && t.src && t._prepOwner === t) { keep(t); return t; }
  if (t._prep && t._prepOwner === t) return t._prep; // (a copied track object gets its own fetch)
  t._prepOwner = t;
  t._prep = (async () => {
    let r = null, err = null;
    for (let i = 0; i < 2 && !r; i++) { try { r = await P.prepare({ id: t.nid }); } catch (e) { err = e; if (e && e.code === 'UNAVAILABLE') break; await new Promise(z => setTimeout(z, 800)); } }
    if (!r) { if (err && err.code === 'BLOCKED') blocked = Date.now(); t._prep = null; throw err || new Error('not available'); }
    const res = await fetch(C.convertFileSrc(r.path)); // same origin: Capacitor serves the app's cache files
    if (!res.ok) { t._prep = null; throw new Error('read ' + res.status); }
    const blob = new Blob([await res.arrayBuffer()], { type: r.mime || 'audio/mp4' });
    t.file = blob; t.src = URL.createObjectURL(blob);
    if (r.duration && !t.duration) t.duration = r.duration;
    keep(t);
    return t;
  })();
  return t._prep;
}

export function mk(h, extra = {}) {
  return {
    id: 'n:' + h.id, nid: h.id, source: 'native', title: h.title, artist: h.artist || '', duration: h.duration || 0,
    art: h.art || null, artSmall: h.art || null, genre: '', mood: '', tags: '', plays: 0, link: null, streamable: true,
    prepare() { return prep(this); },
    ...extra,
  };
}

const memo = new Map();
export async function search(q, limit = 12) {
  if (!ok()) return [];
  const key = q.toLowerCase().trim() + '|' + limit;
  if (memo.has(key)) return memo.get(key).map(h => mk(h));
  try {
    const r = await P.search({ query: q, limit });
    const list = (r && r.tracks) || [];
    memo.set(key, list); if (memo.size > 200) memo.delete(memo.keys().next().value);
    return list.map(h => mk(h));
  } catch (e) { if (e && e.code === 'BLOCKED') blocked = Date.now(); return []; }
}
