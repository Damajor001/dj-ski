# Seeds -> endless set that flows from them. Real network: worker (YouTube search, Groq vibe), Audius.
import asyncio, sys, os, json
from urllib.parse import urlparse, unquote
from playwright.async_api import async_playwright
URL = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8767/'
SEEDS = sys.argv[2].split('|') if len(sys.argv) > 2 else ['Play Asake Lonely at the Top', 'Play Rema Calm Down', 'Play Kabza De Small amapiano']
SHOTS = '/workspace/work/djski/shots'
async def main():
    out = []
    async with async_playwright() as pw:
        u = urlparse(os.environ['HTTPS_PROXY'])
        proxy = {'server': f'http://{u.hostname}:{u.port}', 'username': unquote(u.username or ''), 'password': unquote(u.password or ''), 'bypass': 'localhost,127.0.0.1'}
        b = await pw.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'], proxy=proxy)
        for i, seed in enumerate(SEEDS):
            ctx = await b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
            pg = await ctx.new_page(); errs = []
            pg.on('pageerror', lambda e: errs.append(str(e)))
            await pg.goto(URL, wait_until='load'); await pg.evaluate("localStorage.setItem('djski.talk','1')")
            if i == 0: await pg.reload(wait_until='load'); await pg.wait_for_timeout(800); await pg.screenshot(path=f'{SHOTS}/v3-start.png')
            await pg.fill('#cmd', seed); await pg.press('#cmd', 'Enter')
            try: await pg.wait_for_function('__dj.A && __dj.A.track', timeout=45000)
            except Exception as e: errs.append('no first track: ' + str(e)[:80])
            try: await pg.wait_for_function('__dj.queue.length >= 2 && __dj.vibe', timeout=60000)
            except Exception as e: errs.append('queue/vibe slow')
            await pg.wait_for_timeout(9000)
            st = await pg.evaluate("""(() => { const d = __dj; const q = d.queue.map(x => { const i = x.info || x.track._info || {}; return { src: x.track.source, artist: x.track.artist, title: x.track.title, bpm: i.bpm, key: i.key, energy: i.energy, full: !!i.full }; });
              const a = d.A.track; const ai = d.A.info || {};
              return { first: a && { src: a.source, artist: a.artist, title: a.title, playing: d.A.playing, kind: d.A.kind, err: d.A.lastError || null, bpm: ai.bpm, key: ai.key }, genre: d.genre, vibe: d.vibe, target: d.target, queue: q, plan: d.plan && { type: d.plan.type, label: d.plan.label, outAt: d.plan.outAt, dur: d.A.dur },
                pool: d.pool.length, poolAudius: d.pool.filter(t => t.source === 'audius').length, log: Array.from(document.querySelectorAll('#log li')).slice(0, 8).map(l => l.className + ': ' + l.textContent) }; })()""")
            st['seed'] = seed; st['errors'] = errs[:5]
            print(json.dumps(st)[:1800], flush=True); out.append(st)
            await pg.screenshot(path=f'{SHOTS}/v3-booth-{i+1}.png')
            if i == 0:
                await pg.click('#reqBtn'); await pg.fill('#reqQ', 'Burna Boy Last Last'); await pg.click('#reqFind')
                try: await pg.wait_for_selector('#reqResults .result', timeout=25000)
                except Exception: pass
                await pg.wait_for_timeout(800); await pg.screenshot(path=f'{SHOTS}/v3-request.png'); await pg.keyboard.press('Escape')
                await pg.fill('#cmd', 'abeg make the crowd wild small'); await pg.press('#cmd', 'Enter'); await pg.wait_for_timeout(6000)
                out[-1]['freeform'] = await pg.evaluate("({ target: __dj.target, log: Array.from(document.querySelectorAll('#log li')).slice(0, 4).map(l => l.className + ': ' + l.textContent) })")
                print('FREEFORM', json.dumps(out[-1]['freeform']), flush=True)
            await pg.evaluate('__dj.stop(true)'); await ctx.close()
        await b.close()
    json.dump(out, open('flow_results.json', 'w'), indent=1)
asyncio.run(main())
