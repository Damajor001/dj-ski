// Free rule-based intent parser. One sentence can carry several commands.
import { matchGenre, MOODS } from './genres.js';

const R = (re, fn) => ({ re, fn });
const has = (t, ...words) => words.some(w => t.includes(w));

export function parseIntents(raw) {
  const text = (raw || '').trim();
  let t = text.toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, ' ');
  if (!t) return [];
  const out = [];
  const push = (type, extra = {}) => { if (!out.some(i => i.type === type && JSON.stringify(i) === JSON.stringify({ type, ...extra }))) out.push({ type, ...extra }); };

  // Mix-these-songs lists: "mix these: a, b, c" / "play x then y then z"
  let m = t.match(/^(?:mix|play|blend|run)\s+(?:these|this list|these songs|this set|the following)[:\s-]*(.+)$/i);
  if (m) {
    const items = splitList(text.slice(text.length - m[1].length));
    if (items.length >= 2) return [{ type: 'set', songs: items }];
  }
  if (/\bthen\b/.test(t) && /^(?:play|mix)\s/.test(t) && !matchGenre(t)) {
    const items = text.replace(/^(play|mix)\s+/i, '').split(/\s+then\s+/i).map(s => s.trim()).filter(Boolean);
    if (items.length >= 2) return [{ type: 'set', songs: items }];
  }

  // Shout-outs keep the name as typed
  m = text.match(/\b(?:shout ?out|shoutout|big up|greet|say hi to|hail)\s+(?:to\s+)?(.+?)(?:[.!?]|$)/i);
  if (m) { push('shoutout', { name: m[1].replace(/\b(please|abeg|now)\b/gi, '').trim() }); }
  m = text.match(/\b(?:it'?s|its)\s+(.+?)'?s birthday\b/i) || text.match(/\bhappy birthday(?: to)?\s+(.+?)(?:[.!?]|$)/i);
  if (m) push('shoutout', { name: m[1].trim(), birthday: true });

  // Queue a specific song: "mix in X next", "play X next", "queue X", "after this play X"
  m = text.match(/\b(?:mix in|bring in|queue( up)?|line up|drop in|add)\s+(.+?)(?:\s+(?:next|after this|after that|later))?\s*(?:[.!?]|$)/i)
    || text.match(/\bplay\s+(.+?)\s+(?:next|after this|after that)\b/i)
    || text.match(/\bafter (?:this|that)[, ]+(?:play|mix|drop)\s+(.+?)(?:[.!?]|$)/i);
  if (m) {
    const song = (m[2] || m[1] || '').replace(/^(the song|song|track)\s+/i, '').trim();
    const g = matchGenre(song);
    if (song && !(g && song.split(' ').length <= 3) && !/^(it|that|something|some)\b/i.test(song)) push('queue', { query: song, now: /\bnow\b|right now/i.test(t) });
  } else {
    m = text.match(/\bplay\s+(.+?)\s+(?:now|right now)\b/i);
    if (m && !matchGenre(m[1]) && !/^(it|that|something|some)\b/i.test(m[1])) push('queue', { query: m[1].trim(), now: true });
  }
  // keep a song name from triggering other rules ("Calm Down" is not a request to calm down)
  const q0 = out.find(i => i.type === 'queue');
  const t0 = t;
  t = q0 ? t.replace(q0.query.toLowerCase(), ' ') : t;

  // Transport
  if ((/\bskip\b|^(next|next one|next song|next track)[.!]*$|\bnext (song|track|one),? (please|abeg)\b|\bchange (it|this|the song|am)\b|\bi don'?t like (this|it)\b|\bswitch (it|this) up\b|\bmove on\b/.test(t)) && !out.some(i => i.type === 'queue')) push('skip');
  if (/\b(run it back|rewind|pull ?up|wheel it|from the top|play (it|that|this) again|replay|one more time|again)\b/.test(t)) push('runback');
  if (/\b(pause|hold on|stop the music|stop music)\b/.test(t)) push('pause');
  if (/\b(resume|continue|play on|unpause|carry go|keep going)\b/.test(t)) push('resume');

  // Genre switch (only when a genre is named and it's not a song queue)
  const g = matchGenre(t);
  if (g && !out.some(i => i.type === 'queue' || i.type === 'set')) push('genre', { genre: g });
  for (const [k, md] of Object.entries(MOODS)) if (new RegExp('\\b' + md.label.toLowerCase() + '\\b').test(t) && !g) push('mood', { mood: k });

  // Energy / tempo
  if (/\b(harder|more energy|turn (it )?up|hype|faster|speed (it )?up|go crazy|mad ?ness|scatter (the )?(place|floor|ground)|ginger|bang|bangers?|lit|heat|wake (us|them|everybody) up|party)\b/.test(t) && !/turn (it )?down/.test(t)) push('energy', { delta: +0.18 });
  if (/\b(slow (it )?down|calm|chill|relax|softer|mellow|slower|easy|cool (it )?down|take it down|bring it down)\b/.test(t)) push('energy', { delta: -0.18 });

  // Bass / EQ
  if (/\b(drop the bass|bass drop|drop it|let it drop|make it drop)\b/.test(t)) push('bassdrop');
  else if (/\b(more bass|bass up|bass boost|boost the bass|heavy bass|bassy)\b/.test(t)) push('bass', { delta: +4 });
  if (/\b(less bass|cut the bass|bass down|kill the bass|no bass)\b/.test(t)) push('bass', { delta: -6 });
  if (/\b(more vocals?|more singing|more lyrics|songs with words|vocal)\b/.test(t) && !/no vocals?|instrumental/.test(t)) push('vocals', { pref: 1 });
  if (/\b(no vocals?|instrumentals?|less vocals?|beats only)\b/.test(t)) push('vocals', { pref: -1 });

  // Volume
  if (/\b(louder|volume up|turn it up|crank it|more volume|increase (the )?volume)\b/.test(t)) push('volume', { delta: +0.15 });
  if (/\b(quieter|volume down|turn it down|lower (the )?volume|reduce (the )?volume|too loud|softly)\b/.test(t)) push('volume', { delta: -0.15 });
  if (/\b(mute)\b/.test(t)) push('volume', { set: 0 });

  // Blend style
  if (/\b(longer (blends?|mixes?|transitions?)|blend (it )?longer|smoother|long mix|extended)\b/.test(t)) push('blend', { bars: +1 });
  if (/\b(shorter (blends?|mixes?|transitions?)|quick (cuts?|mixes?)|faster (mixes?|transitions?)|cut quicker)\b/.test(t)) push('blend', { bars: -1 });
  if (/\b(echo out|echo it out|echo)\b/.test(t)) push('style', { style: 'echo' });
  if (/\b(filter|sweep)\b/.test(t)) push('style', { style: 'filter' });

  // FX and persona
  if (/\b(air ?horn|horn|blow (the )?horn|siren|bomb)\b/.test(t)) push('horn');
  if (/\b(riser|build ?up|build it up)\b/.test(t)) push('riser');
  if (/\b(what('?s| is) (this|playing|the song)|which song|song name|who (sang|is this))\b/.test(t)) push('whatsplaying');
  if (/\b(stop talking|shut up|be quiet|less talk|mic off|no talking|keep quiet)\b/.test(t)) push('talk', { level: 0 });
  if (/\b(talk more|hype (us|me) up|more hype|mic on|talk to (us|me)|say something)\b/.test(t)) push('talk', { level: 2 });
  if (/\b(surprise me|anything|you choose|your choice|dj'?s choice)\b/.test(t)) push('surprise');

  // Bare "play X" with no other intent: treat as a song request
  if (!out.length) {
    m = text.match(/(?:^|\b(?:abeg|please|pls|oya|yo|dj|ski|can you|could you)\s+)(?:play|put on|spin|give me|i want)\s+(.+?)[.!?]*$/i);
    if (m) push('queue', { query: m[1].trim(), now: true });
  }
  return out;
}

export function splitList(s) {
  return s.split(/\n|,|;|\s+then\s+|\s+and then\s+|\s*\d+[.)]\s+/i).map(x => x.replace(/^[-•*\d.)\s]+/, '').trim()).filter(x => x.length > 1);
}
