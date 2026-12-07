# YouTube refuses to play in this sandbox (bot check), which makes a good test of the fallback:
# after 3 refusals DJ Ski must switch to Audius and keep the set going.
import asyncio, os
from urllib.parse import urlparse, unquote
from playwright.async_api import async_playwright
async def main():
    async with async_playwright() as p:
        u = urlparse(os.environ['HTTPS_PROXY'])
        proxy = {'server': f'http://{u.hostname}:{u.port}', 'username': unquote(u.username or ''), 'password': unquote(u.password or ''), 'bypass': 'localhost,127.0.0.1'}
        b = await p.chromium.launch(proxy=proxy, args=['--autoplay-policy=no-user-gesture-required']); pg = await b.new_page(viewport={'width':390,'height':844}); errs=[]
        pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.goto('http://localhost:8790/', wait_until='networkidle')
        await pg.click('[data-go="genre:afrobeats"]')
        for i in range(10):
            await pg.wait_for_timeout(10000)
            r = await pg.evaluate("({a: __dj.A.track && [__dj.A.track.source, __dj.A.track.title], playing: __dj.A.playing, t: __dj.A.t.toFixed(1), fails: __dj._ytFails, q: __dj.queue.slice(0,3).map(q=>q.track.source+':'+q.track.title)})")
            print(i, r, flush=True)
            if r['playing'] and r['a'] and r['a'][0]=='audius': break
        print(await pg.evaluate("Array.from(document.querySelectorAll('#log li')).map(l=>l.textContent)"))
        print(errs); await b.close()
asyncio.run(main())
