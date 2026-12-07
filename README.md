# DJ.ski

An AI DJ that lives in your phone. Tell DJ Ski what you want ("Play Burna Boy then mix into Asake", "amapiano party mix", "chill Afro R&B for 1 hour") and it plays it, then keeps the party going, mixing one song into the next. Steer it with big buttons (Skip, Harder, Chill, Hype me, Request song, Stop) or by typing / talking.

Live: https://dj-ski.pages.dev/ · Android app: https://dj-ski.pages.dev/download/ (file: https://dj-ski.pages.dev/djski.apk)

## v1.2: a live DJ, not a music app
Name a song ("Play Rema Calm Down") and DJ Ski plays it, then builds an endless set that flows from it, mixing on the beat. Type or talk to him at any time ("more energy", "mix now", "play Asake next", "quick cuts", "shout out Tunde"). The booth shows the deck, the planned mix (where, how, beat lock), the energy curve, Mix now / More energy / Chill / Skip and mood buttons.

### Where songs come from
- **Audius** (the set itself): free streams the app can process in Web Audio, so every transition is beat-locked. The set is dug from Audius using the seed's "vibe" (genre, tempo range, similar artists from the worker's `/vibe`), filtered to tempos that can be matched.
- **YouTube**: only for a song the listener asks for that Audius does not have. Labelled "Requested · fade only": YouTube gives the page no audio, so those get long volume fades and pause when the app goes to the background (YouTube allows background play only with Premium). Search goes through the `djski-api` worker.
- **Your phone**: optional, in Settings.

### Analysis (`js/analyzer.js`)
Quick look at the first ~35 s so a song starts fast, then the whole song in the background (the download is kept and played from memory, no second download): tempo fitted over the full song (onset envelope, comb search, least-squares fit through the onset peaks), downbeat, 8-bar phrases, per-bar energy, intro end, drops, outro, key (Krumhansl chroma; Audius's key tag preferred when present), loudness.

### Mixing (`js/dj.js`)
- Mix-out on a phrase line about 55 to 80% into the song, right after a chorus/drop (Long blends / Quick cuts), or at the outro (Full songs); "Mix now" uses the next 4-bar line.
- Mix-in at the next song's intro phrase (late enough that its drop lands at the end of the blend) or at its drop for cuts and builds.
- Types picked per pair: 16 to 32-bar EQ blend with a bass swap on a bar line, 16-bar filter sweep (key clash), 8-bar build into the drop (energy rising), quick cut on the 1, echo out (tempo too far apart). Equal-power curves, loudness matching, a limiter on the master.
- Beat lock: the incoming deck runs muted for two bars, then a control loop on its playback rate keeps its beats on the outgoing deck's beats (hard pulls while silent, gentle nudges once heard). Measured in `tests/engine/test_mix.py`.
- Instinct: an energy target that builds over the set, gives a breather every ~7 songs and follows requests; next-song choice weighs tempo match, Camelot key distance, energy, the seed's similar artists, and never the same artist twice in a row.

### Worker API (`https://djski-api.oluwadamajor001.workers.dev`)
`/search?q=` (songs + artists + playlists from one YouTube call) · `/artist?id=` · `/playlist?id=` · `/crate?name=` · `/suggest?q=` · `/vibe?title=&artist=` (Groq) · `POST /intent` (Groq: any wording to DJ actions) · `/health`.
Secrets: `YT_KEY` (YouTube Data API), `GROQ_KEY` (Groq free tier). KV `DJSKI_CACHE`.
Quota: YouTube gives 10,000 units a day (reset 9 AM Lagos). A new search costs ~102 units (about 95 new searches a day); repeats are cached for 21 days and cost nothing; artist pages ~6 units, playlists ~3.
Deploy: `PUT /accounts/:id/workers/scripts/djski-api` with `worker/meta.json` (keeps the secret bindings).

## Android app (Capacitor)
Since 1.1 the app loads https://dj-ski.pages.dev inside the Capacitor WebView (`server.url`), so YouTube sees a normal https origin (no embed error 152/153 from a localhost origin) and web fixes reach the app without a new APK. `offline.html` shows when there is no connection.
- `npm ci && npm run build:www && npx cap sync android`, then `cd android && DJSKI_VERSION_CODE=<n> DJSKI_VERSION_NAME=<x.y.z> ./gradlew assembleRelease`.
- Release signing reads `android-keystore/keystore.properties` locally (not in git) or `DJSKI_KEYSTORE` / `DJSKI_KEYSTORE_PASSWORD` in CI. Keep the same key for every update. 1.0.0 = versionCode 1, 1.1.0 = versionCode 2, 1.2.0 = versionCode 3.
- Native extras (`js/native.js`, no-ops on the web): Android speech recognizer, Android text-to-speech for DJ Ski's voice, keep-screen-on, and since 1.2 a media foreground service with a MediaSession: lock-screen and notification controls (previous = replay the drop, play/pause, next = skip), title and cover. The activity tells the page when it goes to the background (`djski:background`), so YouTube requests pause and mixable songs carry on.
- Building on this sandbox (arm64): JDK 21 at `/workspace/work/androidsdk/jdk-21.0.13.1+2`, SDK at `/workspace/work/androidsdk/sdk`, `GRADLE_USER_HOME=/workspace/work/gradle-home`.

## Site build
`scripts/build-site.sh` builds `dist/site` (web app + Capacitor runtime + APK + download page) for the Cloudflare Pages project `dj-ski` (direct upload).

## Dev
Plain ES modules, no build step. Serve the folder (`python3 -m http.server`) and open it. Tests: `tests/engine/synth.mjs` (analyzer on songs with a known grid), `tests/engine/real.mjs` (analyzer vs Audius tags), `tests/engine/test_mix.py` (browser: mid-song points, true beat-phase error, gain curves), `tests/engine/test_flow.py` (seeds -> flowing set), `tests/search/run.py` (search hit rate).

## Credits
Every song belongs to its artist. YouTube songs play in the official YouTube player; Audius tracks link back to Audius.
