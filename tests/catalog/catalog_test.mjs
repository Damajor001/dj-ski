// Node test of js/catalog.js with a fake native plugin: search -> tracks, prepare -> blob + src,
// copies fetch their own, eviction keeps decks' songs, BLOCKED rests the catalogue.
import assert from 'node:assert/strict';
const calls = { prepare: 0, search: 0 };
let mode = 'ok';
const fakePlugin = {
  async search({ query }) { calls.search++; if (mode === 'blocked') { const e = new Error('bot'); e.code = 'BLOCKED'; throw e; }
    return { tracks: [{ id: 'AAAAAAAAAA1', title: query + ' song', artist: 'Asake', duration: 158, art: 'https://i.ytimg.com/x.jpg', kind: 'song' }, { id: 'AAAAAAAAAA2', title: 'Other', artist: 'Rema', duration: 200, art: null, kind: 'song' }] }; },
  async prepare({ id }) { calls.prepare++; return { path: '/data/user/0/com.skiii.djski/cache/catalog/' + id + '.m4a', mime: 'audio/mp4', size: 4, duration: 158 }; },
};
globalThis.window = { Capacitor: { isNativePlatform: () => true, PluginHeaders: [{ name: 'DjCatalog' }], registerPlugin: n => n === 'DjCatalog' ? fakePlugin : {}, convertFileSrc: p => 'https://dj-ski.pages.dev/_capacitor_file_' + p } };
globalThis.localStorage = { getItem: () => null, setItem() {} };
const fetched = [];
globalThis.fetch = async u => { fetched.push(u); return { ok: true, arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer }; };
const C = await import('../../js/catalog.js');
assert.equal(C.available, true);
const r = await C.search('Lonely at the Top');
assert.equal(r.length, 2); assert.equal(r[0].source, 'native'); assert.equal(r[0].id, 'n:AAAAAAAAAA1'); assert.equal(r[0].duration, 158);
await C.search('Lonely at the Top'); assert.equal(calls.search, 1, 'repeat searches are memoised');
const t = r[0];
await t.prepare(); assert.ok(t.file && t.src.startsWith('blob:')); assert.equal(fetched[0], 'https://dj-ski.pages.dev/_capacitor_file_/data/user/0/com.skiii.djski/cache/catalog/AAAAAAAAAA1.m4a');
await t.prepare(); assert.equal(calls.prepare, 1, 'prepared once');
const copy = { ...t }; await copy.prepare(); assert.equal(calls.prepare, 2, 'a copied object fetches its own'); assert.notEqual(copy.src, t.src);
// eviction: 8 kept; a song on a deck survives
const deck = { track: null }; t._deck = deck; deck.track = t;
const many = []; for (let i = 0; i < 12; i++) { const x = C.mk({ id: 'BBBBBBBBB' + String(i).padStart(2, '0'), title: 's' + i, artist: 'a' }); await x.prepare(); many.push(x); }
assert.ok(t.src, 'deck song kept'); assert.equal(many[0].src, null, 'oldest released'); assert.ok(many[11].src);
await many[0].prepare(); assert.ok(many[0].src, 'released song can be fetched again');
mode = 'blocked'; const b = await C.search('new query'); assert.equal(b.length, 0); assert.equal(C.ok(), false, 'rests after BLOCKED');
console.log('catalog_test: all passed');
