// Client-side track analysis: reads the first ~35 s of the stream, decodes it,
// finds where the music starts, estimates tempo and beat phase, and rates energy.
import { streamUrl } from './audius.js';

const MAX_BYTES = 1_400_000;   // ~35 s at 320 kbps, ~85 s at 128 kbps
const cache = new Map();
let decoder = null;

function getDecoder() {
  if (!decoder) {
    const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    decoder = new OAC(1, 22050, 22050);
  }
  return decoder;
}

async function fetchHead(id, signal) {
  const res = await fetch(streamUrl(id), { signal });
  if (!res.ok || !res.body) throw new Error('stream ' + res.status);
  const reader = res.body.getReader();
  const chunks = []; let got = 0;
  while (got < MAX_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); got += value.length;
  }
  try { reader.cancel(); } catch (e) {}
  const buf = new Uint8Array(got); let o = 0;
  for (const c of chunks) { buf.set(c, o); o += c.length; }
  return buf.buffer;
}

export function analyzeSamples(x, sr, tagBpm) {
  const hop = 512, win = 1024;
  const n = Math.floor((x.length - win) / hop);
  if (n < 200) return null;
  const rms = new Float32Array(n), low = new Float32Array(n);
  // one-pole low-pass for kick band (~150 Hz)
  const a = Math.exp(-2 * Math.PI * 150 / sr);
  let lp = 0; const lpx = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) { lp = (1 - a) * x[i] + a * lp; lpx[i] = lp; }
  for (let f = 0; f < n; f++) {
    let s = 0, sl = 0; const st = f * hop;
    for (let i = st; i < st + win; i++) { s += x[i] * x[i]; sl += lpx[i] * lpx[i]; }
    rms[f] = Math.sqrt(s / win); low[f] = Math.sqrt(sl / win);
  }
  let max = 0; for (const v of rms) if (v > max) max = v;
  if (max < 1e-4) return null;
  // where the music starts (skip silent intros)
  const thr = max * 0.06; let startF = 0;
  for (let f = 0; f < n; f++) if (rms[f] > thr) { startF = f; break; }
  // onset envelope: rectified log-energy flux, kick band weighted
  const onset = new Float32Array(n);
  for (let f = 1; f < n; f++) {
    const d1 = Math.log(1e-6 + rms[f]) - Math.log(1e-6 + rms[f - 1]);
    const d2 = Math.log(1e-6 + low[f]) - Math.log(1e-6 + low[f - 1]);
    onset[f] = Math.max(0, d1) + 1.5 * Math.max(0, d2);
  }
  // remove local mean
  const env = new Float32Array(n); const W = 16;
  for (let f = 0; f < n; f++) {
    let s = 0, c = 0;
    for (let k = Math.max(0, f - W); k < Math.min(n, f + W); k++) { s += onset[k]; c++; }
    env[f] = Math.max(0, onset[f] - s / c);
  }
  const fps = sr / hop;
  const minLag = Math.floor(fps * 60 / 180), maxLag = Math.ceil(fps * 60 / 70);
  const ac = new Float32Array(maxLag + 2);
  for (let lag = minLag; lag <= maxLag + 1; lag++) {
    let s = 0;
    for (let f = startF; f + lag < n; f++) s += env[f] * env[f + lag];
    ac[lag] = s;
  }
  let best = minLag, bestScore = -1;
  for (let lag = minLag; lag <= maxLag; lag++) {
    const bpm = 60 * fps / lag;
    const w = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 118) / 0.45, 2)); // prefer dance tempos
    const sc = ac[lag] * w;
    if (sc > bestScore) { bestScore = sc; best = lag; }
  }
  // parabolic refinement
  let lagF = best;
  if (best > minLag && best < maxLag) {
    const y0 = ac[best - 1], y1 = ac[best], y2 = ac[best + 1];
    const den = y0 - 2 * y1 + y2; if (den !== 0) lagF = best + 0.5 * (y0 - y2) / den;
  }
  let detected = 60 * fps / lagF;
  let bpm = detected, source = 'detected';
  if (tagBpm && tagBpm > 50 && tagBpm < 220) {
    // trust the tag, but fold it next to what we hear
    let t = tagBpm; const r = detected / t;
    if (r > 1.8) t *= 2; else if (r < 0.55) t /= 2;
    bpm = t; source = 'tag';
  }
  // beat phase: comb-sum over candidate offsets
  const period = 60 * fps / bpm;
  let bestOff = 0, bestSum = -1;
  for (let off = 0; off < period; off += 0.5) {
    let s = 0;
    for (let k = 0; ; k++) {
      const f = Math.round(startF + off + k * period);
      if (f >= n) break; s += env[f] + 0.5 * (low[f] / (max + 1e-9));
    }
    if (s > bestSum) { bestSum = s; bestOff = off; }
  }
  // downbeat: which of 4 beats in a bar carries the most low end
  const bars = [0, 0, 0, 0];
  for (let k = 0; ; k++) {
    const f = Math.round(startF + bestOff + k * period);
    if (f >= n) break; bars[k % 4] += low[f];
  }
  const db = bars.indexOf(Math.max(...bars));
  const firstBeat = (startF + bestOff + db * period) * hop / sr;
  // energy 0..1 from loudness + onset density
  let sum = 0, cnt = 0, od = 0;
  for (let f = startF; f < n; f++) { sum += rms[f]; od += env[f]; cnt++; }
  const loud = 20 * Math.log10(sum / Math.max(1, cnt) + 1e-6); // dBFS, ~ -30..-8
  const dens = od / Math.max(1, cnt);
  let energy = 0.55 * clamp((loud + 30) / 22, 0, 1) + 0.25 * clamp(dens / 0.12, 0, 1) + 0.2 * clamp((bpm - 85) / 60, 0, 1);
  // peaks for the waveform strip
  const peaks = []; const step = Math.max(1, Math.floor(n / 120));
  for (let f = 0; f < n; f += step) { let m = 0; for (let k = f; k < Math.min(n, f + step); k++) m = Math.max(m, rms[k]); peaks.push(m / max); }
  return { bpm: round1(bpm), detectedBpm: round1(detected), bpmSource: source, firstBeat, audioStart: startF * hop / sr, energy: round2(energy), loudness: round1(loud), headSeconds: x.length / sr, peaks };
}

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const round1 = v => Math.round(v * 10) / 10;
const round2 = v => Math.round(v * 100) / 100;

// YouTube audio cannot be read by the page, so there is no tempo or beat grid: DJ Ski fades these.
export function ytGuess(track) {
  const e = { hype: 0.85, amapiano: 0.65, owambe: 0.75, chill: 0.3, rnb: 0.4, alte: 0.35, afrohouse: 0.7, edm: 0.85, hiphop: 0.7, dancehall: 0.7, house: 0.75, afrobeats: 0.65 }[track.crate] ?? 0.6;
  return { bpm: 0, yt: true, bpmSource: 'none', firstBeat: 0, audioStart: track.kind === 'video' ? 0 : 0.4, energy: e, loudness: null, peaks: null, guessed: true };
}

export function quickGuess(track) {
  if (track.source === 'youtube') return ytGuess(track);
  // used before analysis finishes, or if it fails
  const bpm = track.tagBpm || 112;
  const moodE = { Energizing: 0.85, Aggressive: 0.9, Excited: 0.8, Upbeat: 0.75, Fiery: 0.85, Empowering: 0.7, Cool: 0.55, Easygoing: 0.4, Peaceful: 0.25, Romantic: 0.4, Sensual: 0.45, Sentimental: 0.35, Melancholy: 0.3, Brooding: 0.45, Defiant: 0.7, Rowdy: 0.85, Yearning: 0.35, Sophisticated: 0.5, Stirring: 0.6 }[track.mood] ?? 0.6;
  return { bpm, detectedBpm: null, bpmSource: track.tagBpm ? 'tag' : 'guess', firstBeat: 0, audioStart: 0, energy: round2(0.6 * moodE + 0.4 * clamp((bpm - 85) / 60, 0, 1)), loudness: null, peaks: null, guessed: true };
}

export async function analyzeTrack(track, { timeout = 15000 } = {}) {
  if (cache.has(track.id)) return cache.get(track.id);
  const p = (async () => {
    const ctl = new AbortController();
    const to = setTimeout(() => ctl.abort(), timeout);
    try {
      if (track.source === 'youtube') return ytGuess(track);
      const ab = track.file ? await track.file.slice(0, Math.min(track.file.size, 12_000_000)).arrayBuffer() : await fetchHead(track.id, ctl.signal);
      const audio = await getDecoder().decodeAudioData(ab);
      const ch0 = audio.getChannelData(0);
      let x = ch0;
      if (audio.numberOfChannels > 1) {
        const ch1 = audio.getChannelData(1); x = new Float32Array(ch0.length);
        for (let i = 0; i < x.length; i++) x[i] = 0.5 * (ch0[i] + ch1[i]);
      }
      // downsample to ~22 kHz for speed
      const sr = audio.sampleRate; const ds = sr > 30000 ? 2 : 1;
      if (ds > 1) { const y = new Float32Array(Math.floor(x.length / ds)); for (let i = 0; i < y.length; i++) y[i] = x[i * ds]; x = y; }
      if (track.file && x.length > (sr / ds) * 50) x = x.subarray(0, Math.floor((sr / ds) * 50)); // first 50 s is enough
      const res = analyzeSamples(x, sr / ds, track.tagBpm);
      return res || quickGuess(track);
    } catch (e) {
      const g = quickGuess(track); g.error = String(e.message || e); return g;
    } finally { clearTimeout(to); }
  })();
  cache.set(track.id, p);
  return p;
}
