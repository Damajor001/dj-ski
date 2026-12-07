# DJ.ski

An AI DJ that lives in your phone. Pick a song, a genre, a mood or a playlist and DJ Ski builds a nonstop, beat-matched set. Talk to the DJ mid-mix by typing or holding the mic.

Live: https://dj-ski.pages.dev/ (mirror: https://damajor001.github.io/dj-ski/)

Android app: https://dj-ski.pages.dev/download/ (direct file: https://dj-ski.pages.dev/djski.apk)

## What it does
- **Endless sets** from Audius: genre and mood crates (Afrobeats, Amapiano, Afro house, Hip-hop, Dancehall, R&B, House, Alté, EDM, Owambe), a song to start from, an Audius playlist, or "Surprise me".
- **Mixing engine (Web Audio)**: two decks, each with 3-band EQ, filters and an echo send. Tempo comes from Audius BPM tags, checked against a client-side beat detector run on the first ~35 s of each track, which also finds the first downbeat and skips silent intros. Next tracks are picked for close BPM, Camelot key and energy. Transitions start on phrase lines and run as EQ blends (bass swap), filter sweeps or echo-outs, tempo-matched within ±8 % and phase-locked while both decks play.
- **DJ Ski persona**: spoken drops and track intros with the browser's speech voice, plus synthesized air horn, riser and impact FX (no samples).
- **Commands** (text or voice): "play something harder", "slow it down", "switch to amapiano", "mix in Essence by Wizkid next", "drop the bass", "run it back", "skip", "more vocals", "shout out Tunde", "louder", "longer blends", "echo out", "what's playing", "stop talking", "mix these: song 1, song 2, song 3".
- **Mix my songs**: list songs, DJ Ski finds them on Audius and orders them for smooth BPM and key flow.
- **Booth UI**: spinning decks with cover art, waveform and progress, BPM, crossfader with manual override, room-energy meter, reorderable Up next list, chat log.
- **Record** the master output and download it (WebM/Opus).
- **Optional Gemini**: paste your own Google Gemini API key in Settings (stored only in localStorage) for free-form requests and fresher banter. Everything works without it.
- **PWA**: installable, app shell works offline (music needs a connection).

## Credits
Music is streamed from the [Audius](https://audius.co) public API. Every track belongs to its artist; titles link back to the track on Audius.

## Dev
Plain ES modules, no build step. Serve the folder (`python3 -m http.server`) and open it. `tests/` holds the headless Playwright checks.

## Android app (Capacitor)
The APK bundles the whole web app (`www/`), so it opens without any web host; only the music streams need the internet (api.audius.co and its storage nodes).
- `npm ci && npm run build:www && npx cap sync android` then `cd android && ./gradlew assembleRelease`.
- Native extras (`js/native.js`, no-ops on the web): Android speech recognizer for voice commands, Android text-to-speech for DJ Ski's voice, keep-screen-on while a set plays, a media-playback foreground service (`DjPlaybackService`) so the mix keeps going with the screen off, and saving recorded mixes to Documents/DJski with a share sheet.
- Release signing reads `android-keystore/keystore.properties` locally (not in git) or `DJSKI_KEYSTORE` / `DJSKI_KEYSTORE_PASSWORD` in CI. Keep the same key for every update.
- `.github/workflows/android.yml` builds the APK on a manual run and uploads it as an artifact, and to a release when signed (add repo secrets `ANDROID_KEYSTORE_B64` and `ANDROID_KEYSTORE_PASSWORD` so CI signs with the same key).
