# DJ.ski v1.2 mix test: real browser, Web Audio decks, synthetic songs with a KNOWN beat grid.
# Measures (1) where DJ Ski leaves the song (mid-song, on a phrase line), (2) true beat-phase error
# between the decks during the audible part of each blend, (3) the gain / bass-swap curves, (4) clipping.
import asyncio, sys, os, math, struct, wave, json, random
from urllib.parse import urlparse, unquote
from playwright.async_api import async_playwright
URL = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8767/'
OUT = sys.argv[2] if len(sys.argv) > 2 else 'mix_results.json'
SONGS = [  # name, bpm, first downbeat (s), drop bar, seconds, chord root Hz
  ('Test DJ - Lagos Groove', 112.0, 0.30, 8, 100, 220.0),
  ('Test DJ - Island Bounce', 114.0, 0.80, 8, 100, 246.9),
  ('Test DJ - Yaba Nights', 110.0, 0.55, 16, 100, 196.0),
]
def make(path, bpm, first, drop, secs, root, sr=22050):
    random.seed(bpm)
    w = wave.open(path, 'w'); w.setnchannels(1); w.setsampwidth(2); w.setframerate(sr)
    spb = 60 / bpm; fr = bytearray()
    for i in range(int(sr * secs)):
        t = i / sr; tb = t - first; v = 0.01 * (random.random() - .5)
        if tb >= 0:
            beat = int(tb / spb); ph = tb - beat * spb; bar = beat // 4; big = bar >= drop and not (40 <= bar < 44)
            kick = math.sin(2 * math.pi * (55 + 90 * math.exp(-ph * 35)) * ph) * math.exp(-ph * 9) * (1 if beat % 4 == 0 else .75) * (1 if big else .35)
            hat = ((random.random() - .5) * .5 if (tb % (spb / 2)) < .012 else 0) * (1 if big else .4)
            ch = .1 * math.sin(2 * math.pi * root * t) + .07 * math.sin(2 * math.pi * root * 1.2599 * t) + .06 * math.sin(2 * math.pi * root * 1.4983 * t)
            v += .7 * kick + hat + ch * (1 if big else .6)
        fr += struct.pack('<h', int(max(-1, min(1, v)) * 26000))
    w.writeframes(bytes(fr)); w.close()

TRUTH_JS = """(truth) => { const d = __dj; const pos = deck => { const tr = deck.track; if (!tr) return null; const k = Object.keys(truth).find(n => tr.title && n.includes(tr.title)); if (!k) return null; const [bpm, first] = truth[k]; return { beats: (deck.t - first) / (60 / bpm), spb: 60 / bpm / (deck.el.playbackRate || 1), t: deck.t, rate: deck.el.playbackRate }; };
  const a = pos(d.A), b = pos(d.B), T = d.trans; const e = d.engine;
  return { a, b, trans: T ? { type: T.type, line: T.ctxLine, D: T.D, now: e.ctx.currentTime, playing: !!T.playing } : null,
    ga: d.A.fader ? d.A.fader.gain.value : null, gb: d.B.fader ? d.B.fader.gain.value : null, la: d.A.low ? d.A.low.gain.value : null, lb: d.B.low ? d.B.low.gain.value : null, level: e.level() }; }"""

async def main():
    os.makedirs('/tmp/djmix', exist_ok=True)
    files, truth = [], {}
    for n, bpm, first, drop, secs, root in SONGS:
        p = f'/tmp/djmix/{n}.wav'
        if not os.path.exists(p): make(p, bpm, first, drop, secs, root)
        files.append(p); truth[n.split(' - ')[1]] = [bpm, first]
    async with async_playwright() as pw:
        u = urlparse(os.environ.get('HTTPS_PROXY', ''))
        proxy = {'server': f'http://{u.hostname}:{u.port}', 'username': unquote(u.username or ''), 'password': unquote(u.password or ''), 'bypass': 'localhost,127.0.0.1'} if u.hostname else None
        b = await pw.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'], proxy=proxy)
        ctx = await b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
        pg = await ctx.new_page(); errs = []
        pg.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)))
        await pg.goto(URL, wait_until='load'); await pg.evaluate("localStorage.setItem('djski.talk','0'); localStorage.setItem('djski.mixstyle','long')"); await pg.reload(wait_until='load')
        await pg.click('#settingsBtn'); await pg.set_input_files('#fileIn', files); await pg.wait_for_timeout(1500)
        await pg.click('#mixMine')
        await pg.wait_for_function('__dj.A && __dj.A.track && __dj.A.playing', timeout=30000)
        results = []
        async def watch(label, max_s=110, mixnow=False, style=None):
            if style: await pg.evaluate(f"__dj.setMixStyle('{style}')")
            # wait for the next song's full analysis so the plan uses phrases
            await pg.wait_for_function('__dj.queue[0] && __dj.queue[0].info && __dj.queue[0].info.full && __dj.A.info && __dj.A.info.full', timeout=60000)
            await pg.evaluate('__dj.plan = null'); await pg.wait_for_timeout(300)
            if mixnow: await pg.evaluate('__dj.mixNow()'); await pg.wait_for_timeout(400)
            plan = await pg.evaluate('(() => { const p = __dj.plan; if (!p) return null; const a = __dj.A; return { type: p.type, L: p.L, outAt: p.outAt, inAt: p.inAt, dur: a.dur, aTitle: a.track.title, bTitle: p.q.track.title, label: p.label, firstA: a.info.firstBeat, bpmA: a.info.bpm, firstB: (p.q.info||{}).firstBeat, bpmB: (p.q.info||{}).bpm, phrasesA: (a.info.phrases||[]).map(x=>x.t).slice(0,20), introEndB: (p.q.info||{}).introEnd, dropsB: (p.q.info||{}).drops } })()')
            samples, started, done = [], False, False
            for _ in range(int(max_s * 20)):
                s = await pg.evaluate(TRUTH_JS, truth)
                if s['trans']: started = True
                if started and s['trans'] and s['trans']['playing'] and s['a'] and s['b'] and s['trans']['now'] >= s['trans']['line']:
                    rel = s['trans']['now'] - s['trans']['line']
                    d = (s['b']['beats'] - s['a']['beats']); f = d - round(d)
                    samples.append({ 'rel': round(rel, 3), 'err_ms': round(f * s['a']['spb'] * 1000, 2), 'ga': s['ga'], 'gb': s['gb'], 'la': s['la'], 'lb': s['lb'], 'level': s['level'], 'bar_offset': round(d / 4, 3) })
                if started and not s['trans']: done = True; break
                await pg.wait_for_timeout(50)
            st = await pg.evaluate('__dj.stats.phase.slice(-1)[0] || null')
            ae = sorted(abs(x['err_ms']) for x in samples if x['gb'] is not None and x['gb'] > 0.05) or [0]
            r = { 'label': label, 'plan': plan, 'done': done, 'n': len(samples), 'true_phase_ms_median': ae[len(ae) // 2], 'true_phase_ms_p95': ae[int(len(ae) * .95)] if len(ae) > 1 else ae[0], 'true_phase_ms_max': ae[-1], 'engine_reported': st,
                  'peak_level': max([x['level'] for x in samples] or [0]), 'curve': samples[::max(1, len(samples) // 24)] }
            if plan and plan['bpmA']:
                bar = 240 / plan['bpmA']; k = (plan['outAt'] - SONGS[[s[0].split(' - ')[1] for s in SONGS].index(plan['aTitle'])][2]) / bar
                r['outAt_fraction'] = round(plan['outAt'] / plan['dur'], 3); r['outAt_bars_from_true_downbeat'] = round(k, 3)
            print(json.dumps({k: v for k, v in r.items() if k != 'curve'}), flush=True)
            results.append(r)
        await watch('planned mid-song transition (Long blends)')
        await watch('Mix now (Long blends)', mixnow=True)
        await watch('Mix now (Quick cuts)', mixnow=True, style='quick')
        json.dump({'results': results, 'errors': errs}, open(OUT, 'w'), indent=1)
        print('page errors:', errs[:5])
        await b.close()
asyncio.run(main())
