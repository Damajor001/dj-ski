# DJ.ski v1.2 test results (2026-12-07)

## Search ("so many songs aren't showing"): tests/search/
35 queries (32 named songs, 3 artist-only), Nigerian / Ghanaian / South African, 2000s to 2025.
| | requests failed | right song at #1 | right song in top 5 | avg results |
|---|---|---|---|---|
| v1.1 worker, 4 requests at once (like the app does) | 14/35 (KV 429) | n/a | n/a | 13.2 |
| v1.1 worker, one at a time | 0/35 | 20/32 | 31/32 | 22.1 |
| v1.2 worker, 4 at once | 0/35 | 32/32 | 32/32 | 23.9 |
Root causes: (1) every YouTube call rewrote one KV counter key; KV allows 1 write/s per key, so parallel calls failed and the app then hid YouTube for 10 minutes; (2) ranking put other songs by the same artist (or another artist's song with the same name) above the requested song; (3) Music-category + syndicated filters shrank the candidate set.

## Audius coverage of the same 32 songs (tests/search/audius_coverage.json)
Some upload of the song exists: 16/32. From a verified artist account: 3/32. Most are fan re-uploads; artist-only queries (Seyi Vibez, Kabza De Small, Asake) return mostly DJ mixes and covers.

## Analyzer (tests/engine/synth.mjs, real.mjs)
Synthetic songs with a known grid: 4/4 exact tempo (within 0.01 BPM), downbeat error at most 2.2 ms, drift at most 2.2 ms after ~300 beats, drop found.
12 real Audius tracks: tempo agrees with Audius's own tag 10/12 (2 ambiguous). Key agrees with the Audius tag 5/12 (the tag is preferred when present).

## Mixing (tests/engine/test_mix.py, Chromium, synthetic songs with known beat grids)
True beat-phase error between decks while the incoming song is audible:
| transition | median | p95 | max |
|---|---|---|---|
| planned 16-bar blend, mid-song (52% in, on a phrase line) | 2.5 ms | 5.7 ms | 6.6 ms |
| planned 8-bar build into the drop (69% in, on a phrase line) | 2.0 ms | 5.5 ms | 6.5 ms |
| Mix now, quick cut | 5 to 9 ms | 14 ms | 15 ms |
| Mix now, quick cut (Quick cuts style) | 8 to 10 ms | 24 to 29 ms | 29 ms |
Mix-out lines landed on true downbeats (24.001, 31.999, 16.001 bars). No clipping (peak level 0.47). Measured from the decks' media clocks; output-latency differences between the two decks are not included.
Real Audius set on the live site: "Rema Calm Down" into "Fireboy DML Vibration", 8-bar blend 107 to 104 BPM, engine-reported lock 1 to 8 ms.

## Flow from a seed (tests/engine/test_flow.py)
- "Play Asake Lonely at the Top": YouTube (not on Audius); vibe afrobeats 104 to 122 BPM, similar Burna Boy, Wizkid, Davido, Rema; queue all Audius (Asake "Sungba" 112 BPM first).
- "Play Rema Calm Down": found on Audius (mixable); Davido, Kizz Daniel and others at 105 to 114 BPM; 32-bar blend planned 57% in.
- "Play Kabza De Small amapiano": YouTube seed (Young Stunna "Adiwele" ft. Kabza); amapiano 112 to 124 BPM; Audius follow-ups at 121 and 125 BPM.
YouTube playback itself could not be verified: YouTube asks Hark's test browsers for a bot check, so in the test the seed fell through to the next song.

## Learning layer (tests/engine/taste_test.mjs)
Kept/replayed/requested artists rise, skipped artists and tempos sink, a transition style skipped 4 of 5 times is avoided, reset clears everything.
