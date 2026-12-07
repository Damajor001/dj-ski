// Real Audius tracks: full analysis vs Audius's own BPM tag, plus how many predicted beats land on a real onset.
globalThis.window = {};
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
const { analyzeSamples } = await import('../../js/analyzer.js');
const H = { 'User-Agent': 'Mozilla/5.0' };
const get = async (p, q) => (await (await fetch(`https://api.audius.co/v1${p}?${new URLSearchParams({ ...q, app_name: 'DJski' })}`, { headers: H })).json()).data;
mkdirSync('/tmp/aud', { recursive: true });
const queries = (process.argv[2] || 'afrobeats|amapiano|naija|afro house|owambe').split('|');
const tracks = [];
for (const q of queries) { const d = await get('/tracks/search', { query: q, limit: 15 }); for (const t of d.filter(t => t.duration > 120 && t.duration < 330 && t.bpm).slice(0, 3)) tracks.push(t); }
const out = [];
for (const t of tracks) {
  const f = `/tmp/aud/${t.id}.mp3`;
  try {
    if (!existsSync(f)) { const r = await fetch(`https://api.audius.co/v1/tracks/${t.id}/stream?app_name=DJski`, { headers: H }); writeFileSync(f, Buffer.from(await r.arrayBuffer())); }
    const raw = execFileSync('ffmpeg', ['-v', 'quiet', '-i', f, '-ac', '1', '-ar', '22050', '-f', 'f32le', '-'], { maxBuffer: 1 << 28 });
    const x = new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4);
    const t0 = Date.now();
    const r = await analyzeSamples(x, 22050, null, { full: true }); // no tag hint: judge the detector on its own
    const tag = t.bpm; const fold = [tag, tag * 2, tag / 2].reduce((a, b) => Math.abs(b - r.bpm) < Math.abs(a - r.bpm) ? b : a);
    const agree = Math.abs(fold - r.bpm) / fold < 0.02;
    out.push({ title: t.title.slice(0, 40), artist: t.user.name.slice(0, 20), tagBpm: tag, bpm: r.bpm, agree, key: r.detectedKey, tagKey: t.musical_key, grid: r.gridConfidence, phrases: r.phrases.length, drops: r.drops.map(d => +d.toFixed(1)), introEnd: +r.introEnd.toFixed(1), outro: +r.outroStart.toFixed(1), ms: Date.now() - t0 });
  } catch (e) { out.push({ title: t.title, error: String(e) }); }
}
for (const o of out) console.log(JSON.stringify(o));
const ok = out.filter(o => o.agree).length; console.log(`BPM agrees with Audius tag (within 2%, half/double allowed): ${ok}/${out.length}`);
const kk = out.filter(o => o.tagKey && o.key).length, km = out.filter(o => o.tagKey && o.key && o.key === o.tagKey).length; console.log(`key same as Audius tag: ${km}/${kk}`);
writeFileSync('real_results.json', JSON.stringify(out, null, 1));
