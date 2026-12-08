// DJ.ski v1.2: a live DJ booth. Name a song, DJ Ski plays it and keeps a beat-matched set going;
// type or talk to him at any time.
import * as S from './sources.js';
import { DJ } from './dj.js';
import { GENRES, MOODS, camelot } from './genres.js';
import { parseIntents } from './intents.js';
import { native } from './native.js';
import { taste } from './taste.js';

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const toast = (msg, ms = 3200) => { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), ms); };
const fmt = s => { s = Math.max(0, Math.floor(s || 0)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };

const dj = new DJ(onEvent);
dj.screens = [$('#screen0'), $('#screen1')];
window.__dj = dj; window.__S = S;
if (native.isNative) document.documentElement.classList.add('native');
if (S.catalog.available) { $('#honest').textContent = 'Every song gets a full DJ mix: matched tempo, locked beats, bass swaps, filter sweeps, and it keeps playing with the screen off.'; $('#cmd').placeholder = 'Play Asake Lonely at the Top'; }

// ---------- views ----------
function showSet(on) { $('#start').hidden = on; $('#set').hidden = !on; $('#live').hidden = !on; if (on) window.scrollTo(0, 0); }
$('#brand').addEventListener('click', e => { e.preventDefault(); window.scrollTo({ top: 0, behavior: 'smooth' }); });

// ---------- talking to DJ Ski ----------
const STRONG = ['set', 'queue', 'playlist', 'local', 'genre', 'mood', 'surprise', 'stop', 'skip', 'mixnow', 'energy', 'mixstyle', 'pause', 'resume', 'shoutout', 'bassdrop', 'runback', 'whatsplaying'];
async function command(text, { quiet = false } = {}) {
  text = String(text || '').trim(); if (!text) return;
  dj.ensureEngine(); // unlock audio inside the tap
  if (!quiet) logLine('you', text);
  taste.said(text);
  let intents = parseIntents(text);
  let reply = '';
  if (!intents.some(i => STRONG.includes(i.type))) {
    // any wording: ask the worker's language model, fall back to the rules
    const r = await S.intent(text, { now: dj.A && dj.A.track ? `${dj.A.track.title} by ${dj.A.track.artist}` : 'nothing', running: dj.running });
    if (r && r.actions && r.actions.length) intents = r.actions;
    if (r && r.reply) reply = r.reply;
  }
  if (!dj.running) return startFrom(text, intents, reply);
  if (!intents.length && reply) { dj.say(reply, { force: true }); return; }
  if (!intents.length && text.split(' ').length <= 7 && !/\?$/.test(text)) intents = [{ type: 'queue', query: text, now: false }];
  await dj.handle(intents, text);
}

async function startFrom(text, intents, reply) {
  const get = t => intents.find(i => i.type === t);
  const minutes = get('minutes')?.minutes;
  if (get('stop')) return;
  if (get('local')) { openSettings(); return; }
  showSet(true);
  rememberStart(text);
  const s = get('set'), q = get('queue'), g = get('genre'), m = get('mood'), e = get('energy');
  if (s) { await dj.mixThese(s.songs); if (minutes) dj.endAt = Date.now() + minutes * 60000; return; }
  // "play Kabza De Small amapiano": a named artist or song plus a genre word is still a seed song
  const pm = text.match(/^(?:please |abeg |dj |oya )*(?:play|put on|spin|start with)\s+(.+)$/i);
  if (!q && pm && (g || m) && pm[1].trim().split(/\s+/).length >= 3) {
    logLine('sys', `Looking for "${pm[1]}"...`);
    const res = await S.findSong(pm[1]);
    if (res) return dj.start({ type: 'track', track: res.track, genre: g ? g.genre : null, minutes });
  }
  if (g || m || (get('surprise'))) {
    const seed = get('surprise') ? { type: 'surprise', minutes } : g ? { type: 'genre', genre: g.genre, minutes } : { type: 'mood', mood: m.mood, minutes };
    await dj.start(seed);
    if (e) dj.setEnergy(e.delta);
    return;
  }
  const query = q ? q.query : text.replace(/^(please |abeg |dj |oya )*(play|start with|start|put on|spin)\s+/i, '');
  logLine('sys', `Looking for "${query}"...`);
  const res = await S.findSong(query);
  if (res) {
    if (res.track.source === 'youtube') logLine('sys', `Found it on YouTube: it plays as requested, then DJ Ski fades into a mixable set that flows from it.`);
    if (reply) dj.say(reply, { force: true });
    return dj.start({ type: 'track', track: res.track, minutes });
  }
  if (e) return dj.start({ type: 'mood', mood: e.delta > 0 ? 'hype' : 'chill', minutes });
  logLine('dj', `I could not find "${query}". Check the spelling, or try a vibe like "amapiano party mix".`);
  showSet(false);
}

$('#dock').addEventListener('submit', e => { e.preventDefault(); const v = $('#cmd').value.trim(); if (!v) { $('#cmd').focus(); return; } $('#cmd').value = ''; command(v); });
$('#starters').addEventListener('click', e => { const b = e.target.closest('[data-cmd]'); if (b) command(b.dataset.cmd); });
$('#recentList').addEventListener('click', e => { const b = e.target.closest('[data-cmd]'); if (b) command(b.dataset.cmd); });
for (const id of ['#pads', '#moods']) $(id).addEventListener('click', e => { const b = e.target.closest('[data-cmd]'); if (b) command(b.dataset.cmd); });

// a few recent starts, so you can go again in one tap
function rememberStart(text) { const l = JSON.parse(localStorage.getItem('djski.recent') || '[]').filter(x => x.toLowerCase() !== text.toLowerCase()); l.unshift(text); localStorage.setItem('djski.recent', JSON.stringify(l.slice(0, 6))); }
function renderRecent() { const l = JSON.parse(localStorage.getItem('djski.recent') || '[]'); $('#recent').hidden = !l.length; $('#recentList').innerHTML = l.map(x => `<button data-cmd="${esc(x)}">${esc(x)}</button>`).join(''); }
renderRecent();

// ---------- request sheet: mixable first, YouTube as a request ----------
let reqList = [];
function openRequest() { $('#reqDlg').showModal(); setTimeout(() => $('#reqQ').focus(), 50); }
$('#reqBtn').addEventListener('click', openRequest);
async function findRequest() {
  const q = $('#reqQ').value.trim(); if (!q) return;
  $('#reqResults').innerHTML = '<p class="note">Searching...</p>';
  const inApp = S.catalog.ok(); // builds with the in-app catalogue: its songs are fully mixable, so no fade-only list
  const [aud, yt, nat] = await Promise.all([S.audiusSearch(q, 12), inApp ? Promise.resolve({ tracks: [] }) : S.search(q), inApp ? S.catalog.search(q, 10) : Promise.resolve([])]);
  const words = S.norm(q).split(' ').filter(w => w.length > 1);
  const mix = nat.concat(aud.filter(t => words.every(w => S.norm(t.title + ' ' + t.artist).includes(w)) && t.duration >= 100).slice(0, nat.length ? 3 : 6));
  reqList = mix.concat(yt.tracks.slice(0, 10).map(t => ({ ...t, requested: true })));
  const row = (t, i) => `<div class="result">${t.artSmall ? `<img src="${esc(t.artSmall)}" alt="" loading="lazy">` : '<span class="noart"></span>'}<span><b>${esc(t.title)}</b><small><span class="mk ${t.source === 'youtube' ? 'yt' : ''}">${t.source === 'youtube' ? 'Fade only' : 'Mixable'}</span>${esc(t.artist)}${t.duration ? ' · ' + fmt(t.duration) : ''}</small></span><span class="r-acts"><button type="button" class="go" data-now="${i}">Play</button><button type="button" class="go alt" data-next="${i}">Next</button></span></div>`;
  let html = '';
  if (mix.length) html += '<h4>Mixable (beat-matched, keeps playing with the screen off)</h4>' + mix.map(row).join('');
  if (yt.tracks.length) html += '<h4>From YouTube (comes in with a fade)</h4>' + reqList.slice(mix.length).map((t, i) => row(t, i + mix.length)).join('');
  if (yt.down === 'quota') html += `<p class="note">YouTube search has used its free daily limit. It resets at 9 AM Lagos time.</p>`;
  $('#reqResults').innerHTML = html || `<p class="note">Nothing found for "${esc(q)}". Try the artist name too.</p>`;
}
$('#reqFind').addEventListener('click', findRequest);
$('#reqQ').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); findRequest(); } });
$('#reqResults').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  const now = b.dataset.now != null, t = reqList[+(now ? b.dataset.now : b.dataset.next)]; if (!t) return;
  $('#reqDlg').close(); logLine('you', `${now ? 'Play' : 'Next'}: ${t.title}`);
  dj.ensureEngine();
  if (!dj.running) { showSet(true); rememberStart(`Play ${t.artist} ${t.title}`); return dj.start({ type: 'track', track: t }); }
  if (now) { dj.say(`Bringing in ${t.title}.`, { force: true }); await dj.transitionTo({ track: t, pinned: true }); }
  else { if (dj.B.track && !dj.trans) dj.B.stop(); dj.queue.unshift({ track: t, pinned: true }); dj.plan = null; dj.deepen(t); dj.emit('queue'); dj.say(dj.persona.line('queued', t), { force: true }); }
});

// ---------- chat log ----------
function logLine(who, text) {
  const li = document.createElement('li'); li.className = who; li.textContent = text;
  const log = $('#log'); log.insertBefore(li, log.firstChild);
  while (log.children.length > 30) log.lastChild.remove();
}

// ---------- voice ----------
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null, listening = false, pressT = 0, heard = '';
const micOn = on => { listening = on; $('#micBtn').classList.toggle('listening', on); dj.engine && dj.duckFor(on); };
function finishHeard(v) { v = (v || '').trim(); $('#cmd').value = ''; if (v) command(v); }
async function startListen() {
  if (native.isNative) {
    if (listening) return; micOn(true); heard = '';
    const ok = await native.listen({ lang: 'en-NG', onText: t => { heard = t; $('#cmd').value = t; }, onEnd: t => { micOn(false); finishHeard(t || heard); }, onError: e => { micOn(false); toast(e === 'not-allowed' ? 'Allow the microphone to talk to DJ Ski.' : 'No speech recognizer on this phone. Type instead.'); } });
    if (!ok) micOn(false); return;
  }
  if (!SR) { toast('Talking needs Chrome. Type your request instead.'); return; }
  if (listening) return;
  rec = new SR(); rec.lang = 'en-NG'; rec.interimResults = true; rec.continuous = false; heard = '';
  rec.onresult = e => { heard = Array.from(e.results).map(r => r[0].transcript).join(' '); $('#cmd').value = heard; };
  rec.onerror = e => { if (e.error === 'not-allowed') toast('Allow the microphone to talk to DJ Ski.'); };
  rec.onend = () => { micOn(false); finishHeard(heard); };
  try { rec.start(); micOn(true); } catch (e) { listening = false; }
}
function stopListen() { if (native.isNative) { if (listening) native.stopListening(); return; } if (rec && listening) try { rec.stop(); } catch (e) {} }
$('#micBtn').addEventListener('pointerdown', e => { e.preventDefault(); pressT = Date.now(); if (listening) { stopListen(); return; } dj.ensureEngine(); startListen(); });
$('#micBtn').addEventListener('pointerup', () => { if (Date.now() - pressT > 450) stopListen(); });
$('#micBtn').addEventListener('contextmenu', e => e.preventDefault());

// ---------- the booth display ----------
const SRC = { youtube: 'Requested · fade only', audius: 'Mixable', native: 'Mixable', local: 'Your phone' };
function renderNow() {
  const a = dj.A, t = a && a.track;
  $('#nowTitle').textContent = t ? t.title : (dj.running ? 'Getting the first song...' : 'Nothing playing');
  $('#nowArtist').textContent = t ? t.artist : '';
  const bd = $('#nowBadge'); bd.textContent = t ? SRC[t.source] || '' : ''; bd.classList.toggle('yt', !!t && t.source === 'youtube');
  const img = $('#nowImg');
  if (t && t.art) { if (img.getAttribute('src') !== t.art) img.src = t.art; } else img.removeAttribute('src');
  $('#nowArt').classList.toggle('spin', !!(a && a.playing && a.kind !== 'yt'));
  // YouTube songs show their video (the player must stay visible); otherwise the decks stay parked
  dj.dk && dj.dk.forEach((d, i) => { const vis = d.kind === 'yt' && d.track && (i === dj.cur || (dj.trans && dj.trans.playing)); dj.screens[i].classList.toggle('parked', !vis); });
  $('#wave').hidden = !!(a && a.kind === 'yt');
  drawWave();
}
function renderQueue() {
  const q = dj.queue;
  $('#queue').innerHTML = q.slice(0, 4).map((it, i) => {
    const t = it.track, inf = it.info || t._info;
    const meta = [t.artist, inf && inf.bpm ? Math.round(inf.bpm) + ' BPM' : '', inf && camelot(inf.key) ? camelot(inf.key) : ''].filter(Boolean).join(' · ');
    return `<li><span class="n">${i + 1}</span><span class="qt"><b>${esc(t.title)}</b><small>${esc(meta)}${it.pinned ? ' · <span class="tag">your pick</span>' : ''}${t.source === 'youtube' ? ' · <span class="tag">fade only</span>' : ''}</small></span><button data-rm="${i}" aria-label="Remove ${esc(t.title)}"><svg viewBox="0 0 24 24"><path d="M7 7l10 10M17 7 7 17" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg></button></li>`;
  }).join('') || `<li class="empty">${dj.running ? 'Digging for the next songs...' : 'Nothing lined up.'}</li>`;
  renderMix();
}
$('#queue').addEventListener('click', e => { const b = e.target.closest('[data-rm]'); if (b) dj.removeQueue(+b.dataset.rm); });

function renderMix() {
  const T = dj.trans, p = T || dj.plan, q = T ? null : dj.queue[0];
  const nt = T ? dj.B.track : q && q.track;
  $('#nextTitle').textContent = nt ? nt.title : (dj.running ? 'Picking the next song...' : '—');
  $('#nextArtist').textContent = nt ? '· ' + nt.artist : '';
  $('#mixcard').classList.toggle('mixing', !!T);
}
function renderTick() {
  if (!dj.engine || $('#set').hidden) return;
  const a = dj.A, T = dj.trans;
  if (a && a.track) {
    const inf = a.info || {};
    $('#nowTime').textContent = `${fmt(a.t)} / ${fmt(a.dur)}`;
    const rate = a.el.playbackRate || 1;
    $('#nowStats').textContent = inf.bpm ? `${(inf.bpm * rate).toFixed(1)} BPM${camelot(inf.key) ? ' · ' + camelot(inf.key) : ''}${Math.abs(rate - 1) > 0.003 ? ` · ${rate > 1 ? '+' : ''}${((rate - 1) * 100).toFixed(1)}%` : ''}` : (a.kind === 'yt' ? 'YouTube · no beat grid' : '');
    $('#liveTxt').textContent = inf.bpm ? `Live · ${Math.round(inf.bpm * rate)} BPM` : 'Live';
  }
  let how = '';
  if (T) {
    const pr = T.progress || 0;
    const lock = T.samples && T.samples.length > 8 ? (() => { const e = T.samples.slice(-20).map(s => Math.abs(s.err * 1000)).sort((x, y) => x - y); return ` · beats locked ±${Math.round(e[Math.floor(e.length / 2)])} ms`; })() : '';
    how = (dj.engine.ctx.currentTime < T.ctxLine ? `Lining up: ${T.label}` : `Mixing: ${T.label}`) + lock;
    $('#xKnob').style.left = (pr * 100).toFixed(1) + '%';
  } else if (dj.plan && a && a.track) {
    const p = dj.plan, startIn = (p.type === 'build' ? p.outAt - 8 * p.bar : p.outAt) - a.t;
    how = `${startIn > 0 ? 'In ' + fmt(startIn) : 'Now'}: ${p.label}`;
    $('#xKnob').style.left = '0%';
  } else $('#xKnob').style.left = '0%';
  $('#mixHow').textContent = dj.paused ? 'Paused' : how;
  // energy
  const e = a && a.info ? a.info.energy || 0 : 0;
  $('#eNow').style.width = (e * 100).toFixed(0) + '%';
  $('#eTarget').style.left = (dj.target * 100).toFixed(0) + '%';
  if (++renderTick.n % 4 === 0) drawWave();
}
renderTick.n = 0;

// waveform of the playing song with its phrase lines, drops, the mix-out point and the playhead
function drawWave() {
  const cv = $('#waveCv'), g = cv.getContext('2d'), W = cv.width, H = cv.height;
  g.clearRect(0, 0, W, H);
  const a = dj.A; if (!a || !a.track || a.kind === 'yt') return;
  const inf = a.info || {}, dur = a.dur || 1;
  const bars = inf.full && inf.bars ? inf.bars : null;
  const pk = bars ? bars.map(b => Math.min(1, b[1] * 0.75 + b[2] * 0.5)) : (inf.peaks || []);
  const played = a.t / dur;
  if (pk.length) {
    const span = bars ? (bars.length ? (bars[bars.length - 1][0] + (bars[1] ? bars[1][0] - bars[0][0] : 2)) / dur : 1) : (inf.headSeconds || dur) / dur;
    const bw = W * span / pk.length;
    pk.forEach((v, i) => { const x = (bars ? bars[i][0] / dur * W : i * bw); g.fillStyle = x / W < played ? '#F7C81E' : 'rgba(237,232,255,.35)'; const h = Math.max(2, v * (H - 10)); g.fillRect(x, (H - h) / 2, Math.max(1, bw - 1), h); });
  }
  if (inf.phrases && inf.full) { g.fillStyle = 'rgba(237,232,255,.25)'; for (const p of inf.phrases) g.fillRect(p.t / dur * W, 0, 1, H); }
  if (inf.drops) { g.fillStyle = '#EC3D7C'; for (const d of inf.drops) { const x = d / dur * W; g.beginPath(); g.moveTo(x - 6, 0); g.lineTo(x + 6, 0); g.lineTo(x, 9); g.fill(); } }
  const p = dj.trans || dj.plan;
  if (p && p.outAt && !dj.trans) { const x = p.outAt / dur * W; g.fillStyle = '#26B5A8'; g.fillRect(x - 1.5, 0, 3, H); if (p.L && p.bar) { g.fillStyle = 'rgba(38,181,168,.22)'; g.fillRect(x, 0, Math.min(W - x, p.L * p.bar / dur * W), H); } }
  g.fillStyle = '#fff'; g.fillRect(played * W - 1, 0, 2, H);
}
function drawCurve() {
  const cv = $('#eCurve'), g = cv.getContext('2d'), W = cv.width, H = cv.height;
  g.clearRect(0, 0, W, H);
  const pts = dj.history.slice(-14).map(t => (t._info && t._info.energy) || 0.6);
  pts.push(dj.target);
  cv.hidden = pts.length < 3;
  if (pts.length < 3) return;
  g.strokeStyle = '#F7C81E'; g.lineWidth = 2.5; g.beginPath();
  pts.forEach((v, i) => { const x = i / (pts.length - 1) * (W - 8) + 4, y = H - 4 - v * (H - 8); i ? g.lineTo(x, y) : g.moveTo(x, y); });
  g.stroke();
  const x = W - 4, y = H - 4 - dj.target * (H - 8); g.fillStyle = '#EC3D7C'; g.beginPath(); g.arc(x, y, 4, 0, 7); g.fill();
}

function onEvent(type, data) {
  if (type === 'log') logLine(data.who, data.text);
  else if (type === 'queue') renderQueue();
  else if (type === 'deck' || type === 'nowplaying' || type === 'screens' || type === 'started' || type === 'analysis') { renderNow(); renderQueue(); drawCurve(); media(); if (type === 'nowplaying') sawYouTube(data); }
  else if (type === 'preparing' && (!dj.A.track || !dj.A.playing)) { $('#nowTitle').textContent = `Loading ${data.title}...`; $('#nowArtist').textContent = data.artist; }
  else if (type === 'tick') renderTick();
  else if (type === 'transition') { renderMix(); renderNow(); }
  else if (type === 'energy') drawCurve();
  else if (type === 'settings') syncSettings();
  else if (type === 'pickfiles') openSettings();
  else if (type === 'stopped') { renderNow(); renderQueue(); showSet(false); renderRecent(); media(); }
}

// ---------- lock screen / notification controls ----------
function media() {
  const a = dj.A, t = a && a.track;
  if (!dj.running || !t) { native.media(null); return; }
  const m = { title: t.title, artist: t.artist + ' · DJ Ski', art: t.art || '', playing: !dj.paused, duration: a.dur || 0, position: a.t || 0 };
  native.media(m);
  if ('mediaSession' in navigator) {
    try {
      navigator.mediaSession.metadata = new MediaMetadata({ title: t.title, artist: t.artist, album: 'DJ Ski live', artwork: t.art ? [{ src: t.art, sizes: '480x480' }] : [] });
      navigator.mediaSession.playbackState = dj.paused ? 'paused' : 'playing';
    } catch (e) {}
  }
}
const control = action => {
  if (!dj.running) return;
  if (action === 'play') dj.pause(false); else if (action === 'pause') dj.pause(true);
  else if (action === 'next') dj.handle([{ type: 'skip' }]);
  else if (action === 'prev') dj.handle([{ type: 'runback' }]);
  media();
};
native.onControl(d => control(d.action));
if ('mediaSession' in navigator) {
  for (const [k, v] of [['play', 'play'], ['pause', 'pause'], ['nexttrack', 'next'], ['previoustrack', 'prev']]) try { navigator.mediaSession.setActionHandler(k, () => control(v)); } catch (e) {}
}
setInterval(() => { if (dj.running && native.isNative) media(); }, 5000);

// ---------- leaving the app: YouTube pauses (its rules), mixable songs keep going ----------
let ytPausedByBg = false;
function goneToBackground() {
  const a = dj.A;
  if (dj.running && !dj.paused && a && a.kind === 'yt') { dj.pause(true); ytPausedByBg = true; media(); }
}
function backToForeground() {
  if (dj.engine) dj.engine.resume();
  if (ytPausedByBg) { ytPausedByBg = false; if (dj.paused) dj.pause(false); toast('Back on. YouTube songs pause when you leave the app; mixable songs keep playing.'); }
}
window.addEventListener('djski:background', goneToBackground);
window.addEventListener('djski:foreground', backToForeground);
document.addEventListener('visibilitychange', () => { if (document.hidden) goneToBackground(); else backToForeground(); });
function sawYouTube(t) {
  if (!t || t.source !== 'youtube' || localStorage.getItem('djski.ytnote')) return;
  localStorage.setItem('djski.ytnote', '1');
  logLine('sys', 'This one is from YouTube. If you leave the app or turn the screen off, it pauses and carries on when you come back. YouTube only allows background play with YouTube Premium. The mixable songs after it keep playing with the screen off.');
}

// ---------- settings ----------
function openSettings() { syncSettings(); renderMine(); renderLearned(); $('#settings').showModal(); }
function renderLearned() {
  const s = taste.summary(), c = s.counts;
  const tr = s.favTransition ? { 'blend:long': 'long blends', 'blend:mid': '16-bar blends', 'blend:short': 'short blends', 'filter:mid': 'filter sweeps', 'build:short': 'builds into the drop', 'cut:short': 'quick cuts', 'echo:short': 'echo outs' }[s.favTransition] || s.favTransition.split(':')[0] : null;
  const lines = [];
  if (s.artists.length) lines.push(`<li><b>You keep:</b> ${esc(s.artists.join(', '))}</li>`);
  if (s.avoid.length) lines.push(`<li><b>You skip:</b> ${esc(s.avoid.join(', '))}</li>`);
  if (s.vibes.length) lines.push(`<li><b>You ask for:</b> ${esc(s.vibes.join(', '))}</li>`);
  if (s.bpm) lines.push(`<li><b>Tempo you stay for:</b> about ${s.bpm[0]} to ${s.bpm[1]} BPM</li>`);
  if (tr) lines.push(`<li><b>Mixes you let play:</b> ${esc(tr)}</li>`);
  lines.push(`<li class="dim">${c.kept} songs played through · ${c.skips} skips · ${c.replays} replays · ${c.requests} requests · ${c.mixnow} Mix now</li>`);
  $('#learned').innerHTML = lines.join('');
}
$('#resetTaste').addEventListener('click', () => { taste.reset(); renderLearned(); toast('DJ Ski forgot what he learned. Fresh start.'); });
$('#settingsBtn').addEventListener('click', openSettings);
function syncSettings() {
  document.querySelectorAll('#styleSeg button').forEach(b => b.setAttribute('aria-pressed', b.dataset.v === dj.mixStyle));
  document.querySelectorAll('#talkSeg button').forEach(b => b.setAttribute('aria-pressed', +b.dataset.v === dj.persona.talk));
}
$('#styleSeg').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { dj.setMixStyle(b.dataset.v); syncSettings(); } });
$('#talkSeg').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; dj.persona.talk = +b.dataset.v; localStorage.setItem('djski.talk', b.dataset.v); syncSettings(); });
function renderMine() { const n = S.library.length; $('#mineCount').textContent = n ? `${n} song${n > 1 ? 's' : ''} from this phone ready to mix.` : 'If you have music files, DJ Ski can mix them too. They stay on your phone.'; $('#mixMine').disabled = !n; }
$('#pickFiles').addEventListener('click', () => $('#fileIn').click());
$('#fileIn').addEventListener('change', async e => { const added = await S.addFiles(e.target.files); e.target.value = ''; renderMine(); toast(added.length ? `Added ${added.length} song${added.length > 1 ? 's' : ''}.` : 'No music files in that pick.'); });
$('#mixMine').addEventListener('click', () => { $('#settings').close(); dj.ensureEngine(); showSet(true); logLine('you', 'Mix my songs'); dj.start({ type: 'local', tracks: [...S.library] }); });
S.loadLibrary();

// ---------- install / service worker ----------
let deferred = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferred = e; $('#installBtn').hidden = false; });
$('#installBtn').addEventListener('click', async () => { if (!deferred) return; deferred.prompt(); await deferred.userChoice; deferred = null; $('#installBtn').hidden = true; });
if ('serviceWorker' in navigator && !native.isNative) window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));

// keep the screen awake while the booth is open and playing
setInterval(() => native.keepAwake(!!(dj.running && !dj.paused && !document.hidden)), 3000);
renderQueue();
