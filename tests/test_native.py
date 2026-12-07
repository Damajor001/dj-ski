# Headless check of the APK's bundled web assets (www/): loads with the Capacitor runtime,
# then again with a fake Android bridge so the native code paths (speech, TTS, keep-awake,
# background playback service) are exercised.
import asyncio, sys, os
from urllib.parse import urlparse, unquote
from playwright.async_api import async_playwright
URL = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8766/'
FAKE = """
window.__calls = []; window.androidBridge = { postMessage() {} };
const rec = (p, m) => (...a) => { window.__calls.push(p + '.' + m); return Promise.resolve(window.__ret && window.__ret[p + '.' + m] || {}); };
const listeners = {};
window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'android', Plugins: {
  SpeechRecognition: { available: () => Promise.resolve({ available: true }), checkPermissions: () => Promise.resolve({ speechRecognition: 'granted' }), requestPermissions: rec('SR','requestPermissions'),
    addListener: (ev, fn) => { listeners[ev] = fn; return Promise.resolve({ remove(){} }); },
    start: () => { window.__calls.push('SR.start'); setTimeout(() => { listeners.partialResults && listeners.partialResults({ matches: ['switch to amapiano'] }); listeners.listeningState && listeners.listeningState({ status: 'stopped' }); }, 300); return Promise.resolve({}); },
    stop: rec('SR','stop') },
  TextToSpeech: { speak: o => { window.__calls.push('TTS.speak:' + o.text.slice(0, 30)); return new Promise(r => setTimeout(r, 500)); }, stop: rec('TTS','stop') },
  KeepAwake: { keepAwake: rec('KeepAwake','keepAwake'), allowSleep: rec('KeepAwake','allowSleep') },
  DjPlayback: { start: rec('DjPlayback','start'), stop: rec('DjPlayback','stop') },
} };
"""
async def run(page, errs, fake):
    await page.goto(URL, wait_until='networkidle'); await page.wait_for_timeout(1500)
    print('native class:', await page.evaluate("document.documentElement.classList.contains('native')"), '| capacitor runtime:', await page.evaluate("typeof window.Capacitor"), '| get-app card:', await page.locator('.get-app').count())
    fonts = await page.evaluate("document.fonts.check('800 20px \"Bricolage Grotesque\"')"); print('local font loaded:', fonts)
    if not fake: return
    await page.click('[data-genre=amapiano]')
    await page.wait_for_function('window.__dj && window.__dj.A && window.__dj.A.track', timeout=60000)
    await page.wait_for_timeout(5000)
    await page.dispatch_event('#micBtn', 'pointerdown'); await page.wait_for_timeout(1500)
    log = await page.inner_text('#log'); print('voice command reached chat:', 'switch to amapiano' in log.lower())
    calls = await page.evaluate('window.__calls'); print('native calls:', sorted(set(c.split(':')[0] for c in calls)))
    print('playing:', await page.evaluate('window.__dj.A.track.title'))
    await page.screenshot(path='shots/native-booth.png')
async def main():
    async with async_playwright() as p:
        u = urlparse(os.environ['HTTPS_PROXY'])
        proxy = {'server': f'http://{u.hostname}:{u.port}', 'username': unquote(u.username or ''), 'password': unquote(u.password or ''), 'bypass': 'localhost,127.0.0.1'}
        b = await p.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'], proxy=proxy)
        for fake in (False, True):
            ctx = await b.new_context(ignore_https_errors=True, viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True)
            if fake: await ctx.add_init_script(FAKE)
            # offline shell: block everything except localhost and Audius
            page = await ctx.new_page(); errs = []; ext = set()
            page.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)))
            page.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
            page.on('request', lambda r: ext.add(urlparse(r.url).hostname))
            print('--- run', 'fake-android' if fake else 'plain'); await run(page, errs, fake)
            print('hosts contacted:', sorted(h for h in ext if h)); print('errors:', errs[:5]); await ctx.close()
        await b.close()
asyncio.run(main())
