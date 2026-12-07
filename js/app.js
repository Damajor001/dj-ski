import * as S from './sources.js';
import { DJ, guessGenre } from './dj.js';
import { GENRES, MOODS } from './genres.js';
import { parseIntents, splitList } from './intents.js';
import { gemini, geminiIntents } from './gemini.js';
import { native } from './native.js';

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const toast = (msg, ms = 2800) => { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), ms); };
const fmt = s => { s = Math.max(0, Math.floor(s || 0)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };

const dj = new DJ(onEvent);
dj.screens = [$('#screen0'), $('#screen1')];
window.__dj = dj; window.__S = S;

// ---------- views ----------
function showBooth() {
  $('#home').hidden = true; $('#booth').hidden = false; $('#dock').hidden = false; $('#backToBooth').hidden = true;
  document.body.classList.add('in-booth'); window.scrollTo(0, 0);
}
function showHome() {
  $('#booth').hidden = true; $('#home').hidden = false; $('#dock').hidden = true;
  $('#backToBooth').hidden = !dj.running; document.body.classList.remove('in-booth'); window.scrollTo(0, 0);
}
$('#backToBooth').addEventListener('click', showBooth);
$('#brand').addEventListener('click', e => { e.preventDefault(); if ($('#home').hidden) showHome(); else if (dj.running) showBooth(); });

// ---------- first-run guide ----------
if (!localStorage.getItem('djski.guide')) $('#guide').hidden = false;
$('#guideOk').addEventListener('click', () => { localStorage.setItem('djski.guide', '1'); $('#guide').hidden = true; });
$('#showGuide').addEventListener('click', () => { $('#guide').hidden = false; $('#guide').scrollIntoView({ behavior: 'smooth' }); });
if (native.isNative) $('#getApp')?.remove();

// ---------- the big ask box ----------
$('#askForm').addEventListener('submit', e => { e.preventDefault(); const v = $('#ask').value.trim(); if (!v) { $('#ask').focus(); toast('Type a song, an artist or a vibe first.'); return; } $('#ask').value = ''; command(v); });
$('#ask').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#askForm').requestSubmit(); } });
$('#examples').addEventListener('click', e => { const b = e.target.closest('.ex'); if (b) command(b.textContent.trim()); });
$('#quick').addEventListener('click', e => {
  const b = e.target.closest('[data-go]'); if (!b) return;
  const [kind, key] = b.dataset.go.split(':');
  if (kind === 'local') { openMine(); return; }
  dj.ensureEngine(); showBooth(); logLine('you', b.querySelector('b').textContent);
  dj.start(kind === 'genre' ? { type: 'genre', genre: key } : { type: 'mood', mood: key });
});

// ---------- commands (home box, dock, voice) ----------
$('#dock').addEventListener('submit', e => { e.preventDefault(); const v = $('#cmd').value.trim(); if (!v) return; $('#cmd').value = ''; command(v); });

async function command(text) {
  dj.ensureEngine(); // unlock audio inside the tap
  let intents = parseIntents(text);
  const strong = ['set', 'queue', 'playlist', 'local', 'genre', 'mood', 'surprise', 'stop'];
  if (!intents.some(i => strong.includes(i.type)) && gemini.on) {
    const t = dj.A?.track;
    const g = await geminiIntents(text, t ? `${t.title} by ${t.artist}` : 'nothing');
    if (g && g.length) intents = g;
  }
  if (!dj.running) return startFrom(text, intents);
  logLine('you', text);
  if (!intents.length && text.split(' ').length <= 8 && !/\?$/.test(text)) intents = [{ type: 'queue', query: text, now: false }];
  await dj.handle(intents, text);
}

// Starting a set from the home box: work out what to start with.
async function startFrom(text, intents) {
  const get = t => intents.find(i => i.type === t);
  const minutes = get('minutes')?.minutes;
  if (get('local')) { openMine(); return; }
  if (get('stop')) return;
  showBooth(); logLine('you', text);
  const energy = get('energy');
  const tune = () => { if (!energy) return; if (energy.delta > 0) { dj.energy = Math.max(dj.energy, 0.82); dj.crates = [S.CRATE_FOR[dj.genre] || 'afrobeats', 'hype']; } else { dj.energy = Math.min(dj.energy, 0.35); dj.crates = ['chill', dj.genre === 'rnb' || dj.genre === 'alte' ? 'rnb' : (S.CRATE_FOR[dj.genre] || 'rnb')]; } };
  const s = get('set'), q = get('queue'), pl = get('playlist'), g = get('genre'), m = get('mood');
  if (s) { await dj.mixThese(s.songs); if (minutes) dj.endAt = Date.now() + minutes * 60000; return; }
  if (pl) { await dj.handle([pl]); if (minutes) dj.endAt = Date.now() + minutes * 60000; return; }
  if (g || m) {
    if (g) { dj.genre = g.genre; dj.genreMix = null; dj.energy = GENRES[g.genre].energy; }
    // set the crates before the first dig so "amapiano party mix" starts hot
    const seed = g ? { type: 'genre', genre: g.genre, minutes } : { type: 'mood', mood: m.mood, minutes };
    seed.tune = tune;
    await dj.start(seed); return;
  }
  if (get('surprise')) return dj.start({ type: 'surprise', minutes });
  const query = q ? q.query : text;
  logLine('sys', `Looking for "${query}"...`);
  const res = await S.findSong(query);
  if (res) return dj.start({ type: 'track', track: res.track, artist: res.artist, more: res.more, minutes });
  if (energy) return dj.start({ type: energy.delta > 0 ? 'mood' : 'mood', mood: energy.delta > 0 ? 'hype' : 'chill', minutes });
  logLine('dj', `I could not find "${query}". Check the spelling, or try a vibe like "amapiano party mix".`);
  dj.running = false; renderNow();
}

// ---------- booth buttons ----------
$('.controls').addEventListener('click', e => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const act = b.dataset.act;
  if (act === 'request') { openRequest(); return; }
  const map = { skip: [{ type: 'skip' }], harder: [{ type: 'energy', delta: +0.2 }], chill: [{ type: 'energy', delta: -0.2 }], hype: [{ type: 'hypeme' }], stop: [{ type: 'stop' }] };
  logLine('you', b.textContent.trim());
  dj.handle(map[act], act);
});

// ---------- request a song ----------
let reqList = [];
function openRequest() { $('#reqDlg').showModal(); setTimeout(() => $('#reqQ').focus(), 50); }
async function findRequest() {
  const q = $('#reqQ').value.trim(); if (!q) return;
  $('#reqResults').innerHTML = '<p class="note">Searching...</p>';
  let list = await S.searchYouTube(q, 8);
  if (!list.length) { const r = await S.findSong(q); list = r ? [r.track] : []; }
  reqList = list;
  $('#reqResults').innerHTML = list.map((t, i) => `<div class="result">${t.artSmall ? `<img src="${esc(t.artSmall)}" alt="" loading="lazy">` : '<span class="noart"></span>'}<span><b>${esc(t.title)}</b><small>${esc(t.artist)}${t.duration ? ' · ' + fmt(t.duration) : ''}</small></span><span class="r-acts"><button type="button" class="go" data-now="${i}">Play now</button><button type="button" class="go alt" data-next="${i}">Next</button></span></div>`).join('') || `<p class="note">Nothing found for "${esc(q)}". Try the artist name too.</p>`;
}
$('#reqFind').addEventListener('click', findRequest);
$('#reqQ').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); findRequest(); } });
$('#reqResults').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  const now = b.dataset.now != null, t = reqList[+(now ? b.dataset.now : b.dataset.next)]; if (!t) return;
  $('#reqDlg').close(); logLine('you', `${now ? 'Play now' : 'Play next'}: ${t.title}`);
  if (!dj.running) { showBooth(); return dj.start({ type: 'track', track: t }); }
  if (now) { dj.say(`Bringing in ${t.title} now.`, { force: true }); await dj.transitionTo({ track: t, pinned: true }, { style: 'echo' }); }
  else { if (dj.B.track && !dj.trans) dj.B.stop(); dj.queue.unshift({ track: t, pinned: true }); dj.emit('queue'); dj.say(dj.persona.line('queued', t), { force: true }); }
});

// ---------- songs on the phone ----------
function openMine() { renderMine(); $('#mineDlg').showModal(); }
function renderMine() { const n = S.library.length; $('#mineCount').textContent = n ? `${n} song${n > 1 ? 's' : ''} ready.` : ''; $('#mixMine').disabled = !n; }
$('#pickFiles').addEventListener('click', () => $('#fileIn').click());
$('#pickFolder').addEventListener('click', () => $('#folderIn').click());
for (const id of ['#fileIn', '#folderIn']) $(id).addEventListener('change', async e => {
  const added = await S.addFiles(e.target.files); e.target.value = '';
  renderMine(); toast(added.length ? `Added ${added.length} song${added.length > 1 ? 's' : ''}.` : 'No music files in that pick.');
});
$('#mixMine').addEventListener('click', () => {
  $('#mineDlg').close(); dj.ensureEngine(); showBooth(); logLine('you', 'Mix my songs');
  dj.start({ type: 'local', tracks: [...S.library] });
});

// ---------- chat log ----------
function logLine(who, text) {
  const li = document.createElement('li'); li.className = who; li.textContent = text;
  const log = $('#log'); log.appendChild(li);
  while (log.children.length > 40) log.firstChild.remove();
}

// ---------- voice ----------
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null, listening = false, pressT = 0, heard = '', micTarget = null;
const micOn = on => { listening = on; for (const b of ['#micBtn', '#askMic']) $(b).classList.toggle('listening', on && micTarget === b); dj.engine && dj.duckFor(on); };
const field = () => micTarget === '#askMic' ? $('#ask') : $('#cmd');
function finishHeard(v) { v = (v || '').trim(); if (!v) return; field().value = ''; command(v); }
async function startNativeListen() {
  if (listening) return;
  micOn(true); heard = '';
  const ok = await native.listen({
    lang: 'en-NG',
    onText: t => { heard = t; field().value = t; },
    onEnd: t => { micOn(false); finishHeard(t || heard); },
    onError: e => { micOn(false); if (e === 'not-allowed') toast('Allow the microphone to talk to DJ Ski.'); else if (e === 'unavailable') toast('No speech recognizer on this phone. Turn on Google voice typing, or type instead.'); },
  });
  if (!ok) micOn(false);
}
function startListen() {
  if (native.isNative) { startNativeListen(); return; }
  if (!SR) { toast('Talking needs Chrome. Type your request instead.'); return; }
  if (listening) return;
  rec = new SR(); rec.lang = 'en-NG'; rec.interimResults = true; rec.maxAlternatives = 1; rec.continuous = false; heard = '';
  rec.onresult = e => { heard = Array.from(e.results).map(r => r[0].transcript).join(' '); field().value = heard; };
  rec.onerror = e => { if (e.error === 'not-allowed') toast('Allow the microphone to talk to DJ Ski.'); };
  rec.onend = () => { micOn(false); finishHeard(heard); };
  try { rec.start(); micOn(true); } catch (e) { listening = false; }
}
function stopListen() { if (native.isNative) { if (listening) native.stopListening(); return; } if (rec && listening) try { rec.stop(); } catch (e) {} }
for (const id of ['#micBtn', '#askMic']) {
  const mic = $(id);
  mic.addEventListener('pointerdown', e => { e.preventDefault(); micTarget = id; pressT = Date.now(); if (listening) { stopListen(); return; } dj.ensureEngine(); startListen(); });
  mic.addEventListener('pointerup', () => { if (Date.now() - pressT > 450) stopListen(); });
  mic.addEventListener('contextmenu', e => e.preventDefault());
}

// ---------- now playing / up next ----------
const SRC = { youtube: 'YouTube', audius: 'Audius', local: 'Your phone' };
function renderNow() {
  const a = dj.A, t = a && a.track;
  $('#nowTitle').textContent = t ? t.title : (dj.running ? 'Getting the first song...' : 'Nothing playing');
  $('#nowArtist').textContent = t ? t.artist : '';
  $('#nowSrc').textContent = t ? (SRC[t.source] || '') : '';
  $('#nowSrc').hidden = !t;
  const img = $('#coverArt');
  if (t && t.source !== 'youtube' && t.art) { if (img.getAttribute('src') !== t.art) img.src = t.art; } else img.removeAttribute('src');
  renderScreens();
}
function renderScreens() {
  if (!dj.dk) return;
  const showing = [];
  dj.dk.forEach((d, i) => {
    const el = dj.screens[i];
    const vis = d.kind === 'yt' && d.track && (i === dj.cur || (dj.trans && dj.trans.startedAt));
    el.classList.toggle('parked', !vis);
    el.classList.toggle('incoming', !!(vis && i !== dj.cur));
    if (vis) showing.push(i);
  });
  const a = dj.A;
  $('#cover').hidden = !!(a && a.kind === 'yt' && a.track);
  $('#cover').classList.toggle('spinning', !!(a && a.playing && a.kind !== 'yt'));
  $('#screens').classList.toggle('two', showing.length > 1);
}
function renderQueue() {
  const q = dj.queue;
  $('#queue').innerHTML = q.slice(0, 5).map((it, i) => {
    const t = it.track;
    return `<li><span class="n">${i + 1}</span><span class="qt"><b>${esc(t.title)}</b><small>${esc(t.artist)}${it.pinned ? ' · <span class="pinned">your pick</span>' : ''}</small></span><button data-rm="${i}" aria-label="Remove ${esc(t.title)}"><svg viewBox="0 0 24 24"><path d="M7 7l10 10M17 7 7 17" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg></button></li>`;
  }).join('') || `<li class="empty">${dj.running ? 'Picking the next songs...' : 'Nothing lined up.'}</li>`;
}
$('#queue').addEventListener('click', e => { const b = e.target.closest('[data-rm]'); if (b) dj.removeQueue(+b.dataset.rm); });
function renderTick() {
  if ($('#booth').hidden || !dj.engine) return;
  const a = dj.A;
  if (!a || !a.track) { $('#prog').style.width = '0%'; $('#nowTime').textContent = ''; $('#nowNext').textContent = ''; return; }
  const t = a.t, d = a.dur || 1;
  $('#prog').style.width = Math.min(100, t / d * 100).toFixed(2) + '%';
  $('#nowTime').textContent = `${fmt(t)} / ${fmt(d)}`;
  const nx = dj.queue[0];
  let s = '';
  if (dj.trans) s = `Mixing into ${dj.B.track ? dj.B.track.title : 'the next song'}...`;
  else if (dj.paused) s = 'Paused';
  else if (!a.playing) s = 'Loading...';
  else if (nx && dj.nextAt) s = dj.nextAt - t > 0 ? `Mixing into ${nx.track.title} in ${fmt(dj.nextAt - t)}` : `Mixing into ${nx.track.title}...`;
  $('#nowNext').textContent = s;
  if (dj.trans && !renderTick._t) { renderTick._t = 1; renderScreens(); } else if (!dj.trans && renderTick._t) { renderTick._t = 0; renderScreens(); }
}

function onEvent(type, data) {
  if (type === 'log') logLine(data.who, data.text);
  else if (type === 'queue') renderQueue();
  else if (type === 'deck' || type === 'nowplaying' || type === 'screens' || type === 'started') { renderNow(); renderQueue(); }
  else if (type === 'preparing' && (!dj.A.track || !dj.A.playing)) { renderNow(); $('#nowTitle').textContent = `Loading ${data.title}...`; $('#nowArtist').textContent = data.artist; }
  else if (type === 'tick') renderTick();
  else if (type === 'settings') syncSettings();
  else if (type === 'pickfiles') openMine();
  else if (type === 'stopped') { renderNow(); renderQueue(); showHome(); }
}

// ---------- settings ----------
const dlg = $('#settings');
function syncSettings() {
  document.querySelectorAll('#talkSeg button').forEach(b => b.setAttribute('aria-pressed', +b.dataset.v === dj.persona.talk));
  document.querySelectorAll('#blendSeg button').forEach(b => b.setAttribute('aria-pressed', +b.dataset.v === dj.blendBars));
  document.querySelectorAll('#srcSeg button').forEach(b => b.setAttribute('aria-pressed', (b.dataset.v === 'youtube') === S.prefs.youtube));
}
$('#settingsBtn').addEventListener('click', () => { syncSettings(); $('#gemKey').value = gemini.key; dlg.showModal(); });
$('#talkSeg').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; dj.persona.talk = +b.dataset.v; localStorage.setItem('djski.talk', b.dataset.v); syncSettings(); });
$('#blendSeg').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; dj.blendBars = +b.dataset.v; localStorage.setItem('djski.blend', b.dataset.v); syncSettings(); });
$('#srcSeg').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; S.prefs.youtube = b.dataset.v === 'youtube'; syncSettings(); });
$('#saveSettings').addEventListener('click', () => { gemini.key = $('#gemKey').value; toast(gemini.on ? 'Saved. Gemini is on.' : 'Saved.'); });
if (localStorage.getItem('djski.talk')) dj.persona.talk = +localStorage.getItem('djski.talk');
if (localStorage.getItem('djski.blend')) dj.blendBars = +localStorage.getItem('djski.blend');

// ---------- PWA ----------
let deferred = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferred = e; $('#installBtn').hidden = false; });
$('#installBtn').addEventListener('click', async () => { if (!deferred) return; deferred.prompt(); await deferred.userChoice; deferred = null; $('#installBtn').hidden = true; });
if ('serviceWorker' in navigator && !native.isNative) window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
document.addEventListener('visibilitychange', () => { if (!document.hidden && dj.engine) dj.engine.resume(); });
if ('mediaSession' in navigator) {
  try {
    navigator.mediaSession.setActionHandler('nexttrack', () => dj.running && dj.handle([{ type: 'skip' }]));
    navigator.mediaSession.setActionHandler('pause', () => dj.running && dj.pause(true));
    navigator.mediaSession.setActionHandler('play', () => dj.running && dj.pause(false));
  } catch (e) {}
}

// ---------- Android app: keep the screen on and the set alive while it plays ----------
if (native.isNative) {
  document.documentElement.classList.add('native');
  let lastTitle = '';
  setInterval(() => {
    const on = !!(dj.running && !dj.paused && dj.A && dj.A.track);
    const t = on ? `${dj.A.track.title} · ${dj.A.track.artist}` : '';
    if (on !== !!lastTitle || t !== lastTitle) { native.setPlaying(on, t); lastTitle = t; }
  }, 2000);
}
renderQueue();
