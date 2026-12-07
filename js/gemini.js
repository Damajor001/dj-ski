// Optional: the user's own Google Gemini API key (kept only in this browser's localStorage).
const KEY = 'djski.gemini';
const MODEL_KEY = 'djski.geminiModel';
export const gemini = {
  get key() { return localStorage.getItem(KEY) || ''; },
  set key(v) { v ? localStorage.setItem(KEY, v.trim()) : localStorage.removeItem(KEY); },
  get model() { return localStorage.getItem(MODEL_KEY) || 'gemini-flash-latest'; },
  set model(v) { v ? localStorage.setItem(MODEL_KEY, v.trim()) : localStorage.removeItem(MODEL_KEY); },
  get on() { return !!this.key; },
};

async function call(prompt, { json = false, temperature = 0.9 } = {}) {
  if (!gemini.on) return null;
  const models = [gemini.model, 'gemini-2.5-flash', 'gemini-2.0-flash'].filter((m, i, a) => m && a.indexOf(m) === i);
  for (const model of models) {
    try {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(gemini.key)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig: { temperature, maxOutputTokens: 400, ...(json ? { responseMimeType: 'application/json' } : {}) } }),
      });
      if (r.status === 404) continue;
      if (!r.ok) return null;
      const j = await r.json();
      return j.candidates?.[0]?.content?.parts?.map(p => p.text).join('') || null;
    } catch (e) { return null; }
  }
  return null;
}

export async function geminiIntents(text, ctx) {
  const prompt = `You control a DJ app. Convert the listener's request into JSON: {"intents":[...]} using ONLY these intent objects:
{"type":"skip"} {"type":"runback"} {"type":"pause"} {"type":"resume"}
{"type":"genre","genre":one of ["afrobeats","amapiano","afrohouse","hiphop","dancehall","rnb","house","alte","edm","owambe"]}
{"type":"energy","delta":number between -0.3 and 0.3}
{"type":"queue","query":"song and/or artist to search","now":boolean}
{"type":"set","songs":["song 1","song 2",...]}
{"type":"bassdrop"} {"type":"bass","delta":dB} {"type":"vocals","pref":1 or -1}
{"type":"volume","delta":number} {"type":"blend","bars":1 or -1} {"type":"style","style":"echo"|"filter"|"blend"}
{"type":"horn"} {"type":"riser"} {"type":"shoutout","name":"...","birthday":boolean} {"type":"whatsplaying"} {"type":"talk","level":0|1|2} {"type":"surprise"}
Return {"intents":[]} if nothing fits. Now playing: ${ctx || 'nothing'}.
Listener said: ${JSON.stringify(text)}`;
  const out = await call(prompt, { json: true, temperature: 0.2 });
  if (!out) return null;
  try { const j = JSON.parse(out); return Array.isArray(j.intents) ? j.intents : null; } catch (e) { return null; }
}

export async function geminiBanter(situation) {
  const out = await call(`You are DJ Ski, a lively Lagos club DJ on the mic. Write ONE short spoken line (max 18 words) for this moment: ${situation}. Use light Nigerian Pidgin or Lagos slang naturally. No hashtags, no emojis, no quotation marks, no stage directions.`, { temperature: 1 });
  return out ? out.replace(/["*]/g, '').split('\n')[0].trim().slice(0, 160) : null;
}
