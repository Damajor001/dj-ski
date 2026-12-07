# DJ.ski

An AI DJ that lives in your phone. Tell DJ Ski what you want ("Play Burna Boy then mix into Asake", "amapiano party mix", "chill Afro R&B for 1 hour") and it plays it, then keeps the party going, mixing one song into the next. Steer it with big buttons (Skip, Harder, Chill, Hype me, Request song, Stop) or by typing / talking.

Live: https://dj-ski.pages.dev/ · Android app: https://dj-ski.pages.dev/download/ (file: https://dj-ski.pages.dev/djski.apk)

## Where songs come from (v1.1)
- **YouTube** (main catalogue): search goes through the `djski-api` Cloudflare Worker (`worker/worker.js`), which holds the YouTube Data API key as the encrypted secret `YT_KEY`. No key ships in the app or the site. Playback uses the official YouTube IFrame Player API (two players act as decks); nothing is downloaded or ripped. Genre crates come from popular YouTube playlists, cached for days.
- **Your phone**: pick music files or a whole folder. These get the full Web Audio DJ engine: tempo detection, beat-matched blends, bass swaps, filter sweeps, echo outs.
- **Audius**: free streams, also fully mixable; used automatically if YouTube is unavailable or its daily quota runs out.

## How mixing works
- YouTube does not let a page touch its audio, so YouTube songs blend with timed equal-power volume fades (6 to 16 s, earlier exit for music videos with long outros), a pre-buffered next song, and DJ Ski voice drops. No EQ or beat-matching on those, and the UI says so.
- Phone songs and Audius tracks: two Web Audio decks with 3-band EQ, filters and echo; tempo from tags or a beat detector; phrase-aligned transitions.

## Worker API (`https://djski-api.oluwadamajor001.workers.dev`)
`/search?q=` (videos, music category, embeddable + syndicated only, ranked: official audio/topic > official video; covers, sped-up, reactions pushed down) · `/search?q=&type=playlist` · `/playlist?id=` · `/crate?name=afrobeats|amapiano|owambe|chill|rnb|hype|...` · `/health` (units used today).
Quota: YouTube gives 10,000 units a day. A new search costs 101 units, so about 90 new searches a day; repeats come from the cache (Cache API + KV `DJSKI_CACHE`, 7 days) and cost nothing. Playlists and crates cost 1 to 2 units per refresh. The worker stops at 9,500 units and the app falls back to Audius.
Deploy: `PUT /accounts/:id/workers/scripts/djski-api` with `worker/meta.json` (keeps the `YT_KEY` secret binding).

## Android app (Capacitor)
Since 1.1 the app loads https://dj-ski.pages.dev inside the Capacitor WebView (`server.url`), so YouTube sees a normal https origin (no embed error 152/153 from a localhost origin) and web fixes reach the app without a new APK. `offline.html` shows when there is no connection.
- `npm ci && npm run build:www && npx cap sync android`, then `cd android && DJSKI_VERSION_CODE=<n> DJSKI_VERSION_NAME=<x.y.z> ./gradlew assembleRelease`.
- Release signing reads `android-keystore/keystore.properties` locally (not in git) or `DJSKI_KEYSTORE` / `DJSKI_KEYSTORE_PASSWORD` in CI. Keep the same key for every update. 1.0.0 = versionCode 1, 1.1.0 = versionCode 2.
- Native extras (`js/native.js`, no-ops on the web): Android speech recognizer, Android text-to-speech for DJ Ski's voice, keep-screen-on, a media-playback foreground service.

## Site build
`scripts/build-site.sh` builds `dist/site` (web app + Capacitor runtime + APK + download page) for the Cloudflare Pages project `dj-ski` (direct upload).

## Dev
Plain ES modules, no build step. Serve the folder (`python3 -m http.server`) and open it. `tests/test_v2.py` is the headless check (home, text requests, buttons, request sheet, local-file mixing).

## Credits
Every song belongs to its artist. YouTube songs play in the official YouTube player; Audius tracks link back to Audius.
