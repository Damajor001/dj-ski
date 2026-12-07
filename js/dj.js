// The DJ brain: builds an endless set, picks the next track, plans and performs beat-aligned blends.
import * as A from './audius.js';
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
    this.persona.onDuck = on => this.engine && this.engine.duckFor(on);
  }
  get A() { return this.engine ? this.engine.decks[this.cur] : null; }
  get B() { return this.engine ? this.engine.decks[1 - this.cur] : null; }
  log(who, text) { this.emit('log', { who, text, at: Date.now() }); }
  say(text, opts) { this.log('dj', text); this.persona.speak(text, opts); }
  status() {
    return { cur: this.cur, decks: this.engine ? this.engine.decks.map(d => ({ track: d.track, info: d.info, t: d.t, dur: d.dur, rate: d.el.playbackRate, playing: d.playing, gain: this.engine.webaudio ? d.fader.gain.value : d.el.volume, peaks: d.livePeaks })) : [], queue: this.queue, trans: this.trans && { style: this.trans.style, progress: this.trans.progress || 0 }, energy: this.energy, genre: this.genre, blendBars: this.blendBars, manual: this.manual, xf: this.xf, paused: this.paused, level: this.engine ? this.engine.level() : 0, webaudio: this.engine && this.engine.webaudio };
  }

  ensureEngine() {
    if (!this.engine) {
      this.engine = new Engine();
      this.engine.onFallback = () => this.fallback();
      this.loop();
    }
    this.engine.resume();
  }

  // ---------- starting points ----------
  async start(seed) {
    this.ensureEngine();
    this.running = true; this.paused = false;
    this.queue = []; this.pool = [];
    let first = null;
    if (seed.type === 'genre') { this.genre = seed.genre; this.genreMix = null; this.energy = GENRES[seed.genre].energy; }
    if (seed.type === 'mood') { const m = MOODS[seed.mood]; this.genreMix = m.genres; this.genre = m.genres[0]; this.energy = m.energy; }
    if (seed.type === 'surprise') { const ks = Object.keys(GENRES); this.genreMix = shuffle(['afrobeats', 'amapiano', 'afrohouse', 'dancehall', 'hiphop', ...ks]).slice(0, 3); this.genre = this.genreMix[0]; this.energy = 0.7; }
    if (seed.type === 'track') { first = seed.track; this.genre = genreFromAudius(first.genre); this.genreMix = null; }
    if (seed.type === 'playlist' || seed.type === 'list') {
      const tracks = seed.tracks;
      if (!tracks.length) { this.say('That playlist has no playable tracks on Audius. Pick another one.', { force: true }); return false; }
      this.say(seed.type === 'list' ? this.persona.line('set', { n: tracks.length }) : `Playing ${seed.name}. I will keep the blends smooth.`, { force: true });
      const ordered = await this.orderForFlow(tracks, seed.keepFirst);
      first = ordered.shift();
      this.queue = ordered.map(t => ({ track: t, pinned: true }));
      this.genre = genreFromAudius(first.genre);
    }
    this.emit('queue');
    if (!first) {
      this.log('sys', `Digging for ${this.genreLabel()}...`);
      await this.refillPool(true);
      first = this.pickNext(null);
      if (!first) { this.say('Audius did not give me playable tracks for that. Try another genre or search.', { force: true }); return false; }
    }
    if (this.A.track) await this.transitionTo({ track: first }, { style: 'echo', now: true });
    else await this.playFirst(first);
    this.fillQueue();
    return true;
  }

  genreLabel() { return this.genreMix ? this.genreMix.map(g => GENRES[g].label).join(', ') : GENRES[this.genre].label; }

  async playFirst(track) {
    const info = await analyzeTrack(track);
    const d = this.A;
    const ok = await d.load(track, info);
    if (!ok) { this.log('sys', `Could not load "${track.title}". Trying another.`); this.played.add(track.id); const n = this.pickNext(null); if (n) return this.playFirst(n); return; }
    try { d.el.currentTime = Math.max(0, (info.audioStart || 0) - 0.05); } catch (e) {}
    d.setGain(1, 0, 0.6);
    this.engine.setEchoTime(info.bpm);
    await d.el.play().catch(e => this.log('sys', 'Tap play to start audio: ' + e.message));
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
      const keys = this.genreMix || [this.genre];
      const jobs = [];
      for (const k of keys) {
        const g = GENRES[k];
        for (const tg of g.trend) jobs.push(A.trending(tg, { limit: 50, time: rand(['week', 'month', 'allTime']) }).then(r => r.map(t => ({ ...t, _g: k }))).catch(() => []));
        for (const q of shuffle([...g.q]).slice(0, 3)) jobs.push(A.searchTracks(q, { limit: 40, offset: rand([0, 0, 20]) }).then(r => r.map(t => ({ ...t, _g: k }))).catch(() => []));
      }
      if (this.A && this.A.track && Math.random() < 0.6) jobs.push(A.searchTracks(this.A.track.artist, { limit: 20 }).then(r => r.map(t => ({ ...t, _g: this.genre }))).catch(() => []));
      const res = (await Promise.all(jobs)).flat();
      const seen = new Set(this.pool.map(t => t.id)), skeys = new Set(this.pool.map(t => A.songKey(t)));
      for (const t of res) {
        const k = A.songKey(t);
        if (seen.has(t.id) || this.played.has(t.id) || skeys.has(k) || this.playedKeys.has(k)) continue;
        skeys.add(k);
        const g = GENRES[t._g];
        if (t.tagBpm && ![t.tagBpm, t.tagBpm * 2, t.tagBpm / 2].some(b => b >= g.bpm[0] - 6 && b <= g.bpm[1] + 6)) continue;
        if (/\b(podcast|interview|episode|full album|dj mix|mixtape|live set)\b/i.test(t.title)) continue;
        seen.add(t.id); this.pool.push(t);
      }
      this.lastFetch = Date.now();
    })().finally(() => { this.fetching = null; });
    return this.fetching;
  }

  score(t, ref) {
    const info = t._info || quickGuess(t);
    let s = 0;
    const refBpm = ref ? ref.bpm + this.bpmBias : null;
    if (refBpm) s -= bpmDistance(info.bpm, refBpm) / 5;
    s -= Math.abs(info.energy - this.energy) * 4;
    if (ref && ref.key && t.key) s -= keyDistance(ref.key, t.key) * 0.35;
    const keys = this.genreMix || [this.genre];
    if (keys.includes(t._g)) s += 1.5;
    const hay = t.title + ' ' + t.artist + ' ' + t.tags + ' ' + t.genre;
    if (keys.some(k => GENRES[k].kw && GENRES[k].kw.test(hay))) s += 1.8;
    if (FAR_GENRES.test(t.genre)) s -= 2.5;
    if (/remaster|karaoke|cover\b|tutorial|sample pack|loop kit/i.test(t.title)) s -= 1.5;
    s += Math.log10(1 + t.plays) * 0.45;
    const recent = this.history.slice(-4).map(h => h.artist);
    if (recent.includes(t.artist)) s -= 2.5;
    const instr = /type beat|instrumental|\bbeat\b|riddim|prod\b/i.test(t.title);
    if (this.vocalPref > 0 && instr) s -= 3; if (this.vocalPref < 0) s += instr ? 2 : -0.5; if (this.vocalPref === 0 && instr) s -= 0.8;
    return s + Math.random() * 0.8;
  }

  pickNext(ref) {
    const inQ = new Set(this.queue.map(q => q.track.id)), inQK = new Set(this.queue.map(q => A.songKey(q.track)));
    const cands = this.pool.filter(t => !this.played.has(t.id) && !inQ.has(t.id) && !inQK.has(A.songKey(t)) && !this.playedKeys.has(A.songKey(t)));
    if (!cands.length) return null;
    const r = ref || (this.A && this.A.info ? { bpm: this.A.info.bpm, key: this.A.track.key } : null);
    cands.sort((a, b) => this.score(b, r) - this.score(a, r));
    return cands[0];
  }

  async fillQueue() {
    if (this._filling) return; this._filling = true;
    try {
      if (this.pool.filter(t => !this.played.has(t.id)).length < 12) await this.refillPool(true);
      while (this.queue.length < 4) {
        const last = this.queue.length ? this.queue[this.queue.length - 1] : null;
        const ref = last ? { bpm: (last.info || quickGuess(last.track)).bpm, key: last.track.key } : null;
        const t = this.pickNext(ref);
        if (!t) break;
        this.queue.push({ track: t });
      }
      this.emit('queue');
      // analyze the first few so the mix is planned on real numbers
      for (const q of this.queue.slice(0, 3)) if (!q.info) {
        q.info = await analyzeTrack(q.track); q.track._info = q.info; this.emit('queue');
      }
    } finally { this._filling = false; }
  }

  // re-pick unpinned upcoming tracks after the vibe changes
  async rethink(say) {
    this.queue = this.queue.filter(q => q.pinned);
    this.pool = this.pool.filter(t => (this.genreMix || [this.genre]).includes(t._g));
    await this.refillPool(true);
    await this.fillQueue();
    if (say) this.log('sys', 'Re-dug the crate: ' + this.queue.slice(0, 3).map(q => q.track.title).join(' · '));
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
    // live waveform strip
    for (const d of e.decks) if (d.playing && d.dur) {
      const i = Math.min(159, Math.floor(d.t / d.dur * 160)); d.livePeaks[i] = Math.max(d.livePeaks[i], Math.min(1, d.level() * 4));
    }
    if (e.webaudio && a.playing) e.checkSilentGraph(a);
    if (this.trans) { this.runTransition(); return; }
    if (this.paused || this.manual || !a.track) return;
    if (!a.playing && a.el.ended) { this.forceNext('ended'); return; }
    const dur = a.dur; if (!dur) return;
    const spb = 60 / a.info.bpm;
    const blendSec = this.blendBars * 4 * spb / (a.el.playbackRate || 1);
    const startAt = Math.max(dur * 0.45, dur - 7 - blendSec);
    // preload the next deck ~35 s ahead
    if (a.t > startAt - 35 && this.queue.length && !this.B.track && !this._loadingB) this.prepareNext();
    // track ran dry (long silent outro)
    if (a.t > dur * 0.6) {
      if (a.level() < 0.002) { this._dry = (this._dry || 0) + 1; if (this._dry > 12 && this.B.track) { this._dry = 0; this.beginTransition({ style: 'echo', now: true }); return; } } else this._dry = 0;
    }
    if (a.t >= startAt && this.B.track && this.B.el.readyState >= 2) this.beginTransition({});
  }

  async prepareNext() {
    if (!this.queue.length) await this.fillQueue();
    const q = this.queue[0]; if (!q) return;
    this._loadingB = true;
    try {
      q.info = q.info || await analyzeTrack(q.track); q.track._info = q.info;
      const ok = await this.B.load(q.track, q.info);
      if (!ok || q !== this.queue[0]) { if (!ok) { this.log('sys', `"${q.track.title}" would not load. Pulling another.`); this.queue = this.queue.filter(x => x !== q); this.played.add(q.track.id); this.B.stop(); this.emit('queue'); this.fillQueue(); } return; }
      this.B.cueAt = Math.max(q.info.firstBeat || 0, (q.info.audioStart || 0));
      // move the cue to the first bar line after the music starts
      const spb = 60 / q.info.bpm;
      while (this.B.cueAt < (q.info.audioStart || 0) - 0.02) this.B.cueAt += spb * 4;
      try { this.B.el.currentTime = this.B.cueAt; } catch (e) {}
      this.emit('deck');
      if (gemini.on && this.persona.talk > 0) geminiBanter(`introducing the next song "${q.track.title}" by ${q.track.artist} (${q.track.genre})`).then(l => { if (l) q.banter = l; });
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
    if (this.trans) return;
    const a = this.A, b = this.B; const q = this.queue[0];
    if (!b.track || !q || b.track.id !== q.track.id) { if (!this._loadingB) await this.prepareNext(); if (!this.B.track) return; }
    const oi = a.info, ii = b.info;
    style = style || this.chooseStyle(oi, ii);
    // tempo match within +-8 %, allowing half/double time
    let rate = 1;
    for (const f of [1, 2, 0.5]) { const r = (oi.bpm * (a.el.playbackRate || 1)) / (ii.bpm * f); if (Math.abs(1 - r) <= 0.08) { rate = r; break; } }
    const synced = rate !== 1 || Math.abs(oi.bpm - ii.bpm) < 0.6;
    const spbOut = 60 / (oi.bpm * (a.el.playbackRate || 1));
    // wait for the next phrase line (8 beats; 4 if we are rushing)
    const ph = a.beatPhase(); const grid = now ? 4 : 8;
    let target = Math.ceil((ph + 0.6) / grid) * grid;
    const wait = (target - ph) * spbOut; // seconds of real time
    const beats = style === 'echo' ? 8 : (now ? 8 : this.blendBars * 4);
    this.trans = { style, rate, synced, beats, startIn: wait, startedAt: null, t0: performance.now(), spb: spbOut, progress: 0, q };
    this.queue.shift(); this.emit('queue');
    b.el.playbackRate = rate;
    this.log('sys', `${style === 'blend' ? 'EQ blend' : style === 'filter' ? 'Filter sweep' : 'Echo out'} into "${b.track.title}" · ${Math.round(oi.bpm)}→${Math.round(ii.bpm)} BPM${synced ? ', beat-matched' : ''} · ${beats / 4} bars`);
    // talk / FX before the drop
    const talk = this.persona.wantsToTalk() || q.banter;
    if (talk) {
      const hi = ii.energy > oi.energy + 0.1;
      const line = q.banter || (Math.random() < 0.65 ? this.persona.line('intro', b.track) : this.persona.line(hi ? 'hype' : 'calm'));
      setTimeout(() => this.say(line), Math.max(0, (wait + beats * spbOut * 0.5) * 1000));
    }
    if (ii.energy > 0.68 && Math.random() < 0.35) setTimeout(() => this.engine.riser(Math.min(6, Math.max(2, wait))), Math.max(0, (wait - Math.min(6, wait)) * 1000));
    if (ii.energy > 0.72 && Math.random() < 0.3) setTimeout(() => this.engine.airHorn(), (wait + beats * spbOut * 0.55) * 1000);
    // start the incoming deck on the line
    const lead = 0.06;
    setTimeout(async () => {
      if (!this.trans) return;
      try { b.el.currentTime = b.cueAt || 0; } catch (e) {}
      await b.el.play().catch(() => {});
      this.trans.startedAt = performance.now();
      this.automate();
      this.markPlayed(b.track);
      this.emit('deck');
    }, Math.max(0, (wait - lead) * 1000));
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
    } else { // echo out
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
    const T = this.trans, a = this.A, b = this.B, e = this.engine;
    if (!T.startedAt) return;
    const el = (performance.now() - T.startedAt) / 1000;
    const D = T.beats * T.spb; T.progress = clamp(el / D, 0, 1);
    if (!e.webaudio) { // fallback: volume crossfade
      const p = T.progress; a.el.volume = Math.cos(p * Math.PI / 2) * this.vol(); b.el.volume = Math.sin(p * Math.PI / 2) * this.vol();
    }
    // phase lock the incoming deck to the outgoing one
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
    const T = this.trans, a = this.A, b = this.B;
    a.el.pause(); a.resetEq(); a.setGain(0); a.track = null; a.info = null;
    this.cur = 1 - this.cur; this.trans = null;
    // ease tempo back to the record's own speed over ~20 s
    const d = this.A; const from = d.el.playbackRate, t0 = performance.now();
    if (Math.abs(from - 1) > 0.002) {
      const iv = setInterval(() => { const p = Math.min(1, (performance.now() - t0) / 20000); if (this.trans || this.A !== d) { clearInterval(iv); return; } d.el.playbackRate = from + (1 - from) * p; if (p >= 1) clearInterval(iv); }, 250);
    }
    if (this.engine.webaudio) this.engine.setEchoTime(d.info.bpm);
    else d.el.volume = this.vol();
    this.emit('deck'); this.fillQueue();
  }

  async forceNext(reason) {
    if (this.trans) return;
    if (!this.B.track) await this.prepareNext();
    if (this.B.track) this.beginTransition({ style: 'echo', now: true });
  }

  async transitionTo(item, { style = 'echo', now = true } = {}) {
    // put an item at the front and move to it soon
    item.info = item.info || await analyzeTrack(item.track); item.track._info = item.info;
    this.queue.unshift(item);
    if (this.B.track && this.B.track.id !== item.track.id && !this.trans) this.B.stop();
    if (this.trans) { this.emit('queue'); return; }
    await this.prepareNext();
    this.nextStyle = style;
    this.beginTransition({ style, now });
  }

  vol() { return this.engine.volume ?? 0.9; }

  fallback() {
    if (!this.engine.webaudio) return;
    this.log('sys', 'This browser blocked audio processing, so I switched to simple volume crossfades. Recording and EQ effects are off.');
    const e = this.engine; e.webaudio = false;
    const old = e.decks; e.decks = [new Deck(e, 'A'), new Deck(e, 'B')];
    old.forEach((d, i) => { if (d.track && d.playing) { const nd = e.decks[i]; nd.load(d.track, d.info).then(() => { try { nd.el.currentTime = d.t; } catch (x) {} nd.el.volume = this.vol(); nd.el.play(); }); } d.el.pause(); });
    this.trans = null;
  }

  // ---------- commands ----------
  async handle(intents, raw) {
    this.ensureEngine();
    const P = this.persona; let acked = false;
    const ack = (text, force = true) => { acked = true; this.say(text, { force }); };
    for (const it of intents) {
      switch (it.type) {
        case 'skip': ack(P.line('skip')); this.nextStyle = 'echo'; await this.forceNext('skip'); break;
        case 'runback': {
          const d = this.A; if (!d.track) break;
          ack(P.line('runback'));
          this.engine.rewindFx();
          if (this.engine.webaudio) { const t0 = this.engine.ctx.currentTime; d.fader.gain.setValueAtTime(d.fader.gain.value, t0); d.fader.gain.linearRampToValueAtTime(0, t0 + 0.6); d.fader.gain.setValueAtTime(0, t0 + 0.75); d.fader.gain.linearRampToValueAtTime(1, t0 + 0.9); }
          setTimeout(() => { try { d.el.currentTime = Math.max(0, d.info?.audioStart || 0); } catch (e) {} if (!this.engine.webaudio) d.el.volume = this.vol(); }, 720);
          this.engine.airHorn(); break;
        }
        case 'pause': this.pause(true); this.log('dj', 'Paused. Say resume when you are ready.'); acked = true; break;
        case 'resume': this.pause(false); ack(P.line('ack')); break;
        case 'genre':
          this.genre = it.genre; this.genreMix = null; this.energy = (this.energy + GENRES[it.genre].energy) / 2; this.bpmBias = 0;
          ack(P.fill(rand(['Switching to {genre}. Give me one blend.', '{genre} coming up. Watch this mix.', 'You want {genre}? I get you.']), { genre: GENRES[it.genre].label }));
          await this.rethink(true); break;
        case 'mood': { const m = MOODS[it.mood]; this.genreMix = m.genres; this.genre = m.genres[0]; this.energy = m.energy; ack(P.line('ack') + ' ' + m.label + ' mode.'); await this.rethink(true); break; }
        case 'surprise': this.genreMix = shuffle(Object.keys(GENRES)).slice(0, 3); this.genre = this.genreMix[0]; ack('Trust me on this one. ' + this.genreLabel() + '.'); await this.rethink(true); break;
        case 'energy': {
          const d = it.delta || 0; this.energy = clamp(this.energy + d, 0.05, 1); this.bpmBias = clamp(this.bpmBias + (d > 0 ? 4 : -5), -20, 20);
          ack(d > 0 ? P.line('hype') : P.line('calm'));
          if (d > 0 && Math.random() < 0.5) this.engine.airHorn();
          await this.rethink(false);
          if (Math.abs(d) >= 0.15 && this.A.t < this.A.dur - 40) { this.nextStyle = d > 0 ? 'echo' : 'filter'; }
          this.log('sys', `Energy target ${Math.round(this.energy * 100)}%. Next up: ${this.queue[0] ? this.queue[0].track.title : '...'}`);
          break;
        }
        case 'queue': {
          this.log('sys', `Searching Audius for "${it.query}"...`);
          const t = await A.findSong(it.query);
          if (!t) { ack(P.fill(rand(LINESNF), { q: it.query })); break; }
          if (it.now) { ack(`Bringing in ${t.title} now.`); await this.transitionTo({ track: t, pinned: true }, { style: 'echo' }); }
          else {
            const info = await analyzeTrack(t); t._info = info;
            if (this.B.track && !this.trans) this.B.stop();
            this.queue.unshift({ track: t, info, pinned: true }); this.emit('queue');
            ack(P.line('queued', t));
          }
          break;
        }
        case 'set': await this.mixThese(it.songs); acked = true; break;
        case 'bassdrop': {
          const d = this.A; if (!this.engine.webaudio || !d.track) { ack('Bass drop needs audio processing, which this browser blocked.'); break; }
          ack(rand(['Drop am!', 'Hold on... drop!', 'Wait for it.']), true);
          const spb = 60 / (d.info.bpm * (d.el.playbackRate || 1)); const ph = d.beatPhase(); const toBar = (Math.ceil(ph / 4) * 4 - ph) * spb;
          const t0 = this.engine.ctx.currentTime + toBar;
          d.low.gain.cancelScheduledValues(t0); d.low.gain.setValueAtTime(-30, t0); d.low.gain.setValueAtTime(-30, t0 + spb * 7.9); d.low.gain.linearRampToValueAtTime(this.bassDb + 3, t0 + spb * 8);
          this.engine.riser(spb * 8); setTimeout(() => this.engine.impact(), (toBar + spb * 8) * 1000);
          break;
        }
        case 'bass': this.bassDb = clamp(this.bassDb + it.delta, -18, 8); if (this.engine.webaudio) for (const d of this.engine.decks) d.low.gain.setTargetAtTime(this.bassDb, this.engine.ctx.currentTime, 0.2); ack(it.delta > 0 ? 'More bass. Feel am for chest.' : 'Bass down.'); break;
        case 'vocals': this.vocalPref = it.pref; if (this.engine.webaudio) this.A.mid.gain.setTargetAtTime(it.pref > 0 ? 3 : -2, this.engine.ctx.currentTime, 0.3); ack(it.pref > 0 ? 'More vocals coming. Sing along.' : 'Beats only. Let the drums talk.'); await this.rethink(false); break;
        case 'volume': { const v = it.set != null ? it.set : this.vol() + it.delta; this.engine.setVolume(v); if (!this.engine.webaudio) this.A.el.volume = clamp(v, 0, 1); ack(it.delta > 0 ? P.line('louder') : P.line('quieter')); this.emit('volume', v); break; }
        case 'blend': this.blendBars = it.bars > 0 ? Math.min(32, this.blendBars * 2) : Math.max(4, this.blendBars / 2); ack(`Blends are now ${this.blendBars} bars.`); this.emit('settings'); break;
        case 'style': this.nextStyle = it.style; ack(`Next transition: ${it.style === 'echo' ? 'echo out' : it.style === 'filter' ? 'filter sweep' : 'EQ blend'}.`); break;
        case 'horn': this.engine.airHorn(); acked = true; break;
        case 'riser': this.engine.riser(4); acked = true; break;
        case 'shoutout': { const l = P.line(it.birthday ? 'birthday' : 'shout', { name: it.name }); this.engine.airHorn(); let line = l; if (gemini.on) { const g = await geminiBanter(`shout out to ${it.name}${it.birthday ? ' on their birthday' : ''}, include the name`); if (g && g.toLowerCase().includes(it.name.toLowerCase().split(' ')[0])) line = g; } ack(line); break; }
        case 'whatsplaying': { const t = this.A.track; ack(t ? `This is ${t.title} by ${t.artist}, ${Math.round(this.A.info.bpm)} BPM, streaming on Audius.` : 'Nothing is playing yet.'); break; }
        case 'talk': this.persona.talk = it.level; this.log('dj', it.level === 0 ? 'Mic off. I will just mix.' : 'Mic on. Let us talk.'); if (it.level) this.persona.speak('Mic on.', { force: true }); acked = true; this.emit('settings'); break;
      }
    }
    if (!acked && !intents.length) this.log('dj', `I did not catch that. Try "play something harder", "switch to amapiano", "mix in Asake next", "skip", or "shout out Tunde".`);
  }

  async mixThese(songs) {
    this.ensureEngine(); this.running = true;
    this.log('sys', `Finding ${songs.length} songs on Audius...`);
    const found = [], missing = [];
    for (const s of songs) { const t = await A.findSong(s).catch(() => null); if (t) found.push(t); else missing.push(s); }
    if (missing.length) this.log('dj', `Could not find: ${missing.join(', ')}.`);
    if (!found.length) { this.say('I could not find any of those on Audius. Check the spellings.', { force: true }); return; }
    if (!this.A.track) return this.start({ type: 'list', tracks: found, keepFirst: true });
    const ordered = await this.orderForFlow(found, true);
    this.queue = ordered.map(t => ({ track: t, info: t._info, pinned: true })).concat(this.queue.filter(q => !q.pinned));
    if (this.B.track && !this.trans) this.B.stop();
    this.genre = genreFromAudius(ordered[0].genre);
    this.emit('queue');
    this.say(this.persona.line('set', { n: ordered.length }), { force: true });
    this.nextStyle = 'filter';
    await this.prepareNext(); this.beginTransition({ now: true });
  }

  pause(on) {
    this.paused = on;
    for (const d of this.engine.decks) if (d.track) { if (on) d.el.pause(); else if (d === this.A || this.trans) d.el.play().catch(() => {}); }
    this.emit('deck');
  }

  // queue editing from the UI
  moveQueue(i, dir) { const j = i + dir; if (j < 0 || j >= this.queue.length) return; [this.queue[i], this.queue[j]] = [this.queue[j], this.queue[i]]; this.queue[j].pinned = true; this.onQueueEdit(); }
  removeQueue(i) { const [q] = this.queue.splice(i, 1); if (q) this.played.add(q.track.id); this.onQueueEdit(); this.fillQueue(); }
  onQueueEdit() { if (this.B.track && !this.trans && (!this.queue[0] || this.B.track.id !== this.queue[0].track.id)) this.B.stop(); this.emit('queue'); }

  // manual crossfader: x in [0,1], 0 = deck A side, 1 = deck B side (physical decks, not current)
  setManual(on) {
    this.manual = on;
    if (!on) { const a = this.A; this.B.track && !this.trans && this.B.el.paused && this.B.stop(); a.setGain(this.engine.webaudio ? 1 : this.vol(), 0, 0.3); }
    this.log('sys', on ? 'Manual crossfader on. Slide toward the other deck to bring the next track in.' : 'Auto mix back on. DJ Ski has the decks.');
  }
  async setCrossfader(x) {
    this.xf = x;
    if (!this.manual || this.trans) return;
    const e = this.engine; const d0 = e.decks[0], d1 = e.decks[1];
    const idle = this.B;
    if (!idle.track && !this._loadingB) await this.prepareNext();
    if (idle.track && idle.el.paused && ((this.cur === 0 && x > 0.08) || (this.cur === 1 && x < 0.92))) {
      // beat-align the start
      const a = this.A; const spb = 60 / (a.info.bpm * (a.el.playbackRate || 1)); const ph = a.beatPhase(); const wait = (Math.ceil(ph) - ph) * spb;
      let rate = 1; for (const f of [1, 2, 0.5]) { const r = a.info.bpm / (idle.info.bpm * f); if (Math.abs(1 - r) <= 0.08) { rate = r; break; } }
      idle.el.playbackRate = rate;
      setTimeout(() => { try { idle.el.currentTime = idle.cueAt || 0; } catch (err) {} idle.el.play().catch(() => {}); this.markPlayed(idle.track); this.queue.shift(); this.emit('queue'); }, wait * 1000);
    }
    const g0 = Math.cos(x * Math.PI / 2), g1 = Math.sin(x * Math.PI / 2);
    const m = e.webaudio ? 1 : this.vol();
    d0.setGain(g0 * m, 0, 0.03); d1.setGain(g1 * m, 0, 0.03);
    // fully across: retire the old deck
    if ((this.cur === 0 && x >= 0.98 && d1.playing) || (this.cur === 1 && x <= 0.02 && d0.playing)) {
      const old = this.A; old.el.pause(); old.track = null; old.info = null; old.resetEq(); this.cur = 1 - this.cur; this.emit('deck'); this.fillQueue();
    }
  }
}
const LINESNF = ['I could not find {q} on Audius. Try the artist name too.', 'No luck on {q}. Give me another spelling.'];
