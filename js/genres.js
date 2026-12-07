// Genre and mood profiles. "trend" are Audius genre names for the trending feed; "q" are search phrases.
export const GENRES = {
  afrobeats: { kw: /afro|naija|lagos|nigeria|wizkid|burna|davido|rema|asake|tems|ayra|omah|fireboy|kizz|olamide|seyi|ckay|joeboy|zinoleesky|shallipopi|odumodu|kcee|gbedu|9ja/i, label: 'Afrobeats', trend: [], q: ['afrobeats', 'afrobeat', 'naija', 'afropop', 'burna boy', 'wizkid', 'davido', 'rema', 'asake', 'afro fusion', 'afro vibes', 'naija vibes', 'afrobeats remix'], bpm: [95, 118], energy: 0.65, aliases: ['afrobeats', 'afrobeat', 'afro beat', 'afro', 'naija', 'gbedu', 'afropop', 'afro pop'] },
  amapiano: { kw: /amapiano|piano|log ?drum|yanos|kabza|maphorisa|uncle waffles|tyler icu|kelvin momo|focalistic|private school|sgija|bacardi/i, label: 'Amapiano', trend: ['Amapiano'], q: ['amapiano', 'log drum', 'amapiano remix', 'private school amapiano', 'piano groove', 'yanos'], bpm: [106, 118], energy: 0.6, aliases: ['amapiano', 'piano', 'yanos', 'log drum', 'amapiano vibes'] },
  afrohouse: { kw: /afro ?house|afro ?tech|tribal|black coffee|keinemusik|&me|rampa|adam port|enoo napa|caiiro|shimza|organic house/i, label: 'Afro house', trend: ['Afro House', 'Deep House'], q: ['afro house', 'afro tech', 'afrohouse', 'tribal house'], bpm: [118, 126], energy: 0.7, aliases: ['afro house', 'afrohouse', 'afro tech', 'tribal'] },
  hiphop: { kw: /hip ?hop|rap|trap|drill|boom ?bap|808|freestyle|cypher/i, label: 'Hip-hop', trend: ['Hip-Hop/Rap', 'Trap'], q: ['hip hop', 'rap', 'trap', 'drill', 'boom bap'], bpm: [80, 150], energy: 0.7, aliases: ['hip hop', 'hiphop', 'hip-hop', 'rap', 'trap', 'drill'] },
  dancehall: { kw: /dancehall|bashment|riddim|reggae|yard|vybz|popcaan|shenseea|skillibeng|jamaica/i, label: 'Dancehall', trend: ['Dancehall', 'Reggae'], q: ['dancehall', 'afro dancehall', 'bashment', 'riddim'], bpm: [90, 112], energy: 0.7, aliases: ['dancehall', 'bashment', 'reggae', 'riddim', 'yard'] },
  rnb: { kw: /r&b|rnb|soul|slow jam|love|baby|tems|sza/i, label: 'R&B', trend: ['R&B/Soul'], q: ['rnb', 'r&b', 'afro rnb', 'slow jam', 'soul'], bpm: [70, 110], energy: 0.4, aliases: ['afro r&b', 'afro rnb', 'r&b', 'rnb', 'r and b', 'soul', 'slow jams', 'slow jam'] },
  house: { kw: /house|disco|club|groove|tech house|deep/i, label: 'House', trend: ['House', 'Tech House', 'Deep House'], q: ['house music', 'tech house', 'deep house', 'disco house'], bpm: [120, 128], energy: 0.75, aliases: ['house', 'tech house', 'deep house', 'club'] },
  alte: { kw: /alt[eé]|lofi|lo-fi|chill|mellow|neo ?soul|cruel santino|odunsi|lady donli|tay iwar/i, label: 'Alté & chill', trend: ['Lo-Fi', 'Alternative'], q: ['alte', 'lofi', 'chill vibes', 'neo soul', 'afro chill'], bpm: [70, 105], energy: 0.3, aliases: ['alte', 'alté', 'lofi', 'lo-fi', 'chill', 'mellow'] },
  edm: { kw: /edm|bass|drop|dubstep|dnb|drum|rave|festival|techno|trance/i, label: 'EDM', trend: ['Electronic', 'Dubstep', 'Drum & Bass'], q: ['edm', 'bass house', 'future bass', 'festival'], bpm: [124, 175], energy: 0.85, aliases: ['edm', 'electronic', 'dubstep', 'drum and bass', 'dnb', 'rave', 'techno'] },
  owambe: { kw: /owambe|fuji|highlife|juju|yoruba|party|street|naija|lagos|apala|wasiu|kwam|olamide|portable|zinoleesky/i, label: 'Owambe', trend: [], q: ['owambe', 'fuji', 'highlife', 'juju music', 'yoruba party'], bpm: [95, 125], energy: 0.7, aliases: ['owambe', 'fuji', 'highlife', 'juju', 'party jams', 'street hop', 'street pop'] },
};

export const FAR_GENRES = /rock|metal|classical|ambient|soundtrack|experimental|country|jazz|punk|folk|acoustic|blues|audiobook|podcast/i;

export const MOODS = {
  hype: { label: 'Turn up', genres: ['afrobeats', 'amapiano', 'hiphop', 'afrohouse'], energy: 0.85, crates: ['hype', 'afrobeats', 'amapiano'] },
  chill: { label: 'Chill', genres: ['alte', 'rnb', 'amapiano'], energy: 0.3, crates: ['chill', 'rnb'] },
  owambe: { label: 'Owambe', genres: ['owambe', 'afrobeats'], energy: 0.7, crates: ['owambe', 'afrobeats'] },
  lovers: { label: 'For lovers', genres: ['rnb', 'afrobeats'], energy: 0.4, crates: ['rnb', 'chill'] },
  workout: { label: 'Gym', genres: ['hiphop', 'edm', 'afrohouse'], energy: 0.9, crates: ['hype', 'hiphop'] },
  latenight: { label: 'Late night', genres: ['afrohouse', 'amapiano', 'house'], energy: 0.6, crates: ['afrohouse', 'amapiano'] },
};

export function genreFromAudius(g) {
  const s = (g || '').toLowerCase();
  if (s.includes('amapiano')) return 'amapiano';
  if (s.includes('afro house') || s.includes('afrohouse')) return 'afrohouse';
  if (s.includes('hip') || s.includes('rap') || s.includes('trap')) return 'hiphop';
  if (s.includes('dancehall') || s.includes('reggae')) return 'dancehall';
  if (s.includes('r&b') || s.includes('soul')) return 'rnb';
  if (s.includes('house') || s.includes('disco')) return 'house';
  if (s.includes('lo-fi') || s.includes('ambient') || s.includes('alternative')) return 'alte';
  if (s.includes('electronic') || s.includes('dubstep') || s.includes('drum') || s.includes('techno') || s.includes('trance')) return 'edm';
  return 'afrobeats';
}

export function matchGenre(text) {
  const t = ' ' + text.toLowerCase() + ' ';
  let best = null, len = 0;
  for (const [k, g] of Object.entries(GENRES)) for (const a of g.aliases) {
    if (new RegExp('(^|[^a-z])' + a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|[^a-z])').test(t) && a.length > len) { best = k; len = a.length; }
  }
  return best;
}

// Camelot wheel for key-compatible mixing
const CAM = { 'C major': '8B', 'G major': '9B', 'D major': '10B', 'A major': '11B', 'E major': '12B', 'B major': '1B', 'F sharp major': '2B', 'G flat major': '2B', 'D flat major': '3B', 'C sharp major': '3B', 'A flat major': '4B', 'E flat major': '5B', 'B flat major': '6B', 'F major': '7B',
  'A minor': '8A', 'E minor': '9A', 'B minor': '10A', 'F sharp minor': '11A', 'G flat minor': '11A', 'C sharp minor': '12A', 'D flat minor': '12A', 'G sharp minor': '1A', 'A flat minor': '1A', 'D sharp minor': '2A', 'E flat minor': '2A', 'B flat minor': '3A', 'A sharp minor': '3A', 'F minor': '4A', 'C minor': '5A', 'G minor': '6A', 'D minor': '7A' };
export function camelot(key) { return key ? CAM[key] || null : null; }
export function keyDistance(a, b) {
  const ca = camelot(a), cb = camelot(b);
  if (!ca || !cb) return 1.5;
  const na = parseInt(ca), nb = parseInt(cb);
  let d = Math.abs(na - nb); d = Math.min(d, 12 - d);
  return d + (ca.slice(-1) === cb.slice(-1) ? 0 : (d === 0 ? 0.5 : 1));
}
export function bpmDistance(a, b) {
  if (!a || !b) return 12;
  return Math.min(Math.abs(a - b), Math.abs(a * 2 - b), Math.abs(a / 2 - b));
}
