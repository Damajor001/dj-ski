import * as A from './audius.js';
import { DJ } from './dj.js';
import { GENRES, MOODS } from './genres.js';
import { parseIntents, splitList } from './intents.js';
import { gemini, geminiIntents } from './gemini.js';
import { native } from './native.js';

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const toast = (msg, ms = 2600) => { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), ms); };

const dj = new DJ(onEvent);
window.__dj = dj; // handy for debugging and tests

// ---------- home ----------
const GENRE_NOTES = { afrobeats: 'Naija bounce', amapiano: 'Log drums, slow burn', afrohouse: 'Four on the floor', hiphop: 'Bars and 808s', dancehall: 'Riddims', rnb: 'Slow and sweet', house: 'Club classics', alte: 'Easy, mellow', edm: 'Big drops', owambe: 'Party, highlife, fuji' };
$('#genres').innerHTML = Object.entries(GENRES).map(([k, g]) => `<button class="genre" data-genre="${k}">${esc(g.label)}<small>${esc(GENRE_NOTES[k] || '')}</small></button>`).join('');
$('#moods').innerHTML = Object.entries(MOODS).map(([k, m]) => `<button class="mood" data-mood="${k}">${esc(m.label)}</button>`).join('');
$('#genres').addEventListener('click', e => { const b = e.target.closest('[data-genre]'); if (b) go({ type: 'genre', genre: b.dataset.genre }); });
$('#moods').addEventListener('click', e => { const b = e.target.closest('[data-mood]'); if (b) go({ type: 'mood', mood: b.dataset.mood }); });
$('#surprise').addEventListener('click', () => go({ type: 'surprise' }));
$('#setBtn').addEventListener('click', async () => {
  const songs = splitList($('#setText').value);
  if (songs.length < 2) { toast('Add at least two songs, one per line.'); return; }
  showBooth(); dj.ensureEngine(); logLine('you', 'Mix these: ' + songs.join(', '));
  await dj.mixThese(songs);
});

let searchTimer = null, lastResults = { tracks: [], playlists: [] };
$('#q').addEventListener('input', e => { clearTimeout(searchTimer); const v = e.target.value.trim(); if (v.length < 2) { $('#results').innerHTML = ''; return; } searchTimer = setTimeout(() => runSearch(v), 350); });
$('#q').addEventListener('keydown', e => { if (e.key === 'Enter') { clearTimeout(searchTimer); runSearch(e.target.value.trim()); } });
async function runSearch(q) {
  if (!q) return;
  $('#results').innerHTML = '<p class="note">Searching Audius...</p>';
  try {
    const [tracks, playlists] = await Promise.all([A.searchTracks(q, { limit: 12, loose: true }), A.searchPlaylists(q, 4).catch(() => [])]);
    if ($('#q').value.trim() !== q) return;
    lastResults = { tracks, playlists };
    const tr = tracks.slice(0, 8).map((t, i) => `<button class="result" data-t="${i}">${t.artSmall ? `<img src="${esc(t.artSmall)}" alt="" loading="lazy">` : '<span class="noart"></span>'}<span><b>${esc(t.title)}</b><small>${esc(t.artist)}${t.tagBpm ? ' · ' + Math.round(t.tagBpm) + ' BPM' : ''}${t.genre ? ' · ' + esc(t.genre) : ''}</small></span><span class="go">Start here</span></button>`).join('');
    const pl = playlists.filter(p => p.count > 1).slice(0, 3).map((p, i) => `<button class="result" data-p="${i}">${p.art ? `<img src="${esc(p.art)}" alt="" loading="lazy">` : '<span class="noart"></span>'}<span><b>${esc(p.name)}</b><small>Playlist · ${p.count} tracks${p.by ? ' · ' + esc(p.by) : ''}</small></span><span class="go pl">Mix it</span></button>`).join('');
    $('#results').innerHTML = (tr + pl) || `<p class="note">Nothing on Audius for "${esc(q)}". Try an artist name or a genre below.</p>`;
  } catch (e) { $('#results').innerHTML = `<p class="note">Audius did not answer. Check your connection and search again.</p>`; }
}
$('#results').addEventListener('click', async e => {
  const b = e.target.closest('.result'); if (!b) return;
  if (b.dataset.t != null) go({ type: 'track', track: lastResults.tracks[+b.dataset.t] });
  if (b.dataset.p != null) {
    const p = lastResults.playlists[+b.dataset.p];
    showBooth(); dj.ensureEngine(); logLine('sys', `Opening playlist "${p.name}"...`);
    const tracks = await A.playlistTracks(p.id).catch(() => []);
    await dj.start({ type: 'playlist', tracks: tracks.slice(0, 40), name: p.name, keepFirst: true });
  }
});

async function go(seed) {
  showBooth();
  if (seed.type === 'track') logLine('you', `Start with ${seed.track.title}`);
  else if (seed.type === 'genre') logLine('you', GENRES[seed.genre].label);
  else if (seed.type === 'mood') logLine('you', MOODS[seed.mood].label);
  else logLine('you', 'Surprise me');
  await dj.start(seed);
}

function showBooth() {
  $('#home').hidden = true; $('#booth').hidden = false; $('#recBtn').hidden = false; window.scrollTo(0, 0);
  $('#cmd').placeholder = 'Tell DJ Ski: switch to amapiano';
}
$('#newSetBtn').addEventListener('click', () => { $('#booth').hidden = true; $('#home').hidden = false; $('#recBtn').hidden = true; window.scrollTo(0, 0); });
$('#brand').addEventListener('click', e => { e.preventDefault(); if (dj.running) { const h = $('#home').hidden; $('#home').hidden = !h; $('#booth').hidden = h; $('#recBtn').hidden = !h; } });

// ---------- tabs ----------
document.querySelector('.tabs').addEventListener('click', e => {
  const b = e.target.closest('[role=tab]'); if (!b) return;
  document.querySelectorAll('.tabs [role=tab]').forEach(x => x.setAttribute('aria-selected', x === b));
  $('#chat').hidden = b.dataset.tab !== 'chat'; $('#queuePanel').hidden = b.dataset.tab !== 'queue';
});

// ---------- chat log ----------
function logLine(who, text) {
  const li = document.createElement('li'); li.className = who; li.textContent = text;
  const log = $('#log'); log.appendChild(li);
  while (log.children.length > 120) log.firstChild.remove();
  const box = $('#chat'); box.scrollTop = box.scrollHeight;
}

// ---------- commands ----------
$('#dock').addEventListener('submit', async e => { e.preventDefault(); const v = $('#cmd').value.trim(); if (!v) return; $('#cmd').value = ''; await command(v); });
async function command(text) {
  logLine('you', text);
  let intents = parseIntents(text);
  if (!intents.length && gemini.on) {
    logLine('sys', 'Thinking...');
    const t = dj.A?.track; intents = (await geminiIntents(text, t ? `${t.title} by ${t.artist}, ${Math.round(dj.A.info?.bpm || 0)} BPM, genre ${dj.genre}, energy ${Math.round(dj.energy * 100)}%` : 'nothing')) || [];
  }
  if (!dj.running) {
    showBooth(); dj.ensureEngine();
    const g = intents.find(i => i.type === 'genre'), m = intents.find(i => i.type === 'mood'), q = intents.find(i => i.type === 'queue'), s = intents.find(i => i.type === 'set');
    if (s) return dj.mixThese(s.songs);
    if (q) { const t = await A.findSong(q.query); if (t) return dj.start({ type: 'track', track: t }); logLine('dj', `I could not find ${q.query} on Audius.`); return; }
    if (g) return dj.start({ type: 'genre', genre: g.genre });
    if (m) return dj.start({ type: 'mood', mood: m.mood });
    if (intents.some(i => i.type === 'surprise' || i.type === 'energy')) return dj.start({ type: 'surprise' });
    const t = await A.findSong(text); if (t) return dj.start({ type: 'track', track: t });
    logLine('dj', 'Pick a genre or search a song to start the set.'); return;
  }
  dj.ensureEngine();
  await dj.handle(intents, text);
}

// ---------- voice (push to talk) ----------
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null, listening = false, pressT = 0, heard = '';
const micOn = on => { listening = on; $('#micBtn').classList.toggle('listening', on); dj.engine && dj.engine.duckFor(on); };
// Android app: the WebView has no webkitSpeechRecognition, so use the phone's own speech recognizer.
async function startNativeListen() {
  if (listening) return;
  micOn(true); heard = '';
  const ok = await native.listen({
    lang: 'en-NG',
    onText: t => { heard = t; $('#cmd').value = t; },
    onEnd: t => { micOn(false); const v = (t || heard).trim(); if (v) { $('#cmd').value = ''; command(v); } },
    onError: e => { micOn(false); if (e === 'not-allowed') toast('Allow the microphone to talk to DJ Ski.'); else if (e === 'unavailable') toast('No speech recognizer on this phone. Install or enable Google voice typing, or type your request.'); },
  });
  if (!ok) micOn(false);
}
function startListen() {
  if (native.isNative) { startNativeListen(); return; }
  if (!SR) { toast('Voice commands need Chrome. Type your request instead.'); return; }
  if (listening) return;
  rec = new SR(); rec.lang = 'en-NG'; rec.interimResults = true; rec.maxAlternatives = 1; rec.continuous = false;
  heard = '';
  rec.onresult = e => { heard = Array.from(e.results).map(r => r[0].transcript).join(' '); $('#cmd').value = heard; };
  rec.onerror = e => { if (e.error === 'language-not-supported') { rec.lang = 'en-US'; } if (e.error === 'not-allowed') toast('Allow the microphone to talk to DJ Ski.'); };
  rec.onend = () => { listening = false; $('#micBtn').classList.remove('listening'); dj.engine && dj.engine.duckFor(false); const v = heard.trim(); if (v) { $('#cmd').value = ''; command(v); } };
  try { rec.start(); listening = true; $('#micBtn').classList.add('listening'); dj.engine && dj.engine.duckFor(true); } catch (e) { listening = false; }
}
function stopListen() { if (native.isNative) { if (listening) native.stopListening(); return; } if (rec && listening) try { rec.stop(); } catch (e) {} }
const mic = $('#micBtn');
mic.addEventListener('pointerdown', e => { e.preventDefault(); pressT = Date.now(); if (listening) { stopListen(); return; } startListen(); });
mic.addEventListener('pointerup', () => { if (Date.now() - pressT > 450) stopListen(); }); // hold = push-to-talk; short tap = listen until you pause
mic.addEventListener('contextmenu', e => e.preventDefault());

// ---------- mixer controls ----------
$('#manualBtn').addEventListener('click', () => {
  const on = !dj.manual; dj.setManual(on);
  $('#manualBtn').setAttribute('aria-pressed', on); $('#manualBtn').textContent = on ? 'Manual' : 'Auto';
  $('#xf').value = dj.cur === 0 ? 0 : 1000;
});
$('#xf').addEventListener('input', e => { if (!dj.manual) { dj.setManual(true); $('#manualBtn').setAttribute('aria-pressed', true); $('#manualBtn').textContent = 'Manual'; } dj.setCrossfader(e.target.value / 1000); });

// ---------- queue ----------
const ICON_UP = '<svg viewBox="0 0 24 24"><path d="m6 14 6-6 6 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ICON_DN = '<svg viewBox="0 0 24 24"><path d="m6 10 6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ICON_X = '<svg viewBox="0 0 24 24"><path d="M7 7l10 10M17 7 7 17" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>';
function renderQueue() {
  const q = dj.queue;
  $('#qCount').textContent = q.length ? `(${q.length})` : '';
  $('#queue').innerHTML = q.map((it, i) => {
    const t = it.track, info = it.info || t._info;
    return `<li>${t.artSmall ? `<img src="${esc(t.artSmall)}" alt="" loading="lazy">` : '<span class="noart"></span>'}<span><b>${esc(t.title)}</b><small>${esc(t.artist)}${info ? ' · ' + Math.round(info.bpm) + ' BPM' : ''}${it.pinned ? ' · <span class="pinned">your pick</span>' : ''}</small></span><span class="q-actions"><button data-up="${i}" aria-label="Move up">${ICON_UP}</button><button data-dn="${i}" aria-label="Move down">${ICON_DN}</button><button data-rm="${i}" aria-label="Remove">${ICON_X}</button></span></li>`;
  }).join('') || '<li><span></span><span><small>Digging for the next tracks...</small></span></li>';
}
$('#queue').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.up) dj.moveQueue(+b.dataset.up, -1);
  if (b.dataset.dn) dj.moveQueue(+b.dataset.dn, +1);
  if (b.dataset.rm) dj.removeQueue(+b.dataset.rm);
});

// ---------- decks ----------
function renderDecks() {
  const st = dj.status();
  st.decks.forEach((d, i) => {
    const el = $('#deck' + i);
    const t = d.track;
    el.querySelector('.title').textContent = t ? t.title : 'Empty';
    el.querySelector('.title').href = t ? t.link : 'https://audius.co';
    el.querySelector('.artist').textContent = t ? t.artist : (i === st.cur ? '' : 'Next track loads here');
    el.querySelector('.bpm').textContent = d.info ? `${Math.round(d.info.bpm * (d.rate || 1))} BPM${d.info.bpmSource === 'detected' ? ' (est.)' : ''}` : '';
    const img = el.querySelector('.label-art');
    if (t && t.art && img.getAttribute('src') !== t.art) img.src = t.art; else if (!t) img.removeAttribute('src');
  });
}
function draw(canvas, d, active) {
  const c = canvas.getContext('2d'); const W = canvas.width, H = canvas.height; c.clearRect(0, 0, W, H);
  if (!d.track) { c.fillStyle = 'rgba(237,232,255,.15)'; c.fillRect(0, H / 2 - 1, W, 2); return; }
  const n = 160, bw = W / n, dur = d.dur || 1, head = d.info && d.info.peaks;
  const prog = d.t / dur;
  for (let i = 0; i < n; i++) {
    let v = d.peaks[i] || 0;
    if (head && d.info.headSeconds) { const ts = i / n * dur; if (ts < d.info.headSeconds) v = Math.max(v, head[Math.floor(ts / d.info.headSeconds * head.length)] || 0); }
    const h = Math.max(2, v * (H - 4));
    c.fillStyle = i / n < prog ? (active ? '#F7C81E' : '#26B5A8') : (v ? 'rgba(237,232,255,.35)' : 'rgba(237,232,255,.12)');
    c.fillRect(i * bw, (H - h) / 2, Math.max(1, bw - 1), h);
  }
  c.fillStyle = '#EDE8FF'; c.fillRect(prog * W - 1, 0, 2, H);
}
let lvl = 0;
function renderTick() {
  if (!dj.engine || $('#booth').hidden) return;
  const st = dj.status();
  st.decks.forEach((d, i) => {
    const el = $('#deck' + i);
    el.classList.toggle('spinning', d.playing);
    el.classList.toggle('live', i === st.cur && !!d.track);
    el.classList.toggle('incoming', i !== st.cur && !!d.track);
    draw(el.querySelector('.wave'), d, i === st.cur);
  });
  lvl = lvl * 0.8 + Math.min(1, st.level * 3.2) * 0.2;
  $('#energyLevel').style.width = (lvl * 100).toFixed(1) + '%';
  $('#energyTarget').style.left = `calc(${(st.energy * 100).toFixed(1)}% - 1px)`;
  if (!dj.manual) {
    const g0 = st.decks[0].gain || 0, g1 = st.decks[1].gain || 0;
    $('#xf').value = Math.round((g1 / Math.max(0.001, g0 + g1)) * 1000);
  }
  $('#transInfo').textContent = st.trans ? `${st.trans.style === 'blend' ? 'EQ blend' : st.trans.style === 'filter' ? 'Filter sweep' : 'Echo out'} ${Math.round(st.trans.progress * 100)}%` : dj.paused ? 'Paused' : dj.manual ? 'You have the fader' : `${dj.blendBars}-bar blends · ${GENRES[dj.genre]?.label || ''}`;
}

function onEvent(type, data) {
  if (type === 'log') logLine(data.who, data.text);
  else if (type === 'queue') renderQueue();
  else if (type === 'deck' || type === 'nowplaying') renderDecks();
  else if (type === 'tick') renderTick();
  else if (type === 'settings') syncSettings();
}

// ---------- recording ----------
let recorder = null, chunks = [];
$('#recBtn').addEventListener('click', () => {
  if (!dj.engine || !dj.engine.webaudio) { toast('Recording needs audio processing, which this browser blocked.'); return; }
  if (recorder && recorder.state === 'recording') { recorder.stop(); return; }
  const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find(m => window.MediaRecorder && MediaRecorder.isTypeSupported(m));
  if (!mime) { toast('This browser cannot record audio.'); return; }
  chunks = [];
  recorder = new MediaRecorder(dj.engine.recDest.stream, { mimeType: mime, audioBitsPerSecond: 192000 });
  recorder.ondataavailable = e => e.data.size && chunks.push(e.data);
  recorder.onstop = () => {
    const blob = new Blob(chunks, { type: mime }); const url = URL.createObjectURL(blob);
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    const fname = `djski-mix-${stamp}.${mime.includes('mp4') ? 'm4a' : mime.includes('ogg') ? 'ogg' : 'webm'}`;
    if (native.isNative) native.saveBlob(blob, fname).then(u => toast(u ? 'Mix saved to Documents/DJski.' : 'Could not save the mix.')).catch(() => toast('Could not save the mix.'));
    else { const a = document.createElement('a'); a.href = url; a.download = fname; document.body.appendChild(a); a.click(); a.remove(); }
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    $('#recBtn').setAttribute('aria-pressed', 'false'); $('#recBtn').querySelector('span').textContent = 'Record mix';
    const list = dj.history.slice(-30).map(t => `${t.artist} - ${t.title}`).join('; ');
    logLine('sys', `Saved your mix (${(blob.size / 1e6).toFixed(1)} MB). Tracklist: ${list}. Credit the artists if you share it.`);
  };
  recorder.start(1000);
  $('#recBtn').setAttribute('aria-pressed', 'true'); $('#recBtn').querySelector('span').textContent = 'Stop and save';
  logLine('sys', 'Recording the master output.');
});

// ---------- settings ----------
const dlg = $('#settings');
function syncSettings() {
  document.querySelectorAll('#talkSeg button').forEach(b => b.setAttribute('aria-pressed', +b.dataset.v === dj.persona.talk));
  document.querySelectorAll('#blendSeg button').forEach(b => b.setAttribute('aria-pressed', +b.dataset.v === dj.blendBars));
}
$('#settingsBtn').addEventListener('click', () => {
  syncSettings();
  $('#gemKey').value = gemini.key; $('#gemModel').value = localStorage.getItem('djski.geminiModel') || '';
  const voices = ('speechSynthesis' in window) ? speechSynthesis.getVoices().filter(v => /^en/i.test(v.lang)) : [];
  $('#voiceSel').innerHTML = voices.map(v => `<option value="${esc(v.name)}" ${dj.persona.voice && dj.persona.voice.name === v.name ? 'selected' : ''}>${esc(v.name)} (${esc(v.lang)})</option>`).join('') || '<option>Default voice</option>';
  dlg.showModal();
});
$('#talkSeg').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; dj.persona.talk = +b.dataset.v; localStorage.setItem('djski.talk', b.dataset.v); syncSettings(); });
$('#blendSeg').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; dj.blendBars = +b.dataset.v; localStorage.setItem('djski.blend', b.dataset.v); syncSettings(); });
$('#saveSettings').addEventListener('click', () => {
  gemini.key = $('#gemKey').value; gemini.model = $('#gemModel').value;
  const name = $('#voiceSel').value; const v = ('speechSynthesis' in window) && speechSynthesis.getVoices().find(x => x.name === name);
  if (v) { dj.persona.voice = v; localStorage.setItem('djski.voice', name); }
  toast(gemini.on ? 'Saved. Gemini is on for free-form requests.' : 'Saved.');
});
if (localStorage.getItem('djski.talk')) dj.persona.talk = +localStorage.getItem('djski.talk');
if (localStorage.getItem('djski.blend')) dj.blendBars = +localStorage.getItem('djski.blend');
if ('speechSynthesis' in window) speechSynthesis.addEventListener?.('voiceschanged', () => { const n = localStorage.getItem('djski.voice'); const v = n && speechSynthesis.getVoices().find(x => x.name === n); if (v) dj.persona.voice = v; });

// ---------- PWA ----------
let deferred = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferred = e; $('#installBtn').hidden = false; });
$('#installBtn').addEventListener('click', async () => { if (!deferred) return; deferred.prompt(); await deferred.userChoice; deferred = null; $('#installBtn').hidden = true; });
if ('serviceWorker' in navigator && !window.Capacitor) window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
document.addEventListener('visibilitychange', () => { if (!document.hidden && dj.engine) dj.engine.resume(); });
if ('mediaSession' in navigator) {
  try {
    navigator.mediaSession.setActionHandler('nexttrack', () => dj.running && dj.handle([{ type: 'skip' }]));
    navigator.mediaSession.setActionHandler('pause', () => dj.running && dj.pause(true));
    navigator.mediaSession.setActionHandler('play', () => dj.running && dj.pause(false));
  } catch (e) {}
}

// ---------- Android app: keep the screen on and the mix alive in the background while a set plays ----------
if (native.isNative) {
  document.documentElement.classList.add('native');
  let lastTitle = '';
  setInterval(() => {
    const on = !!(dj.running && !dj.paused && dj.A && dj.A.track);
    const t = on ? `${dj.A.track.title} · ${dj.A.track.artist}` : '';
    if (on !== !!lastTitle || t !== lastTitle) { native.setPlaying(on, t); lastTitle = t; }
  }, 2000);
}
