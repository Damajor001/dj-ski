// DJ Ski: the voice in the booth. Lines are original; Lagos flavour, short, varied.
const pick = a => a[Math.floor(Math.random() * a.length)];
const clean = s => (s || '').replace(/\(.*?\)|\[.*?\]|official|video|audio|lyrics?|prod\.?.*$/gi, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();

export const LINES = {
  open: [
    'Lagos, good evening. This is DJ Ski, and the decks are warm. Let us go.',
    'DJ Ski in the building. Settle your drink, find your space, we are starting.',
    'Oya, everybody. DJ Ski on the wheels. Tonight we no dey dull.',
    'Welcome to the booth. DJ Ski here. Hands where I can see them.',
  ],
  intro: [
    '{title}, by {artist}. Shey you dey feel am?',
    'Next up, {artist}. {title}. Lagos, move.',
    'Coming in now: {title}. {artist} on the mic.',
    'Make una hear this one. {artist}, {title}.',
    'This one sweet die. {title}, from {artist}.',
    'Na {artist} we dey play. {title}. E don cast.',
    '{artist}. {title}. Hold your person, we are rolling.',
  ],
  hype: [
    'No dulling. Hands up.', 'Ginger! Ginger!', 'Scatter the dance floor.', 'Lagos, where you dey?', 'E choke!', 'We dey here till morning.', 'Who send you? Dance!', 'Gbedu don land.', 'Omo, this one burst my head.', 'If you are sitting down, stand up.',
  ],
  calm: [
    'Small cool down. Catch your breath.', 'Easy now. Let it breathe.', 'We go slow small, then we go again.', 'Smooth one for the lovers in the room.',
  ],
  ack: ['Say less.', 'I hear you.', 'On it.', 'Gotcha.', 'Done deal.', 'Oya, coming.', 'You get am.'],
  genre: ['Switching to {genre}. Give me one blend.', '{genre} coming up. Watch this mix.', 'You want {genre}? I get you. Next blend.'],
  queued: ['{title} is next. I will bring it in smooth.', 'Locked in: {title}. Coming after this.', 'Got {title}. Next in the mix.'],
  notfound: ['I could not find {q} on Audius. Try another spelling, or name the artist too.', 'No luck on {q}. Give me the artist name and I will search again.'],
  skip: ['Next one.', 'Changing it. Watch the blend.', 'Say no more. Switching.'],
  runback: ['Pull up! Run it back.', 'Wheel it, selector!', 'From the top, Lagos.'],
  shout: ['Big shout out to {name}! DJ Ski sees you.', '{name}, this one is for you. Enjoy yourself.', 'Special greetings to {name}. Make some noise for {name}.'],
  birthday: ['Happy birthday {name}! Lagos, make noise for {name}!', 'It is {name}\'s birthday. Everybody, hands up for {name}.'],
  louder: ['Pushing it up.', 'Turning it up.'],
  quieter: ['Bringing it down small.', 'Volume down.'],
  set: ['Your set is ready. {n} songs, ordered so the tempos flow. Let us go.', 'I got your list. {n} tracks lined up for a smooth run.'],
};

import { native } from './native.js';

export class Persona {
  constructor() {
    this.enabled = true; this.talk = +(localStorage.getItem('djski.talk') ?? 1); this.voice = null; this.lastSpoke = 0; this.onDuck = null; this.extra = null; this.speaking = false;
    if ('speechSynthesis' in window) {
      const choose = () => { this.voice = chooseVoice(speechSynthesis.getVoices()); };
      choose(); speechSynthesis.onvoiceschanged = choose;
    }
  }
  fill(tpl, v = {}) {
    let title = clean(v.title); const artist = clean(v.artist);
    if (artist) { const m = title.match(new RegExp('^' + artist.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*[-–:]\\s*(.+)$', 'i')); if (m) title = m[1]; }
    return tpl.replace(/\{(\w+)\}/g, (_, k) => k === 'title' ? title : k === 'artist' ? artist : (v[k] ?? ''));
  }
  line(kind, v) { return this.fill(pick(LINES[kind]), v); }
  canSpeak() { return this.enabled && this.talk > 0 && (native.hasTTS || 'speechSynthesis' in window); }
  speak(text, { force = false } = {}) {
    if (!text || !this.canSpeak()) return false;
    const now = Date.now();
    if (!force && now - this.lastSpoke < 25000) return false;
    this.lastSpoke = now;
    if (native.hasTTS) { // Android app: the WebView has no speechSynthesis, so use the phone's TTS engine
      this.speaking = true; this.onDuck && this.onDuck(true);
      const end = () => { if (!this.speaking) return; this.speaking = false; this.onDuck && this.onDuck(false); };
      native.say(text, { rate: 1.05, pitch: 0.92 }).then(end, end);
      setTimeout(end, 15000);
      return true;
    }
    try {
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      if (this.voice) u.voice = this.voice;
      u.rate = 1.08; u.pitch = 0.92; u.volume = 1;
      u.onstart = () => { this.speaking = true; this.onDuck && this.onDuck(true); };
      const end = () => { this.speaking = false; this.onDuck && this.onDuck(false); };
      u.onend = end; u.onerror = end;
      speechSynthesis.speak(u);
      setTimeout(() => { if (this.speaking && !speechSynthesis.speaking) end(); }, 12000);
      return true;
    } catch (e) { return false; }
  }
  // Should DJ Ski talk over this transition? Not every time.
  wantsToTalk() { return this.talk >= 2 ? Math.random() < 0.6 : this.talk === 1 ? Math.random() < 0.22 : false; }
}

function chooseVoice(voices) {
  if (!voices || !voices.length) return null;
  const en = voices.filter(v => /^en/i.test(v.lang));
  const pref = [/en-NG/i, /Nigeria/i, /en-GH|en-ZA|en-KE/i, /Google UK English Male/i, /Daniel|Arthur|Oliver/i, /Google US English/i, /Male/i];
  for (const p of pref) { const v = en.find(x => p.test(x.lang) || p.test(x.name)); if (v) return v; }
  return en[0] || voices[0];
}
