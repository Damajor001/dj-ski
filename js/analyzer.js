// Track analysis for DJ Ski.
// 1) quick: the first ~35 s, so a song can start fast (tempo, beat phase, where the music starts).
// 2) full: the whole track in the background: exact tempo over the full song, downbeats,
//    8-bar phrases, per-bar energy, intro / drops / outro, musical key and loudness.
//    The mixer uses the full analysis to pick mix-out and mix-in points on phrase lines.
import { streamUrl } from './audius.js';

const HEAD_BYTES = 1_400_000;
const FULL_BYTES = 14_000_000;
const SR = 22050, HOP = 128;            // onset frames: 5.8 ms
const cache = new Map(), fullCache = new Map(), blobs = new Map();
// Songs downloaded for full analysis are kept (a few at a time) and played from memory.
export function blobUrl(id) { const b = blobs.get(id); return b ? b.url : null; }
function keepBlob(id, ab) {
  if (blobs.has(id)) return; blobs.set(id, { url: URL.createObjectURL(new Blob([ab], { type: 'audio/mpeg' })), at: Date.now() });
  while (blobs.size > 6) { const [k, v] = [...blobs.entries()].sort((a, b) => a[1].at - b[1].at)[0]; URL.revokeObjectURL(v.url); blobs.delete(k); }
}
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const round1 = v => Math.round(v * 10) / 10;
const round2 = v => Math.round(v * 100) / 100;
const tick = () => new Promise(r => setTimeout(r, 0));

let decoder = null;
function getDecoder() {
  if (!decoder) { const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext; decoder = new OAC(1, SR, SR); }
  return decoder;
}
async function fetchBytes(track, max, signal) {
  if (track.prepare && (!track.file || track._prepOwner !== track)) await Promise.race([track.prepare(), new Promise((_, rej) => setTimeout(() => rej(new Error('prepare timeout')), 60000))]);
  if (track.file) return track.file.slice(0, Math.min(track.file.size, max)).arrayBuffer();
  const res = await fetch(streamUrl(track.id), { signal });
  if (!res.ok || !res.body) throw new Error('stream ' + res.status);
  const reader = res.body.getReader(); const chunks = []; let got = 0;
  while (got < max) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); got += value.length; }
  try { reader.cancel(); } catch (e) {}
  const buf = new Uint8Array(got); let o = 0; for (const c of chunks) { buf.set(c, o); o += c.length; }
  return buf.buffer;
}
async function decodeMono(ab) {
  const audio = await getDecoder().decodeAudioData(ab);
  const ch0 = audio.getChannelData(0);
  if (audio.numberOfChannels < 2) return { x: ch0, sr: audio.sampleRate };
  const ch1 = audio.getChannelData(1), x = new Float32Array(ch0.length);
  for (let i = 0; i < x.length; i++) x[i] = 0.5 * (ch0[i] + ch1[i]);
  return { x, sr: audio.sampleRate };
}

// ---------- onset envelope ----------
function features(x, sr) {
  const hop = Math.round(HOP * sr / SR), win = hop * 4;
  const lag0 = win / hop - 0.5; // a hit shows up in the flux about one window before its true time
  const n = Math.floor((x.length - win) / hop);
  if (n < 200) return null;
  const rms = new Float32Array(n), low = new Float32Array(n), hi = new Float32Array(n);
  const a = Math.exp(-2 * Math.PI * 150 / sr), ah = Math.exp(-2 * Math.PI * 2500 / sr);
  let lp = 0, lp2 = 0;
  const lpx = new Float32Array(x.length), hpx = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) { lp = (1 - a) * x[i] + a * lp; lpx[i] = lp; lp2 = (1 - ah) * x[i] + ah * lp2; hpx[i] = x[i] - lp2; }
  for (let f = 0; f < n; f++) {
    let s = 0, sl = 0, sh = 0; const st = f * hop;
    for (let i = st; i < st + win; i += 2) { s += x[i] * x[i]; sl += lpx[i] * lpx[i]; sh += hpx[i] * hpx[i]; }
    rms[f] = Math.sqrt(2 * s / win); low[f] = Math.sqrt(2 * sl / win); hi[f] = Math.sqrt(2 * sh / win);
  }
  const onset = new Float32Array(n);
  for (let f = 1; f < n; f++) {
    const d1 = Math.log(1e-6 + rms[f]) - Math.log(1e-6 + rms[f - 1]);
    const d2 = Math.log(1e-6 + low[f]) - Math.log(1e-6 + low[f - 1]);
    const d3 = Math.log(1e-6 + hi[f]) - Math.log(1e-6 + hi[f - 1]);
    onset[f] = Math.max(0, d1) + 1.6 * Math.max(0, d2) + 0.6 * Math.max(0, d3);
  }
  const env = new Float32Array(n), W = 24;
  let run = 0; const pre = new Float64Array(n + 1);
  for (let f = 0; f < n; f++) { run += onset[f]; pre[f + 1] = run; }
  for (let f = 0; f < n; f++) { const lo = Math.max(0, f - W), hi2 = Math.min(n, f + W); env[f] = Math.max(0, onset[f] - (pre[hi2] - pre[lo]) / (hi2 - lo)); }
  return { n, rms, low, env, fps: sr / hop, hop, sr, lag0 };
}

// Comb score: how well a beat grid (period p frames, offset o) lines up with the onsets.
function comb(env, p, o, f0, f1) {
  let s = 0, c = 0;
  for (let k = 0; ; k++) {
    const t = o + k * p; if (t >= f1) break; if (t < f0) continue;
    const i = Math.floor(t), fr = t - i; s += env[i] * (1 - fr) + (env[i + 1] || 0) * fr; c++;
  }
  return c ? s / c : 0;
}

function tempo(F, tagBpm, startF) {
  const { env, n, fps } = F;
  const minLag = Math.floor(fps * 60 / 180), maxLag = Math.ceil(fps * 60 / 68);
  const ac = new Float32Array(maxLag + 2);
  const step = n > 20000 ? 2 : 1;
  for (let lag = minLag; lag <= maxLag + 1; lag++) { let s = 0; for (let f = startF; f + lag < n; f += step) s += env[f] * env[f + lag]; ac[lag] = s; }
  let best = minLag, bestScore = -1;
  for (let lag = minLag; lag <= maxLag; lag++) {
    const bpm = 60 * fps / lag;
    let w = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 115) / 0.5, 2));
    if (tagBpm) { const r = [tagBpm, tagBpm * 2, tagBpm / 2].map(t => Math.abs(Math.log2(bpm / t))); if (Math.min(...r) < 0.03) w *= 1.6; }
    const sc = (ac[lag] + 0.5 * (ac[lag * 2] || 0)) * w;
    if (sc > bestScore) { bestScore = sc; best = lag; }
  }
  let bpm = 60 * fps / best;
  // fine search over the whole track: the grid must stay locked for minutes, so 0.02 BPM matters
  let bestP = 60 * fps / bpm, bestO = 0, bestS = -1;
  const f1 = n - 2;
  for (let d = -0.025; d <= 0.025; d += 0.0025) {
    const p = (60 * fps / bpm) * (1 + d);
    for (let o = 0; o < p; o += 1) { const s = comb(env, p, startF + o, startF, f1); if (s > bestS) { bestS = s; bestP = p; bestO = o; } }
  }
  for (let d = -0.003; d <= 0.003; d += 0.0002) { // finer around the winner
    const p = bestP * (1 + d);
    for (let o = bestO - 1.5; o <= bestO + 1.5; o += 0.25) { const s = comb(env, p, startF + o, startF, f1); if (s > bestS) { bestS = s; bestP = p; bestO = o; } }
  }
  // least-squares fit through the actual onset peaks near each predicted beat: exact period and phase
  let p = bestP, o = startF + bestO;
  for (let it = 0; it < 3; it++) {
    let sw = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
    const r = Math.max(2, Math.round(p * 0.12));
    for (let k = 0; ; k++) {
      const c = o + k * p; if (c + r >= n) break; const ci = Math.round(c);
      let bi = ci, bv = 0; for (let f = ci - r; f <= ci + r; f++) if (f > 0 && env[f] > bv) { bv = env[f]; bi = f; }
      if (bv <= 0) continue;
      const w = bv * bv; sw += w; sx += w * k; sy += w * bi; sxx += w * k * k; sxy += w * k * bi;
    }
    const den = sw * sxx - sx * sx; if (!sw || Math.abs(den) < 1e-9) break;
    const np = (sw * sxy - sx * sy) / den, no = (sy - np * sx) / sw;
    if (!(np > 0) || Math.abs(np / p - 1) > 0.01) break;
    p = np; o = no;
  }
  return { bpm: 60 * fps / p, period: p, offset: o + F.lag0, confidence: bestS };
}

// ---------- key (Krumhansl-Schmuckler on a chroma vector) ----------
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ar = re[i + k], ai = im[i + k], br = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci, bi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
        re[i + k] = ar + br; im[i + k] = ai + bi; re[i + k + len / 2] = ar - br; im[i + k + len / 2] = ai - bi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}
const NOTES = ['C', 'C sharp', 'D', 'E flat', 'E', 'F', 'F sharp', 'G', 'A flat', 'A', 'B flat', 'B'];
const MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MIN = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
async function detectKey(x, sr) {
  const ds = Math.max(1, Math.round(sr / 11025)), fs = sr / ds, N = 4096;
  const chroma = new Float64Array(12);
  const binPc = new Int8Array(N / 2).fill(-1), binW = new Float32Array(N / 2);
  for (let k = 1; k < N / 2; k++) { const f = k * fs / N; if (f < 60 || f > 2000) continue; const m = 69 + 12 * Math.log2(f / 440); const pc = ((Math.round(m) % 12) + 12) % 12; binPc[k] = pc; binW[k] = 1 - Math.min(1, Math.abs(m - Math.round(m)) * 2); }
  const re = new Float64Array(N), im = new Float64Array(N), hann = new Float64Array(N);
  for (let i = 0; i < N; i++) hann[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
  const total = Math.floor(x.length / ds), stepF = Math.max(N, Math.floor(total / 220));
  for (let st = 0, c = 0; st + N < total; st += stepF, c++) {
    for (let i = 0; i < N; i++) { re[i] = x[(st + i) * ds] * hann[i]; im[i] = 0; }
    fft(re, im);
    for (let k = 1; k < N / 2; k++) if (binPc[k] >= 0) chroma[binPc[k]] += Math.sqrt(re[k] * re[k] + im[k] * im[k]) * binW[k];
    if (c % 40 === 39) await tick();
  }
  const corr = (prof, r) => { let mx = 0, my = 0; for (let i = 0; i < 12; i++) { mx += prof[i]; my += chroma[(i + r) % 12]; } mx /= 12; my /= 12; let a = 0, b = 0, d = 0; for (let i = 0; i < 12; i++) { const u = prof[i] - mx, v = chroma[(i + r) % 12] - my; a += u * v; b += u * u; d += v * v; } return a / Math.sqrt(b * d + 1e-12); };
  let best = null, bs = -2;
  for (let r = 0; r < 12; r++) { const a = corr(MAJ, r), b = corr(MIN, r); if (a > bs) { bs = a; best = NOTES[r] + ' major'; } if (b > bs) { bs = b; best = NOTES[r] + ' minor'; } }
  return { key: best, keyConfidence: round2(bs) };
}

// ---------- structure: bars, phrases, energy, intro/drops/outro ----------
function structure(F, grid, x, sr) {
  const { rms, low, n, fps } = F;
  const beat = grid.period; // frames
  // downbeat: of the 4 beat positions in a bar, which one starts bars (strongest low end + onsets)
  const score4 = [0, 0, 0, 0];
  for (let k = 0; ; k++) { const f = Math.round(grid.offset + k * beat); if (f >= n) break; score4[k % 4] += low[f] * 2 + F.env[f]; }
  const db = score4.indexOf(Math.max(...score4));
  let first = grid.offset + db * beat; while (first - 4 * beat >= 0) first -= 4 * beat; // earliest downbeat in the song
  const barF = 4 * beat, nb = Math.floor((n - first) / barF);
  const bars = [];
  let maxE = 0;
  for (let b = 0; b < nb; b++) {
    const f0 = Math.floor(first + b * barF), f1 = Math.floor(first + (b + 1) * barF);
    let s = 0, sl = 0; for (let f = f0; f < f1; f++) { s += rms[f]; sl += low[f]; }
    const e = s / (f1 - f0), l = sl / (f1 - f0);
    bars.push({ t: f0 / fps, e, l }); if (e > maxE) maxE = e;
  }
  for (const b of bars) { b.e = b.e / (maxE || 1); b.l = b.l / (maxE || 1); }
  // phrase offset: phrases are 8 bars; pick the offset whose boundaries line up with the biggest energy changes
  const nov = bars.map((b, i) => i === 0 ? 0 : Math.abs(b.e - bars[i - 1].e) + Math.abs(b.l - bars[i - 1].l));
  let po = 0, ps = -1;
  for (let o = 0; o < 8; o++) { let s = 0; for (let i = o; i < bars.length; i += 8) s += nov[i]; if (s > ps) { ps = s; po = o; } }
  const phrases = []; for (let i = po; i < bars.length; i += 8) phrases.push(i);
  // per-phrase energy
  const ph = phrases.map(i => { const seg = bars.slice(i, i + 8); return { bar: i, t: bars[i].t, e: seg.reduce((a, b) => a + b.e, 0) / seg.length, l: seg.reduce((a, b) => a + b.l, 0) / seg.length }; });
  const sorted = ph.map(p => p.e + p.l).sort((a, b) => a - b), hiLevel = sorted[Math.floor(sorted.length * 0.7)] || 1;
  const strong = p => p.e + p.l >= hiLevel * 0.9;
  const firstStrong = ph.findIndex(strong);
  const introEnd = firstStrong > 0 ? ph[firstStrong].t : (ph[0] ? ph[0].t : 0);
  const drops = ph.filter((p, i) => i > 0 && strong(p) && (ph[i - 1].e + ph[i - 1].l) < (p.e + p.l) * 0.85).map(p => p.t);
  if (firstStrong >= 0 && !drops.includes(ph[firstStrong].t)) drops.unshift(ph[firstStrong].t);
  let lastStrong = -1; ph.forEach((p, i) => { if (strong(p)) lastStrong = i; });
  const outroStart = lastStrong >= 0 && lastStrong + 1 < ph.length ? ph[lastStrong + 1].t : (ph.length ? ph[ph.length - 1].t : n / fps);
  return { firstBeat: first / fps, bars: bars.map(b => [round2(b.t), round2(b.e), round2(b.l)]), phraseBar: po, phrases: ph.map(p => ({ t: round2(p.t), bar: p.bar, e: round2(p.e + p.l) })), introEnd, drops: drops.slice(0, 6), outroStart };
}

function loudnessOf(x) { let s = 0, c = 0; for (let i = 0; i < x.length; i += 4) { s += x[i] * x[i]; c++; } return 20 * Math.log10(Math.sqrt(s / Math.max(1, c)) + 1e-9); }

export async function analyzeSamples(x, sr, tagBpm, { full = false, tagKey = null } = {}) {
  const F = features(x, sr); if (!F) return null;
  let max = 0; for (const v of F.rms) if (v > max) max = v;
  if (max < 1e-4) return null;
  let startF = 0; const thr = max * 0.06; for (let f = 0; f < F.n; f++) if (F.rms[f] > thr) { startF = f; break; }
  await tick();
  const g = tempo(F, tagBpm, startF);
  await tick();
  const st = structure(F, g, x, sr);
  const loud = loudnessOf(x);
  let od = 0; for (let f = startF; f < F.n; f++) od += F.env[f]; const dens = od / Math.max(1, F.n - startF);
  const energy = 0.5 * clamp((loud + 28) / 20, 0, 1) + 0.3 * clamp(dens / 0.12, 0, 1) + 0.2 * clamp((g.bpm - 85) / 50, 0, 1);
  const peaks = []; const step = Math.max(1, Math.floor(F.n / 160));
  for (let f = 0; f < F.n; f += step) { let m = 0; for (let k = f; k < Math.min(F.n, f + step); k++) m = Math.max(m, F.rms[k]); peaks.push(round2(m / max)); }
  const out = { bpm: Math.round(g.bpm * 100) / 100, bpmSource: 'detected', tagBpm: tagBpm || null, firstBeat: st.firstBeat, audioStart: startF / F.fps, energy: round2(energy), loudness: round1(loud), headSeconds: x.length / sr, peaks, gridConfidence: round2(g.confidence), ...st, full };
  if (full) { const k = await detectKey(x, sr); out.key = tagKey || k.key; out.detectedKey = k.key; out.keyConfidence = k.keyConfidence; }
  else out.key = tagKey || null;
  return out;
}

// YouTube audio cannot be read by the page: no tempo or beat grid, so these get volume fades.
export function ytGuess(track) {
  const e = { hype: 0.85, amapiano: 0.65, owambe: 0.75, chill: 0.3, rnb: 0.4, alte: 0.35, afrohouse: 0.7, edm: 0.85, hiphop: 0.7, dancehall: 0.7, house: 0.75, afrobeats: 0.65 }[track.crate] ?? 0.6;
  return { bpm: 0, yt: true, bpmSource: 'none', firstBeat: 0, audioStart: track.kind === 'video' ? 0 : 0.4, energy: e, loudness: null, peaks: null, guessed: true };
}
export function quickGuess(track) {
  if (track.source === 'youtube') return ytGuess(track);
  const bpm = track.tagBpm || 112;
  const moodE = { Energizing: 0.85, Aggressive: 0.9, Excited: 0.8, Upbeat: 0.75, Fiery: 0.85, Empowering: 0.7, Cool: 0.55, Easygoing: 0.4, Peaceful: 0.25, Romantic: 0.4, Sensual: 0.45, Sentimental: 0.35, Melancholy: 0.3, Brooding: 0.45, Defiant: 0.7, Rowdy: 0.85, Yearning: 0.35, Sophisticated: 0.5, Stirring: 0.6 }[track.mood] ?? 0.6;
  return { bpm, bpmSource: track.tagBpm ? 'tag' : 'guess', firstBeat: 0, audioStart: 0, energy: round2(0.6 * moodE + 0.4 * clamp((bpm - 85) / 60, 0, 1)), loudness: null, peaks: null, key: track.key || null, guessed: true };
}

// Quick look at the first ~35 s so the song can start.
export async function analyzeTrack(track, { timeout = 15000 } = {}) {
  if (fullCache.has(track.id)) { const f = await fullCache.get(track.id).catch(() => null); if (f && f.full) return f; }
  if (cache.has(track.id)) return cache.get(track.id);
  const p = (async () => {
    if (track.source === 'youtube') return ytGuess(track);
    const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), timeout);
    try {
      const ab = await fetchBytes(track, track.source === 'native' ? FULL_BYTES : track.file ? 3_000_000 : HEAD_BYTES, ctl.signal); // native files are fragmented MP4s: decode them whole
      const { x, sr } = await decodeMono(ab);
      return (await analyzeSamples(x, sr, track.tagBpm, { tagKey: track.key })) || quickGuess(track);
    } catch (e) { const g = quickGuess(track); g.error = String(e.message || e); return g; }
    finally { clearTimeout(to); }
  })();
  cache.set(track.id, p);
  return p;
}

// Whole-song analysis, run in the background for the songs about to play.
export function analyzeFull(track, { timeout = 60000 } = {}) {
  if (track.source === 'youtube') return Promise.resolve(ytGuess(track));
  if (fullCache.has(track.id)) return fullCache.get(track.id);
  const p = (async () => {
    const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), timeout);
    try {
      const ab = await fetchBytes(track, FULL_BYTES, ctl.signal);
      if (!track.file && ab.byteLength < FULL_BYTES) try { keepBlob(track.id, ab.slice(0)); } catch (e) {}
      const { x, sr } = await decodeMono(ab);
      const r = await analyzeSamples(x, sr, track.tagBpm, { full: true, tagKey: track.key });
      if (r) { r.duration = x.length / sr; cache.set(track.id, Promise.resolve(r)); }
      return r || analyzeTrack(track);
    } catch (e) { return analyzeTrack(track); }
    finally { clearTimeout(to); }
  })();
  fullCache.set(track.id, p);
  return p;
}
