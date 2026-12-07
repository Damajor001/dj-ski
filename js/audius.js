// Audius public API client. Music is streamed from Audius; all tracks belong to their artists.
const API = 'https://api.audius.co/v1';
const APP = 'DJski';

async function get(path, params = {}) {
  const u = new URL(API + path);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) u.searchParams.set(k, v);
  u.searchParams.set('app_name', APP);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetch(u.toString());
      if (!r.ok) throw new Error('Audius ' + r.status);
      const j = await r.json();
      return j.data || [];
    } catch (e) {
      if (attempt === 2) throw e;
      await new Promise(res => setTimeout(res, 600 * (attempt + 1)));
    }
  }
}

export function streamUrl(id) {
  return `${API}/tracks/${encodeURIComponent(id)}/stream?app_name=${APP}`;
}

export function cleanTitle(s) {
  return (s || 'Untitled').replace(/_+/g, ' ')
    .replace(/\s*[\(\[][^\)\]]*\.(com|ng|net|org|co|io)[^\)\]]*[\)\]]/gi, '')
    .replace(/\s*[\(\[](official( music)? (video|audio)|audio|lyrics?|visuali[sz]er|mp3)[\)\]]/gi, '')
    .replace(/\s*\[[A-Za-z0-9_-]{11}\]/g, '')
    .replace(/\s+-\s+[0-9a-f]{8}$/i, '')
    .replace(/\s{2,}/g, ' ').replace(/[\s-]+$/, '').trim() || 'Untitled';
}

// key used to avoid playing the same song twice from different uploads
export function songKey(t) {
  const STOP = new Set(['ft', 'feat', 'featuring', 'remix', 'official', 'audio', 'video', 'lyrics', 'mix', 'edit', 'version', 'the', 'a', 'x', 'and', 'prod', 'by', 'music', 'mp3']);
  return (t.title || '').toLowerCase().replace(/\(.*?\)|\[.*?\]/g, ' ').replace(/[^a-z0-9\u00c0-\u024f ]+/g, ' ').split(/\s+/).filter(w => w && !STOP.has(w)).sort().join(' ');
}

const S_norm = x => String(x || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
export function normalize(t) {
  if (!t || !t.id) return null;
  const art = t.artwork || {};
  // Many uploads are named "Artist - Title" or "Artist-Title-(site.com)": show the real artist and title.
  let title = cleanTitle(t.title), artist = (t.user && t.user.name || 'Unknown artist').trim();
  if (!/\s/.test(title) && /[-_]/.test(title)) title = title.replace(/[-_]+/g, ' ').trim();
  const m = title.match(/^(.{2,40}?)\s+[-–—]\s+(.{2,})$/);
  if (m && !(t.user && t.user.is_verified && S_norm(m[2]) === S_norm(artist))) { artist = m[1].trim(); title = m[2].trim(); }
  return {
    id: t.id,
    source: 'audius',
    title,
    artist,
    uploader: t.user && t.user.name,
    handle: t.user && t.user.handle,
    genre: t.genre || '',
    mood: t.mood || '',
    tags: (t.tags || '').toLowerCase(),
    duration: t.duration || 0,
    tagBpm: t.bpm ? Number(t.bpm) : null,
    key: t.musical_key || null,
    plays: t.play_count || 0,
    art: art['480x480'] || art['150x150'] || art['1000x1000'] || null,
    artSmall: art['150x150'] || art['480x480'] || null,
    link: t.permalink ? 'https://audius.co' + t.permalink : 'https://audius.co',
    streamable: (t.access ? t.access.stream !== false : true) && t.is_streamable !== false && !t.stream_conditions && t.is_available !== false,
  };
}

const NOT_MUSIC_GENRES = /podcast|audiobook|spoken|comedy|devotional|kids|meditation/i;
const NOT_MUSIC_TITLES = /\b(quran|qur'an|surah|tilawat|recitation|sermon|prayer|bible|chapter \d|asmr|podcast|episode|audiobook|interview|white noise|sleep sounds)\b/i;
function usable(t) {
  return t && t.streamable && t.duration >= 75 && t.duration <= 600 && !NOT_MUSIC_GENRES.test(t.genre) && !NOT_MUSIC_TITLES.test(t.title);
}

export async function searchTracks(query, { limit = 40, offset = 0, loose = false } = {}) {
  const data = await get('/tracks/search', { query, limit, offset });
  return data.map(normalize).filter(t => loose ? (t && t.streamable && t.duration >= 30) : usable(t));
}

export async function trending(genre, { limit = 50, time = 'month' } = {}) {
  const data = await get('/tracks/trending', { genre, limit, time });
  return data.map(normalize).filter(usable);
}

export async function searchPlaylists(query, limit = 8) {
  const data = await get('/playlists/search', { query, limit });
  return data.filter(p => p && p.id).map(p => ({
    id: p.id,
    name: (p.playlist_name || 'Playlist').trim(),
    by: p.user && p.user.name || '',
    count: p.track_count || 0,
    art: p.artwork && (p.artwork['150x150'] || p.artwork['480x480']) || null,
  }));
}

export async function playlistTracks(id) {
  const data = await get(`/playlists/${encodeURIComponent(id)}/tracks`);
  return data.map(normalize).filter(usable);
}

// Best single match for a free-text song request ("burna boy last last").
export async function findSong(q) {
  const list = await searchTracks(q, { limit: 20, loose: true });
  if (!list.length) return null;
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const score = t => {
    const hay = (t.title + ' ' + t.artist).toLowerCase();
    let s = 0;
    for (const w of words) if (hay.includes(w)) s += 3;
    if (/type beat|snippet|preview/i.test(t.title)) s -= 2;
    if (t.duration >= 90 && t.duration <= 480) s += 2;
    s += Math.log10(1 + t.plays) * 0.6;
    return s;
  };
  return list.sort((a, b) => score(b) - score(a))[0];
}
