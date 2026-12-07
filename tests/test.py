import asyncio, sys, json
from playwright.async_api import async_playwright
URL = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8765/'
async def main():
    async with async_playwright() as p:
        import os
        from urllib.parse import urlparse, unquote
        u = urlparse(os.environ['HTTPS_PROXY'])
        proxy = {'server': f'http://{u.hostname}:{u.port}', 'username': unquote(u.username or ''), 'password': unquote(u.password or ''), 'bypass': 'localhost,127.0.0.1'}
        b = await p.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'], proxy=proxy)
        ctx = await b.new_context(ignore_https_errors=True, viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
        page = await ctx.new_page()
        errs = []
        page.on('console', lambda m: errs.append(f'{m.type}: {m.text}') if m.type in ('error',) else None)
        page.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)))
        await page.goto(URL, wait_until='networkidle')
        await page.wait_for_timeout(2600)
        await page.screenshot(path='shots/home.png')
        # search
        await page.fill('#q', 'asake')
        try:
            await page.wait_for_selector('.result', timeout=30000)
        except Exception as e:
            print('SEARCH FAIL', await page.inner_text('#results'), errs)
        n = await page.locator('.result').count()
        print('search results', n)
        await page.screenshot(path='shots/search.png')
        await page.fill('#q', '')
        await page.click('[data-genre=amapiano]')
        await page.wait_for_function('window.__dj && window.__dj.A && window.__dj.A.track', timeout=60000)
        for i in range(30):
            await page.wait_for_timeout(1000)
            st = await page.evaluate('''() => { const d = window.__dj; return { cur: d.A.track && d.A.track.title, t: d.A.t, playing: d.A.playing, info: d.A.info && {bpm: d.A.info.bpm, src: d.A.info.bpmSource, det: d.A.info.detectedBpm, fb: d.A.info.firstBeat, e: d.A.info.energy, err: d.A.info.error}, q: d.queue.map(q => [q.track.title, q.info && q.info.bpm, q.info && q.info.bpmSource]), level: d.engine.level(), webaudio: d.engine.webaudio } }''')
            if i in (5, 15, 29): print(json.dumps(st)[:900])
            if st['q'] and len([x for x in st['q'] if x[1]]) >= 3 and st['t'] > 8: break
        # command tests
        await page.fill('#cmd', 'switch to afrobeats and make it louder'); await page.press('#cmd', 'Enter')
        await page.wait_for_timeout(6000)
        await page.fill('#cmd', 'shout out Tunde'); await page.press('#cmd', 'Enter')
        await page.wait_for_timeout(1500)
        # force a quick transition to test the mix
        await page.evaluate('() => { window.__dj.blendBars = 4; }')
        await page.fill('#cmd', 'skip'); await page.press('#cmd', 'Enter')
        await page.wait_for_function('window.__dj.trans && window.__dj.trans.startedAt', timeout=40000)
        await page.wait_for_timeout(2500)
        st = await page.evaluate('() => ({trans: window.__dj.trans && {style: window.__dj.trans.style, rate: window.__dj.trans.rate, synced: window.__dj.trans.synced, p: window.__dj.trans.progress}, decks: window.__dj.engine.decks.map(d => [d.track && d.track.title, d.t, d.el.playbackRate, d.fader.gain.value])})')
        print('mid-transition', json.dumps(st))
        await page.screenshot(path='shots/booth.png')
        await page.wait_for_function('!window.__dj.trans', timeout=40000)
        st = await page.evaluate('() => ({cur: window.__dj.A.track.title, t: window.__dj.A.t, playing: window.__dj.A.playing, hist: window.__dj.history.map(h=>h.title)})')
        print('after', json.dumps(st))
        log = await page.evaluate('() => Array.from(document.querySelectorAll("#log li")).map(l => l.className + ": " + l.textContent)')
        print('\n'.join(log[-14:]))
        await page.click('[data-tab=queue]'); await page.wait_for_timeout(500)
        await page.screenshot(path='shots/queue.png')
        print('ERRORS', errs)
        await b.close()
asyncio.run(main())
