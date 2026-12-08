// Where songs come from: YouTube (main catalogue, through the DJ.ski worker so no API key ships
// in the app), Audius (free streams that keep playing with the screen off), and songs on the phone.
import * as A from './audius.js';
import * as N from './catalog.js';
export const catalog = N;

export const API = 'https://djski-api.oluwadamajor001.workers.dev';
const PREF = 'djski.source';
export const prefs = {
  get youtube() { return localStorage.getItem(PREF) !== 'audius'; },
  set youtube(on) { localStorage.setItem(PREF, on ? 'youtube' : 'audius'); },
  // Background-friendly mode: autoplay and DJ sets use Audius streams, which keep playing with the screen off.
  get bgMode() { return localStorage.getItem('djski.bgmode') === '1'; },
  set bgMode(on) { localStorage.setItem('djski.bgmode', on ? '1' : '0'); },
};
let ytDown = 0; // time YouTube last failed (network or quota)
let downFor = 600000;
const ytOk = () => prefs.youtube && Date.now() - ytDown > downFor;
export const status = { lastError: null, quotaMessage: '' };
export function pauseYouTube(ms = 15 * 60000) { ytDown = Date.now(); downFor = ms; status.lastError = 'playback'; }
export const youTubeOn = () => ytOk();
export const youTubeForAutoplay = () => ytOk() && !prefs.bgMode;

// ---------- API with a small local cache (repeat searches cost nothing, even offline) ----------
const memo = new Map();
const LC = 'djski.c:';
function lcGet(k, maxAge) { try { const v = JSON.parse(localStorage.getItem(LC + k)); if (v && Date.now() - v.t < maxAge) return v.d; } catch (e) {} return null; }
function lcPut(k, d) { try { localStorage.setItem(LC + k, JSON.stringify({ t: Date.now(), d })); } catch (e) { // full: drop old entries
  try { Object.keys(localStorage).filter(x => x.startsWith(LC)).slice(0, 40).forEach(x => localStorage.removeItem(x)); } catch (x) {} } }
async function api(path, params = {}, maxAge = 6 * 3600e3) {
  const u = new URL(API + path);
  for (const [k, v] of Object.entries(params)) if (v != null) u.searchParams.set(k, v);
  const key = u.pathname + u.search;
  if (memo.has(key)) return memo.get(key);
  const local = maxAge ? lcGet(key, maxAge) : null;
  if (local) return local;
  const p = (async () => {
    const r = await fetch(u.toString());
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(j.message || j.error || 'YouTube search failed'); e.quota = j.error === 'quota'; e.status = r.status; throw e; }
    if (maxAge) lcPut(key, j);
    return j;
  })();
  memo.set(key, p);
  p.catch(() => memo.delete(key));
  return p;
}
function ytFail(e) {
  if (e.quota) { ytDown = Date.now(); downFor = 60 * 60000; status.lastError = 'quota'; status.quotaMessage = e.message; }
  else { ytDown = Date.now(); downFor = 90000; status.lastError = 'network'; } // short rest only: one bad answer must not hide YouTube for long
}

const bad = new Set(JSON.parse(localStorage.getItem('djski.badyt') || '[]'));
export function markBad(track) { if (track && track.ytId) { bad.add(track.ytId); localStorage.setItem('djski.badyt', JSON.stringify([...bad].slice(-300))); } }
const good = t => t && !(t.ytId && bad.has(t.ytId));

export const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

// Full search: songs, artists and playlists from one call. Returns { tracks, artists, playlists, quota }.
export async function search(q) {
  if (!ytOk()) return { tracks: [], artists: [], playlists: [], down: status.lastError };
  try { const j = await api('/search', { q, max: 30 }, 24 * 3600e3); return { tracks: (j.tracks || []).filter(good), artists: j.artists || [], playlists: j.playlists || [], artistOnly: !!j.artistOnly }; }
  catch (e) { ytFail(e); return { tracks: [], artists: [], playlists: [], down: status.lastError, message: e.message }; }
}
export async function searchYouTube(q, max = 12) { return (await search(q)).tracks.slice(0, max); }
export async function suggest(q) {
  try { return (await api('/suggest', { q }, 24 * 3600e3)).suggestions || []; } catch (e) { return []; }
}
export async function artist(id) {
  try { return await api('/artist', { id }, 12 * 3600e3); } catch (e) { ytFail(e); return null; }
}
export async function crate(name) {
  if (!ytOk()) return [];
  try { return (await api('/crate', { name }, 6 * 3600e3)).tracks.filter(good); } catch (e) { ytFail(e); return []; }
}
export async function searchPlaylists(q) {
  if (!ytOk()) return [];
  try { return (await api('/search', { q, type: 'playlist', max: 5 }, 24 * 3600e3)).playlists; } catch (e) { ytFail(e); return []; }
}
export async function playlistTracks(id) {
  try { return (await api('/playlist', { id }, 6 * 3600e3)).tracks.filter(good); } catch (e) { ytFail(e); return []; }
}
export async function audiusSearch(q, limit = 30) {
  try { return (await A.searchTracks(q, { limit, loose: true })).filter(t => t.duration >= 60).map(t => ({ ...t, source: 'audius' })); } catch (e) { return []; }
}

// Is the request just an artist name ("burna boy"), not a particular song?
export function isArtistQuery(q, top) {
  if (!top) return false;
  const qn = norm(q).replace(/\b(songs?|music|hits|tracks|latest|new|best of|the best)\b/g, ' ').replace(/\s+/g, ' ').trim();
  if (!qn) return false;
  const an = norm(top.artist), tn = norm(top.title);
  const titleWords = tn.split(' ').filter(w => w.length > 2 && !an.includes(w));
  return an.includes(qn) && !titleWords.some(w => qn.split(' ').includes(w));
}

// Best match for a free-text request. Mixable (Audius) first when it is really that song;
// otherwise YouTube, marked as a request that only gets fades. Returns { track, artist, more } or null.
const JUNK = /\b(cover|remix|sped ?up|slowed|8d|karaoke|instrumental|type beat|snippet|preview|reaction|acapella|mashup|flip|edit|bootleg|riddim|freestyle)\b/i;
export async function findAudiusMatch(q) {
  const qn = norm(q).replace(/\b(play|the|song|by|official|audio|video|now|next|please)\b/g, ' ').replace(/\s+/g, ' ').trim();
  if (!qn) return null;
  const list = await audiusSearch(qn, 25);
  const words = qn.split(' ').filter(w => w.length > 1);
  let best = null, bs = -1;
  for (const t of list) {
    const hay = norm(t.title + ' ' + t.artist);
    const hit = words.filter(w => hay.includes(w)).length / words.length;
    if (hit < 1) continue;                                 // every word of the request must be there
    if (JUNK.test(t.title) && !JUNK.test(q)) continue;     // not a remix or cover unless asked
    if (t.duration < 110 || t.duration > 480) continue;
    const s = Math.log10(1 + (t.plays || 0)) + (t.tagBpm ? 1 : 0);
    if (s > bs) { bs = s; best = t; }
  }
  return best;
}
export async function findSong(q, { allowYouTube = true } = {}) {
  q = q.replace(/\b(the song|song|track)\b/gi, ' ').replace(/\s+/g, ' ').trim();
  if (N.ok()) { // in-app catalogue first: fully mixable, keeps playing with the screen off
    const list = await N.search(q, 8);
    const top = list.find(t => !JUNK.test(t.title) || JUNK.test(q)) || list[0];
    if (top) return { track: top, artist: false, more: list.filter(t => t !== top).slice(0, 5) };
  }
  const [aud, res] = await Promise.all([findAudiusMatch(q).catch(() => null), allowYouTube ? search(q) : Promise.resolve({ tracks: [] })]);
  const yt = res.tracks[0];
  // An Audius upload wins only if it is the same song YouTube thinks was asked for (or YouTube has nothing).
  if (aud && (!yt || sameSong(aud, yt))) return { track: { ...aud, source: 'audius' }, artist: false, more: [] };
  if (yt) return { track: { ...yt, requested: true }, artist: !!res.artistOnly, more: [] };
  if (aud) return { track: { ...aud, source: 'audius' }, artist: false, more: [] };
  const t = await A.findSong(q).catch(() => null);
  return t ? { track: { ...t, source: 'audius' }, artist: false, more: [] } : null;
}
function sameSong(a, y) {
  const tw = norm(y.title).replace(/\b(ft|feat|featuring)\b.*$/, '').split(' ').filter(w => w.length > 2);
  const an = norm(y.artist).split(' ')[0];
  const hay = norm(a.title + ' ' + a.artist);
  return tw.length > 0 && tw.every(w => hay.includes(w)) && hay.includes(an);
}

// What a seed song's world sounds like (genre, tempo range, similar artists, search words). Cached.
export async function vibe(track) {
  const key = 'djski.vibe:' + norm(track.artist + ' ' + track.title);
  try { const v = JSON.parse(localStorage.getItem(key)); if (v) return v; } catch (e) {}
  const u = new URL(API + '/vibe'); u.searchParams.set('title', track.title); u.searchParams.set('artist', track.artist);
  if (track.tagBpm) u.searchParams.set('bpm', track.tagBpm);
  const r = await fetch(u.toString()); if (!r.ok) return null;
  const v = await r.json();
  if (v && v.genre) try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) {}
  return v;
}
// Free-form command understanding (any wording -> DJ actions), through the worker.
export async function intent(text, ctx) {
  const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 5000);
  try {
    const r = await fetch(API + '/intent', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, ctx }), signal: ctl.signal });
    if (!r.ok) return null; return await r.json();
  } catch (e) { return null; } finally { clearTimeout(to); }
}

export const CRATE_FOR = { afrobeats: 'afrobeats', amapiano: 'amapiano', afrohouse: 'afrohouse', hiphop: 'hiphop', dancehall: 'dancehall', rnb: 'rnb', house: 'house', alte: 'alte', edm: 'edm', owambe: 'owambe', chill: 'chill', hype: 'hype', gospel: 'gospel' };

// ---------- songs on this phone (kept in the browser's own storage so they are remembered) ----------
export const library = [];
function parseName(name) {
  const base = name.replace(/\.[a-z0-9]{2,4}$/i, '').replace(/_/g, ' ').replace(/\s*[\(\[][^\)\]]*(official|audio|video|lyrics?|mp3|naijaloaded|tooxclusive|netnaija|justnaija)[^\)\]]*[\)\]]/gi, '').replace(/^\d{1,3}\s*[-.]\s*/, '').trim();
  const m = base.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  return m ? { artist: m[1].trim(), title: m[2].trim() } : { artist: 'Your phone', title: base };
}
async function id3(file) {
  try {
    const head = new Uint8Array(await file.slice(0, 10).arrayBuffer());
    if (head[0] !== 0x49 || head[1] !== 0x44 || head[2] !== 0x33) return {};
    const ver = head[3], size = (head[6] << 21) | (head[7] << 14) | (head[8] << 7) | head[9];
    const buf = new Uint8Array(await file.slice(10, 10 + Math.min(size, 200000)).arrayBuffer());
    const out = {}; let i = 0;
    while (i + 10 < buf.length) {
      const id = String.fromCharCode(...buf.slice(i, i + 4));
      if (!/^[A-Z0-9]{4}$/.test(id)) break;
      const len = ver === 4 ? (buf[i + 4] << 21) | (buf[i + 5] << 14) | (buf[i + 6] << 7) | buf[i + 7] : (buf[i + 4] << 24) | (buf[i + 5] << 16) | (buf[i + 6] << 8) | buf[i + 7];
      if (len <= 0 || i + 10 + len > buf.length) break;
      if (id === 'TIT2' || id === 'TPE1') {
        const enc = buf[i + 10], data = buf.slice(i + 11, i + 10 + len);
        const txt = enc === 1 || enc === 2 ? new TextDecoder(enc === 1 ? 'utf-16' : 'utf-16be').decode(data) : new TextDecoder(enc === 3 ? 'utf-8' : 'latin1').decode(data);
        out[id === 'TIT2' ? 'title' : 'artist'] = txt.replace(/\u0000/g, '').trim();
      }
      i += 10 + len;
    }
    return out;
  } catch (e) { return {}; }
}
// IndexedDB keeps the picked files so they are still there next time the app opens.
const DB = () => new Promise((res, rej) => { const r = indexedDB.open('djski', 1); r.onupgradeneeded = () => r.result.createObjectStore('files', { keyPath: 'id' }); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
async function idb(mode, fn) { const db = await DB(); return new Promise((res, rej) => { const tx = db.transaction('files', mode); const st = tx.objectStore('files'); const out = fn(st); tx.oncomplete = () => res(out && out.result !== undefined ? out.result : out); tx.onerror = () => rej(tx.error); }); }
function mkTrack(id, blob, title, artist) { return { id, source: 'local', file: blob, src: URL.createObjectURL(blob), title, artist, duration: 0, genre: '', mood: '', tags: '', plays: 0, art: null, artSmall: null, link: null, streamable: true }; }
export async function loadLibrary() {
  try {
    const rows = await idb('readonly', st => st.getAll());
    for (const r of rows || []) if (!library.some(t => t.id === r.id)) library.push(mkTrack(r.id, r.blob, r.title, r.artist));
  } catch (e) {}
  return library;
}
export async function addFiles(fileList) {
  const files = [...fileList].filter(f => /^audio\//.test(f.type) || /\.(mp3|m4a|aac|wav|ogg|opus|flac|webm)$/i.test(f.name));
  const added = [];
  for (const f of files) {
    const id = 'local:' + f.name + ':' + f.size;
    if (library.some(t => t.id === id)) continue;
    const n = parseName(f.name), tag = await id3(f);
    const t = mkTrack(id, f, tag.title || n.title, tag.artist || n.artist);
    library.push(t); added.push(t);
    try { await idb('readwrite', st => st.put({ id, blob: f, title: t.title, artist: t.artist })); } catch (e) {}
  }
  return added;
}
export async function removeFile(id) { const i = library.findIndex(t => t.id === id); if (i >= 0) library.splice(i, 1); try { await idb('readwrite', st => st.delete(id)); } catch (e) {} }
