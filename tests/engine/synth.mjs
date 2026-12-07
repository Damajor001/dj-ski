// Synthetic tracks with a known grid: checks tempo, downbeat, phrases, drops.
globalThis.window = {};
const { analyzeSamples } = await import('../../js/analyzer.js');
function synth({ bpm, first, secs, dropBar, sr = 22050, seed = 1 }) {
  const x = new Float32Array(Math.floor(secs * sr)); const spb = 60 / bpm;
  let r = seed; const rnd = () => (r = (r * 16807) % 2147483647) / 2147483647 - 0.5;
  for (let i = 0; i < x.length; i++) {
    const t = i / sr; const tb = t - first; let v = 0.02 * rnd();
    if (tb >= 0) {
      const beat = Math.floor(tb / spb), ph = tb - beat * spb, bar = Math.floor(beat / 4), inBar = beat % 4;
      const big = bar >= dropBar;
      const kick = Math.sin(2 * Math.PI * (55 + 90 * Math.exp(-ph * 35)) * ph) * Math.exp(-ph * 9) * (inBar === 0 ? 1 : 0.75) * (big ? 1 : 0.35);
      const hat = (Math.abs((tb / (spb / 2)) % 1) < 0.02 ? rnd() * 0.6 : 0) * (big ? 1 : 0.4);
      const chord = 0.12 * Math.sin(2 * Math.PI * 220 * t) + 0.09 * Math.sin(2 * Math.PI * 261.6 * t) + 0.08 * Math.sin(2 * Math.PI * 329.6 * t);
      v += 0.8 * kick + hat + chord * (big ? 1 : 0.6);
    }
    x[i] = v;
  }
  return x;
}
const cases = [{ bpm: 112.4, first: 0.37, secs: 150, dropBar: 16 }, { bpm: 104, first: 1.1, secs: 180, dropBar: 8 }, { bpm: 122.5, first: 0.05, secs: 120, dropBar: 16 }, { bpm: 96.3, first: 2.0, secs: 200, dropBar: 24 }];
let ok = 0;
for (const c of cases) {
  const t0 = Date.now();
  const r = await analyzeSamples(synth(c), 22050, null, { full: true });
  const spb = 60 / c.bpm; const bar = 4 * spb;
  let off = ((r.firstBeat - c.first) % bar + bar) % bar; if (off > bar / 2) off -= bar;
  // drift over the song: predicted beat 300 vs truth
  const nBeats = Math.floor((c.secs - c.first) / spb) - 4;
  const drift = (r.firstBeat + nBeats * 60 / r.bpm) - (c.first + nBeats * spb);
  const driftMod = ((drift % spb) + spb) % spb; const dErr = Math.min(driftMod, spb - driftMod);
  const dropT = c.first + c.dropBar * bar;
  const dropFound = r.drops.some(d => Math.abs(d - dropT) < 0.1);
  const pass = Math.abs(r.bpm - c.bpm) < 0.05 && Math.abs(off) < 0.02 && dErr < 0.02 && dropFound;
  ok += pass;
  console.log(pass ? 'PASS' : 'FAIL', `bpm ${c.bpm} -> ${r.bpm}`, `downbeat err ${(off * 1000).toFixed(1)} ms`, `drift after ${nBeats} beats ${(dErr * 1000).toFixed(1)} ms`, `drop@${dropT.toFixed(2)} found ${dropFound} [${r.drops.map(d => d.toFixed(2))}]`, `intro end ${r.introEnd.toFixed(2)} outro ${r.outroStart.toFixed(1)} key ${r.key}`, `${Date.now() - t0} ms`);
}
console.log(`${ok}/${cases.length} synthetic tracks`);
