// Native bridges for the Android app (Capacitor). On the web every call is a no-op
// and `native.isNative` is false, so the PWA behaves exactly as before.
const C = window.Capacitor;
const isNative = !!(C && typeof C.isNativePlatform === 'function' && C.isNativePlatform());
const plugin = name => {
  if (!isNative) return null;
  try {
    const hasHeader = Array.isArray(C.PluginHeaders) && C.PluginHeaders.some(h => h.name === name);
    if (hasHeader && C.registerPlugin) return C.registerPlugin(name); // the normal path inside the APK
    return (C.Plugins && C.Plugins[name]) || null;
  } catch (e) { return null; }
};
const SR = plugin('SpeechRecognition');
const TTS = plugin('TextToSpeech');
const Awake = plugin('KeepAwake');
const Playback = plugin('DjPlayback');
const FS = plugin('Filesystem');
const Share = plugin('Share');
const Catalog = plugin('DjCatalog'); // only in builds that carry the in-app catalogue

// ---------- voice commands (Android speech recognizer) ----------
let srReady = null, partialSub = null, stateSub = null;
async function srAvailable() {
  if (!SR) return false;
  if (srReady === null) { try { srReady = !!(await SR.available()).available; } catch (e) { srReady = false; } }
  return srReady;
}
async function srPermission() {
  try {
    let p = await SR.checkPermissions();
    if (p.speechRecognition !== 'granted') p = await SR.requestPermissions();
    return p.speechRecognition === 'granted';
  } catch (e) { return false; }
}
// Starts listening. onText(partial) fires as words come in; onEnd(finalText) once when it stops.
async function listen({ lang = 'en-US', onText, onEnd, onError } = {}) {
  if (!(await srAvailable())) { onError && onError('unavailable'); return false; }
  if (!(await srPermission())) { onError && onError('not-allowed'); return false; }
  let last = '', done = false;
  const finish = () => { if (done) return; done = true; partialSub && partialSub.remove(); stateSub && stateSub.remove(); partialSub = stateSub = null; onEnd && onEnd(last); };
  try {
    partialSub = await SR.addListener('partialResults', d => { const m = d && d.matches && d.matches[0]; if (m) { last = m; onText && onText(m); } });
    stateSub = await SR.addListener('listeningState', d => { if (d && d.status === 'stopped') setTimeout(finish, 150); });
    const r = await SR.start({ language: lang, maxResults: 1, partialResults: true, popup: false });
    if (r && r.matches && r.matches[0]) { last = r.matches[0]; finish(); }
    return true;
  } catch (e) {
    const msg = String(e && (e.message || e));
    if (/language/i.test(msg) && lang !== 'en-US') { partialSub && partialSub.remove(); stateSub && stateSub.remove(); return listen({ lang: 'en-US', onText, onEnd, onError }); }
    onError && onError(msg); finish(); return false;
  }
}
async function stopListening() { try { SR && await SR.stop(); } catch (e) {} }

// ---------- DJ voice (Android text to speech) ----------
async function say(text, { rate = 1.05, pitch = 0.92, lang = 'en-NG' } = {}) {
  if (!TTS) return false;
  try { await TTS.speak({ text, lang, rate, pitch, volume: 1, category: 'playback', queueStrategy: 0 }); return true; }
  catch (e) {
    if (lang !== 'en-US') { try { await TTS.speak({ text, lang: 'en-US', rate, pitch, volume: 1, category: 'playback', queueStrategy: 0 }); return true; } catch (x) {} }
    return false;
  }
}
async function hush() { try { TTS && await TTS.stop(); } catch (e) {} }

// ---------- background playback service + lock-screen / notification controls ----------
// media({title, artist, art, playing, duration, position}) shows the controls; media(null) removes them.
let started = false, lastKey = '';
async function media(m) {
  if (!isNative || !Playback) return;
  try {
    if (!m) { if (started) { started = false; lastKey = ''; await Playback.stop(); } return; }
    const key = [m.title, m.artist, m.art, m.playing, Math.round((m.position || 0) / 5)].join('|');
    if (key === lastKey) return; lastKey = key;
    if (!started) { started = true; await Playback.start(m); } else await Playback.update(m);
  } catch (e) {}
}
// Media buttons on the lock screen / notification: onControl({action: play|pause|next|prev|seek, position})
function onControl(fn) { if (Playback && Playback.addListener) Playback.addListener('control', fn); }
// Keep the screen on only while the app is open and playing (the service keeps sound going with it off).
let awake = false;
async function keepAwake(on) { if (!Awake || on === awake) return; awake = on; try { await (on ? Awake.keepAwake() : Awake.allowSleep()); } catch (e) {} }
async function setPlaying(on, title = '') { return media(on ? { title: title || 'DJ.ski', artist: '', playing: true } : null); }

// ---------- saving a recorded mix ----------
const blobToB64 = blob => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(blob); });
async function saveBlob(blob, name) {
  if (!FS) return false;
  const data = await blobToB64(blob);
  let uri = null;
  try { uri = (await FS.writeFile({ path: 'DJski/' + name, data, directory: 'DOCUMENTS', recursive: true })).uri; } catch (e) {}
  if (!uri) uri = (await FS.writeFile({ path: name, data, directory: 'CACHE', recursive: true })).uri;
  try { if (Share) await Share.share({ title: 'DJ.ski mix', text: 'My DJ.ski mix', files: [uri], dialogTitle: 'Save or share your mix' }); } catch (e) {}
  return uri;
}

export const native = { isNative, listen, stopListening, srAvailable, say, hush, hasTTS: !!TTS, setPlaying, media, onControl, keepAwake, saveBlob, catalogPlugin: Catalog };
