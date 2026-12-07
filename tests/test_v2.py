# v1.1 headless checks: home UI, text command parsing -> YouTube search via the worker,
# start of a set (YouTube deck loads), booth buttons, request sheet, local-file mixing.
import asyncio, sys, os, math, struct, wave
from urllib.parse import urlparse, unquote
from playwright.async_api import async_playwright
URL = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8766/'
SHOTS = sys.argv[2] if len(sys.argv) > 2 else 'shots'
def make_wav(path, bpm=112, secs=40, f=220):
    sr = 22050; w = wave.open(path, 'w'); w.setnchannels(1); w.setsampwidth(2); w.setframerate(sr)
    spb = 60 / bpm; frames = bytearray()
    for i in range(int(sr * secs)):
        t = i / sr; ph = t % spb
        kick = math.sin(2 * math.pi * (60 + 80 * math.exp(-ph * 30)) * ph) * math.exp(-ph * 8) if t > 0.5 else 0
        tone = 0.2 * math.sin(2 * math.pi * f * t) if t > 0.5 else 0
        frames += struct.pack('<h', int(max(-1, min(1, 0.7 * kick + tone)) * 30000))
    w.writeframes(bytes(frames)); w.close()
async def main():
    os.makedirs('/tmp/djl', exist_ok=True)
    make_wav('/tmp/djl/Tester - Song One.wav', 112, 40, 220); make_wav('/tmp/djl/Tester - Song Two.wav', 114, 40, 330)
    async with async_playwright() as p:
        u = urlparse(os.environ['HTTPS_PROXY'])
        proxy = {'server': f'http://{u.hostname}:{u.port}', 'username': unquote(u.username or ''), 'password': unquote(u.password or ''), 'bypass': 'localhost,127.0.0.1'}
        b = await p.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'], proxy=proxy)
        ctx = await b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
        pg = await ctx.new_page(); errs = []
        pg.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)))
        pg.on('console', lambda m: errs.append(m.text[:200]) if m.type == 'error' else None)
        await pg.goto(URL, wait_until='networkidle'); await pg.wait_for_timeout(1200)
        await pg.screenshot(path=f'{SHOTS}/v2-home.png')
        print('guide visible:', await pg.is_visible('#guide'))
        # 1) text request -> YouTube
        await pg.fill('#ask', 'Play Burna Boy then mix into Asake'); await pg.click('.go-btn')
        await pg.wait_for_function('window.__dj && window.__dj.queue.length + (window.__dj.A && window.__dj.A.track ? 1 : 0) >= 2', timeout=40000)
        await pg.wait_for_timeout(4000)
        st = await pg.evaluate("({a: __dj.A.track && [__dj.A.track.source, __dj.A.track.artist, __dj.A.track.title], kind: __dj.A.kind, q: __dj.queue.slice(0,4).map(q => [q.track.source, q.track.artist, q.track.title]), err: __dj.A.lastError || null, state: __dj.A.state})")
        print('set from text:', st)
        await pg.wait_for_timeout(8000)
        st2 = await pg.evaluate("({a: __dj.A.track && __dj.A.track.title, kind: __dj.A.kind, state: __dj.A.state, t: __dj.A.t, q: __dj.queue.length, log: Array.from(document.querySelectorAll('#log li')).slice(-6).map(l => l.className + ': ' + l.textContent)})")
        print('after 30s:', st2)
        await pg.screenshot(path=f'{SHOTS}/v2-booth.png')
        # 2) buttons + command
        await pg.click('[data-act=harder]'); await pg.wait_for_timeout(5000)
        print('after Harder crates:', await pg.evaluate('__dj.crates'), 'queue:', await pg.evaluate('__dj.queue.slice(0,3).map(q=>q.track.artist+" - "+q.track.title)'))
        # request sheet
        await pg.click('[data-act=request]'); await pg.fill('#reqQ', 'Rema Calm Down'); await pg.click('#reqFind')
        await pg.wait_for_selector('#reqResults .result', timeout=20000)
        print('request results:', await pg.eval_on_selector_all('#reqResults .result b', 'els => els.slice(0,3).map(e => e.textContent)'))
        await pg.screenshot(path=f'{SHOTS}/v2-request.png')
        await pg.click('#reqResults [data-next="0"]'); await pg.wait_for_timeout(800)
        print('queue head after Next:', await pg.evaluate('__dj.queue[0] && __dj.queue[0].track.title'))
        # 3) stop, then local files (Web Audio mixing)
        await pg.click('[data-act=stop]'); await pg.wait_for_timeout(1500)
        print('home after stop:', await pg.is_visible('#home'))
        await pg.click('[data-go=local]')
        await pg.set_input_files('#fileIn', ['/tmp/djl/Tester - Song One.wav', '/tmp/djl/Tester - Song Two.wav'])
        await pg.wait_for_timeout(800); print('mine count:', await pg.inner_text('#mineCount')); await pg.click('#mixMine', force=True)
        await pg.wait_for_function('window.__dj.A && window.__dj.A.track && window.__dj.A.playing', timeout=30000)
        await pg.wait_for_timeout(3000)
        print('local:', await pg.evaluate("({t: __dj.A.track.title, artist: __dj.A.track.artist, kind: __dj.A.kind, bpm: __dj.A.info && __dj.A.info.bpm, level: __dj.engine.level(), q: __dj.queue.map(q=>q.track.title)})"))
        await pg.evaluate("__dj.A.el.currentTime = 20"); await pg.wait_for_timeout(9000)
        print('local transition:', await pg.evaluate("({trans: __dj.trans && __dj.trans.style, cur: __dj.A.track && __dj.A.track.title, log: Array.from(document.querySelectorAll('#log li')).slice(-3).map(l => l.textContent)})"))
        print('errors:', [e for e in errs if 'favicon' not in e][:8])
        await b.close()
asyncio.run(main())
