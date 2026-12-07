import asyncio, os, json
from urllib.parse import urlparse, unquote
from playwright.async_api import async_playwright
async def main():
    async with async_playwright() as pw:
        u = urlparse(os.environ['HTTPS_PROXY'])
        proxy = {'server': f'http://{u.hostname}:{u.port}', 'username': unquote(u.username or ''), 'password': unquote(u.password or ''), 'bypass': 'localhost,127.0.0.1'}
        b = await pw.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'], proxy=proxy)
        ctx = await b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
        pg = await ctx.new_page()
        await pg.goto('https://dj-ski.pages.dev/', wait_until='load'); await pg.evaluate("localStorage.setItem('djski.talk','1'); localStorage.setItem('djski.mixstyle','long')"); await pg.reload(wait_until='load')
        await pg.fill('#cmd', 'Play Rema Calm Down'); await pg.press('#cmd', 'Enter')
        await pg.wait_for_function('__dj.A && __dj.A.track && __dj.A.playing && __dj.A.kind === "audio"', timeout=60000)
        await pg.wait_for_function('__dj.A.info && __dj.A.info.full && __dj.queue[0] && __dj.queue[0].info && __dj.queue[0].info.full', timeout=90000)
        await pg.evaluate('__dj.A.el.currentTime = 40'); await pg.wait_for_timeout(2500)
        await pg.screenshot(path='/workspace/work/djski/shots/v3-booth-planned.png')
        await pg.fill('#cmd', 'mix now'); await pg.press('#cmd', 'Enter')
        await pg.wait_for_function('__dj.trans && __dj.engine.ctx.currentTime > __dj.trans.ctxLine + 1.5', timeout=40000)
        await pg.wait_for_timeout(1500)
        await pg.screenshot(path='/workspace/work/djski/shots/v3-booth-mixing.png')
        print(json.dumps(await pg.evaluate("({ a: __dj.A.track.title, b: __dj.B.track && __dj.B.track.title, label: __dj.trans && __dj.trans.label, lock: __dj.trans && __dj.trans.samples.slice(-10).map(s => Math.round(s.err*1000)), log: Array.from(document.querySelectorAll('#log li')).slice(0,6).map(l=>l.className+': '+l.textContent) })")))
        await b.close()
asyncio.run(main())
