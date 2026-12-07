import asyncio, sys, json, os
from urllib.parse import urlparse, unquote
from playwright.async_api import async_playwright
URL = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8765/'
GENRE = sys.argv[2] if len(sys.argv) > 2 else 'afrobeats'
async def main():
    async with async_playwright() as p:
        u = urlparse(os.environ['HTTPS_PROXY'])
        proxy = {'server': f'http://{u.hostname}:{u.port}', 'username': unquote(u.username or ''), 'password': unquote(u.password or ''), 'bypass': 'localhost,127.0.0.1'}
        b = await p.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'], proxy=proxy)
        ctx = await b.new_context(ignore_https_errors=True, viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
        page = await ctx.new_page()
        errs = []
        page.on('console', lambda m: errs.append(f'{m.type}: {m.text}') if m.type == 'error' else None)
        page.on('response', lambda r: errs.append(f'HTTP {r.status} {r.url[:110]}') if r.status >= 400 else None)
        page.on('requestfailed', lambda r: errs.append(f'FAILED {r.failure} {r.url[:110]}'))
        page.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)))
        await page.goto(URL, wait_until='networkidle')
        await page.click(f'[data-genre={GENRE}]')
        await page.wait_for_function('window.__dj && window.__dj.A && window.__dj.A.playing && window.__dj.queue.length && window.__dj.queue[0].info', timeout=60000)
        await page.wait_for_timeout(3000)
        info = await page.evaluate('() => ({cur: [__dj.A.track.title, __dj.A.track.artist, __dj.A.info.bpm, __dj.A.info.bpmSource, __dj.A.dur], q: __dj.queue.map(q => [q.track.title, q.track.artist, q.info && q.info.bpm])})')
        print(json.dumps(info))
        await page.evaluate('() => { __dj.blendBars = 8; const a = __dj.A; a.el.currentTime = Math.max(5, a.dur - 7 - 8*4*60/a.info.bpm - 30); }')
        await page.wait_for_function('window.__dj.trans && window.__dj.trans.startedAt', timeout=60000)
        await page.wait_for_timeout(7000)
        st = await page.evaluate('() => ({style: __dj.trans && __dj.trans.style, rate: __dj.trans && __dj.trans.rate, p: __dj.trans && __dj.trans.progress, decks: __dj.engine.decks.map(d => [d.track && d.track.title, Math.round(d.t*10)/10, d.el.playbackRate.toFixed(4), d.fader.gain.value.toFixed(2), d.low.gain.value.toFixed(1)]), phase: [__dj.A.beatPhase(), __dj.B.beatPhase()]})')
        print('mid', json.dumps(st))
        await page.screenshot(path='shots/phone-booth-mixing.png')
        await page.wait_for_function('!window.__dj.trans', timeout=60000)
        await page.wait_for_timeout(1500)
        print('after', await page.evaluate('() => [__dj.A.track.title, __dj.A.playing, __dj.history.length]'))
        log = await page.evaluate('() => Array.from(document.querySelectorAll("#log li")).map(l => l.className + ": " + l.textContent)')
        print('\n'.join(log))
        print('ERRORS', errs)
        await b.close()
asyncio.run(main())
