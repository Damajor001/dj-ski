// What DJ Ski learns about the listener, kept only on this phone (localStorage).
// Records skips (and how far in), replays, requests, Mix now taps, moods and commands, tempos and
// transition styles kept vs skipped. The DJ uses it to weight the next song and the blend style.
const KEY = 'djski.taste';
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const lead = a => norm(a).split(/ (?:x|and|ft|feat|featuring) /)[0].trim();
const fresh = () => ({ v: 1, artists: {}, bpm: {}, vibes: {}, trans: {}, said: [], counts: { skips: 0, replays: 0, requests: 0, mixnow: 0, kept: 0 }, since: Date.now() });
let P = load();
function load() { try { const p = JSON.parse(localStorage.getItem(KEY)); if (p && p.v === 1) return p; } catch (e) {} return fresh(); }
let saveT = null;
function save() { clearTimeout(saveT); saveT = setTimeout(() => { try { localStorage.setItem(KEY, JSON.stringify(P)); } catch (e) {} }, 300); }
const bucket = bpm => bpm ? String(Math.round(bpm / 4) * 4) : null; // 4-BPM buckets
function bump(map, k, d, label) { if (!k) return; const o = map[k] || (map[k] = { s: 0, n: 0, label: label || k }); o.s = Math.max(-12, Math.min(20, o.s + d)); o.n++; }
const info = t => (t && (t._info || {})) || {};

export const taste = {
  get profile() { return P; },
  // a song left the decks. how: 'kept' (mixed out by DJ Ski), 'skip', 'mixnow'. frac: how far in (0..1)
  left(track, frac, how) {
    if (!track) return;
    const a = lead(track.artist), bpm = bucket(info(track).bpm);
    if (how === 'skip') { const d = frac < 0.25 ? -3 : frac < 0.5 ? -1.5 : -0.5; bump(P.artists, a, d, track.artist); bump(P.bpm, bpm, d / 2); P.counts.skips++; }
    else if (how === 'mixnow') { bump(P.artists, a, -0.3, track.artist); P.counts.mixnow++; }
    else { bump(P.artists, a, 0.6, track.artist); bump(P.bpm, bpm, 0.4); P.counts.kept++; }
    save();
  },
  replay(track) { if (!track) return; bump(P.artists, lead(track.artist), 2, track.artist); bump(P.bpm, bucket(info(track).bpm), 0.8); P.counts.replays++; save(); },
  request(track) { if (!track) return; bump(P.artists, lead(track.artist), 2.5, track.artist); P.counts.requests++; save(); },
  vibe(key, label) { bump(P.vibes, key, 1, label); save(); },
  said(text) { P.said.unshift({ t: Date.now(), text: String(text).slice(0, 120) }); P.said = P.said.slice(0, 30); save(); },
  // a transition style was heard to the end (kept) or the listener skipped soon after it (skipped)
  transition(type, L, kept) { const k = type + (L ? ':' + (L >= 32 ? 'long' : L >= 16 ? 'mid' : 'short') : ''); const o = P.trans[k] || (P.trans[k] = { kept: 0, skipped: 0 }); o[kept ? 'kept' : 'skipped']++; save(); },
  // ---- used by the DJ ----
  bonus(track) {
    let s = 0; const a = P.artists[lead(track.artist)]; if (a) s += Math.max(-4, Math.min(4, a.s * 0.5));
    const b = P.bpm[bucket(info(track).bpm || track.tagBpm)]; if (b) s += Math.max(-1.5, Math.min(1.5, b.s * 0.3));
    return s;
  },
  dislikes(type, L) {
    for (const k of [type + ':' + (L >= 32 ? 'long' : L >= 16 ? 'mid' : 'short'), type]) { const o = P.trans[k]; if (o && o.skipped >= 3 && o.skipped > o.kept * 1.5) return true; }
    return false;
  },
  summary() {
    const top = m => Object.values(m).filter(o => o.s > 0.5).sort((x, y) => y.s - x.s);
    const low = m => Object.values(m).filter(o => o.s < -1.5).sort((x, y) => x.s - y.s);
    const bpms = Object.entries(P.bpm).filter(([, o]) => o.s > 0.3).sort((x, y) => y[1].s - x[1].s).slice(0, 3).map(([k]) => +k).sort((x, y) => x - y);
    const vibes = Object.values(P.vibes).sort((x, y) => y.n - x.n).slice(0, 4).map(o => o.label);
    const tr = Object.entries(P.trans).map(([k, o]) => ({ k, r: (o.kept + 1) / (o.kept + o.skipped + 2), n: o.kept + o.skipped })).filter(x => x.n >= 2 && x.r >= 0.6).sort((x, y) => y.r - x.r);
    return { artists: top(P.artists).slice(0, 6).map(o => o.label), avoid: low(P.artists).slice(0, 4).map(o => o.label), bpm: bpms.length ? [bpms[0] - 2, bpms[bpms.length - 1] + 2] : null, vibes, favTransition: tr[0] ? tr[0].k : null, counts: P.counts };
  },
  reset() { P = fresh(); try { localStorage.removeItem(KEY); } catch (e) {} },
};
