// DJ.ski API proxy (v1.2): YouTube Data API v3 for the DJ.ski app.
// The API key lives only here, as the encrypted Worker secret YT_KEY.
//
// Quota (YouTube gives 10,000 units a day, reset at midnight Pacific = 9 AM Lagos):
//   search.list = 100 units (any maxResults, so we always ask for 50 and keep them all)
//   videos.list / playlistItems.list / channels.list = 1 unit per call of up to 50 items
// So one new search (songs + artists + playlists from ONE call) costs ~102 units, an artist
// page ~6 units, a playlist ~3 units. Everything is cached in KV for days, so repeats are free.
//
// v1.1 lost results because every YouTube call rewrote one KV counter key; Cloudflare KV allows
// one write per second per key, so parallel requests failed with "KV PUT 429" and the app then
// treated YouTube as down. Now KV problems never fail a request, and the counter is per-isolate.
const YT = 'https://www.googleapis.com/youtube/v3';
const ALLOWED = [/^https:\/\/dj-ski\.pages\.dev$/, /^https:\/\/[a-z0-9-]+\.dj-ski\.pages\.dev$/, /^https?:\/\/localhost(:\d+)?$/, /^capacitor:\/\/localhost$/, /^https?:\/\/127\.0\.0\.1(:\d+)?$/, /^https:\/\/damajor001\.github\.io$/];
const DAY = 86400;
const TTL = { search: 21 * DAY, playlistSearch: 30 * DAY, playlist: 2 * DAY, crate: 2 * DAY, videos: 7 * DAY, artist: 2 * DAY, channels: 30 * DAY, suggest: DAY };

const CRATES = {
  afrobeats: ['afrobeats hits 2025 playlist', 'naija afrobeats top songs'],
  amapiano: ['amapiano hits 2025 playlist', 'amapiano top songs'],
  owambe: ['owambe party songs playlist', 'naija street pop hits'],
  chill: ['afro r&b chill playlist', 'chill afrobeats love songs'],
  rnb: ['afro r&b playlist', 'r&b hits playlist'],
  afrohouse: ['afro house hits playlist'],
  hiphop: ['hip hop hits 2025 playlist', 'naija rap hits'],
  dancehall: ['dancehall hits 2025 playlist'],
  house: ['house music hits playlist'],
  alte: ['alte nigerian music playlist'],
  edm: ['edm hits playlist'],
  gospel: ['nigerian gospel praise playlist'],
  hype: ['afrobeats party mix songs playlist', 'amapiano party songs'],
  throwback: ['naija throwback hits 2010s playlist', 'old school naija songs playlist'],
  ghana: ['ghana music hits playlist'],
};

function cors(origin) {
  const ok = origin && ALLOWED.some(r => r.test(origin));
  return { 'Access-Control-Allow-Origin': ok ? origin : 'https://dj-ski.pages.dev', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', Vary: 'Origin' };
}
const json = (obj, status, origin, maxAge = 0) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': maxAge ? `public, max-age=${maxAge}` : 'no-store', ...cors(origin) } });

class QuotaError extends Error {}

// ---------- quota bookkeeping (never fails a request) ----------
// YouTube's quota day runs on Pacific time.
const pacificDay = () => new Date(Date.now() - 8 * 3600e3).toISOString().slice(0, 10);
const ISO = Math.random().toString(36).slice(2, 8); // this isolate
let localUnits = 0, localDay = '', flushT = null, quotaHitDay = '';
let CTX = null;
function count(env, units) {
  const d = pacificDay();
  if (d !== localDay) { localDay = d; localUnits = 0; }
  localUnits += units;
  if (!env.KV || flushT) return;
  flushT = setTimeout(() => {}, 0); // marker
  const p = new Promise(r => setTimeout(r, 1500)).then(() => env.KV.put(`u:${localDay}:${ISO}`, String(localUnits), { expirationTtl: 3 * DAY })).catch(() => {}).finally(() => { flushT = null; });
  if (CTX) CTX.waitUntil(p);
}
async function quotaHit(env) {
  const d = pacificDay();
  if (quotaHitDay === d) return true;
  if (env.KV) { try { if (await env.KV.get('qx:' + d)) { quotaHitDay = d; return true; } } catch (e) {} }
  return false;
}
async function markQuota(env) {
  quotaHitDay = pacificDay();
  if (env.KV) { try { await env.KV.put('qx:' + quotaHitDay, '1', { expirationTtl: 2 * DAY }); } catch (e) {} }
}
async function unitsToday(env) {
  if (!env.KV) return null;
  try {
    const l = await env.KV.list({ prefix: `u:${pacificDay()}:` });
    let s = 0; for (const k of l.keys) s += +(await env.KV.get(k.name)) || 0;
    return s;
  } catch (e) { return localUnits; }
}

async function yt(env, path, params, units) {
  if (!env.YT_KEY) throw new Error('YT_KEY not set');
  if (await quotaHit(env)) throw new QuotaError('daily quota');
  const u = new URL(YT + path);
  for (const [k, v] of Object.entries(params)) if (v != null && v !== '') u.searchParams.set(k, v);
  u.searchParams.set('key', env.YT_KEY);
  count(env, units);
  const r = await fetch(u.toString(), { headers: { Referer: 'https://dj-ski.pages.dev/' } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const reason = j?.error?.errors?.[0]?.reason || '';
    if (/quota|rateLimit/i.test(reason) || r.status === 429) { if (/quota/i.test(reason)) await markQuota(env); throw new QuotaError(reason || 'quota'); }
    throw new Error(`YouTube ${r.status} ${reason} ${j?.error?.message || ''}`.trim());
  }
  return j;
}

// Edge cache first (free, per data centre), then KV (global), then the source.
async function cached(env, key, ttl, fn) {
  const cache = caches.default;
  const ck = new Request('https://djski-cache.internal/v2/' + encodeURIComponent(key));
  try { const hit = await cache.match(ck); if (hit) return hit.json(); } catch (e) {}
  if (env.KV) {
    try {
      const v = await env.KV.get('c:' + key, 'json');
      if (v) { CTX && CTX.waitUntil(cache.put(ck, new Response(JSON.stringify(v), { headers: { 'Cache-Control': `max-age=${Math.min(ttl, DAY)}` } })).catch(() => {})); return v; }
    } catch (e) {}
  }
  const v = await fn();
  const body = JSON.stringify(v);
  const w = Promise.all([
    cache.put(ck, new Response(body, { headers: { 'Cache-Control': `max-age=${Math.min(ttl, DAY)}` } })).catch(() => {}),
    env.KV ? env.KV.put('c:' + key, body, { expirationTtl: ttl }).catch(() => {}) : null,
  ]);
  if (CTX) CTX.waitUntil(w); else await w;
  return v;
}

const iso = s => { const m = /P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/.exec(s || ''); return m ? (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0) : 0; };
const decode = s => String(s || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const fold = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/['’`]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();

function cleanTitle(t) {
  return t.replace(/\s*[\(\[][^\)\]]*(official|video|audio|lyric|visuali[sz]er|music|clip|hd|4k|live performance)[^\)\]]*[\)\]]/gi, '')
    .replace(/\s*\|.*$/, '').replace(/\s+(official\s+)?(music\s+)?(video|audio)\s*$/i, '').replace(/\s{2,}/g, ' ').trim();
}
function cleanChannel(c) { return c.replace(/\s*-\s*Topic$/i, '').replace(/VEVO$/i, '').replace(/\s*(official|music|tv)\s*$/i, '').trim(); }

function toTrack(v) {
  const sn = v.snippet || {}, cd = v.contentDetails || {}, st = v.status || {};
  const raw = decode(sn.title);
  const channel = decode(sn.channelTitle || '');
  let artist = cleanChannel(channel), title = cleanTitle(raw);
  const m = title.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (m) { artist = m[1].trim(); title = m[2].trim(); }
  title = title.replace(/^["“](.+)["”]$/, '$1');
  const lower = raw.toLowerCase();
  const kind = /- topic$/i.test(channel) ? 'audio' : /official (audio|visuali[sz]er)|\(audio\)|\[audio\]|visuali[sz]er/i.test(lower) ? 'audio' : /official (music )?video|music video/i.test(lower) ? 'video' : /lyric/i.test(lower) ? 'lyric' : 'other';
  const th = sn.thumbnails || {};
  const art = (th.high || th.medium || th.default || {}).url || `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`;
  const blocked = (cd.regionRestriction && cd.regionRestriction.blocked) || [];
  const allowed = cd.regionRestriction && cd.regionRestriction.allowed;
  return {
    id: 'yt:' + v.id, ytId: v.id, source: 'youtube', title: title || raw, artist: artist || channel, rawTitle: raw, channel, channelId: sn.channelId,
    duration: iso(cd.duration), kind, art, artSmall: (th.medium || th.default || {}).url || art,
    link: 'https://www.youtube.com/watch?v=' + v.id, views: +(v.statistics?.viewCount || 0),
    embeddable: st.embeddable !== false && st.privacyStatus !== 'private', licensed: !!cd.licensedContent,
    blocked, allowed: allowed || null, live: sn.liveBroadcastContent && sn.liveBroadcastContent !== 'none',
  };
}

async function hash(s) { const d = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(s)); return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join(''); }

async function videoDetails(env, ids) {
  const out = [];
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    const j = await cached(env, 'v:' + await hash(chunk.join(',')), TTL.videos, () => yt(env, '/videos', { part: 'snippet,contentDetails,status,statistics', id: chunk.join(','), maxResults: 50 }, 1));
    out.push(...(j.items || []).map(toTrack));
  }
  return out;
}

// Can it play in the app at all? (Not embeddable, blocked in the region, live, or a Short: no.)
// Long uploads are not dropped here, only ranked down; hour-long mixes are dropped.
const playable = (t, region) => t.embeddable && !t.live && t.duration >= 60 && t.duration <= 25 * 60 && !(region && (t.blocked.includes(region) || (t.allowed && !t.allowed.includes(region))));

const STOP = new Set(['play', 'song', 'songs', 'by', 'the', 'official', 'audio', 'video', 'ft', 'feat', 'music', 'lyrics', 'lyric', 'new', 'latest', 'a', 'of', 'and']);
const BAD = [['cover', 4], ['reaction', 7], ['sped up', 5], ['slowed', 5], ['8d', 4], ['karaoke', 7], ['instrumental', 3], ['tutorial', 7], ['live', 1.5], ['remix', 2], ['acoustic', 2], ['snippet', 5], ['preview', 4], ['teaser', 5], ['1 hour', 7], ['mixtape', 4], ['dj mix', 4], ['nonstop', 5], ['dance video', 3], ['challenge', 3], ['type beat', 6], ['interview', 7], ['behind the scenes', 6], ['shorts', 3]];

// Rank instead of dropping. A song whose title matches the request comes first, then official
// uploads (artist channel, Topic, VEVO), then popularity. Covers, sped-up and reactions sink.
function rank(tracks, q, artistOnly = false) {
  const qf = fold(q);
  const words = qf.split(' ').filter(w => w.length > 1 && !STOP.has(w));
  const want = w => qf.includes(w);
  const score = t => {
    const tf = fold(t.title), af = fold(t.artist + ' ' + t.channel), rf = fold(t.rawTitle);
    const hay = rf + ' ' + af;
    let s = 0;
    const inArtist = words.filter(w => af.includes(w)), inTitle = words.filter(w => tf.split(' ').includes(w) || tf.includes(w));
    const rest = words.filter(w => !af.includes(w)); // words that must be the song name
    if (words.length) s += 6 * words.filter(w => hay.includes(w)).length / words.length;
    if (rest.length) {
      const frac = rest.filter(w => tf.includes(w)).length / rest.length;
      s += 9 * frac;
      if (frac === 1 && tf.split(' ').filter(w => !af.includes(w) && !STOP.has(w)).length <= rest.length + 2) s += 3; // the title is basically what was asked
    }
    if (inArtist.length && inArtist.length >= words.length - rest.length) s += 2;
    if (artistOnly) { // just an artist name: their own songs first, features after
      const lead = fold(t.artist).split(/ (?:x|and|ft|feat|featuring) /)[0];
      if (words.every(w => lead.includes(w))) s += 7; else if (words.every(w => fold(t.title).includes(w))) s -= 5;
    }
    if (t.kind === 'audio') s += 2.5; else if (t.kind === 'video') s += 2.2; else if (t.kind === 'lyric') s -= 0.8;
    if (/vevo$|- topic$/i.test(t.channel)) s += 2;
    const ch = fold(cleanChannel(t.channel)).replace(/\s+/g, '');
    if (ch && fold(t.artist).replace(/\s+/g, '').includes(ch)) s += 2.5; // uploaded by the artist
    if (t.licensed) s += 0.8;
    s += Math.log10(1 + t.views) * 0.7;
    for (const [w, p] of BAD) if (hay.includes(w) && !want(w)) s -= p;
    if (t.duration > 9 * 60 && !want('mix')) s -= 4;
    return s;
  };
  return tracks.map(t => ({ ...t, score: Math.round(score(t) * 10) / 10 })).sort((a, b) => b.score - a.score);
}

// Collapse many uploads of one song to the best one, keeping other versions further down.
function dedupe(list) {
  const seen = new Map(), out = [], later = [];
  for (const t of list) {
    const k = fold(t.artist).split(' ')[0] + '|' + fold(t.title).replace(/\b(remix|live|acoustic|sped up|slowed)\b.*/, '').trim();
    if (seen.has(k)) { if (seen.get(k) < 2) { seen.set(k, seen.get(k) + 1); later.push({ ...t, alt: true }); } continue; }
    seen.set(k, 1); out.push(t);
  }
  return out.concat(later);
}

const norm = s => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 120);
const chanArt = sn => ((sn.thumbnails || {}).medium || (sn.thumbnails || {}).default || {}).url || null;

// One search.list call returns videos, channels and playlists together (100 units total).
async function rawSearch(env, q, region) {
  return cached(env, `s3:${region}:${norm(q)}`, TTL.search, async () => {
    const j = await yt(env, '/search', { part: 'snippet', q, type: 'video,channel,playlist', maxResults: 50, regionCode: region, relevanceLanguage: 'en', safeSearch: 'none' }, 100);
    const vids = [], chans = [], pls = [];
    for (const i of j.items || []) {
      const id = i.id || {}, sn = i.snippet || {};
      if (id.videoId) vids.push(id.videoId);
      else if (id.channelId) chans.push({ id: id.channelId, name: decode(sn.channelTitle || sn.title), art: chanArt(sn) });
      else if (id.playlistId) pls.push({ id: id.playlistId, name: decode(sn.title), by: decode(sn.channelTitle), art: chanArt(sn) });
    }
    return { vids, chans, pls };
  });
}

async function channelInfo(env, ids) {
  ids = [...new Set(ids)].filter(Boolean).slice(0, 50);
  if (!ids.length) return [];
  const j = await cached(env, 'ch:' + await hash(ids.sort().join(',')), TTL.channels, () => yt(env, '/channels', { part: 'snippet,statistics', id: ids.join(','), maxResults: 50 }, 1));
  return (j.items || []).map(c => ({ id: c.id, name: decode(c.snippet.title).replace(/\s*-\s*Topic$/i, ''), topic: /- Topic$/i.test(c.snippet.title), art: chanArt(c.snippet), subs: +(c.statistics?.subscriberCount || 0) }));
}

async function search(env, q, region, max) {
  const r = await rawSearch(env, q, region);
  const all = (await videoDetails(env, r.vids)).filter(t => playable(t, region));
  const qf = fold(q);
  const lead = t => fold(t.artist).split(/ (?:x|and|ft|feat|featuring) /)[0];
  const artistOnly = r.chans.some(c => fold(cleanChannel(c.name)) === qf) || all.filter(t => lead(t) === qf || fold(cleanChannel(t.channel)) === qf).length >= 4;
  const tracks = dedupe(rank(all, q, artistOnly)).slice(0, max);
  // Artists: channels the search found, plus the channels behind the best songs whose name matches the request.
  const cand = r.chans.map(c => c.id);
  for (const t of tracks.slice(0, 15)) { const cf = fold(cleanChannel(t.channel)); if (cf && (qf.includes(cf) || cf.includes(qf))) cand.push(t.channelId); }
  let artists = [];
  try {
    artists = (await channelInfo(env, cand)).filter(a => !/vevo$/i.test(a.name));
    const seen = new Set();
    artists = artists.filter(a => { const k = fold(a.name); if (seen.has(k)) return false; seen.add(k); return true; })
      .map(a => ({ ...a, _s: Math.log10(1 + a.subs) + (fold(a.name) === qf ? 2 : qf.includes(fold(a.name)) || fold(a.name).includes(qf) ? 1 : 0) + (tracks.slice(0, 15).some(t => t.channelId === a.id) ? 2.5 : 0) }))
      .sort((a, b) => b._s - a._s).map(({ _s, ...a }) => a).slice(0, 8);
  } catch (e) { if (e instanceof QuotaError) throw e; }
  return { tracks, artists, playlists: r.pls.slice(0, 10), artistOnly };
}

// Artist page: the channel's uploads list costs 1 unit per 50 songs (no 100-unit search).
async function artist(env, id, region) {
  return cached(env, `ar2:${region}:${id}`, TTL.artist, async () => {
    const [info] = await channelInfo(env, [id]);
    const up = 'UU' + id.slice(2);
    let ids = [], page = null;
    for (let n = 0; n < 4; n++) {
      let j;
      try { j = await yt(env, '/playlistItems', { part: 'contentDetails', playlistId: up, maxResults: 50, pageToken: page }, 1); } catch (e) { if (e instanceof QuotaError) throw e; break; }
      ids = ids.concat((j.items || []).map(i => i.contentDetails && i.contentDetails.videoId).filter(Boolean));
      page = j.nextPageToken; if (!page) break;
    }
    const tracks = (await videoDetails(env, ids)).filter(t => playable(t, region) && t.duration <= 10 * 60);
    const name = info ? info.name : '';
    const scored = tracks.map(t => {
      let s = Math.log10(1 + t.views);
      for (const [w, p] of BAD) if (fold(t.rawTitle).includes(w)) s -= p / 2;
      if (t.kind === 'audio' || t.kind === 'video') s += 0.6;
      return { ...t, artist: t.artist === cleanChannel(t.channel) && name ? name : t.artist, score: s };
    }).sort((a, b) => b.score - a.score);
    let out = dedupe(scored).filter(t => !t.alt);
    // Auto-generated "Topic" channels keep their songs in albums, not uploads: fall back to a search for the name.
    if (out.length < 6 && name) {
      const r = await search(env, name, region, 40);
      const nf = fold(name);
      const own = r.tracks.filter(t => !t.alt && (fold(t.artist).split(/ (?:x|and|ft|feat|featuring) /)[0].includes(nf) || fold(t.artist).includes(nf)));
      const seen = new Set(out.map(t => t.ytId));
      out = out.concat(own.filter(t => !seen.has(t.ytId)).sort((a, b) => b.views - a.views));
    }
    if (!out.length) throw new Error("no songs found for this artist");
    return { artist: info || { id, name }, tracks: out.slice(0, 60) };
  });
}

async function playlistSearch(env, q, region, max) {
  return cached(env, `ps:${region}:${norm(q)}`, TTL.playlistSearch, async () => {
    const j = await yt(env, '/search', { part: 'snippet', q, type: 'playlist', maxResults: 10, regionCode: region }, 100);
    return (j.items || []).filter(i => i.id && i.id.playlistId).map(i => ({ id: i.id.playlistId, name: decode(i.snippet.title), by: decode(i.snippet.channelTitle), art: chanArt(i.snippet) }));
  }).then(l => l.slice(0, max));
}

async function playlist(env, id, region, max = 100) {
  const ids = await cached(env, `pl:${id}`, TTL.playlist, async () => {
    let out = [], page = null;
    for (let n = 0; n < 2; n++) {
      const j = await yt(env, '/playlistItems', { part: 'contentDetails', playlistId: id, maxResults: 50, pageToken: page }, 1);
      out = out.concat((j.items || []).map(i => i.contentDetails && i.contentDetails.videoId).filter(Boolean));
      page = j.nextPageToken; if (!page) break;
    }
    return out;
  });
  return (await videoDetails(env, ids.slice(0, max))).filter(t => playable(t, region)).filter(t => t.duration <= 10 * 60);
}

async function crate(env, name, region) {
  const qs = CRATES[name]; if (!qs) throw new Error('unknown crate');
  return cached(env, `crate3:${region}:${name}`, TTL.crate, async () => {
    const pls = [];
    for (const q of qs) pls.push(...(await playlistSearch(env, q, region, 4)));
    const seen = new Set(), out = [];
    for (const p of pls.slice(0, 5)) {
      let tracks = [];
      try { tracks = await playlist(env, p.id, region, 60); } catch (e) { if (e instanceof QuotaError) throw e; continue; }
      for (const t of tracks) if (!seen.has(t.ytId)) { seen.add(t.ytId); out.push({ ...t, crate: name }); }
      if (out.length >= 120) break;
    }
    if (out.length < 10) throw new Error('crate came back nearly empty');
    return { name, playlists: pls.slice(0, 5).map(p => p.name), tracks: out };
  });
}

// ---------- Groq (free tier) for DJ Ski's understanding ----------
async function groq(env, model, system, user, maxTokens = 500) {
  // JSON mode can fail now and then: retry, then try another free model
  const models = [model, model, model === 'openai/gpt-oss-20b' ? 'openai/gpt-oss-120b' : 'openai/gpt-oss-20b'];
  let last;
  for (const m of models) { try { return await groq1(env, m, system, user, maxTokens); } catch (e) { last = e; } }
  throw last;
}
async function groq1(env, model, system, user, maxTokens) {
  if (!env.GROQ_KEY) throw new Error('GROQ_KEY not set');
  const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.GROQ_KEY },
    body: JSON.stringify({ model, messages: [{ role: 'system', content: system }, { role: 'user', content: user }], response_format: { type: 'json_object' }, temperature: 0.1, max_tokens: maxTokens, reasoning_effort: 'low' }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('groq ' + r.status + ' ' + (j.error && j.error.message || ''));
  return JSON.parse(j.choices[0].message.content);
}
const GENRE_KEYS = ['afrobeats', 'amapiano', 'afrohouse', 'hiphop', 'dancehall', 'rnb', 'house', 'alte', 'edm', 'owambe'];
async function vibe(env, title, artist, bpm) {
  return cached(env, `vibe2:${norm(artist)}|${norm(title)}`, 60 * DAY, async () => {
    const v = await groq(env, 'openai/gpt-oss-120b', 'You are a music expert for an African dance-music DJ app. Reply with JSON only.',
      `Song: "${title}" by ${artist}${bpm ? ` (about ${bpm} BPM)` : ''}. Return {"genre": one of ${GENRE_KEYS.join('|')}, "bpm": typical tempo, "bpmMin": n, "bpmMax": n, "energy": 0..1, "similar": [10 artists with the same sound, mostly African if the song is], "queries": [4 short search phrases for similar songs]}`);
    const out = { genre: GENRE_KEYS.includes(v.genre) ? v.genre : 'afrobeats', bpm: +v.bpm || null, bpmMin: +v.bpmMin || null, bpmMax: +v.bpmMax || null, energy: Math.max(0, Math.min(1, +v.energy || 0.6)), similar: (v.similar || []).slice(0, 12).map(String), queries: (v.queries || []).slice(0, 5).map(String) };
    if (out.bpmMin && out.bpmMax && out.bpmMax - out.bpmMin < 12) { out.bpmMin -= 4; out.bpmMax += 4; }
    return out;
  });
}
const INTENT_SYS = `You turn a listener's message to a live DJ ("DJ Ski") into actions. Reply with JSON {"actions":[...], "reply":"short DJ reply, Lagos flavour, max 14 words"}.
Action types (use only these, with these fields):
{"type":"skip"} next song now | {"type":"mixnow"} mix into the queued song now | {"type":"stop"} | {"type":"pause"} | {"type":"resume"}
{"type":"energy","delta":0.2 or -0.2} more/less energy | {"type":"genre","genre":one of ${GENRE_KEYS.join('|')}}
{"type":"mood","mood":one of hype|chill|owambe|lovers|workout|latenight} | {"type":"surprise"}
{"type":"queue","query":"song and/or artist","now":true|false} play a specific song (now=true if they want it immediately)
{"type":"set","songs":["song 1","song 2"]} several songs in order | {"type":"minutes","minutes":n} play for a duration
{"type":"mixstyle","style":"long"|"quick"|"full"} long blends / quick cuts / full songs | {"type":"style","style":"echo"|"filter"|"blend"} next transition
{"type":"bassdrop"} | {"type":"bass","delta":4 or -6} | {"type":"vocals","pref":1 or -1} | {"type":"volume","delta":0.15 or -0.15}
{"type":"runback"} replay the current song's drop | {"type":"horn"} | {"type":"shoutout","name":"...","birthday":false}
{"type":"whatsplaying"} | {"type":"talk","level":0|1|2} how much the DJ talks | {"type":"hypeme"}
If the message is just chat, return no actions and a friendly reply.`;
async function intent(env, text, ctx) {
  const v = await groq(env, 'openai/gpt-oss-20b', INTENT_SYS, `Now playing: ${ctx && ctx.now || 'nothing'}. Listener says: "${String(text).slice(0, 300)}"`, 400);
  return { actions: Array.isArray(v.actions) ? v.actions.slice(0, 6) : [], reply: String(v.reply || '').slice(0, 160) };
}

// Type-ahead suggestions from YouTube's public suggest service: no API key, no quota.
async function suggest(q) {
  const ck = new Request('https://djski-cache.internal/sg/' + encodeURIComponent(norm(q)));
  const hit = await caches.default.match(ck).catch(() => null); if (hit) return hit.json();
  const r = await fetch('https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&hl=en&gl=ng&q=' + encodeURIComponent(q), { headers: { 'User-Agent': 'Mozilla/5.0' } });
  let list = [];
  try { const j = JSON.parse(await r.text()); list = (j[1] || []).slice(0, 8); } catch (e) {}
  const v = { q, suggestions: list };
  CTX && CTX.waitUntil(caches.default.put(ck, new Response(JSON.stringify(v), { headers: { 'Cache-Control': 'max-age=' + TTL.suggest } })).catch(() => {}));
  return v;
}

export default {
  async fetch(req, env, ctx) {
    CTX = ctx;
    const origin = req.headers.get('Origin') || '';
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(origin) });
    const url = new URL(req.url);
    const region = (url.searchParams.get('region') || 'NG').toUpperCase().slice(0, 2);
    const max = Math.min(40, +url.searchParams.get('max') || 30);
    try {
      switch (url.pathname) {
        case '/':
        case '/health': {
          const used = await unitsToday(env);
          const quota = await quotaHit(env);
          return json({ ok: true, version: '1.2', key: !!env.YT_KEY, quotaDay: pacificDay(), unitsToday: used, quotaReached: quota, newSearchesLeftToday: used == null ? null : Math.max(0, Math.floor((10000 - used) / 102)), note: 'Counts are approximate; YouTube resets at midnight Pacific (9 AM Lagos).' }, 200, origin);
        }
        case '/vibe': {
          const title = (url.searchParams.get('title') || '').slice(0, 120), artist = (url.searchParams.get('artist') || '').slice(0, 80);
          if (!title) return json({ error: 'title missing' }, 400, origin);
          return json(await vibe(env, title, artist, +url.searchParams.get('bpm') || null), 200, origin, 86400);
        }
        case '/intent': {
          if (req.method !== 'POST') return json({ error: 'POST only' }, 405, origin);
          const b = await req.json().catch(() => ({}));
          if (!b.text) return json({ actions: [], reply: '' }, 200, origin);
          return json(await intent(env, b.text, b.ctx || {}), 200, origin);
        }
        case '/suggest': {
          const q = (url.searchParams.get('q') || '').trim(); if (!q) return json({ suggestions: [] }, 200, origin);
          return json(await suggest(q), 200, origin, 3600);
        }
        case '/search': {
          const q = (url.searchParams.get('q') || '').trim(); if (!q) return json({ error: 'q missing' }, 400, origin);
          const type = url.searchParams.get('type') || 'all';
          if (type === 'playlist') return json({ playlists: await playlistSearch(env, q, region, Math.min(10, max)) }, 200, origin, 3600);
          return json(await search(env, q, region, max), 200, origin, 3600);
        }
        case '/artist': {
          const id = url.searchParams.get('id') || ''; if (!/^UC[A-Za-z0-9_-]{22}$/.test(id)) return json({ error: 'bad id' }, 400, origin);
          return json(await artist(env, id, region), 200, origin, 3600);
        }
        case '/playlist': {
          const id = url.searchParams.get('id') || ''; if (!/^[A-Za-z0-9_-]{10,64}$/.test(id)) return json({ error: 'bad id' }, 400, origin);
          return json({ tracks: await playlist(env, id, region, 100) }, 200, origin, 3600);
        }
        case '/crate': return json(await crate(env, url.searchParams.get('name') || 'afrobeats', region), 200, origin, 3600);
        case '/videos': {
          const ids = (url.searchParams.get('ids') || '').split(',').filter(x => /^[A-Za-z0-9_-]{11}$/.test(x)).slice(0, 50);
          return json({ tracks: (await videoDetails(env, ids)).filter(t => playable(t, region)) }, 200, origin, 3600);
        }
        default: return json({ error: 'not found' }, 404, origin);
      }
    } catch (e) {
      if (e instanceof QuotaError) return json({ error: 'quota', message: 'YouTube search has used its free daily limit. It resets at 9 AM Lagos time. Showing Audius songs until then.' }, 429, origin);
      return json({ error: 'upstream', message: String(e.message || e).replace(/key=[^&\s]+/g, 'key=***') }, 502, origin);
    }
  },
};
