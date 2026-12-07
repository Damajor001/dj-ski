// Where songs come from: YouTube (main catalogue, through the DJ.ski worker so no API key ships
// in the app), Audius (free streams that can be fully mixed), and songs on the phone itself.
import * as A from './audius.js';

export const API = 'https://djski-api.oluwadamajor001.workers.dev';
const PREF = 'djski.source';
export const prefs = {
  get youtube() { return localStorage.getItem(PREF) !== 'audius'; },
  set youtube(on) { localStorage.setItem(PREF, on ? 'youtube' : 'audius'); },
};
let ytDown = 0; // time YouTube last failed (quota or network); retry after 10 min
const ytOk = () => prefs.youtube && Date.now() - ytDown > 600000;
export const status = { lastError: null };
// YouTube refused to play several songs in a row (on some networks it asks for a bot check): rest it a while.
export function pauseYouTube(ms = 15 * 60000) { ytDown = Date.now() - 600000 + ms; status.lastError = 'playback'; }
export const youTubeOn = () => ytOk();

const memo = new Map();
async function api(path, params = {}) {
  const u = new URL(API + path);
  for (const [k, v] of Object.entries(params)) if (v != null) u.searchParams.set(k, v);
  const key = u.toString();
  if (memo.has(key)) return memo.get(key);
  const p = (async () => {
    const r = await fetch(key);
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(j.message || j.error || 'YouTube search failed'); e.quota = j.error === 'quota'; throw e; }
    return j;
  })();
  memo.set(key, p);
  p.catch(() => memo.delete(key));
  return p;
}
function ytFail(e) { ytDown = Date.now(); status.lastError = e.quota ? 'quota' : 'network'; }

const bad = new Set(JSON.parse(localStorage.getItem('djski.badyt') || '[]'));
// only for removed or broken videos, not for refusals that can be temporary
export function markBad(track) { if (track && track.ytId) { bad.add(track.ytId); localStorage.setItem('djski.badyt', JSON.stringify([...bad].slice(-300))); } }
const good = t => t && !(t.ytId && bad.has(t.ytId));

export const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

export async function searchYouTube(q, max = 12) {
  if (!ytOk()) return [];
  try { return (await api('/search', { q, max })).tracks.filter(good); } catch (e) { ytFail(e); return []; }
}
export async function crate(name) {
  if (!ytOk()) return [];
  try { return (await api('/crate', { name })).tracks.filter(good); } catch (e) { ytFail(e); return []; }
}
export async function searchPlaylists(q) {
  if (!ytOk()) return [];
  try { return (await api('/search', { q, type: 'playlist', max: 5 })).playlists; } catch (e) { ytFail(e); return []; }
}
export async function playlistTracks(id) {
  try { return (await api('/playlist', { id })).tracks.filter(good); } catch (e) { ytFail(e); return []; }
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

// Best match for a free-text request. Returns { track, artist, more } or null.
export async function findSong(q) {
  q = q.replace(/\b(the song|song|track|by)\b/gi, ' ').replace(/\s+/g, ' ').trim();
  let list = await searchYouTube(q, 12);
  if (!list.length) {
    const t = await A.findSong(q).catch(() => null);
    return t ? { track: { ...t, source: 'audius' }, artist: false, more: [] } : null;
  }
  let top = list[0];
  const artist = isArtistQuery(q, top);
  if (artist) { // just an artist name: open with one of their biggest songs
    const an = norm(top.artist).split(' ')[0];
    const theirs = list.slice(0, 8).filter(t => norm(t.artist).includes(an) && !/remix|acoustic|live/i.test(t.title));
    if (theirs.length) top = theirs.sort((a, b) => (b.views || 0) - (a.views || 0))[0];
  }
  let more = [];
  if (artist) {
    const an = norm(top.artist), seen = new Set([norm(top.title)]);
    list = list.filter(t => t !== top);
    more = list.filter(t => norm(t.artist).includes(an.split(' ')[0]) && !seen.has(norm(t.title)) && seen.add(norm(t.title)));
  }
  return { track: top, artist, more };
}

// Crate names the worker knows, per DJ.ski genre/mood key.
export const CRATE_FOR = { afrobeats: 'afrobeats', amapiano: 'amapiano', afrohouse: 'afrohouse', hiphop: 'hiphop', dancehall: 'dancehall', rnb: 'rnb', house: 'house', alte: 'alte', edm: 'edm', owambe: 'owambe', chill: 'chill', hype: 'hype', gospel: 'gospel' };

// ---------- songs on this phone ----------
export const library = [];
function parseName(name) {
  const base = name.replace(/\.[a-z0-9]{2,4}$/i, '').replace(/_/g, ' ').replace(/\s*[\(\[][^\)\]]*(official|audio|video|lyrics?|mp3|naijaloaded|tooxclusive|netnaija|justnaija)[^\)\]]*[\)\]]/gi, '').replace(/^\d{1,3}\s*[-.]\s*/, '').trim();
  const m = base.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  return m ? { artist: m[1].trim(), title: m[2].trim() } : { artist: 'Your phone', title: base };
}
// Minimal ID3v2 reader for title/artist (MP3 files).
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
export async function addFiles(fileList) {
  const files = [...fileList].filter(f => /^audio\//.test(f.type) || /\.(mp3|m4a|aac|wav|ogg|opus|flac|webm)$/i.test(f.name));
  const added = [];
  for (const f of files) {
    const id = 'local:' + f.name + ':' + f.size;
    if (library.some(t => t.id === id)) continue;
    const n = parseName(f.name), tag = await id3(f);
    const t = { id, source: 'local', file: f, src: URL.createObjectURL(f), title: tag.title || n.title, artist: tag.artist || n.artist, duration: 0, genre: '', mood: '', tags: '', plays: 0, art: null, artSmall: null, link: null, streamable: true };
    library.push(t); added.push(t);
  }
  return added;
}
