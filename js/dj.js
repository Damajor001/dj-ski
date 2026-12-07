// The DJ brain: builds an endless set, picks the next track, plans and performs beat-aligned blends.
import * as A from './audius.js';
import * as S from './sources.js';
import { YTDeck } from './ytdeck.js';
import { analyzeTrack, quickGuess } from './analyzer.js';
import { Engine, Deck } from './engine.js';
import { GENRES, MOODS, FAR_GENRES, genreFromAudius, bpmDistance, keyDistance } from './genres.js';
import { Persona } from './persona.js';
import { geminiBanter, gemini } from './gemini.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const rand = a => a[Math.floor(Math.random() * a.length)];
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

export class DJ {
  constructor(emit) {
    this.emit = emit || (() => {});
    this.engine = null; this.persona = new Persona();
    this.genre = 'afrobeats'; this.genreMix = null; this.energy = 0.65; this.bpmBias = 0;
    this.blendBars = 16; this.vocalPref = 0; this.bassDb = 0; this.nextStyle = null;
    this.queue = []; this.pool = []; this.history = []; this.played = new Set(); this.playedKeys = new Set();
    this.cur = 0; this.trans = null; this.manual = false; this.xf = 0; this.running = false; this.paused = false;
    this.mode = 'auto'; this.lastFetch = 0; this.fetching = null;
    this.persona.onDuck = on => this.duckFor(on);
    this.dk = null; this.slots = null; this.screens = [null, null];
    this.crates = null; this.seedArtist = null; this.localMode = false; this.endAt = 0; this.session = 0;
  }
  duckFor(on) { if (!this.engine) return; this.engine.duckFor(on); for (const s of this.slots || []) s.yt.setDuck(on); }
  // which deck object (Web Audio or YouTube) is in each slot right now
  deckFor(i, track) {
    const s = this.slots[i]; const want = track && track.source === 'youtube' ? s.yt : s.audio;
    if (this.dk[i] !== want) { const old = this.dk[i]; if (old.track) old.stop(); this.dk[i] = want; this.emit('screens'); }
    return want;
  }
  isFade(a, b) { return !this.engine.webaudio || a.kind === 'yt' || b.kind === 'yt' || !(a.info && a.info.bpm) || !(b.info && b.info.bpm); }
  fadeSeconds(now) { return now ? 4 : ({ 4: 6, 8: 8, 16: 11, 32: 16 }[this.blendBars] || 11); }
  setVol(d, v) { if (d.kind === 'yt') d.setGain(v, 0, 0); else if (this.engine.webaudio) d.setGain(v, 0, 0.12); else d.el.volume = Math.max(0, Math.min(1, v * this.vol())); }
  get A() { return this.dk ? this.dk[this.cur] : null; }
  get B() { return this.dk ? this.dk[1 - this.cur] : null; }
  log(who, text) { this.emit('log', { who, text, at: Date.now() }); }
  say(text, opts) { this.log('dj', text); this.persona.speak(text, opts); }
  status() {
    return { cur: this.cur, decks: this.dk ? this.dk.map(d => ({ track: d.track, info: d.info, t: d.t, dur: d.dur, rate: d.el.playbackRate, playing: d.playing, kind: d.kind, gain: d.kind === 'yt' ? d.vol : this.engine.webaudio ? d.fader.gain.value : d.el.volume, peaks: d.livePeaks })) : [], queue: this.queue, trans: this.trans && { style: this.trans.style, progress: this.trans.progress || 0 }, energy: this.energy, genre: this.genre, blendBars: this.blendBars, manual: this.manual, xf: this.xf, paused: this.paused, level: this.engine ? this.engine.level() : 0, webaudio: this.engine && this.engine.webaudio };
  }

  ensureEngine() {
    if (!this.engine) {
      this.engine = new Engine();
      this.engine.onFallback = () => this.fallback();
      this.slots = [0, 1].map(i => ({ audio: this.engine.decks[i], yt: new YTDeck(this.engine, 'AB'[i], this.screens[i]) }));
      for (const s of this.slots) s.yt.onError = (code, why) => this.ytError(s.yt, why);
      this.dk = [this.engine.decks[0], this.engine.decks[1]];
      this.loop();
    }
    this.engine.resume();
  }

  // ---------- starting points ----------
  async start(seed) {
    this.ensureEngine();
    this.running = true; this.paused = false; this._ending = false; const sid = ++this.session;
    this.queue = []; this.pool = []; this.crates = null; this.seedArtist = null; this.localMode = false; this._artistDug = false;
    if (seed.minutes) this.endAt = Date.now() + seed.minutes * 60000;
    let first = null;
    if (seed.type === 'genre') { this.genre = seed.genre; this.genreMix = null; this.energy = GENRES[seed.genre].energy; }
    if (seed.type === 'mood') { const m = MOODS[seed.mood]; this.genreMix = m.genres; this.genre = m.genres[0]; this.energy = m.energy; this.crates = m.crates || null; }
    if (seed.type === 'surprise') { this.genreMix = shuffle(['afrobeats', 'amapiano', 'afrohouse', 'dancehall', 'owambe', 'rnb']).slice(0, 3); this.genre = this.genreMix[0]; this.energy = 0.7; }
    if (seed.type === 'track') {
      first = seed.track; this.genreMix = null;
      this.genre = seed.genre || guessGenre(first);
      if (seed.artist) this.seedArtist = first.artist;
      if (seed.more && seed.more.length) this.queue = seed.more.slice(0, 2).map(t => ({ track: t, pinned: true }));
    }
    if (seed.type === 'local') { this.localMode = true; this.genre = 'afrobeats'; }
    if (seed.type === 'playlist' || seed.type === 'list' || seed.type === 'local') {
      let tracks = seed.tracks.filter(Boolean);
      if (!tracks.length) { this.say(seed.type === 'local' ? 'I did not get any songs. Pick some music files from your phone.' : 'I could not find playable songs for that. Try another one.', { force: true }); this.running = false; return false; }
      if (seed.type === 'local') tracks = await this.orderForFlow(shuffle([...tracks]), false);
      this.say(seed.type === 'playlist' ? `Playing ${seed.name}. I will keep the blends smooth.` : seed.type === 'local' ? `Your music, mixed by DJ Ski. ${tracks.length} songs from your phone.` : this.persona.line('set', { n: tracks.length }), { force: true });
      first = tracks.shift();
      this.queue = tracks.slice(0, 60).map(t => ({ track: t, pinned: seed.type !== 'local' }));
      if (seed.type !== 'local') this.genre = seed.genre || guessGenre(first);
    }
    if (seed.tune) seed.tune();
    this.emit('queue');
    if (!first) {
      this.log('sys', `Digging for ${this.genreLabel()}...`);
      await this.refillPool(true);
      if (sid !== this.session) return false;
      first = this.pickNext(null);
      if (!first) { this.say('I could not get songs for that right now. Check your connection, or try a song name.', { force: true }); this.running = false; this.emit('stopped'); return false; }
    }
    this.emit('started');
    this.played.add(first.id); this.playedKeys.add(A.songKey(first));
    this.fillQueue(); // line up the next songs while the first one loads
    if (this.A.track) await this.transitionTo({ track: first }, { style: 'echo', now: true });
    else await this.playFirst(first);
    this.fillQueue();
    return true;
  }

  genreLabel() { return this.genreMix ? this.genreMix.map(g => GENRES[g].label).join(', ') : GENRES[this.genre].label; }
  crateKeys() { return this.crates || (this.genreMix || [this.genre]).map(k => S.CRATE_FOR[k] || 'afrobeats'); }

  async playFirst(track, tries = 0) {
    const sid = this.session;
    const info = await analyzeTrack(track);
    const d = this.deckFor(this.cur, track);
    this.emit('preparing', track);
    const ok = await d.load(track, info);
    if (!this.running || sid !== this.session) { if (d.track === track) d.stop(); return; }
    if (!ok) {
      this.log('sys', `"${track.title}" would not play${d.lastError ? ' (' + d.lastError + ')' : ''}. Trying another.`);
      if ([2, 100].includes(d.lastErrorCode)) S.markBad(track); this.played.add(track.id); d.stop();
      if (track.source === 'youtube') await this.ytFailed();
      let n = this.queue.length ? this.queue.shift().track : null;
      if (!n) { await this.refillPool(true); n = this.pickNext(null); }
      this.emit('queue');
      if (n && tries < 7) return this.playFirst(n, tries + 1);
      this.say('Those songs would not play here. Try another request.', { force: true }); return;
    }
    if (d.kind === 'yt') this._ytFails = 0;
    if (d.kind !== 'yt') { try { d.el.currentTime = Math.max(0, (info.audioStart || 0) - 0.05); } catch (e) {} }
    d.setGain(1, 0, 0.6);
    if (d.kind !== 'yt' && this.engine.webaudio && info.bpm) this.engine.setEchoTime(info.bpm);
    await d.el.play().catch(e => this.log('sys', 'Tap the screen to start the sound: ' + e.message));
    this.markPlayed(track);
    const open = this.persona.line('open');
    this.say(open + ' ' + this.persona.line('intro', track), { force: true });
    this.emit('deck');
  }

  markPlayed(track) {
    this.played.add(track.id); this.playedKeys.add(A.songKey(track)); this.history.push(track);
    this.emit('nowplaying', track);
    if ('mediaSession' in navigator) {
      try { navigator.mediaSession.metadata = new MediaMetadata({ title: track.title, artist: track.artist, album: 'DJ.ski live mix', artwork: track.art ? [{ src: track.art, sizes: '480x480' }] : [] }); } catch (e) {}
    }
  }

  // ---------- crate digging ----------
  async refillPool(force) {
    if (this.fetching) return this.fetching;
    if (!force && Date.now() - this.lastFetch < 20000) return;
    this.fetching = (async () => {
      let res = [];
      if (this.localMode) {
        const left = S.library.filter(t => !this.played.has(t.id));
        if (!left.length) { for (const t of S.library) { this.played.delete(t.id); this.playedKeys.delete(A.songKey(t)); } }
        this.pool = S.library.filter(t => !this.queue.some(q => q.track.id === t.id)).map(t => Object.assign(t, { _g: 'local' }));
        this.lastFetch = Date.now(); return;
      }
      if (S.prefs.youtube) {
        const keys = this.crateKeys();
        const jobs = keys.map(k => S.crate(k).then(r => r.map(t => ({ ...t, _g: k }))));
        if (this.seedArtist && !this._artistDug) { this._artistDug = true; jobs.push(S.searchYouTube(this.seedArtist, 15).then(r => r.map(t => ({ ...t, _g: keys[0] })))); }
        res = (await Promise.all(jobs)).flat();
        if (!res.length && S.status.lastError && S.status.lastError !== 'playback' && Date.now() - (this._ytNote || 0) > 300000 && (this._ytNote = Date.now())) this.log('sys', S.status.lastError === 'quota' ? 'YouTube search is resting for today (free daily limit). Playing from Audius instead.' : 'YouTube did not answer. Playing from Audius for now.');
      }
      if (res.length < 8) res = res.concat(await this.audiusDig());
      const seen = new Set(this.pool.map(t => t.id)), skeys = new Set(this.pool.map(t => A.songKey(t)));
      for (const t of res) {
        const k = A.songKey(t);
        if (seen.has(t.id) || this.played.has(t.id) || skeys.has(k) || this.playedKeys.has(k)) continue;
        if (t.source === 'audius') {
          const g = GENRES[t._g];
          if (g && t.tagBpm && ![t.tagBpm, t.tagBpm * 2, t.tagBpm / 2].some(b => b >= g.bpm[0] - 6 && b <= g.bpm[1] + 6)) continue;
        }
        if (/\b(podcast|interview|episode|full album|dj mix|mixtape|live set|nonstop|non-stop)\b/i.test(t.title)) continue;
        skeys.add(k); seen.add(t.id); this.pool.push(t);
      }
      this.lastFetch = Date.now();
    })().finally(() => { this.fetching = null; });
    return this.fetching;
  }

  async audiusDig() {
    const keys = this.genreMix || [this.genre];
    const jobs = [];
    for (const k of keys) {
      const g = GENRES[k]; if (!g) continue;
      for (const tg of g.trend) jobs.push(A.trending(tg, { limit: 50, time: rand(['week', 'month', 'allTime']) }).then(r => r.map(t => ({ ...t, _g: k }))).catch(() => []));
      for (const q of shuffle([...g.q]).slice(0, 3)) jobs.push(A.searchTracks(q, { limit: 40, offset: rand([0, 0, 20]) }).then(r => r.map(t => ({ ...t, _g: k }))).catch(() => []));
    }
    return (await Promise.all(jobs)).flat();
  }

  score(t, ref) {
    const recent = this.history.slice(-4).map(h => (h.artist || '').toLowerCase());
    if (t.source === 'youtube' || t.source === 'local') {
      let s = 0;
      const ck = this.crateKeys(); if (t._g === ck[0]) s += 1.8; else if (ck.includes(t._g)) s += 0.8;
      s -= Math.abs((t._info || quickGuess(t)).energy - this.energy) * 2;
      s += Math.log10(1 + (t.views || 0)) * 0.25;
      if (t.kind === 'audio') s += 0.6;
      if (recent.includes((t.artist || '').toLowerCase())) s -= 3;
      if (this.seedArtist && S.norm(t.artist).includes(S.norm(this.seedArtist))) s += this.history.length < 4 ? 1.2 : 0.4;
      return s + Math.random() * 2.5;
    }
    const info = t._info || quickGuess(t);
    let s = 0;
    const refBpm = ref && ref.bpm ? ref.bpm + this.bpmBias : null;
    if (refBpm) s -= bpmDistance(info.bpm, refBpm) / 5;
    s -= Math.abs(info.energy - this.energy) * 4;
    if (ref && ref.key && t.key) s -= keyDistance(ref.key, t.key) * 0.35;
    const keys = this.genreMix || [this.genre];
    if (keys.includes(t._g)) s += 1.5;
    const hay = t.title + ' ' + t.artist + ' ' + t.tags + ' ' + t.genre;
    if (keys.some(k => GENRES[k] && GENRES[k].kw && GENRES[k].kw.test(hay))) s += 1.8;
    if (FAR_GENRES.test(t.genre)) s -= 2.5;
    if (/remaster|karaoke|cover\b|tutorial|sample pack|loop kit/i.test(t.title)) s -= 1.5;
    s += Math.log10(1 + t.plays) * 0.45;
    if (recent.includes((t.artist || '').toLowerCase())) s -= 2.5;
    const instr = /type beat|instrumental|\bbeat\b|riddim|prod\b/i.test(t.title);
    if (this.vocalPref > 0 && instr) s -= 3; if (this.vocalPref < 0) s += instr ? 2 : -0.5; if (this.vocalPref === 0 && instr) s -= 0.8;
    return s + Math.random() * 0.8;
  }

  pickNext(ref) {
    const inQ = new Set(this.queue.map(q => q.track.id)), inQK = new Set(this.queue.map(q => A.songKey(q.track)));
    const cur = this.A && this.A.track;
    const cands = this.pool.filter(t => !this.played.has(t.id) && !inQ.has(t.id) && !inQK.has(A.songKey(t)) && !this.playedKeys.has(A.songKey(t)) && (!cur || cur.id !== t.id));
    if (!cands.length) return null;
    const r = ref || (this.A && this.A.info && this.A.info.bpm ? { bpm: this.A.info.bpm, key: this.A.track && this.A.track.key } : null);
    const scored = cands.map(t => [this.score(t, r), t]).sort((a, b) => b[0] - a[0]);
    return scored[0][1];
  }

  async fillQueue() {
    if (this._filling || !this.running) return; this._filling = true;
    try {
      if (this.pool.filter(t => !this.played.has(t.id)).length < 8) await this.refillPool(true);
      while (this.queue.length < 4) {
        const last = this.queue.length ? this.queue[this.queue.length - 1] : null;
        const li = last ? (last.info || quickGuess(last.track)) : null;
        const ref = li && li.bpm ? { bpm: li.bpm, key: last.track.key } : null;
        const t = this.pickNext(ref);
        if (!t) break;
        this.queue.push({ track: t });
      }
      this.emit('queue');
      for (const q of this.queue.slice(0, 3)) if (!q.info) { q.info = await analyzeTrack(q.track); q.track._info = q.info; this.emit('queue'); }
    } finally { this._filling = false; }
  }

  // re-pick unpinned upcoming tracks after the vibe changes
  async rethink(say) {
    this.queue = this.queue.filter(q => q.pinned);
    const keys = this.crateKeys(), gks = this.genreMix || [this.genre];
    this.pool = this.pool.filter(t => keys.includes(t._g) || gks.includes(t._g));
    if (this.B.track && !this.trans && (!this.queue[0] || this.B.track.id !== this.queue[0].track.id)) this.B.stop();
    await this.refillPool(true);
    await this.fillQueue();
    if (say && this.queue.length) this.log('sys', 'Up next now: ' + this.queue.slice(0, 3).map(q => q.track.title).join(' · '));
  }

  async orderForFlow(tracks, keepFirst = true) {
    const infos = await Promise.all(tracks.map(t => analyzeTrack(t).then(i => { t._info = i; return t; })));
    if (infos.length <= 2) return infos;
    const left = [...infos];
    const out = [keepFirst ? left.shift() : left.sort((a, b) => a._info.energy - b._info.energy).shift()];
    while (left.length) {
      const prev = out[out.length - 1];
      left.sort((a, b) => cost(prev, a) - cost(prev, b));
      out.push(left.shift());
    }
    return out;
    function cost(p, n) { return bpmDistance(p._info.bpm, n._info.bpm) / 4 + keyDistance(p.key, n.key) * 0.8 + Math.abs(p._info.energy - n._info.energy) * 2; }
  }

  // ---------- the mix ----------
  loop() {
    const step = () => {
      try { this.tick(); } catch (e) { console.warn('tick', e); }
      this.emit('tick');
    };
    setInterval(step, 120);
  }

  tick() {
    const e = this.engine; if (!e || !this.running) return;
    const a = this.A;
    for (const d of this.dk) if (d.playing && d.dur) {
      const i = Math.min(159, Math.floor(d.t / d.dur * 160)); d.livePeaks[i] = Math.max(d.livePeaks[i], Math.min(1, d.level() * 4));
    }
    if (e.webaudio && a.kind === 'audio' && a.playing) e.checkSilentGraph(a);
    if (this.trans) { this.runTransition(); return; }
    if (this.endAt && Date.now() > this.endAt && !this._ending) { this.wrapUp(); return; }
    if (this.paused || this.manual || !a.track) return;
    if (!a.playing && a.el.ended) { this.forceNext('ended'); return; }
    const dur = a.dur; if (!dur) return;
    let blendSec, startAt;
    if (a.kind === 'yt' || !a.info || !a.info.bpm) {
      blendSec = this.fadeSeconds();
      const pad = a.kind === 'yt' ? (a.track.kind === 'video' ? 14 : 5) : 6; // music videos often end on a skit
      startAt = Math.max(dur * 0.5, dur - pad - blendSec);
    } else {
      const spb = 60 / a.info.bpm;
      blendSec = this.blendBars * 4 * spb / (a.el.playbackRate || 1);
      startAt = Math.max(dur * 0.45, dur - 7 - blendSec);
    }
    this.nextAt = startAt;
    if (a.t > startAt - 35 && !this.B.track && !this._loadingB) this.prepareNext();
    if (a.kind !== 'yt' && a.t > dur * 0.6) {
      if (a.level() < 0.002) { this._dry = (this._dry || 0) + 1; if (this._dry > 12 && this.B.track) { this._dry = 0; this.beginTransition({ style: 'echo', now: true }); return; } } else this._dry = 0;
    }
    if (a.t >= startAt && this.B.track && this.B.el.readyState >= 2) this.beginTransition({});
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
        if (q.track.source === 'youtube') await this.ytFailed();
        this.fillQueue(); return;
      }
      if (d.kind === 'yt') this._ytFails = 0;
      if (d.kind !== 'yt' && q.info.bpm) {
        d.cueAt = Math.max(q.info.firstBeat || 0, (q.info.audioStart || 0));
        const spb = 60 / q.info.bpm;
        while (d.cueAt < (q.info.audioStart || 0) - 0.02) d.cueAt += spb * 4;
      } else d.cueAt = q.info.audioStart || 0;
      try { d.el.currentTime = d.cueAt; } catch (e) {}
      this.emit('deck');
      if (gemini.on && this.persona.talk > 0) geminiBanter(`introducing the next song "${q.track.title}" by ${q.track.artist}`).then(l => { if (l) q.banter = l; });
    } finally { this._loadingB = false; }
  }

  chooseStyle(out, inc) {
    if (this.nextStyle) { const s = this.nextStyle; this.nextStyle = null; return s; }
    const bd = bpmDistance(out.bpm, inc.bpm);
    if (bd > 9) return Math.random() < 0.6 ? 'echo' : 'filter';
    const r = Math.random();
    return r < 0.62 ? 'blend' : r < 0.85 ? 'filter' : 'echo';
  }

  async beginTransition({ style, now }) {
    if (this.trans || this._beginning) return;
    this._beginning = true;
    try {
      let q = this.queue[0];
      if (!this.B.track || !q || this.B.track.id !== q.track.id) { await this.prepareNext(); q = this.queue[0]; if (!this.B.track || !q || this.B.track.id !== q.track.id) return; }
      const a = this.A, b = this.B;
      const oi = a.info || {}, ii = b.info || {};
      const fade = this.isFade(a, b);
      if (fade) { this.nextStyle = null; style = 'fade'; } else style = style && style !== 'fade' ? style : this.chooseStyle(oi, ii);
      let rate = 1, synced = false, spb = 1, wait = 0.15, beats;
      if (!fade) {
        for (const f of [1, 2, 0.5]) { const r = (oi.bpm * (a.el.playbackRate || 1)) / (ii.bpm * f); if (Math.abs(1 - r) <= 0.08) { rate = r; break; } }
        synced = rate !== 1 || Math.abs(oi.bpm - ii.bpm) < 0.6;
        spb = 60 / (oi.bpm * (a.el.playbackRate || 1));
        const ph = a.beatPhase(); const grid = now ? 4 : 8;
        wait = (Math.ceil((ph + 0.6) / grid) * grid - ph) * spb;
        beats = style === 'echo' ? 8 : (now ? 8 : this.blendBars * 4);
      } else {
        // land the fade on the outgoing song's bar line when we know its beat (songs from the phone, Audius)
        if (a.kind !== 'yt' && oi.bpm && a.playing) { const s0 = 60 / (oi.bpm * (a.el.playbackRate || 1)); const ph = a.beatPhase(); wait = (Math.ceil((ph + 0.3) / 4) * 4 - ph) * s0; }
        beats = this.fadeSeconds(now);
      }
      this.trans = { style, rate, synced, beats, startIn: wait, startedAt: null, t0: performance.now(), spb, progress: 0, q };
      this.queue.shift(); this.emit('queue');
      b.el.playbackRate = rate;
      this.log('sys', fade ? `Fading into "${b.track.title}"` : `${style === 'blend' ? 'EQ blend' : style === 'filter' ? 'Filter sweep' : 'Echo out'} into "${b.track.title}" · ${Math.round(oi.bpm)}→${Math.round(ii.bpm)} BPM${synced ? ', beat-matched' : ''}`);
      const D = beats * spb;
      const talk = this.persona.wantsToTalk() || q.banter;
      if (talk) {
        const hi = (ii.energy || 0.6) > (oi.energy || 0.6) + 0.1;
        const line = q.banter || (Math.random() < 0.65 ? this.persona.line('intro', b.track) : this.persona.line(hi ? 'hype' : 'calm'));
        setTimeout(() => this.say(line), Math.max(0, (wait + D * 0.5) * 1000));
      }
      if (this.engine.webaudio && (ii.energy || 0) > 0.68 && Math.random() < 0.3) setTimeout(() => this.engine.riser(Math.min(5, Math.max(2, D * 0.5))), Math.max(0, wait * 1000));
      if (this.engine.webaudio && (ii.energy || 0) > 0.72 && Math.random() < 0.25) setTimeout(() => this.engine.airHorn(), (wait + D * 0.55) * 1000);
      const lead = b.kind === 'yt' ? 0.35 : 0.06; // YouTube needs a moment to start
      setTimeout(async () => {
        if (!this.trans || this.trans.q !== q) return;
        try { b.el.currentTime = b.cueAt || 0; } catch (e) {}
        if (fade) { if (b.kind === 'yt') b.setGain(0, 0, 0); else if (this.engine.webaudio) b.setGain(0, 0, 0.01); else b.el.volume = 0; }
        await b.el.play().catch(() => {});
        this.trans.startedAt = performance.now();
        if (!fade) this.automate();
        this.markPlayed(b.track);
        this.emit('deck');
      }, Math.max(0, (wait - lead) * 1000));
    } finally { this._beginning = false; }
  }

  automate() {
    const e = this.engine, a = this.A, b = this.B, T = this.trans; if (!e.webaudio) return;
    const ctx = e.ctx, t0 = ctx.currentTime, D = T.beats * T.spb, spb = T.spb;
    const ramp = (p, pts) => { p.cancelScheduledValues(t0); p.setValueAtTime(p.value, t0); for (const [t, v, exp] of pts) exp ? p.exponentialRampToValueAtTime(Math.max(0.0001, v), t0 + t) : p.linearRampToValueAtTime(v, t0 + t); };
    const LOWCUT = -26;
    b.low.gain.setValueAtTime(LOWCUT, t0); b.fader.gain.setValueAtTime(0, t0);
    if (T.style === 'blend') {
      ramp(b.fader.gain, [[D * 0.35, 0.85], [D * 0.5, 1]]);
      ramp(b.low.gain, [[D * 0.5 - spb * 0.01, LOWCUT], [D * 0.5 + spb, 0]]);
      ramp(a.low.gain, [[D * 0.5 - spb * 0.01, 0], [D * 0.5 + spb, LOWCUT]]);
      ramp(a.high.gain, [[D * 0.6, 0], [D, -10]]);
      ramp(a.fader.gain, [[D * 0.55, 1], [D * 0.9, 0.35], [D, 0]]);
    } else if (T.style === 'filter') {
      ramp(b.fader.gain, [[D * 0.4, 1]]);
      ramp(b.low.gain, [[D * 0.5 - 0.01, LOWCUT], [D * 0.5 + spb * 0.5, 0]]);
      ramp(a.hp.frequency, [[D * 0.1, 30, true], [D * 0.85, 1400, true]]);
      ramp(a.fader.gain, [[D * 0.6, 1], [D, 0]]);
    } else {
      e.setEchoTime(a.info.bpm * (a.el.playbackRate || 1));
      e.fb.gain.cancelScheduledValues(t0); e.fb.gain.setValueAtTime(0.5, t0); e.fb.gain.setValueAtTime(0.5, t0 + spb * 4); e.fb.gain.linearRampToValueAtTime(0, t0 + spb * 14);
      ramp(a.send.gain, [[spb * 0.9, 0], [spb, 0.9], [spb * 2, 0.9], [spb * 2.2, 0]]);
      ramp(a.fader.gain, [[spb * 1.9, 1], [spb * 2.1, 0]]);
      ramp(b.fader.gain, [[spb * 0.1, 0.5], [spb * 2, 1]]);
      ramp(b.low.gain, [[spb * 1.95, LOWCUT], [spb * 2.05, 0]]);
    }
    if (this.bassDb) b.low.gain.setValueAtTime(this.bassDb, t0 + D + 0.05);
  }

  runTransition() {
    const T = this.trans, a = this.A, b = this.B;
    if (!T.startedAt) return;
    const el = (performance.now() - T.startedAt) / 1000;
    const D = T.beats * T.spb; T.progress = clamp(el / D, 0, 1);
    if (T.style === 'fade' || !this.engine.webaudio) { // equal-power volume crossfade
      const p = T.progress; this.setVol(a, Math.cos(p * Math.PI / 2)); this.setVol(b, Math.sin(p * Math.PI / 2));
    }
    if (T.synced && a.playing && b.playing && el > 0.3 && a.info && b.info) {
      if (!T._lastNudge || performance.now() - T._lastNudge > 250) {
        T._lastNudge = performance.now();
        const ratio = b.info.bpm * T.rate / (a.info.bpm * (a.el.playbackRate || 1));
        const mult = Math.abs(ratio - 2) < 0.1 ? 2 : Math.abs(ratio - 0.5) < 0.05 ? 0.5 : 1;
        let diff = a.beatPhase() * mult - b.beatPhase();
        diff = diff - Math.round(diff);
        b.el.playbackRate = clamp(T.rate * (1 + clamp(diff * 0.12, -0.03, 0.03)), 0.5, 2);
      }
    }
    if (el >= D + 0.2) this.finishTransition();
  }

  finishTransition() {
    const a = this.A;
    a.resetEq(); a.stop();
    this.cur = 1 - this.cur; this.trans = null;
    const d = this.A;
    if (d.kind !== 'yt') {
      const from = d.el.playbackRate, t0 = performance.now();
      if (Math.abs(from - 1) > 0.002) {
        const iv = setInterval(() => { const p = Math.min(1, (performance.now() - t0) / 20000); if (this.trans || this.A !== d) { clearInterval(iv); return; } d.el.playbackRate = from + (1 - from) * p; if (p >= 1) clearInterval(iv); }, 250);
      }
      if (this.engine.webaudio && d.info && d.info.bpm) this.engine.setEchoTime(d.info.bpm);
    }
    this.setVol(d, 1);
    this.emit('deck'); this.fillQueue();
  }

  async forceNext() {
    if (this.trans) return;
    if (!this.B.track) await this.prepareNext();
    if (this.B.track) this.beginTransition({ style: 'echo', now: true });
    else if (!this.queue.length) { await this.fillQueue(); if (this.queue.length) { await this.prepareNext(); if (this.B.track) this.beginTransition({ style: 'echo', now: true }); } }
  }

  async transitionTo(item, { style = 'echo', now = true } = {}) {
    item.info = item.info || await analyzeTrack(item.track); item.track._info = item.info;
    this.queue.unshift(item);
    if (this.B.track && this.B.track.id !== item.track.id && !this.trans) this.B.stop();
    if (this.trans) { this.emit('queue'); return; }
    await this.prepareNext();
    this.nextStyle = style;
    this.beginTransition({ style, now });
  }

  // after a vibe change, bring the next song in within a few seconds instead of waiting for this one to end
  async soon() {
    const a = this.A; if (!a || !a.track || this.trans || (a.dur - a.t) < 40) return;
    await this.prepareNext();
    if (!this.trans && this.B.track) this.beginTransition({ now: true });
  }

  ytError(deck, why) {
    if (deck !== this.A || !deck.track || this.trans) return;
    this.log('sys', `YouTube stopped "${deck.track.title}" (${why}). Moving on.`);
    this.ytFailed().then(() => this.forceNext());
  }

  // Several YouTube songs refused in a row: YouTube is blocking this connection for now
  // (it can ask for a bot check). Switch to Audius and phone songs instead of stalling.
  async ytFailed() {
    this._ytFails = (this._ytFails || 0) + 1;
    if (this._ytFails < 3 || !S.youTubeOn()) return;
    S.pauseYouTube();
    this.say('YouTube is not letting me play here right now, so I am switching to Audius. Request a song again in a few minutes.', { force: true });
    this.queue = this.queue.filter(q => q.track.source !== 'youtube');
    this.pool = this.pool.filter(t => t.source !== 'youtube');
    if (this.B.track && this.B.kind === 'yt' && !this.trans) this.B.stop();
    this.emit('queue');
    await this.refillPool(true);
  }

  vol() { return this.engine.volume ?? 0.9; }

  fallback() {
    if (!this.engine.webaudio) return;
    this.log('sys', 'This browser blocked audio processing, so I switched to simple volume fades.');
    const e = this.engine; e.webaudio = false;
    const old = e.decks; e.decks = [new Deck(e, 'A'), new Deck(e, 'B')];
    old.forEach((d, i) => {
      this.slots[i].audio = e.decks[i];
      if (this.dk[i] === d) {
        this.dk[i] = e.decks[i];
        if (d.track && d.playing) { const nd = e.decks[i]; nd.load(d.track, d.info).then(() => { try { nd.el.currentTime = d.t; } catch (x) {} nd.el.volume = this.vol(); nd.el.play(); }); }
      }
      d.el.pause();
    });
    this.trans = null;
  }

  stop(quiet) {
    this.session++; this.running = false; this.paused = false; this.trans = null; this.endAt = 0; this._ending = false;
    if (this.dk) for (const d of this.dk) if (d.track) { d.resetEq(); d.stop(); }
    this.queue = []; this.pool = [];
    this.emit('queue'); this.emit('deck'); this.emit('stopped');
    if (!quiet) this.log('sys', 'Set ended.');
  }

  wrapUp() {
    this._ending = true;
    this.say("That's time. DJ Ski signing off. Thank you for vibing with me.", { force: true });
    const d = this.A; if (d && d.track) { if (d.kind === 'yt') d.setGain(0, 2, 6); else d.setGain(0, 2, 6); }
    setTimeout(() => this.stop(true), 8500);
  }

  // ---------- commands ----------
  async handle(intents, raw) {
    this.ensureEngine();
    const P = this.persona; let acked = false;
    const ack = (text, force = true) => { acked = true; this.say(text, { force }); };
    const yt = this.A && this.A.kind === 'yt';
    for (const it of intents) {
      switch (it.type) {
        case 'skip': ack(P.line('skip')); this.nextStyle = 'echo'; await this.forceNext('skip'); break;
        case 'stop': ack(rand(['That is the set. Thank you!', 'DJ Ski out. Till next time.'])); this.stop(); break;
        case 'minutes': this.endAt = Date.now() + it.minutes * 60000; this._ending = false; ack(`Got it. I will play for ${it.minutes >= 60 && it.minutes % 60 === 0 ? (it.minutes / 60) + (it.minutes === 60 ? ' hour' : ' hours') : it.minutes + ' minutes'}, then wrap up.`); break;
        case 'runback': {
          const d = this.A; if (!d.track) break;
          ack(P.line('runback'));
          if (this.engine.webaudio) this.engine.rewindFx();
          if (d.kind === 'yt') { d.setGain(0, 0, 0.5); setTimeout(() => { d.el.currentTime = d.info?.audioStart || 0; d.setGain(1, 0, 0.4); }, 650); }
          else {
            if (this.engine.webaudio) { const t0 = this.engine.ctx.currentTime; d.fader.gain.setValueAtTime(d.fader.gain.value, t0); d.fader.gain.linearRampToValueAtTime(0, t0 + 0.6); d.fader.gain.setValueAtTime(0, t0 + 0.75); d.fader.gain.linearRampToValueAtTime(1, t0 + 0.9); }
            setTimeout(() => { try { d.el.currentTime = Math.max(0, d.info?.audioStart || 0); } catch (e) {} if (!this.engine.webaudio) d.el.volume = this.vol(); }, 720);
          }
          if (this.engine.webaudio) this.engine.airHorn(); break;
        }
        case 'pause': this.pause(true); this.log('dj', 'Paused. Say resume when you are ready.'); acked = true; break;
        case 'resume': this.pause(false); ack(P.line('ack')); break;
        case 'genre':
          this.genre = it.genre; this.genreMix = null; this.crates = null; this.localMode = false; this.energy = (this.energy + GENRES[it.genre].energy) / 2; this.bpmBias = 0;
          ack(P.fill(rand(['Switching to {genre}. Give me one blend.', '{genre} coming up. Watch this mix.', 'You want {genre}? I get you.']), { genre: GENRES[it.genre].label }));
          await this.rethink(true); this.soon(); break;
        case 'mood': { const m = MOODS[it.mood]; this.genreMix = m.genres; this.genre = m.genres[0]; this.energy = m.energy; this.crates = m.crates || null; this.localMode = false; ack(P.line('ack') + ' ' + m.label + ' mode.'); await this.rethink(true); this.soon(); break; }
        case 'surprise': this.genreMix = shuffle(['afrobeats', 'amapiano', 'afrohouse', 'dancehall', 'owambe', 'rnb', 'hiphop']).slice(0, 3); this.genre = this.genreMix[0]; this.crates = null; ack('Trust me on this one. ' + this.genreLabel() + '.'); await this.rethink(true); this.soon(); break;
        case 'energy': {
          const d = it.delta || 0; this.energy = clamp(this.energy + d, 0.05, 1); this.bpmBias = clamp(this.bpmBias + (d > 0 ? 4 : -5), -20, 20);
          if (!this.localMode) this.crates = d > 0 ? ['hype', S.CRATE_FOR[this.genre] || 'afrobeats'] : ['chill', 'rnb'];
          ack(d > 0 ? P.line('hype') : P.line('calm'));
          if (d > 0 && this.engine.webaudio && Math.random() < 0.5) this.engine.airHorn();
          await this.rethink(false); this.soon();
          this.log('sys', `${d > 0 ? 'Harder' : 'Chiller'} songs coming. Next: ${this.queue[0] ? this.queue[0].track.title : '...'}`);
          break;
        }
        case 'hypeme': { if (this.engine.webaudio) this.engine.airHorn(); ack(P.line('hype') + ' ' + P.line('hype')); break; }
        case 'queue': {
          this.log('sys', `Looking for "${it.query}"...`);
          const res = await S.findSong(it.query);
          if (!res) { ack(P.fill(rand(LINESNF), { q: it.query })); break; }
          const t = res.track;
          if (res.artist) { this.seedArtist = t.artist; this._artistDug = false; }
          const extra = res.artist ? res.more.slice(0, 2).map(x => ({ track: x, pinned: true })) : [];
          if (it.now) { ack(`Bringing in ${t.title} by ${t.artist} now.`); this.queue = extra.concat(this.queue); await this.transitionTo({ track: t, pinned: true }, { style: 'echo' }); }
          else {
            const info = await analyzeTrack(t); t._info = info;
            if (this.B.track && !this.trans) this.B.stop();
            this.queue.unshift({ track: t, info, pinned: true }, ...extra); this.emit('queue');
            ack(P.line('queued', t));
          }
          break;
        }
        case 'playlist': {
          this.log('sys', `Looking for a "${it.query}" playlist...`);
          const pls = await S.searchPlaylists(it.query);
          const p = pls[0]; if (!p) { ack(`I could not find a playlist called ${it.query}.`); break; }
          const tracks = await S.playlistTracks(p.id);
          acked = true; await this.start({ type: 'playlist', tracks, name: p.name }); break;
        }
        case 'set': await this.mixThese(it.songs); acked = true; break;
        case 'local': this.emit('pickfiles'); acked = true; break;
        case 'bassdrop': {
          const d = this.A; if (yt || !this.engine.webaudio || !d.track) { ack(yt ? 'Bass tricks work on songs from your phone and Audius. YouTube songs only get smooth fades.' : 'Bass drop needs audio processing, which this browser blocked.'); break; }
          ack(rand(['Drop am!', 'Hold on... drop!', 'Wait for it.']), true);
          const spb = 60 / (d.info.bpm * (d.el.playbackRate || 1)); const ph = d.beatPhase(); const toBar = (Math.ceil(ph / 4) * 4 - ph) * spb;
          const t0 = this.engine.ctx.currentTime + toBar;
          d.low.gain.cancelScheduledValues(t0); d.low.gain.setValueAtTime(-30, t0); d.low.gain.setValueAtTime(-30, t0 + spb * 7.9); d.low.gain.linearRampToValueAtTime(this.bassDb + 3, t0 + spb * 8);
          this.engine.riser(spb * 8); setTimeout(() => this.engine.impact(), (toBar + spb * 8) * 1000);
          break;
        }
        case 'bass': if (yt) { ack('Bass control works on songs from your phone and Audius. YouTube songs play as they are.'); break; } this.bassDb = clamp(this.bassDb + it.delta, -18, 8); if (this.engine.webaudio) for (const d of this.engine.decks) d.low.gain.setTargetAtTime(this.bassDb, this.engine.ctx.currentTime, 0.2); ack(it.delta > 0 ? 'More bass. Feel am for chest.' : 'Bass down.'); break;
        case 'vocals': this.vocalPref = it.pref; if (!yt && this.engine.webaudio && this.A.mid) this.A.mid.gain.setTargetAtTime(it.pref > 0 ? 3 : -2, this.engine.ctx.currentTime, 0.3); ack(it.pref > 0 ? 'More vocals coming. Sing along.' : 'Beats only. Let the drums talk.'); await this.rethink(false); break;
        case 'volume': { const v = it.set != null ? it.set : this.vol() + it.delta; this.engine.setVolume(v); for (const s of this.slots) s.yt.apply(); if (!this.engine.webaudio && this.A.kind === 'audio') this.A.el.volume = clamp(v, 0, 1); ack(it.delta > 0 ? P.line('louder') : P.line('quieter')); this.emit('volume', v); break; }
        case 'blend': this.blendBars = it.bars > 0 ? Math.min(32, this.blendBars * 2) : Math.max(4, this.blendBars / 2); ack(it.bars > 0 ? 'Longer mixes from now.' : 'Quicker mixes from now.'); this.emit('settings'); break;
        case 'style': this.nextStyle = it.style; ack(yt ? 'Next one comes in with a smooth fade.' : `Next transition: ${it.style === 'echo' ? 'echo out' : it.style === 'filter' ? 'filter sweep' : 'EQ blend'}.`); break;
        case 'horn': if (this.engine.webaudio) this.engine.airHorn(); acked = true; break;
        case 'riser': if (this.engine.webaudio) this.engine.riser(4); acked = true; break;
        case 'shoutout': { const l = P.line(it.birthday ? 'birthday' : 'shout', { name: it.name }); if (this.engine.webaudio) this.engine.airHorn(); let line = l; if (gemini.on) { const g = await geminiBanter(`shout out to ${it.name}${it.birthday ? ' on their birthday' : ''}, include the name`); if (g && g.toLowerCase().includes(it.name.toLowerCase().split(' ')[0])) line = g; } ack(line); break; }
        case 'whatsplaying': { const t = this.A.track; ack(t ? `This is ${t.title} by ${t.artist}.` : 'Nothing is playing yet.'); break; }
        case 'talk': this.persona.talk = it.level; this.log('dj', it.level === 0 ? 'Mic off. I will just mix.' : 'Mic on. Let us talk.'); if (it.level) this.persona.speak('Mic on.', { force: true }); acked = true; this.emit('settings'); break;
      }
    }
    if (!acked && !intents.length) this.log('dj', `I did not catch that. Try "play Rema next", "harder", "switch to amapiano", "skip", or "shout out Tunde".`);
  }

  async mixThese(songs) {
    this.ensureEngine(); this.running = true;
    this.log('sys', `Finding ${songs.length} songs...`);
    const res = await Promise.all(songs.map(s => S.findSong(s).catch(() => null)));
    const found = [], missing = [];
    res.forEach((r, i) => { if (r) found.push(r.track); else missing.push(songs[i]); });
    if (missing.length) this.log('dj', `Could not find: ${missing.join(', ')}.`);
    if (!found.length) { this.say('I could not find any of those. Check the spellings.', { force: true }); return; }
    const lastArtist = res.filter(Boolean).slice(-1)[0];
    if (lastArtist && lastArtist.artist) { this.seedArtist = lastArtist.track.artist; this._artistDug = false; }
    if (!this.A.track) { const ok = await this.start({ type: 'list', tracks: found }); if (lastArtist && lastArtist.artist) this.seedArtist = lastArtist.track.artist; return ok; }
    this.queue = found.map(t => ({ track: t, pinned: true })).concat(this.queue.filter(q => !q.pinned));
    if (this.B.track && !this.trans) this.B.stop();
    this.emit('queue');
    this.say(this.persona.line('set', { n: found.length }), { force: true });
    this.nextStyle = 'filter';
    await this.prepareNext(); this.beginTransition({ now: true });
  }

  pause(on) {
    this.paused = on;
    for (const d of this.dk) if (d.track) { if (on) d.el.pause(); else if (d === this.A || this.trans) d.el.play().catch(() => {}); }
    this.emit('deck');
  }

  // queue editing from the UI
  moveQueue(i, dir) { const j = i + dir; if (j < 0 || j >= this.queue.length) return; [this.queue[i], this.queue[j]] = [this.queue[j], this.queue[i]]; this.queue[j].pinned = true; this.onQueueEdit(); }
  removeQueue(i) { const [q] = this.queue.splice(i, 1); if (q) this.played.add(q.track.id); this.onQueueEdit(); this.fillQueue(); }
  onQueueEdit() { if (this.B.track && !this.trans && (!this.queue[0] || this.B.track.id !== this.queue[0].track.id)) this.B.stop(); this.emit('queue'); }
}

// Rough genre for a song from its title and artist (YouTube has no genre field).
export function guessGenre(t) {
  if (t.source === 'audius') return genreFromAudius(t.genre);
  const hay = `${t.title} ${t.artist} ${t.genre || ''}`;
  for (const k of ['amapiano', 'afrohouse', 'owambe', 'dancehall', 'rnb', 'hiphop', 'afrobeats']) if (GENRES[k].kw.test(hay)) return k;
  return 'afrobeats';
}
const LINESNF = ['I could not find {q}. Try the artist name too.', 'No luck on {q}. Give me another spelling.'];
