# Phone-sized screenshots for v1.1: home, and the booth mixing two songs picked from the phone.
import asyncio, os, shutil
from urllib.parse import urlparse, unquote
from playwright.async_api import async_playwright
URL = os.environ.get('URL', 'http://localhost:8790/')
async def main():
    shutil.copy('/tmp/djl/Tester - Song One.wav', '/tmp/djl/Test Tone - Lagos Groove.wav'); shutil.copy('/tmp/djl/Tester - Song Two.wav', '/tmp/djl/Test Tone - Island Bounce.wav')
    async with async_playwright() as p:
        u = urlparse(os.environ['HTTPS_PROXY'])
        proxy = {'server': f'http://{u.hostname}:{u.port}', 'username': unquote(u.username or ''), 'password': unquote(u.password or ''), 'bypass': 'localhost,127.0.0.1'}
        b = await p.chromium.launch(proxy=proxy, args=['--autoplay-policy=no-user-gesture-required'])
        ctx = await b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
        pg = await ctx.new_page()
        await pg.goto(URL, wait_until='networkidle'); await pg.wait_for_timeout(2600)
        await pg.screenshot(path='shots/v2-home.png')
        await pg.click('#guideOk')
        await pg.evaluate("document.querySelector('[data-go=local]').click()"); await pg.set_input_files('#fileIn', ['/tmp/djl/Test Tone - Lagos Groove.wav', '/tmp/djl/Test Tone - Island Bounce.wav'])
        await pg.wait_for_timeout(500); await pg.click('#mixMine', force=True)
        await pg.wait_for_function('__dj.A && __dj.A.playing', timeout=30000)
        await pg.evaluate('__dj.persona.talk = 0'); await pg.wait_for_timeout(5000)
        await pg.evaluate('window.scrollTo(0,0)'); await pg.wait_for_timeout(400)
        await pg.screenshot(path='shots/v2-booth.png')
        await b.close()
asyncio.run(main())
