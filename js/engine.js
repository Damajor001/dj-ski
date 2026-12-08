// Dual-deck mixer on Web Audio. Each deck: <audio> -> trim -> low/mid/high EQ -> filter -> fader -> master.
// If the browser blocks audio analysis (CORS), it falls back to element volume crossfades.
import { streamUrl } from './audius.js';
import { blobUrl } from './analyzer.js';

const dB = v => Math.pow(10, v / 20);

export class Deck {
  constructor(engine, name) {
    this.engine = engine; this.name = name; this.kind = 'audio';
    this.el = new Audio();
    this.el.crossOrigin = 'anonymous';
    this.el.preload = 'auto';
    this.el.preservesPitch = true; this.el.mozPreservesPitch = true; this.el.webkitPreservesPitch = true;
    this.track = null; this.info = null; this.baseRate = 1;
    this.livePeaks = new Float32Array(160);
    this.el.addEventListener('error', () => this.recover());
    const ctx = engine.ctx;
    if (engine.webaudio) {
      this.src = ctx.createMediaElementSource(this.el);
      this.trim = ctx.createGain();
      this.low = ctx.createBiquadFilter(); this.low.type = 'lowshelf'; this.low.frequency.value = 180;
      this.mid = ctx.createBiquadFilter(); this.mid.type = 'peaking'; this.mid.frequency.value = 1100; this.mid.Q.value = 0.8;
      this.high = ctx.createBiquadFilter(); this.high.type = 'highshelf'; this.high.frequency.value = 4500;
      this.filter = ctx.createBiquadFilter(); this.filter.type = 'lowpass'; this.filter.frequency.value = 22000; this.filter.Q.value = 0.9;
      this.hp = ctx.createBiquadFilter(); this.hp.type = 'highpass'; this.hp.frequency.value = 10; this.hp.Q.value = 0.9;
      this.fader = ctx.createGain(); this.fader.gain.value = 0;
      this.send = ctx.createGain(); this.send.gain.value = 0;
      this.meter = ctx.createAnalyser(); this.meter.fftSize = 512;
      this.src.connect(this.trim).connect(this.low).connect(this.mid).connect(this.high).connect(this.filter).connect(this.hp).connect(this.fader);
      this.fader.connect(engine.musicBus); this.fader.connect(this.meter);
      this.hp.connect(this.send); this.send.connect(engine.echoIn);
    } else {
      this.el.volume = 0;
    }
  }
  get playing() { return !!this.track && !this.el.paused; }
  get t() { return this.el.currentTime || 0; }
  get dur() { return isFinite(this.el.duration) && this.el.duration > 0 ? this.el.duration : (this.track ? this.track.duration : 0); }
  async load(track, info) {
    this.track = track; this.info = info; this.baseRate = 1; this.livePeaks = new Float32Array(160);
    track._deck = this;
    if (track.prepare) { try { await track.prepare(); } catch (e) { this.lastError = 'could not fetch the song'; return false; } if (this.track !== track) return false; }
    this.el.src = track.src || blobUrl(track.id) || streamUrl(track.id); // a fully downloaded song plays from memory: no second download, instant seeks
    this.el.playbackRate = 1;
    this.resetEq();
    return new Promise(resolve => {
      let done = false;
      const ok = () => { if (!done) { done = true; resolve(true); } };
      this.el.addEventListener('canplay', ok, { once: true });
      this.el.addEventListener('error', () => { if (!done) { done = true; resolve(false); } }, { once: true });
      setTimeout(() => { if (!done) { done = true; resolve(this.el.readyState >= 2); } }, 15000);
      this.el.load();
    });
  }
  async recover() {
    if (!this.track || this._recovering || this.track.src || this.track.source === 'native' || this.el.src.startsWith('blob:')) return;
    this._recovering = true;
    const at = this.el.currentTime, wasPlaying = !this.el.paused;
    await new Promise(r => setTimeout(r, 400));
    this.el.src = streamUrl(this.track.id) + '&r=' + Date.now();
    this.el.load();
    this.el.addEventListener('loadedmetadata', () => { try { this.el.currentTime = at; } catch (e) {} if (wasPlaying) this.el.play().catch(() => {}); }, { once: true });
    setTimeout(() => { this._recovering = false; }, 3000);
  }
  resetEq() {
    if (!this.engine.webaudio) return;
    const now = this.engine.ctx.currentTime;
    for (const n of [this.low, this.mid, this.high]) { n.gain.cancelScheduledValues(now); n.gain.setValueAtTime(0, now); }
    this.filter.frequency.cancelScheduledValues(now); this.filter.frequency.setValueAtTime(22000, now);
    this.hp.frequency.cancelScheduledValues(now); this.hp.frequency.setValueAtTime(10, now);
    this.send.gain.cancelScheduledValues(now); this.send.gain.setValueAtTime(0, now);
    this.trim.gain.setValueAtTime(this.trimFor(), now);
  }
  trimFor() {
    // loudness matching from analysis (target about -14 dBFS RMS of the head)
    const L = this.info && this.info.loudness;
    if (L == null) return 0.85;
    return Math.max(0.4, Math.min(1.6, dB(-16 - L))); // match loudness, leave headroom for two decks
  }
  level() {
    if (!this.engine.webaudio || !this.meter) return this.playing ? 0.5 : 0;
    const a = new Float32Array(this.meter.fftSize); this.meter.getFloatTimeDomainData(a);
    let s = 0; for (const v of a) s += v * v; return Math.sqrt(s / a.length);
  }
  setGain(v, at = 0, ramp = 0.05) {
    v = Math.max(0, Math.min(1, v));
    if (this.engine.webaudio) {
      const g = this.fader.gain, now = this.engine.ctx.currentTime + at;
      g.cancelScheduledValues(now); g.setValueAtTime(g.value, now); g.linearRampToValueAtTime(v, now + ramp);
    } else this.el.volume = v;
  }
  beatPhase() { // in beats since first beat, using the track's own clock
    if (!this.info) return 0;
    const spb = 60 / this.info.bpm;
    return (this.t - (this.info.firstBeat || 0)) / spb;
  }
  stop() { this.el.pause(); this.track = null; this.info = null; this.setGain(0); }
}

export class Engine {
  constructor() {
    const AC = window.AudioContext || window.webkitAudioContext;
    this.ctx = new AC({ latencyHint: 'playback' });
    this.webaudio = true;
    const ctx = this.ctx;
    this.musicBus = ctx.createGain();
    this.duck = ctx.createGain();
    this.fxBus = ctx.createGain(); this.fxBus.gain.value = 0.8;
    this.echoIn = ctx.createGain();
    this.delay = ctx.createDelay(4); this.delay.delayTime.value = 0.375;
    this.fb = ctx.createGain(); this.fb.gain.value = 0;
    this.echoOut = ctx.createGain(); this.echoOut.gain.value = 0.7;
    this.echoIn.connect(this.delay); this.delay.connect(this.fb).connect(this.delay); this.delay.connect(this.echoOut);
    this.comp = ctx.createDynamicsCompressor();
    this.comp.threshold.value = -12; this.comp.ratio.value = 3; this.comp.attack.value = 0.01; this.comp.release.value = 0.2;
    this.master = ctx.createGain(); this.master.gain.value = 0.85;
    this.analyser = ctx.createAnalyser(); this.analyser.fftSize = 1024;
    this.musicBus.connect(this.duck).connect(this.comp);
    this.echoOut.connect(this.comp);
    this.fxBus.connect(this.comp);
    // brick-wall style limiter last, so two decks at full never clip
    this.limiter = ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -2; this.limiter.knee.value = 0; this.limiter.ratio.value = 20; this.limiter.attack.value = 0.002; this.limiter.release.value = 0.08;
    this.comp.connect(this.master).connect(this.limiter).connect(this.analyser);
    this.limiter.connect(ctx.destination);
    this.recDest = ctx.createMediaStreamDestination();
    this.limiter.connect(this.recDest);
    this.decks = [new Deck(this, 'A'), new Deck(this, 'B')];
  }
  resume() { if (this.ctx.state !== 'running') return this.ctx.resume(); }
  // After a few seconds of playback with zero signal, assume CORS blocked analysis and fall back.
  checkSilentGraph(deck) {
    if (!this.webaudio || this._graphOk || !deck.playing || deck.el.seeking || deck.el.readyState < 3) return;
    const t = deck.t, moved = this._lastT != null && t > this._lastT + 0.05; this._lastT = t;
    if (this.level() > 1e-4) { this._graphOk = true; return; } // signal seen once: CORS is fine for this origin
    if (moved && t > 2 && deck.fader.gain.value > 0.2 && this.ctx.state === 'running') {
      this._silentHits = (this._silentHits || 0) + 1;
      if (this._silentHits > 40) this.onFallback && this.onFallback(); // ~5 s of advancing playback with zero output
    }
  }
  level() {
    const a = new Float32Array(this.analyser.fftSize); this.analyser.getFloatTimeDomainData(a);
    let s = 0; for (const v of a) s += v * v; return Math.sqrt(s / a.length);
  }
  setVolume(v) { this.volume = v = Math.max(0, Math.min(1.2, v)); const now = this.ctx.currentTime; this.master.gain.cancelScheduledValues(now); this.master.gain.setTargetAtTime(v, now, 0.15); }
  duckFor(on) { const now = this.ctx.currentTime; this.duck.gain.cancelScheduledValues(now); this.duck.gain.setTargetAtTime(on ? 0.4 : 1, now, on ? 0.12 : 0.5); }
  setEchoTime(bpm) { this.delay.delayTime.setValueAtTime(Math.min(3.9, (60 / bpm) * 0.75), this.ctx.currentTime); }

  // ---------- synthesized FX (original, no samples) ----------
  airHorn(times = 3) {
    const ctx = this.ctx; const t0 = ctx.currentTime + 0.02;
    const out = ctx.createGain(); out.gain.value = 0.22; out.connect(this.fxBus);
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1400; bp.Q.value = 0.7; bp.connect(out);
    const pattern = times === 1 ? [[0, 0.9]] : [[0, 0.16], [0.2, 0.16], [0.4, 0.75]];
    for (const [st, len] of pattern) for (const f of [466, 470, 700, 932]) {
      const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f;
      o.frequency.setValueAtTime(f * 0.94, t0 + st); o.frequency.linearRampToValueAtTime(f, t0 + st + 0.05);
      const g = ctx.createGain(); g.gain.setValueAtTime(0, t0 + st);
      g.gain.linearRampToValueAtTime(0.3, t0 + st + 0.02); g.gain.setValueAtTime(0.3, t0 + st + len - 0.04); g.gain.linearRampToValueAtTime(0, t0 + st + len);
      o.connect(g).connect(bp); o.start(t0 + st); o.stop(t0 + st + len + 0.05);
    }
  }
  riser(seconds = 4) {
    const ctx = this.ctx; const t0 = ctx.currentTime + 0.02;
    const len = Math.ceil(ctx.sampleRate * seconds); const b = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = b.getChannelData(0); for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    const n = ctx.createBufferSource(); n.buffer = b;
    const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 4;
    f.frequency.setValueAtTime(300, t0); f.frequency.exponentialRampToValueAtTime(9000, t0 + seconds);
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(0.25, t0 + seconds * 0.95); g.gain.linearRampToValueAtTime(0, t0 + seconds);
    n.connect(f).connect(g).connect(this.fxBus); n.start(t0); n.stop(t0 + seconds + 0.05);
    const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.setValueAtTime(200, t0); o.frequency.exponentialRampToValueAtTime(1600, t0 + seconds);
    const og = ctx.createGain(); og.gain.setValueAtTime(0.0001, t0); og.gain.exponentialRampToValueAtTime(0.06, t0 + seconds); og.gain.linearRampToValueAtTime(0, t0 + seconds + 0.02);
    o.connect(og).connect(this.fxBus); o.start(t0); o.stop(t0 + seconds + 0.05);
  }
  impact() {
    const ctx = this.ctx; const t0 = ctx.currentTime + 0.01;
    const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.setValueAtTime(120, t0); o.frequency.exponentialRampToValueAtTime(38, t0 + 0.6);
    const g = ctx.createGain(); g.gain.setValueAtTime(0.5, t0); g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.9);
    o.connect(g).connect(this.fxBus); o.start(t0); o.stop(t0 + 1);
  }
  rewindFx() {
    const ctx = this.ctx; const t0 = ctx.currentTime + 0.01;
    const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.setValueAtTime(900, t0); o.frequency.exponentialRampToValueAtTime(60, t0 + 0.7);
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 2500;
    const g = ctx.createGain(); g.gain.setValueAtTime(0.12, t0); g.gain.linearRampToValueAtTime(0, t0 + 0.75);
    o.connect(f).connect(g).connect(this.fxBus); o.start(t0); o.stop(t0 + 0.8);
  }
}
