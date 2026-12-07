// DJ.ski API proxy: YouTube Data API v3 search for the DJ.ski app.
// The API key lives only here, as the encrypted Worker secret YT_KEY. Results are cached
// (Cache API + KV) so the free 10,000 units/day quota lasts: a search costs 100 units,
// playlist pages and video details cost 1 unit each.
const YT = 'https://www.googleapis.com/youtube/v3';
const ALLOWED = [/^https:\/\/dj-ski\.pages\.dev$/, /^https:\/\/[a-z0-9-]+\.dj-ski\.pages\.dev$/, /^https?:\/\/localhost(:\d+)?$/, /^capacitor:\/\/localhost$/, /^https?:\/\/127\.0\.0\.1(:\d+)?$/, /^https:\/\/damajor001\.github\.io$/];
const DAY_BUDGET = 9500;
const TTL = { search: 7 * 86400, playlistSearch: 7 * 86400, playlist: 2 * 86400, crate: 3 * 86400, videos: 7 * 86400 };

// Crates: searched once (playlist search), then refreshed cheaply.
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
};

function cors(origin) {
  const ok = origin && ALLOWED.some(r => r.test(origin));
  return { 'Access-Control-Allow-Origin': ok ? origin : 'https://dj-ski.pages.dev', 'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', Vary: 'Origin' };
}
const json = (obj, status, origin, maxAge = 0) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': maxAge ? `public, max-age=${maxAge}` : 'no-store', ...cors(origin) } });

class QuotaError extends Error {}

async function spend(env, units) {
  if (!env.KV) return;
  const k = 'units:' + new Date().toISOString().slice(0, 10); // YouTube resets at midnight Pacific; close enough
  const used = +(await env.KV.get(k)) || 0;
  if (used + units > DAY_BUDGET) throw new QuotaError('daily budget');
  await env.KV.put(k, String(used + units), { expirationTtl: 3 * 86400 });
}

async function yt(env, path, params, units) {
  if (!env.YT_KEY) throw new Error('YT_KEY not set');
  await spend(env, units);
  const u = new URL(YT + path);
  for (const [k, v] of Object.entries(params)) if (v != null && v !== '') u.searchParams.set(k, v);
  u.searchParams.set('key', env.YT_KEY);
  const r = await fetch(u.toString(), { headers: { Referer: 'https://dj-ski.pages.dev/' } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const reason = j?.error?.errors?.[0]?.reason || '';
    if (/quota/i.test(reason) || r.status === 429) throw new QuotaError(reason || 'quota');
    throw new Error(`YouTube ${r.status} ${reason} ${j?.error?.message || ''}`.trim());
  }
  return j;
}

async function cached(env, key, ttl, fn) {
  const cache = caches.default;
  const ck = new Request('https://djski-cache.internal/' + encodeURIComponent(key));
  const hit = await cache.match(ck);
  if (hit) return hit.json();
  if (env.KV) { const v = await env.KV.get('c:' + key, 'json'); if (v) { await cache.put(ck, new Response(JSON.stringify(v), { headers: { 'Cache-Control': `max-age=${Math.min(ttl, 86400)}` } })); return v; } }
  const v = await fn();
  const body = JSON.stringify(v);
  await cache.put(ck, new Response(body, { headers: { 'Cache-Control': `max-age=${Math.min(ttl, 86400)}` } }));
  if (env.KV) await env.KV.put('c:' + key, body, { expirationTtl: ttl });
  return v;
}

const iso = s => { const m = /P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/.exec(s || ''); return m ? (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0) : 0; };
const decode = s => String(s || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');

function cleanTitle(t) {
  return t.replace(/\s*[\(\[][^\)\]]*(official|video|audio|lyric|visuali[sz]er|music|clip|hd|4k|live performance)[^\)\]]*[\)\]]/gi, '')
    .replace(/\s*\|.*$/, '').replace(/\s+(official\s+)?(music\s+)?(video|audio)\s*$/i, '').replace(/\s{2,}/g, ' ').trim();
}
function cleanChannel(c) { return c.replace(/\s*-\s*Topic$/i, '').replace(/VEVO$/i, '').replace(/\s*(official|music|tv)\s*$/i, '').trim(); }

// Turn a YouTube video resource into a DJ.ski track.
function toTrack(v) {
  const sn = v.snippet || {}, cd = v.contentDetails || {}, st = v.status || {};
  const raw = decode(sn.title);
  const channel = decode(sn.channelTitle || '');
  let artist = cleanChannel(channel), title = cleanTitle(raw);
  const m = title.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (m) { artist = m[1].trim(); title = m[2].trim(); }
  title = title.replace(/^["“](.+)["”]$/, '$1');
  const lower = raw.toLowerCase();
  const kind = /- topic$/i.test(channel) ? 'audio' : /official (audio|visuali[sz]er)|\(audio\)|\[audio\]|visuali[sz]er|lyric/i.test(lower) ? 'audio' : /official (music )?video|music video/i.test(lower) ? 'video' : 'other';
  const th = sn.thumbnails || {};
  const art = (th.high || th.medium || th.default || {}).url || `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`;
  const blocked = (cd.regionRestriction && cd.regionRestriction.blocked) || [];
  const allowed = cd.regionRestriction && cd.regionRestriction.allowed;
  return {
    id: 'yt:' + v.id, ytId: v.id, source: 'youtube', title: title || raw, artist: artist || channel, rawTitle: raw, channel,
    duration: iso(cd.duration), kind, art, artSmall: (th.medium || th.default || {}).url || art,
    link: 'https://www.youtube.com/watch?v=' + v.id, views: +(v.statistics?.viewCount || 0),
    embeddable: st.embeddable !== false && st.privacyStatus !== 'private', licensed: !!cd.licensedContent,
    blocked, allowed: allowed || null, live: sn.liveBroadcastContent && sn.liveBroadcastContent !== 'none',
  };
}

async function videoDetails(env, ids) {
  const out = [];
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    const j = await cached(env, 'v:' + await hash(chunk.join(',')), TTL.videos, () => yt(env, '/videos', { part: 'snippet,contentDetails,status,statistics', id: chunk.join(','), maxResults: 50 }, 1));
    out.push(...(j.items || []).map(toTrack));
  }
  return out;
}

const playable = (t, region) => t.embeddable && !t.live && t.duration >= 90 && t.duration <= 15 * 60 && !(region && (t.blocked.includes(region) || (t.allowed && !t.allowed.includes(region))));

// Rank: official audio/topic first (fast start, no skits), then official videos; drop covers, sped-up, reactions.
function rank(tracks, q) {
  const ql = (q || '').toLowerCase();
  const want = w => ql.includes(w);
  const words = ql.replace(/[^a-z0-9\u00c0-\u024f ]+/g, ' ').split(/\s+/).filter(w => w.length > 1 && !['play', 'song', 'by', 'the', 'official', 'audio', 'video', 'ft', 'feat', 'mix'].includes(w));
  const score = t => {
    const hay = (t.rawTitle + ' ' + t.channel).toLowerCase();
    let s = 0;
    for (const w of words) if (hay.includes(w)) s += 2;
    if (t.kind === 'audio') s += 3; else if (t.kind === 'video') s += 2;
    if (/vevo$|- topic$/i.test(t.channel)) s += 2;
    const ch = cleanChannel(t.channel).toLowerCase().replace(/\s+/g, '');
    if (ch && t.artist.toLowerCase().replace(/\s+/g, '').includes(ch)) s += 2.5; // the artist's own channel
    else if (/lyric/i.test(t.rawTitle)) s -= 1.5; // fan lyric uploads
    if (t.licensed) s += 1;
    s += Math.log10(1 + t.views) * 0.6;
    const bad = [['cover', 4], ['reaction', 6], ['sped up', 5], ['slowed', 5], ['8d', 4], ['karaoke', 6], ['instrumental', 3], ['tutorial', 6], ['live', 2], ['remix', 3], ['acoustic', 3], ['snippet', 5], ['preview', 4], ['teaser', 5], ['1 hour', 6], ['mixtape', 4], ['dj mix', 4], ['nonstop', 5], ['lyrics', 0.5], ['dance video', 3], ['challenge', 3]];
    for (const [w, p] of bad) if (hay.includes(w) && !want(w)) s -= p;
    if (t.duration > 8 * 60 && !want('mix')) s -= 3;
    return s;
  };
  return tracks.map(t => ({ ...t, score: Math.round(score(t) * 10) / 10 })).sort((a, b) => b.score - a.score);
}

async function hash(s) { const d = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(s)); return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join(''); }
const norm = s => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 120);

async function search(env, q, region, max) {
  const key = `s:${region}:${norm(q)}`;
  const ids = await cached(env, key, TTL.search, async () => {
    const j = await yt(env, '/search', { part: 'snippet', q, type: 'video', videoEmbeddable: 'true', videoSyndicated: 'true', videoCategoryId: '10', maxResults: 25, regionCode: region, safeSearch: 'none' }, 100);
    let list = (j.items || []).map(i => i.id && i.id.videoId).filter(Boolean);
    if (list.length < 5) { // some uploads are not in the Music category
      const j2 = await yt(env, '/search', { part: 'snippet', q, type: 'video', videoEmbeddable: 'true', videoSyndicated: 'true', maxResults: 25, regionCode: region }, 100);
      list = [...new Set(list.concat((j2.items || []).map(i => i.id && i.id.videoId).filter(Boolean)))];
    }
    return list;
  });
  const tracks = (await videoDetails(env, ids)).filter(t => playable(t, region));
  return rank(tracks, q).slice(0, max);
}

async function playlistSearch(env, q, region, max) {
  return cached(env, `ps:${region}:${norm(q)}`, TTL.playlistSearch, async () => {
    const j = await yt(env, '/search', { part: 'snippet', q, type: 'playlist', maxResults: 10, regionCode: region }, 100);
    return (j.items || []).filter(i => i.id && i.id.playlistId).map(i => ({ id: i.id.playlistId, name: decode(i.snippet.title), by: decode(i.snippet.channelTitle), art: (i.snippet.thumbnails?.medium || i.snippet.thumbnails?.default || {}).url || null }));
  }).then(l => l.slice(0, max));
}

async function playlist(env, id, region, max = 80) {
  const ids = await cached(env, `pl:${id}`, TTL.playlist, async () => {
    let out = [], page = null;
    for (let n = 0; n < 2; n++) {
      const j = await yt(env, '/playlistItems', { part: 'contentDetails', playlistId: id, maxResults: 50, pageToken: page }, 1);
      out = out.concat((j.items || []).map(i => i.contentDetails && i.contentDetails.videoId).filter(Boolean));
      page = j.nextPageToken; if (!page) break;
    }
    return out;
  });
  return (await videoDetails(env, ids.slice(0, max))).filter(t => playable(t, region)).filter(t => t.duration <= 9 * 60);
}

async function crate(env, name, region) {
  const qs = CRATES[name]; if (!qs) throw new Error('unknown crate');
  return cached(env, `crate2:${region}:${name}`, TTL.crate, async () => {
    const pls = [];
    for (const q of qs) pls.push(...(await playlistSearch(env, q, region, 4)));
    const seen = new Set(), out = [];
    for (const p of pls.slice(0, 5)) {
      let tracks = [];
      try { tracks = await playlist(env, p.id, region, 60); } catch (e) { continue; }
      for (const t of tracks) if (!seen.has(t.ytId)) { seen.add(t.ytId); out.push({ ...t, crate: name }); }
      if (out.length >= 120) break;
    }
    if (out.length < 10) throw new Error('crate came back nearly empty');
    return { name, playlists: pls.slice(0, 5).map(p => p.name), tracks: out };
  });
}

const YT_TEST = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>yt test</title></head><body style="font:16px sans-serif">
<h1>YouTube embed test</h1><div id="a"></div><div id="b"></div><div id="c"></div><pre id="log"></pre>
<script>
const L=m=>{document.getElementById('log').textContent+=new Date().toISOString().slice(11,19)+' '+m+'\\n'};
const ids={a:'jNQXAC9IVRw',b:'T4G5uTd72EM',c:'421w1j87fEM'};
var s=document.createElement('script');s.src='https://www.youtube.com/iframe_api';document.head.appendChild(s);
function onYouTubeIframeAPIReady(){for(const k in ids){const p=new YT.Player(k,{width:320,height:200,videoId:ids[k],playerVars:{playsinline:1,origin:location.origin},events:{onReady:e=>{L(k+' ready');e.target.mute();e.target.playVideo()},onStateChange:e=>L(k+' state '+e.data+' t='+e.target.getCurrentTime().toFixed(1)),onError:e=>L(k+' ERROR '+e.data)}});}}
</script></body></html>`;

export default {
  async fetch(req, env, ctx) {
    const origin = req.headers.get('Origin') || '';
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(origin) });
    const url = new URL(req.url);
    const region = (url.searchParams.get('region') || 'NG').toUpperCase().slice(0, 2);
    const max = Math.min(25, +url.searchParams.get('max') || 12);
    try {
      switch (url.pathname) {
        case '/yt-test': return new Response(YT_TEST, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
        case '/':
        case '/health': {
          const used = env.KV ? +(await env.KV.get('units:' + new Date().toISOString().slice(0, 10))) || 0 : null;
          return json({ ok: true, key: !!env.YT_KEY, unitsToday: used, budget: DAY_BUDGET, searchesLeftToday: used == null ? null : Math.floor((DAY_BUDGET - used) / 101) }, 200, origin);
        }
        case '/search': {
          const q = (url.searchParams.get('q') || '').trim(); if (!q) return json({ error: 'q missing' }, 400, origin);
          const type = url.searchParams.get('type') || 'video';
          if (type === 'playlist') return json({ playlists: await playlistSearch(env, q, region, Math.min(10, max)) }, 200, origin, 3600);
          return json({ tracks: await search(env, q, region, max) }, 200, origin, 3600);
        }
        case '/playlist': {
          const id = url.searchParams.get('id') || ''; if (!/^[A-Za-z0-9_-]{10,64}$/.test(id)) return json({ error: 'bad id' }, 400, origin);
          return json({ tracks: await playlist(env, id, region, 80) }, 200, origin, 3600);
        }
        case '/crate': return json(await crate(env, url.searchParams.get('name') || 'afrobeats', region), 200, origin, 3600);
        case '/videos': {
          const ids = (url.searchParams.get('ids') || '').split(',').filter(x => /^[A-Za-z0-9_-]{11}$/.test(x)).slice(0, 50);
          return json({ tracks: (await videoDetails(env, ids)).filter(t => playable(t, region)) }, 200, origin, 3600);
        }
        default: return json({ error: 'not found' }, 404, origin);
      }
    } catch (e) {
      if (e instanceof QuotaError) return json({ error: 'quota', message: 'YouTube daily limit reached. Resets at midnight Pacific time.' }, 429, origin);
      return json({ error: 'upstream', message: String(e.message || e).replace(/key=[^&\s]+/g, 'key=***') }, 502, origin);
    }
  },
};
