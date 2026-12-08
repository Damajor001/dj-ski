// DJ Ski's brain (v1.2): builds an endless set that flows from what you asked for, reads the room
// through an energy target, and performs beat-locked, phrase-aligned transitions, often mid-song.
//
// Mixable songs (Audius, songs on the phone) play through Web Audio: tempo matched, phase locked by a
// control loop, EQ bass swap, filter sweeps, echo outs. YouTube is only used for a song the listener
// asks for that Audius does not have; those get long volume fades (YouTube gives the page no audio).
import * as A from './audius.js';
import * as S from './sources.js';
import { YTDeck } from './ytdeck.js';
import { analyzeTrack, analyzeFull, quickGuess } from './analyzer.js';
import { Engine, Deck } from './engine.js';
import { GENRES, MOODS, FAR_GENRES, genreFromAudius, bpmDistance, keyDistance, camelot } from './genres.js';
import { Persona } from './persona.js';
import { taste } from './taste.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const rand = a => a[Math.floor(Math.random() * a.length)];
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const LOWCUT = -30;

// Beat grid helpers. info.firstBeat is a downbeat; phrases are 8 bars.
const spbOf = info => 60 / info.bpm;
function phraseTimes(info, dur) {
  if (info.phrases && info.phrases.length && info.full) return info.phrases.map(p => p.t);
  if (!info.bpm) return [];
  const bar = 4 * spbOf(info), off = (info.phraseBar || 0) * bar, out = [];
  for (let t = info.firstBeat + off; t < dur; t += 8 * bar) if (t >= 0) out.push(t);
  return out;
}
function phraseEnergy(info, t) { if (!info.phrases) return null; const p = info.phrases.find(p => Math.abs(p.t - t) < 0.5); return p ? p.e : null; }
// tempo relation: B beats per A beat (1, 2 or 0.5) and the playback rate that matches them
function tempoMatch(aBpm, aRate, bBpm) {
  let best = null;
  for (const m of [1, 2, 0.5]) { const r = (aBpm * aRate * m) / bBpm; const d = Math.abs(1 - r); if (!best || d < best.d) best = { m, rate: r, d }; }
  return best;
}

export class DJ {
  constructor(emit) {
    this.emit = emit || (() => {});
    this.engine = null; this.persona = new Persona();
    this.genre = 'afrobeats'; this.genreMix = null; this.energy = 0.65; this.target = 0.65; this.peak = 0.9;
    this.vocalPref = 0; this.bassDb = 0; this.nextStyle = null;
    this.mixStyle = localStorage.getItem('djski.mixstyle') || 'long'; // long | quick | full
    this.queue = []; this.pool = []; this.history = []; this.played = new Set(); this.playedKeys = new Set();
    this.cur = 0; this.trans = null; this.plan = null; this.running = false; this.paused = false;
    this.lastFetch = 0; this.fetching = null; this.vibe = null; this.seed = null; this.setCount = 0;
    this.persona.onDuck = on => this.duckFor(on);
    this.dk = null; this.slots = null; this.screens = [null, null];
    this.endAt = 0; this.session = 0; this.stats = { phase: [] };
    this.djMode = true;
  }
  setMixStyle(s) { this.mixStyle = s; localStorage.setItem('djski.mixstyle', s); this.replan(); this.emit('settings'); }
  duckFor(on) { if (!this.engine) return; this.engine.duckFor(on); for (const s of this.slots || []) s.yt.setDuck(on); }
  deckFor(i, track) {
    const s = this.slots[i]; const want = track && track.source === 'youtube' ? s.yt : s.audio;
    if (this.dk[i] !== want) { const old = this.dk[i]; if (old.track) old.stop(); this.dk[i] = want; this.emit('screens'); }
    return want;
  }
  get A() { return this.dk ? this.dk[this.cur] : null; }
  get B() { return this.dk ? this.dk[1 - this.cur] : null; }
  log(who, text) { this.emit('log', { who, text, at: Date.now() }); }
  say(text, opts) { this.log('dj', text); this.persona.speak(text, opts); }
  vol() { return this.engine.volume ?? 0.85; }

  ensureEngine() {
    if (!this.engine) {
      this.engine = new Engine();
      this.engine.onFallback = () => this.fallback();
      this.slots = [0, 1].map(i => ({ audio: this.engine.decks[i], yt: new YTDeck(this.engine, 'AB'[i], this.screens[i]) }));
      for (const s of this.slots) s.yt.onError = (code, why) => this.ytError(s.yt, why);
      this.dk = [this.engine.decks[0], this.engine.decks[1]];
      setInterval(() => { try { this.tick(); } catch (e) { console.warn('tick', e); } this.emit('tick'); }, 50);
    }
    this.engine.resume();
  }

  // ---------- starting a set ----------
  // seed: {type:'track', track} (the core flow: start a song and keep going in its flow),
  //       {type:'genre'|'mood'|'surprise'}, {type:'list', tracks}, {type:'local', tracks}
  async start(seed) {
    this.ensureEngine();
    if (this.A && this.A.track) this.stop(true);
    this.running = true; this.paused = false; this._ending = false; const sid = ++this.session;
    this.queue = []; this.pool = []; this.vibe = null; this.seed = seed; this.setCount = 0; this.plan = null;
    if (seed.minutes) this.endAt = Date.now() + seed.minutes * 60000;
    let first = null;
    if (seed.type === 'genre') { this.genre = seed.genre; this.genreMix = null; this.target = this.energy = GENRES[seed.genre].energy; }
    if (seed.type === 'mood') { const m = MOODS[seed.mood]; this.genreMix = m.genres; this.genre = m.genres[0]; this.target = this.energy = m.energy; }
    if (seed.type === 'surprise') { this.genreMix = shuffle(['afrobeats', 'amapiano', 'afrohouse', 'owambe']).slice(0, 2); this.genre = this.genreMix[0]; this.target = 0.7; }
    if (seed.type === 'track') { first = seed.track; this.genreMix = null; this.genre = seed.genre || guessGenre(first); this._seedGenre = seed.genre || null; }
    if (seed.type === 'list' || seed.type === 'local') {
      const tracks = seed.tracks.filter(Boolean); if (!tracks.length) { this.running = false; this.emit('stopped'); return false; }
      first = tracks.shift(); this.queue = tracks.map(t => ({ track: t, pinned: seed.type === 'list' }));
      if (seed.type === 'local') this.localMode = true;
      this.genre = guessGenre(first);
    }
    this.emit('started');
    if (seed.type === 'track' || seed.type === 'list') this.learnVibe(first);
    if (seed.type === 'track') taste.request(first); // similar artists, genre, tempo range (in the background)
    if (!first) {
      this.log('sys', `Digging for ${this.genreLabel()}...`);
      await this.refillPool(true);
      if (sid !== this.session) return false;
      first = this.pickNext();
      if (!first) { this.say('I could not get songs for that right now. Check your connection, or name a song.', { force: true }); this.running = false; this.emit('stopped'); return false; }
    }
    this.markQueued(first);
    await this.playFirst(first);
    if (sid !== this.session) return false;
    this.fillQueue();
    return true;
  }

  genreLabel() { return this.genreMix ? this.genreMix.map(g => GENRES[g].label).join(' + ') : GENRES[this.genre].label; }

  // Ask the worker what this song's world sounds like (genre, tempo, similar artists), then dig there.
  async learnVibe(track) {
    const v = await S.vibe(track).catch(() => null);
    if (!v) return;
    this.vibe = v;
    if (v.genre && GENRES[v.genre] && !this._seedGenre) { this.genre = v.genre; }
    if (v.energy != null && this.history.length < 2) this.target = clamp(v.energy, 0.2, 0.95);
    this.log('sys', `Flowing from ${track.title}: ${GENRES[this.genre]?.label || this.genre}${v.similar?.length ? ', like ' + v.similar.slice(0, 4).join(', ') : ''}.`);
    this.lastFetch = 0; await this.refillPool(true); this.fillQueue(true);
  }

  async playFirst(track, tries = 0) {
    const sid = this.session;
    const info = await analyzeTrack(track); track._info = info;
    const d = this.deckFor(this.cur, track);
    this.emit('preparing', track);
    const ok = await d.load(track, info);
    if (!this.running || sid !== this.session) { if (d.track === track) d.stop(); return; }
    if (!ok) {
      this.log('sys', `"${track.title}" would not play${d.lastError ? ' (' + d.lastError + ')' : ''}. Trying another.`);
      if ([2, 100].includes(d.lastErrorCode)) S.markBad(track); this.played.add(track.id); d.stop();
      let n = this.queue.length ? this.queue.shift().track : null;
      if (!n) { await this.refillPool(true); n = this.pickNext(); }
      this.emit('queue');
      if (n && tries < 6) return this.playFirst(n, tries + 1);
      this.say('Those songs would not play here. Ask me for another one.', { force: true }); return;
    }
    if (d.kind !== 'yt') { try { d.el.currentTime = Math.max(0, (info.audioStart || 0) - 0.05); } catch (e) {} }
    d.setGain(1, 0, 0.6);
    if (d.kind !== 'yt' && this.engine.webaudio && info.bpm) this.engine.setEchoTime(info.bpm);
    await d.el.play().catch(e => this.log('sys', 'Tap the screen to start the sound: ' + e.message));
    this.markPlayed(track);
    this.say(this.persona.line('open') + ' ' + this.persona.line('intro', track), { force: true });
    this.emit('deck');
    this.deepen(track);
  }

  // full-song analysis in the background; replan when it lands
  deepen(track) {
    if (!track || track.source === 'youtube') return;
    analyzeFull(track).then(info => {
      if (!info || !info.full) return;
      track._info = info;
      for (const d of this.dk || []) if (d.track === track) d.info = info;
      const q = this.queue.find(q => q.track === track); if (q) q.info = info;
      if (!this.trans) this.replan();
      this.emit('analysis', track);
    });
  }

  markQueued(t) { this.played.add(t.id); this.playedKeys.add(A.songKey(t)); }
  markPlayed(track) {
    this.markQueued(track); this.history.push(track); this.setCount++;
    this.emit('nowplaying', track);
    this.stepEnergy();
  }

  // ---------- instinct: the energy curve of the night ----------
  // Build up slowly, give the floor a breather every few songs, then build again. Requests reset it.
  stepEnergy() {
    if (this._manualEnergyUntil && this.setCount < this._manualEnergyUntil) return;
    const n = this.setCount;
    if (n > 2 && n % 7 === 5) { this.target = clamp(this.target - 0.18, 0.3, 1); this._breather = true; }
    else { this.target = clamp(this.target + (this._breather ? 0.08 : 0.035), 0.2, this.peak); this._breather = false; }
    this.emit('energy', this.target);
  }

  // ---------- crate digging (mixable sources only) ----------
  async refillPool(force) {
    if (this.fetching) return this.fetching;
    if (!force && Date.now() - this.lastFetch < 20000) return;
    this.fetching = (async () => {
      let res = [];
      if (this.localMode) {
        this.pool = S.library.filter(t => !this.queue.some(q => q.track.id === t.id)).map(t => Object.assign(t, { _g: 'local' }));
        if (!this.pool.some(t => !this.played.has(t.id))) for (const t of S.library) { this.played.delete(t.id); this.playedKeys.delete(A.songKey(t)); }
        this.lastFetch = Date.now(); return;
      }
      res = await this.audiusDig();
      const seen = new Set(this.pool.map(t => t.id)), skeys = new Set(this.pool.map(t => A.songKey(t)));
      const g = GENRES[this.genre];
      const ref = this.A && this.A.info && this.A.info.bpm ? this.A.info.bpm : (this.vibe && this.vibe.bpm) || null;
      for (const t of res) {
        const k = A.songKey(t);
        if (seen.has(t.id) || this.played.has(t.id) || skeys.has(k) || this.playedKeys.has(k)) continue;
        if (t.duration < 110 || t.duration > 480) continue;
        if (/\b(podcast|interview|episode|full album|dj mix|mixtape|live set|nonstop|non-stop|type beat|snippet|preview|sample pack)\b/i.test(t.title)) continue;
        if (t.tagBpm) { // must be mixable with the room's tempo
          const lo = (this.vibe && this.vibe.bpmMin) || (g ? g.bpm[0] - 6 : 0), hi = (this.vibe && this.vibe.bpmMax) || (g ? g.bpm[1] + 6 : 999);
          const okG = [t.tagBpm, t.tagBpm * 2, t.tagBpm / 2].some(b => b >= lo && b <= hi);
          const okR = ref && tempoMatch(ref, 1, t.tagBpm).d < 0.08;
          if (!okG && !okR) continue;
        }
        skeys.add(k); seen.add(t.id); this.pool.push(t);
      }
      this.lastFetch = Date.now();
    })().finally(() => { this.fetching = null; });
    return this.fetching;
  }

  async audiusDig() {
    const keys = this.genreMix || [this.genre];
    const jobs = [];
    const take = (p, g, w) => p.then(r => r.map(t => ({ ...t, _g: g, _w: w }))).catch(() => []);
    for (const k of keys) {
      const g = GENRES[k]; if (!g) continue;
      for (const tg of g.trend) jobs.push(take(A.trending(tg, { limit: 50, time: rand(['week', 'month', 'allTime']) }), k, 0));
      for (const q of shuffle([...g.q]).slice(0, 3)) jobs.push(take(A.searchTracks(q, { limit: 40, offset: rand([0, 0, 20]) }), k, 0.5));
    }
    if (this.vibe) { // the seed's world: similar artists and its own search words
      for (const a of (this.vibe.similar || []).slice(0, 6)) jobs.push(take(A.searchTracks(a, { limit: 15 }), this.genre, 1.5));
      for (const q of (this.vibe.queries || []).slice(0, 3)) jobs.push(take(A.searchTracks(q, { limit: 30 }), this.genre, 1));
    }
    if (S.catalog.ok() && this.vibe) { // in-app catalogue first: the seed's similar artists, their real songs
      const nat = (q, w) => jobs.push(S.catalog.search(q, 6).then(r => r.map(t => ({ ...t, _g: this.genre, _w: w }))).catch(() => []));
      for (const a of (this.vibe.similar || []).slice(0, 6)) nat(a, 3);
      for (const q of (this.vibe.queries || []).slice(0, 2)) nat(q, 2.5);
      if (this.seed && this.seed.track && !this._seedDugN) { this._seedDugN = true; nat(this.seed.track.artist, 3); }
    } else if (S.catalog.ok() && !this._genreDugN) {
      this._genreDugN = true; const g = GENRES[this.genre];
      if (g) for (const q of shuffle([...g.q]).slice(0, 3)) jobs.push(S.catalog.search(q, 8).then(r => r.map(t => ({ ...t, _g: this.genre, _w: 2.5 }))).catch(() => []));
    }
    if (this.seed && this.seed.track && !this._seedDug) { this._seedDug = true; jobs.push(take(A.searchTracks(this.seed.track.artist, { limit: 20 }), this.genre, 2)); }
    return (await Promise.all(jobs)).flat();
  }

  // How well does t follow `ref` (the song it will be mixed out of)? Higher is better.
  score(t, ref) {
    const info = t._info || quickGuess(t);
    const recent = this.history.slice(-5).map(h => S.norm(h.artist).split(' ')[0]);
    let s = 0;
    if (ref && ref.bpm && info.bpm && !(t.source === 'native' && info.guessed)) { const tm = tempoMatch(ref.bpm, 1, info.bpm); s -= tm.d * 110; if (tm.d > 0.045) s -= 3; if (tm.d > 0.08) s -= 8; } // must beat-match; small stretches sound best
    if (ref && ref.key && (info.key || t.key)) s -= keyDistance(ref.key, info.key || t.key) * 0.8; // harmonic: neighbours on the Camelot wheel
    s -= Math.abs(info.energy - this.target) * 6;                                                 // the room's energy
    const keys = this.genreMix || [this.genre];
    if (keys.includes(t._g)) s += 1.2;
    s += (t._w || 0);
    if (this.vibe && this.vibe.similar && this.vibe.similar.some(a => S.norm(t.artist).includes(S.norm(a)) || S.norm(t.title).includes(S.norm(a)))) s += 2;
    const hay = t.title + ' ' + t.artist + ' ' + (t.tags || '') + ' ' + (t.genre || '');
    if (keys.some(k => GENRES[k] && GENRES[k].kw && GENRES[k].kw.test(hay))) s += 1.5;
    if (FAR_GENRES.test(t.genre || '')) s -= 3;
    if (/remaster|karaoke|cover\b|tutorial|loop kit|8d|sped up|slowed/i.test(t.title)) s -= 2;
    s += Math.log10(1 + (t.plays || 0)) * 0.5;
    if (recent.includes(S.norm(t.artist).split(' ')[0])) s -= 4; // never the same artist twice in a row
    if (t._info && !t._info.guessed) s += 0.5;
    const instr = /type beat|instrumental|\bbeat\b|riddim|prod\b/i.test(t.title);
    if (this.vocalPref > 0 && instr) s -= 3; if (this.vocalPref < 0) s += instr ? 2 : -0.5;
    s += taste.bonus(t); // what this listener keeps, replays and skips
    return s + Math.random() * 0.6;
  }

  pickNext(refInfo) {
    const inQ = new Set(this.queue.map(q => q.track.id)), inQK = new Set(this.queue.map(q => A.songKey(q.track)));
    const cur = this.A && this.A.track;
    const cands = this.pool.filter(t => !this.played.has(t.id) && !inQ.has(t.id) && !inQK.has(A.songKey(t)) && !this.playedKeys.has(A.songKey(t)) && (!cur || cur.id !== t.id));
    if (!cands.length) return null;
    const r = refInfo || (this.A && this.A.info && this.A.info.bpm ? { bpm: this.A.info.bpm, key: this.A.info.key || (this.A.track && this.A.track.key) } : null);
    return cands.map(t => [this.score(t, r), t]).sort((a, b) => b[0] - a[0])[0][1];
  }

  async fillQueue(rethinkUnpinned) {
    if (this._filling || !this.running) return; this._filling = true;
    try {
      if (rethinkUnpinned) this.queue = this.queue.filter((q, i) => q.pinned || (i === 0 && this.B && this.B.track === q.track));
      if (this.pool.filter(t => !this.played.has(t.id)).length < 10) await this.refillPool(true);
      // quick-analyse a handful of candidates so tempo/key/energy choices use real numbers
      const top = this.pool.filter(t => !this.played.has(t.id) && !t._info && t.source !== 'native').slice(0, 8); // native songs are fetched only once queued
      await Promise.all(top.map(t => analyzeTrack(t).then(i => { t._info = i; }).catch(() => {})));
      while (this.queue.length < 3) {
        const last = this.queue.length ? this.queue[this.queue.length - 1] : null;
        const li = last ? (last.info || last.track._info) : null;
        const t = this.pickNext(li && li.bpm ? { bpm: li.bpm, key: li.key } : null);
        if (!t) break;
        this.queue.push({ track: t }); this.markQueued(t); this.played.delete(t.id);
      }
      this.emit('queue');
      for (const q of this.queue.slice(0, 2)) if (!q.info || !q.info.full) { q.info = q.info || await analyzeTrack(q.track); q.track._info = q.info; this.deepen(q.track); }
      this.emit('queue');
    } finally { this._filling = false; }
  }

  // ---------- transition planning ----------
  // Picks where to leave the current song (a phrase line after a chorus, ~55-80% in, or the outro
  // for "Full songs"), where to enter the next (its intro phrase or its drop), and how to blend.
  planTransition(now = false) {
    const a = this.A, q = this.queue[0];
    if (!a || !a.track || !q) return null;
    const ai = a.info || quickGuess(a.track), bi = q.info || q.track._info || quickGuess(q.track);
    const dur = a.dur || a.track.duration || 0; if (!dur) return null;
    const bDur = q.track.duration || 0;
    const style = this.mixStyle;
    const yt = a.kind === 'yt' || q.track.source === 'youtube';
    const plan = { q, yt, style, now };
    const bReady = this.B && this.B.track === q.track && this.B.el.readyState >= 2;
    const preBars = 2; // B runs muted for two bars before it is heard, so the beat lock has settled
    const preSec = ai.bpm ? preBars * 4 * spbOf(ai) : 0.5;
    const minLead = (bReady ? 0.8 : yt ? 8 : 5) + preSec; // seconds needed to load the next deck and lock its beat
    if (yt || !ai.bpm || !bi.bpm) {
      plan.type = 'fade';
      plan.fade = style === 'quick' ? 6 : style === 'full' ? 10 : 14;
      let out = now ? a.t + minLead : style === 'full' ? dur - plan.fade - (a.track.kind === 'video' ? 12 : 3) : dur * (0.66 + Math.random() * 0.06);
      out = Math.max(out, a.t + minLead);
      plan.outAt = Math.min(out, Math.max(a.t + 2, dur - plan.fade - 1));
      plan.inAt = q.track.source === 'youtube' ? (style === 'quick' && !q.pinned ? bDur * 0.32 : (bi.audioStart || 0.4)) : this.entryPoint(bi, 'intro', 0);
      plan.label = 'Smooth fade, not beat-locked';
      return plan;
    }
    const tm = tempoMatch(ai.bpm, a.el.playbackRate || 1, bi.bpm);
    const kd = (ai.key && bi.key) ? keyDistance(ai.key, bi.key) : 1.5;
    const rising = (bi.energy || 0.6) > (ai.energy || 0.6) + 0.08 || this.target > (ai.energy || 0.6) + 0.08;
    const falling = (bi.energy || 0.6) < (ai.energy || 0.6) - 0.15;
    let type;
    if (this.nextStyle) { type = this.nextStyle; this.nextStyle = null; }
    else if (tm.d > 0.07) type = 'echo';
    else if (style === 'quick') type = rising && bi.drops && bi.drops.length ? 'cut' : (Math.random() < 0.7 ? 'cut' : 'echo');
    else if (now) type = kd <= 1 ? 'blend' : 'cut';
    else if (kd >= 3) type = 'filter';
    else if (rising && bi.drops && bi.drops.length && Math.random() < 0.4) type = 'build';
    else if (falling && Math.random() < 0.35) type = 'echo';
    else type = 'blend';
    if (type !== 'echo' && tm.d > 0.07) type = 'echo';
    const bar = 4 * spbOf(ai); // seconds of A track time per bar (track time, not wall time)
    let L = type === 'blend' ? (style === 'long' && !now && kd <= 1 && Math.abs((bi.energy || 0.6) - (ai.energy || 0.6)) < 0.2 ? 32 : 16) : type === 'filter' ? 16 : type === 'build' ? 8 : type === 'cut' ? 1 : 1;
    if (style === 'quick' && type === 'blend') L = 8;
    // learned: if this listener keeps skipping right after a kind of transition, use another kind
    if (!now && type === 'blend' && L === 32 && taste.dislikes('blend', 32)) L = 16;
    if (!now && tm.d <= 0.07 && taste.dislikes(type, L)) { const alt = { blend: 'filter', filter: 'blend', build: 'blend', cut: 'blend', echo: 'cut' }[type]; if (alt && !taste.dislikes(alt)) { type = alt; L = alt === 'blend' ? (style === 'quick' ? 8 : 16) : alt === 'filter' ? 16 : 1; } }
    if (now && type === 'blend') L = 8;
    // where to leave A: a phrase line
    const pts = phraseTimes(ai, dur);
    const overlapSec = L * bar;
    const earliest = a.t + minLead + (type === 'build' ? 8 * bar : 0);
    let outAt = null;
    if (now) {
      // next 4-bar line at least `minLead` away
      const fb = ai.firstBeat || 0; const k = Math.ceil((earliest - fb) / bar / 4) * 4; outAt = fb + k * bar;
    } else {
      const lastOk = dur - (type === 'blend' || type === 'filter' ? overlapSec : 2 * bar) - 2;
      let cands = pts.filter(t => t >= earliest && t <= lastOk);
      if (style === 'full') {
        const o = ai.outroStart && ai.full ? ai.outroStart : dur - overlapSec - 8;
        cands.sort((x, y) => Math.abs(x - (o - (type === 'blend' ? overlapSec * 0.5 : 0))) - Math.abs(y - (o - (type === 'blend' ? overlapSec * 0.5 : 0))));
        outAt = cands[0] ?? null;
      } else {
        const lo = dur * 0.55, hi = dur * 0.8;
        const scoreOut = t => {
          let s = -Math.abs(t - dur * 0.66) / dur * 4;
          if (t < lo || t > hi) s -= 3;
          const prev = ai.phrases ? ai.phrases.filter(p => p.t < t).pop() : null, here = phraseEnergy(ai, t);
          if (prev && prev.e > 0.9 * Math.max(...ai.phrases.map(p => p.e))) s += 1.5;      // right after the chorus / drop
          if (prev && here != null && here <= prev.e) s += 1;                              // and before it calms down
          if (t - (a.track._startedAt || 0) < 45) s -= 4;                                  // let the song breathe first
          return s;
        };
        cands.sort((x, y) => scoreOut(y) - scoreOut(x));
        outAt = cands[0] ?? null;
      }
      if (outAt == null) { const fb = ai.firstBeat || 0; const k = Math.ceil((Math.max(earliest, dur - overlapSec - 6) - fb) / bar / 4) * 4; outAt = fb + k * bar; }
    }
    // where B comes in, in B's own time (aligned to A's line at outAt)
    let inAt;
    if (type === 'cut' || type === 'build') inAt = this.entryPoint(bi, 'drop', 0);
    else if (type === 'echo') inAt = this.entryPoint(bi, style === 'quick' ? 'drop' : 'intro', 0);
    else inAt = this.entryPoint(bi, 'intro', L);
    if (type === 'build') outAt = outAt; // A builds for 8 bars before this line; B's drop lands on it
    Object.assign(plan, { type, L, bar, pre: (type === 'echo' ? 0.25 : preBars * bar), outAt, inAt, m: tm.m, rate: type === 'echo' ? 1 : tm.rate, kd, label: this.describe(type, L, ai, bi, tm, kd) });
    return plan;
  }

  // A good place to start B: the first phrase of its intro, or the phrase where its drop hits.
  // For long intros, start late enough that B's drop lands at the end of the blend.
  entryPoint(bi, what, L) {
    const start = bi.audioStart || 0;
    const fb = bi.firstBeat || 0, bar = bi.bpm ? 4 * spbOf(bi) : 0;
    const phrases = bi.phrases && bi.full ? bi.phrases.map(p => p.t) : (bar ? [fb + (bi.phraseBar || 0) * bar] : [start]);
    const first = phrases.find(t => t >= start - 0.05) ?? Math.max(fb, start);
    if (what === 'drop' && bi.drops && bi.drops.length) return bi.drops[0];
    if (what === 'drop' && bi.introEnd) return bi.introEnd;
    if (bar && L && bi.introEnd && bi.introEnd - first > L * bar * 1.5) {
      const t = bi.introEnd - L * bar; const k = Math.round((t - fb) / bar); return Math.max(first, fb + k * bar);
    }
    return first;
  }

  describe(type, L, ai, bi, tm, kd) {
    const ka = camelot(ai.key), kb = camelot(bi.key);
    const bpm = `${Math.round(ai.bpm)}→${Math.round(bi.bpm)} BPM`;
    const keys = ka && kb ? ` · ${ka}→${kb}` : '';
    const name = { blend: `${L}-bar blend, bass swap`, filter: `${L}-bar filter sweep`, build: '8-bar build into the drop', cut: 'quick cut on the 1', echo: 'echo out' }[type];
    return `${name} · ${bpm}${type === 'echo' ? '' : ', beat-locked'}${keys}`;
  }

  replan() { if (this.trans || !this.running) return; this.plan = null; }

  // ---------- the live loop ----------
  tick() {
    const e = this.engine; if (!e || !this.running) return;
    const a = this.A;
    for (const d of this.dk) if (d.playing && d.dur) { const i = Math.min(159, Math.floor(d.t / d.dur * 160)); d.livePeaks[i] = Math.max(d.livePeaks[i], Math.min(1, d.level() * 4)); }
    if (e.webaudio && a.kind === 'audio' && a.playing) e.checkSilentGraph(a);
    if (this.trans) { this.runTransition(); return; }
    if (this.endAt && Date.now() > this.endAt && !this._ending) { this.wrapUp(); return; }
    if (this.paused || !a.track) return;
    if (!a.playing && a.el.ended) { this.mixNow(true); return; }
    if (!a.dur) return;
    if (!this.queue.length) { if (!this._filling) this.fillQueue(); return; }
    if (!this.plan || this.plan.q !== this.queue[0]) this.plan = this.planTransition(false);
    const p = this.plan; if (!p) return;
    this.nextAt = p.type === 'build' ? p.outAt - 8 * p.bar : p.outAt;
    const leadIn = p.type === 'fade' ? 30 : 25;
    if (a.t > this.nextAt - leadIn && !this.B.track && !this._loadingB) this.prepareNext();
    if (this.B.track && this.B.track === p.q.track && this.B.el.readyState >= 2 && !this._beginning) {
      const pre = p.type === 'fade' ? 0.4 : p.pre; // B runs muted for a bar or two first to lock its beat
      const startAt = this.nextAt - pre;
      if (a.t >= startAt) {
        if (a.t - startAt > 0.6 && p.type !== 'fade') { if (!p.retried) { this.plan = this.planTransition(true); if (this.plan) this.plan.retried = true; } else this.beginTransition(p); } // missed the line (slow load): take the next one
        else this.beginTransition(p);
      }
    }
  }

  async prepareNext() {
    if (this._loadingB) return;
    if (!this.queue.length) await this.fillQueue();
    const q = this.queue[0]; if (!q) return;
    this._loadingB = true;
    try {
      q.info = q.info || await analyzeTrack(q.track); q.track._info = q.info;
      const d = this.deckFor(1 - this.cur, q.track);
      const ok = await d.load(q.track, q.info);
      if (q !== this.queue[0] || d !== this.B) { if (d.track === q.track && d !== this.A) d.stop(); return; }
      if (!ok) {
        this.log('sys', `"${q.track.title}" would not play${d.lastError ? ' (' + d.lastError + ')' : ''}. Pulling another.`);
        if ([2, 100].includes(d.lastErrorCode)) S.markBad(q.track); this.queue.shift(); this.played.add(q.track.id); d.stop(); this.emit('queue');
        this.plan = null; this.fillQueue(); return;
      }
      d.setGain(0, 0, 0);
      this.emit('deck');
    } finally { this._loadingB = false; }
  }

  // A's clock -> where B must be (B track time) so B's beats sit on A's beats.
  bTarget(p, aT) {
    const ai = this.A.info, bi = this.B.info;
    const beatsA = (aT - p.outAt) / spbOf(ai);
    return p.inAt + beatsA * p.m * spbOf(bi);
  }

  async beginTransition(p) {
    if (this.trans || this._beginning) return;
    this._beginning = true;
    try {
      const a = this.A, b = this.B, e = this.engine;
      if (!b.track || b.track !== p.q.track) return;
      const ctx = e.ctx, rateA = a.el.playbackRate || 1;
      this.queue.shift(); this.emit('queue');
      const T = this.trans = { ...p, startedAt: performance.now(), samples: [], locked: false, forced: this._forced || null, outTrack: a.track };
      this._forced = null;
      const lead = p.type === 'build' ? 8 * p.bar : 0;
      // wall-clock (audio context) time of A's line
      T.ctxLine = ctx.currentTime + (p.outAt - a.t) / rateA;
      T.ctxStart = T.ctxLine - lead;
      if (p.type === 'fade') {
        T.D = p.fade; T.ctxLine = ctx.currentTime + Math.max(0, (p.outAt - a.t) / rateA);
        try { b.el.currentTime = p.inAt; } catch (x) {}
        b.setGain(0, 0, 0); b.el.playbackRate = 1;
        setTimeout(() => { if (this.trans === T) { b.el.play().catch(() => {}); T.playing = true; this.markPlayed(b.track); b.track._startedAt = p.inAt; this.emit('deck'); } }, Math.max(0, (T.ctxLine - ctx.currentTime - (b.kind === 'yt' ? 0.35 : 0.05)) * 1000));
      } else {
        // B starts early (muted for blends), placed where it must be; the control loop then locks it
        b.el.playbackRate = p.rate;
        const tgt = this.bTarget(p, a.t + 0.08 * rateA);
        if (tgt < 0) { // B cannot start before its own beginning: wait and start it exactly then
          T.waitStart = true;
          try { b.el.currentTime = 0; } catch (x) {}
        } else { try { b.el.currentTime = tgt; } catch (x) {} b.el.play().catch(() => {}); T.playing = true; }
        if (b.kind === 'audio' && e.webaudio) { b.resetEq(); b.fader.gain.cancelScheduledValues(0); b.fader.gain.setValueAtTime(0, ctx.currentTime); }
        T.D = p.type === 'cut' || p.type === 'echo' ? 2 * p.bar / rateA : p.L * p.bar / rateA;
        this.scheduleAutomation(T);
      }
      const talk = this.persona.wantsToTalk() || p.q.pinned;
      if (talk) setTimeout(() => { if (this.trans === T) this.say(p.q.pinned ? this.persona.line('intro', b.track) : (this.target > (a.info.energy || 0.6) ? this.persona.line('hype') : this.persona.line('intro', b.track))); }, Math.max(0, (T.ctxLine - ctx.currentTime + (T.D || 4) * 0.45) * 1000));
      this.log('sys', `${p.type === 'fade' ? 'Fading' : 'Mixing'} into "${b.track.title}": ${p.label}`);
      this.emit('transition', T);
    } finally { this._beginning = false; }
  }

  // All the knob moves, placed on the audio clock relative to A's phrase line (sample accurate).
  scheduleAutomation(T) {
    const e = this.engine, a = this.A, b = this.B; if (!e.webaudio || a.kind !== 'audio' || b.kind !== 'audio') return;
    const ctx = e.ctx, L0 = T.ctxLine, S0 = T.ctxStart, D = T.D, beat = T.bar / 4 / (a.el.playbackRate || 1);
    const now = ctx.currentTime;
    const curve = (fn, n = 64) => { const c = new Float32Array(n); for (let i = 0; i < n; i++) c[i] = fn(i / (n - 1)); return c; };
    const up = curve(p => Math.sin(p * Math.PI / 2)), down = curve(p => Math.cos(p * Math.PI / 2));
    const hold = (param, v, t) => { param.cancelScheduledValues(now); param.setValueAtTime(param.value, now); param.setValueAtTime(v, Math.max(now, t)); };
    const setCurve = (param, c, t, d, scale = 1, base = 0) => { const cc = c.map(v => base + v * scale); param.setValueCurveAtTime(cc, Math.max(now + 0.001, t), Math.max(0.02, d)); };
    for (const n of [a.low, a.high, a.mid, b.low, b.high, b.mid]) { n.gain.cancelScheduledValues(now); n.gain.setValueAtTime(n.gain.value, now); }
    b.fader.gain.cancelScheduledValues(now); b.fader.gain.setValueAtTime(0, now);
    a.fader.gain.cancelScheduledValues(now); a.fader.gain.setValueAtTime(a.fader.gain.value, now);
    const mid = L0 + Math.round(D / beat / 2 / 4) * 4 * beat; // bass swap on a bar line in the middle
    T.curves = { type: T.type, line: L0, D, mid };
    if (T.type === 'blend') {
      b.low.gain.setValueAtTime(LOWCUT, now); b.high.gain.setValueAtTime(-6, now);
      setCurve(b.fader.gain, up, L0, (mid - L0) * 0.9, 0.9);                          // B rises, bass out
      b.fader.gain.setValueAtTime(0.9, L0 + (mid - L0) * 0.9 + 0.01); b.fader.gain.linearRampToValueAtTime(1, mid + beat);
      b.high.gain.setValueAtTime(-6, mid - 2 * beat); b.high.gain.linearRampToValueAtTime(0, mid);
      b.low.gain.setValueAtTime(LOWCUT, mid - 0.02); b.low.gain.linearRampToValueAtTime(0, mid + beat * 0.5);   // bass swap
      a.low.gain.setValueAtTime(0, mid - 0.02); a.low.gain.linearRampToValueAtTime(LOWCUT, mid + beat * 0.5);
      a.high.gain.setValueAtTime(0, mid); a.high.gain.linearRampToValueAtTime(-8, L0 + D);
      a.fader.gain.setValueAtTime(1, mid); setCurve(a.fader.gain, down, mid + 0.01, L0 + D - mid - 0.02);
    } else if (T.type === 'filter') {
      b.low.gain.setValueAtTime(LOWCUT, now);
      setCurve(b.fader.gain, up, L0, D * 0.5);
      b.low.gain.setValueAtTime(LOWCUT, mid - 0.02); b.low.gain.linearRampToValueAtTime(0, mid + beat * 0.5);
      a.low.gain.setValueAtTime(0, mid - 0.02); a.low.gain.linearRampToValueAtTime(LOWCUT, mid + beat * 0.5);
      a.hp.frequency.cancelScheduledValues(now); a.hp.frequency.setValueAtTime(20, L0); a.hp.frequency.exponentialRampToValueAtTime(1100, L0 + D * 0.95);
      a.hp.Q.setValueAtTime(1.4, L0);
      a.fader.gain.setValueAtTime(1, mid); setCurve(a.fader.gain, down, mid + 0.01, L0 + D - mid - 0.02);
    } else if (T.type === 'build') {
      // 8 bars before the line: A filters up and echoes; at the line B's drop hits at full
      a.hp.frequency.cancelScheduledValues(now); a.hp.frequency.setValueAtTime(20, S0); a.hp.frequency.exponentialRampToValueAtTime(700, L0 - 0.05);
      a.send.gain.setValueAtTime(0, L0 - 2 * beat); a.send.gain.linearRampToValueAtTime(0.7, L0 - 0.01); a.send.gain.setValueAtTime(0, L0 + beat);
      e.setEchoTime(a.info.bpm * (a.el.playbackRate || 1));
      e.fb.gain.cancelScheduledValues(now); e.fb.gain.setValueAtTime(0.45, L0 - 2 * beat); e.fb.gain.linearRampToValueAtTime(0, L0 + 8 * beat);
      a.fader.gain.setValueAtTime(1, L0 - 0.01); a.fader.gain.linearRampToValueAtTime(0, L0 + 0.02);
      b.fader.gain.setValueAtTime(0, L0 - 0.01); b.fader.gain.linearRampToValueAtTime(1, L0 + 0.01);
      b.low.gain.setValueAtTime(0, now);
      setTimeout(() => this.engine.riser(Math.max(2, L0 - S0 - 0.3)), Math.max(0, (S0 - ctx.currentTime) * 1000));
      setTimeout(() => this.engine.impact(), Math.max(0, (L0 - ctx.currentTime) * 1000));
      T.D = 2 * beat * 4;
    } else if (T.type === 'cut') {
      // on the 1: B in at full (bass back after one beat), A out with a one-beat echo tail
      e.setEchoTime(a.info.bpm * (a.el.playbackRate || 1));
      a.send.gain.setValueAtTime(0, L0 - beat); a.send.gain.linearRampToValueAtTime(0.6, L0 - 0.01); a.send.gain.setValueAtTime(0, L0 + beat);
      e.fb.gain.cancelScheduledValues(now); e.fb.gain.setValueAtTime(0.35, L0 - beat); e.fb.gain.linearRampToValueAtTime(0, L0 + 6 * beat);
      a.fader.gain.setValueAtTime(1, L0 - 0.01); a.fader.gain.linearRampToValueAtTime(0, L0 + 0.03);
      b.low.gain.setValueAtTime(LOWCUT, now); b.low.gain.setValueAtTime(LOWCUT, L0 + beat - 0.02); b.low.gain.linearRampToValueAtTime(0, L0 + beat);
      b.fader.gain.setValueAtTime(0, L0 - 0.01); b.fader.gain.linearRampToValueAtTime(1, L0 + 0.01);
    } else { // echo out: A freezes into a tail, B starts clean on the line
      e.setEchoTime(a.info.bpm * (a.el.playbackRate || 1));
      a.send.gain.setValueAtTime(0, L0 - beat); a.send.gain.linearRampToValueAtTime(0.9, L0 - 0.01); a.send.gain.setValueAtTime(0, L0 + beat);
      e.fb.gain.cancelScheduledValues(now); e.fb.gain.setValueAtTime(0.55, L0 - beat); e.fb.gain.setValueAtTime(0.55, L0 + 2 * beat); e.fb.gain.linearRampToValueAtTime(0, L0 + 14 * beat);
      a.fader.gain.setValueAtTime(1, L0 - 0.01); a.fader.gain.linearRampToValueAtTime(0, L0 + beat * 0.25);
      setCurve(b.fader.gain, up, L0, 2 * beat);
    }
    if (this.bassDb) b.low.gain.setValueAtTime(this.bassDb, L0 + D + 0.05);
  }

  // Runs every 50 ms during a transition: keeps B's beat on A's beat (phase-locked loop on playback rate).
  runTransition() {
    const T = this.trans, a = this.A, b = this.B, e = this.engine, ctx = e.ctx;
    const tnow = ctx.currentTime;
    if (T.type === 'fade') {
      if (!T.playing) return;
      const pr = clamp((tnow - T.ctxLine) / T.D, 0, 1); T.progress = pr;
      this.setVol(a, Math.cos(pr * Math.PI / 2)); this.setVol(b, Math.sin(pr * Math.PI / 2));
      if (pr >= 1) this.finishTransition();
      return;
    }
    if (T.waitStart) { // B's entry is at its very start: start it exactly when A reaches the right beat
      const tgt = this.bTarget(T, a.t);
      if (tgt >= -0.03) { try { b.el.currentTime = Math.max(0, tgt); } catch (x) {} b.el.play().catch(() => {}); T.waitStart = false; T.playing = true; }
      return;
    }
    T.progress = clamp((tnow - T.ctxLine) / T.D, 0, 1);
    if (!T.marked && tnow >= T.ctxLine) { T.marked = true; this.markPlayed(b.track); b.track._startedAt = b.t; this.emit('deck'); }
    if (T.type !== 'echo' && b.playing && a.playing && b.el.readyState >= 3) {
      const tgt = this.bTarget(T, a.t);
      const err = b.t - tgt; // seconds of B time; + means B is ahead
      const audible = tnow > T.ctxLine - 0.05;
      if (Math.abs(err) > 0.12 && !audible && !b.el.seeking) { try { b.el.currentTime = tgt + 0.03; } catch (x) {} T.seeks = (T.seeks || 0) + 1; }
      else if (!b.el.seeking) {
        // while B is still silent it can be pulled hard; once heard, only gentle nudges (no audible wobble)
        const quiet = !audible || (b.fader && b.fader.gain.value < 0.25);
        T.ierr = clamp((T.ierr || 0) + err * 0.05, -0.2, 0.2);
        const corr = quiet ? clamp(err * 1.6 + T.ierr * 0.3, -0.1, 0.1) : clamp(err * 0.6 + T.ierr * 0.3, -0.04, 0.04);
        b.el.playbackRate = clamp(T.rate * (1 - corr), 0.5, 2);
      }
      if (audible && T.samples.length < 4000) T.samples.push({ t: tnow - T.ctxLine, err, ga: a.fader.gain.value, gb: b.fader.gain.value, la: a.low.gain.value, lb: b.low.gain.value });
    }
    if (tnow >= T.ctxLine + T.D + 0.15) this.finishTransition();
  }

  setVol(d, v) { if (d.kind === 'yt') d.setGain(v, 0, 0); else if (this.engine.webaudio) d.setGain(v, 0, 0.08); else d.el.volume = clamp(v * this.vol(), 0, 1); }

  finishTransition() {
    const T = this.trans, a = this.A;
    if (T && T.samples && T.samples.length) {
      const errs = T.samples.map(s => Math.abs(s.err * 1000)).sort((x, y) => x - y);
      const med = errs[Math.floor(errs.length / 2)], p95 = errs[Math.floor(errs.length * 0.95)];
      this.stats.phase.push({ type: T.type, median: med, p95, n: errs.length });
      this.lastLock = { median: med, p95 };
    }
    if (T && T.outTrack) {
      taste.left(T.outTrack, a.dur ? a.t / a.dur : 0.5, T.forced || 'kept');
      if (!T.forced && this._lastTrans && this._lastTrans.track === T.outTrack) taste.transition(this._lastTrans.type, this._lastTrans.L, true);
      this._lastTrans = { type: T.type, L: T.L, at: Date.now(), track: this.B.track };
    }
    if (this.engine.webaudio && a.kind === 'audio') { a.resetEq(); a.hp.Q.value = 0.9; }
    a.stop();
    this.cur = 1 - this.cur; this.trans = null; this.plan = null;
    const d = this.A;
    if (d.kind !== 'yt') {
      // glide back to the song's own tempo over ~16 bars (no one notices a slow glide)
      const from = d.el.playbackRate, base = T && T.rate ? T.rate : from, t0 = performance.now();
      if (Math.abs(base - 1) > 0.002) {
        const iv = setInterval(() => { const p = Math.min(1, (performance.now() - t0) / 30000); if (this.trans || this.A !== d) { clearInterval(iv); return; } d.el.playbackRate = base + (1 - base) * p; if (p >= 1) clearInterval(iv); }, 250);
      } else d.el.playbackRate = 1;
      if (this.engine.webaudio && d.info && d.info.bpm) this.engine.setEchoTime(d.info.bpm);
      if (this.engine.webaudio) d.setGain(1, 0, 0.05);
    } else this.setVol(d, 1);
    this.emit('deck'); this.fillQueue(); this.deepen(d.track);
  }

  // ---------- commands ----------
  // Mix into the next song now (on the next 4-bar line), instead of waiting for the planned point.
  async mixNow(ended = false) {
    if (this.trans || !this.running) return;
    if (!this.queue.length) await this.fillQueue();
    if (!this.queue.length) return;
    if (ended) { // the song ran out: just start the next one
      const q = this.queue.shift(); this.emit('queue');
      const d = this.A; d.stop(); this.cur = 1 - this.cur;
      if (this.B.track && this.B.track !== q.track) this.B.stop();
      return this.playFirst(q.track);
    }
    this.plan = this.planTransition(true);
    if (!this.B.track) await this.prepareNext();
  }
  async transitionTo(item) {
    item.info = item.info || await analyzeTrack(item.track); item.track._info = item.info;
    if (this.B.track && this.B.track !== item.track && !this.trans) this.B.stop();
    this.queue.unshift(item); this.emit('queue');
    if (this.trans) return;
    await this.mixNow();
  }

  ytError(deck, why) {
    if (deck !== this.A || !deck.track || this.trans) return;
    this.log('sys', `YouTube stopped "${deck.track.title}" (${why}). Moving on.`);
    this.mixNow(true);
  }

  fallback() {
    if (!this.engine.webaudio) return;
    this.log('sys', 'This browser blocked audio processing, so I switched to simple volume fades.');
    const e = this.engine; e.webaudio = false;
    const old = e.decks; e.decks = [new Deck(e, 'A'), new Deck(e, 'B')];
    old.forEach((d, i) => {
      this.slots[i].audio = e.decks[i];
      if (this.dk[i] === d) { this.dk[i] = e.decks[i]; if (d.track && d.playing) { const nd = e.decks[i]; nd.load(d.track, d.info).then(() => { try { nd.el.currentTime = d.t; } catch (x) {} nd.el.volume = this.vol(); nd.el.play(); }); } }
      d.el.pause();
    });
    this.trans = null;
  }

  stop(quiet) {
    this.session++; this.running = false; this.paused = false; this.trans = null; this.plan = null; this.endAt = 0; this._ending = false; this.localMode = false; this._seedDug = false; this._seedDugN = false; this._genreDugN = false;
    if (this.dk) for (const d of this.dk) if (d.track) { d.resetEq(); d.stop(); }
    this.queue = []; this.pool = [];
    this.emit('queue'); this.emit('deck'); this.emit('stopped');
    if (!quiet) this.log('sys', 'Set ended.');
  }
  wrapUp() {
    this._ending = true;
    this.say("That's time. DJ Ski signing off. Thank you for vibing with me.", { force: true });
    const d = this.A; if (d && d.track) d.setGain(0, 2, 6);
    setTimeout(() => this.stop(true), 8500);
  }
  pause(on) {
    this.paused = on;
    for (const d of this.dk) if (d.track) { if (on) d.el.pause(); else if (d === this.A || this.trans) d.el.play().catch(() => {}); }
    this.emit('deck');
  }

  setEnergy(delta) {
    this.target = clamp(this.target + delta, 0.15, 1); this.energy = this.target;
    this._manualEnergyUntil = this.setCount + 3; // hold the requested level for a few songs
    if (delta > 0) this.peak = Math.max(this.peak, this.target);
    this.emit('energy', this.target);
  }

  async handle(intents, raw) {
    this.ensureEngine();
    const P = this.persona; let acked = false;
    const ack = (text) => { acked = true; this.say(text, { force: true }); };
    const yt = this.A && this.A.kind === 'yt';
    for (const it of intents) {
      switch (it.type) {
        case 'skip': this.noteForced('skip'); ack(P.line('skip')); this.nextStyle = this.mixStyle === 'long' ? 'cut' : 'echo'; await this.mixNow(); break;
        case 'mixnow': this.noteForced('mixnow'); ack(rand(['Mixing now. Watch the blend.', 'Coming in on the next bar.', 'Say less. Next bar.'])); await this.mixNow(); break;
        case 'stop': ack(rand(['That is the set. Thank you!', 'DJ Ski out. Till next time.'])); this.stop(); break;
        case 'minutes': this.endAt = Date.now() + it.minutes * 60000; this._ending = false; ack(`Got it. I will play for ${it.minutes >= 60 && it.minutes % 60 === 0 ? (it.minutes / 60) + (it.minutes === 60 ? ' hour' : ' hours') : it.minutes + ' minutes'}, then wrap up.`); break;
        case 'mixstyle': this.setMixStyle(it.style); ack({ long: 'Long blends from now. Smooth.', quick: 'Quick cuts from now. Stay alert.', full: 'Full songs from now. I will mix at the ends.' }[it.style]); break;
        case 'runback': {
          const d = this.A; if (!d.track) break; taste.replay(d.track); ack(P.line('runback'));
          if (this.engine.webaudio) this.engine.rewindFx();
          const to = d.info && d.info.drops && d.info.drops[0] != null ? d.info.drops[0] : (d.info?.audioStart || 0);
          d.setGain(0, 0, 0.4); setTimeout(() => { try { d.el.currentTime = to; } catch (e) {} d.setGain(1, 0, 0.3); this.plan = null; }, 600);
          if (this.engine.webaudio) this.engine.airHorn(); break;
        }
        case 'pause': this.pause(true); this.log('dj', 'Paused. Say resume when you are ready.'); acked = true; break;
        case 'resume': this.pause(false); ack(P.line('ack')); break;
        case 'genre':
          taste.vibe(it.genre, GENRES[it.genre].label);
          this.genre = it.genre; this.genreMix = null; this.localMode = false; this.vibe = null;
          this.target = (this.target + GENRES[it.genre].energy) / 2; this._manualEnergyUntil = this.setCount + 3;
          ack(P.fill(rand(['Switching to {genre}. Give me one blend.', '{genre} coming up. Watch this mix.', 'You want {genre}? I get you.']), { genre: GENRES[it.genre].label }));
          await this.rethink(); break;
        case 'mood': { const m = MOODS[it.mood]; taste.vibe('mood:' + it.mood, m.label); this.genreMix = m.genres; this.genre = m.genres[0]; this.target = m.energy; this._manualEnergyUntil = this.setCount + 3; this.localMode = false; this.vibe = null; ack(P.line('ack') + ' ' + m.label + ' mode.'); await this.rethink(); break; }
        case 'surprise': this.genreMix = shuffle(['afrobeats', 'amapiano', 'afrohouse', 'owambe', 'dancehall']).slice(0, 2); this.genre = this.genreMix[0]; ack('Trust me on this one. ' + this.genreLabel() + '.'); await this.rethink(); break;
        case 'energy': {
          const d = it.delta || 0; this.setEnergy(d); taste.vibe(d > 0 ? 'energy:up' : 'energy:down', d > 0 ? 'More energy' : 'Calmer');
          ack(d > 0 ? P.line('hype') : P.line('calm'));
          if (d > 0 && this.engine.webaudio && Math.random() < 0.4) this.engine.airHorn();
          await this.rethink();
          this.log('sys', `${d > 0 ? 'More energy' : 'Calmer'}: next up ${this.queue[0] ? this.queue[0].track.title : '...'}`);
          break;
        }
        case 'hypeme': { if (this.engine.webaudio) this.engine.airHorn(); ack(P.line('hype') + ' ' + P.line('hype')); break; }
        case 'queue': {
          this.log('sys', `Looking for "${it.query}"...`);
          const res = await S.findSong(it.query);
          if (!res) { ack(P.fill(rand(LINESNF), { q: it.query })); break; }
          const t = res.track; taste.request(t);
          if (it.now) { ack(`Bringing in ${t.title} by ${t.artist}${t.source === 'youtube' ? ' (requested, fade only)' : ''}.`); await this.transitionTo({ track: t, pinned: true }); }
          else {
            const info = await analyzeTrack(t); t._info = info;
            if (this.B.track && !this.trans) this.B.stop();
            this.queue.unshift({ track: t, info, pinned: true }); this.plan = null; this.emit('queue'); this.deepen(t);
            ack(P.line('queued', t) + (t.source === 'youtube' ? ' It is from YouTube, so that one comes in with a fade.' : ''));
          }
          break;
        }
        case 'set': await this.mixThese(it.songs); acked = true; break;
        case 'local': this.emit('pickfiles'); acked = true; break;
        case 'bassdrop': {
          const d = this.A; if (yt || !this.engine.webaudio || !d.track) { ack(yt ? 'Bass tricks work on mixable songs. This YouTube request only gets fades.' : 'Bass drop needs audio processing, which this browser blocked.'); break; }
          ack(rand(['Drop am!', 'Hold on... drop!', 'Wait for it.']));
          const spb = 60 / (d.info.bpm * (d.el.playbackRate || 1)); const ph = (d.t - (d.info.firstBeat || 0)) / (60 / d.info.bpm); const toBar = (Math.ceil(ph / 4) * 4 - ph) * spb;
          const t0 = this.engine.ctx.currentTime + toBar;
          d.low.gain.cancelScheduledValues(t0); d.low.gain.setValueAtTime(-30, t0); d.low.gain.setValueAtTime(-30, t0 + spb * 7.9); d.low.gain.linearRampToValueAtTime(this.bassDb + 3, t0 + spb * 8);
          this.engine.riser(spb * 8); setTimeout(() => this.engine.impact(), (toBar + spb * 8) * 1000);
          break;
        }
        case 'bass': if (yt) { ack('Bass control works on mixable songs. This YouTube request plays as it is.'); break; } this.bassDb = clamp(this.bassDb + it.delta, -18, 8); if (this.engine.webaudio) for (const d of this.engine.decks) d.low.gain.setTargetAtTime(this.bassDb, this.engine.ctx.currentTime, 0.2); ack(it.delta > 0 ? 'More bass. Feel am for chest.' : 'Bass down.'); break;
        case 'vocals': this.vocalPref = it.pref; ack(it.pref > 0 ? 'More vocals coming. Sing along.' : 'Beats only. Let the drums talk.'); await this.rethink(); break;
        case 'volume': { const v = it.set != null ? it.set : this.vol() + it.delta; this.engine.setVolume(v); for (const s of this.slots) s.yt.apply(); ack(it.delta > 0 ? P.line('louder') : P.line('quieter')); this.emit('volume', v); break; }
        case 'blend': this.setMixStyle(it.bars > 0 ? 'long' : 'quick'); ack(it.bars > 0 ? 'Longer mixes from now.' : 'Quicker mixes from now.'); break;
        case 'style': this.nextStyle = it.style === 'filter' ? 'filter' : it.style === 'echo' ? 'echo' : 'blend'; this.plan = null; ack(yt ? 'Next one comes in with a smooth fade.' : `Next transition: ${it.style === 'echo' ? 'echo out' : it.style === 'filter' ? 'filter sweep' : 'long blend'}.`); break;
        case 'horn': if (this.engine.webaudio) this.engine.airHorn(); acked = true; break;
        case 'riser': if (this.engine.webaudio) this.engine.riser(4); acked = true; break;
        case 'shoutout': { if (this.engine.webaudio) this.engine.airHorn(); ack(P.line(it.birthday ? 'birthday' : 'shout', { name: it.name })); break; }
        case 'whatsplaying': { const t = this.A.track; ack(t ? `This is ${t.title} by ${t.artist}.` : 'Nothing is playing yet.'); break; }
        case 'talk': this.persona.talk = it.level; localStorage.setItem('djski.talk', String(it.level)); this.log('dj', it.level === 0 ? 'Mic off. I will just mix.' : 'Mic on. Let us talk.'); if (it.level) this.persona.speak('Mic on.', { force: true }); acked = true; this.emit('settings'); break;
        case 'say': if (it.text) { ack(it.text); } break;
      }
    }
    if (!acked && !intents.length) this.log('dj', `I did not catch that. Try "play Rema next", "more energy", "mix now", "switch to amapiano", or "shout out Tunde".`);
  }

  // a skip or Mix now: remember it, and if it came right after a transition, that style was not loved
  noteForced(kind) {
    this._forced = kind;
    const lt = this._lastTrans;
    if (kind === 'skip' && lt && this.A && lt.track === this.A.track && Date.now() - lt.at < 45000) { taste.transition(lt.type, lt.L, false); this._lastTrans = null; }
  }

  // re-pick unpinned upcoming songs after the vibe changes, then mix soon
  async rethink() {
    this.queue = this.queue.filter(q => q.pinned);
    if (this.B.track && !this.trans && (!this.queue[0] || this.B.track !== this.queue[0].track)) this.B.stop();
    this.plan = null; this.lastFetch = 0;
    await this.refillPool(true);
    await this.fillQueue();
    const a = this.A; if (a && a.track && !this.trans && a.dur - a.t > 50 && a.t > 30) this.mixNow();
  }

  async mixThese(songs) {
    this.ensureEngine();
    this.log('sys', `Finding ${songs.length} songs...`);
    const res = await Promise.all(songs.map(s => S.findSong(s).catch(() => null)));
    const found = [], missing = [];
    res.forEach((r, i) => { if (r) found.push(r.track); else missing.push(songs[i]); });
    if (missing.length) this.log('dj', `Could not find: ${missing.join(', ')}.`);
    if (!found.length) { this.say('I could not find any of those. Check the spellings.', { force: true }); return; }
    if (!this.running || !this.A.track) return this.start({ type: 'list', tracks: found });
    this.queue = found.map(t => ({ track: t, pinned: true })).concat(this.queue.filter(q => !q.pinned));
    if (this.B.track && !this.trans) this.B.stop();
    this.plan = null; this.emit('queue');
    for (const t of found) this.deepen(t);
    this.say(this.persona.line('set', { n: found.length }), { force: true });
  }

  removeQueue(i) { const [q] = this.queue.splice(i, 1); if (q) this.played.add(q.track.id); if (this.B.track && !this.trans && (!this.queue[0] || this.B.track !== this.queue[0].track)) this.B.stop(); this.plan = null; this.emit('queue'); this.fillQueue(); }
}

// Rough genre for a song from its title and artist.
export function guessGenre(t) {
  if (t.source === 'audius' && t.genre) { const g = genreFromAudius(t.genre); if (g !== 'afrobeats' || /afro/i.test(t.genre)) return g; }
  const hay = `${t.title} ${t.artist} ${t.genre || ''} ${t.tags || ''}`;
  for (const k of ['amapiano', 'afrohouse', 'owambe', 'dancehall', 'rnb', 'hiphop', 'afrobeats']) if (GENRES[k].kw.test(hay)) return k;
  return 'afrobeats';
}
const LINESNF = ['I could not find {q}. Try the artist name too.', 'No luck on {q}. Give me another spelling.'];
