// A deck that plays a YouTube video through the official IFrame Player API.
// It exposes the same small surface as the Web Audio deck (el.currentTime, play(), setGain...)
// so the DJ can treat both alike. Mixing here is volume only: YouTube does not let a page
// touch its audio, so there is no EQ, tempo change or beat-matching on these tracks.
let apiPromise = null;
export function loadYouTubeApi() {
  if (window.YT && window.YT.Player) return Promise.resolve(window.YT);
  if (!apiPromise) apiPromise = new Promise((resolve, reject) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => { prev && prev(); resolve(window.YT); };
    const s = document.createElement('script'); s.src = 'https://www.youtube.com/iframe_api'; s.async = true;
    s.onerror = () => { apiPromise = null; reject(new Error('YouTube player did not load')); };
    document.head.appendChild(s);
    setTimeout(() => reject(new Error('YouTube player timed out')), 25000);
  });
  return apiPromise;
}

const ERR = { 2: 'bad video id', 5: 'player error', 100: 'video removed or private', 101: 'owner blocks playing it in apps', 150: 'owner blocks playing it in apps', 152: 'player could not start here', 153: 'player could not start here' };

export class YTDeck {
  constructor(engine, name, mount) {
    this.engine = engine; this.name = name; this.kind = 'yt'; this.mount = mount;
    this.track = null; this.info = null; this.player = null; this.ready = null;
    this.vol = 0; this.duck = 1; this.want = false; this.state = -1; this.loaded = false;
    this.livePeaks = new Float32Array(160);
    this.onError = null; this._fade = null;
    const self = this;
    this.el = {
      get currentTime() { try { return self.player ? self.player.getCurrentTime() || 0 : 0; } catch (e) { return 0; } },
      set currentTime(v) { try { self.player && self.player.seekTo(Math.max(0, v), true); } catch (e) {} },
      get duration() { try { const d = self.player && self.player.getDuration(); return d > 0 ? d : (self.track ? self.track.duration : NaN); } catch (e) { return NaN; } },
      get paused() { return !self.want; },
      get ended() { return self.state === 0; },
      get readyState() { return self.loaded ? 4 : 0; },
      get playbackRate() { return 1; }, set playbackRate(v) {},
      get volume() { return self.vol; }, set volume(v) { self.setGain(v, 0, 0); },
      play() { return self.play(); },
      pause() { self.pause(); },
    };
  }
  ensure() {
    if (this.ready) return this.ready;
    this.ready = loadYouTubeApi().then(YT => new Promise(resolve => {
      const div = document.createElement('div'); this.mount.innerHTML = ''; this.mount.appendChild(div);
      this.player = new YT.Player(div, {
        width: '100%', height: '100%',
        playerVars: { playsinline: 1, controls: 0, rel: 0, iv_load_policy: 3, fs: 0, disablekb: 1, enablejsapi: 1, origin: location.origin, widget_referrer: location.href },
        events: {
          onReady: () => resolve(this.player),
          onStateChange: e => { this.state = e.data; this._onState && this._onState(e.data); },
          onError: e => { const code = e.data; this._onErr && this._onErr(code); if (!this._onErr && this.track && this.onError) this.onError(code, ERR[code] || 'error ' + code); },
        },
      });
    }));
    return this.ready;
  }
  get playing() { return !!this.track && this.want && this.state !== 0; }
  get t() { return this.el.currentTime; }
  get dur() { const d = this.el.duration; return isFinite(d) && d > 0 ? d : (this.track ? this.track.duration : 0); }

  // Load and pre-buffer muted, then hold at the start point. Resolves true when ready.
  async load(track, info) {
    this.track = track; this.info = info; this.loaded = false; this.want = false; this.vol = 0;
    this.livePeaks = new Float32Array(160);
    let p;
    try { p = await this.ensure(); } catch (e) { return false; }
    const start = info && info.audioStart || 0;
    return new Promise(resolve => {
      let done = false;
      const finish = ok => { if (done) return; done = true; this._onState = null; this._onErr = null; clearTimeout(to); resolve(ok); };
      this.lastError = null; this.lastErrorCode = null;
      this._onErr = code => { this.lastError = ERR[code] || 'error ' + code; this.lastErrorCode = code; finish(false); };
      this._onState = s => {
        if (s !== 1) return;
        const d = p.getDuration();
        // an ad can run before the song; wait until the song itself is playing (its length matches)
        if (track.duration && d && Math.abs(d - track.duration) > 8) return;
        if (!this.want) { p.pauseVideo(); p.seekTo(start, true); }
        this.loaded = true; finish(true);
      };
      const to = setTimeout(() => { if (!(this.state === 1 || this.state === 2 || this.state === 5)) this.lastError = 'it took too long to load'; this.loaded = this.state === 1 || this.state === 2 || this.state === 5; if (this.loaded && !this.want) { try { p.pauseVideo(); } catch (e) {} } finish(this.loaded); }, 20000);
      try { p.mute(); p.setVolume(0); p.loadVideoById({ videoId: track.ytId, startSeconds: start }); } catch (e) { finish(false); }
    });
  }
  apply() {
    if (!this.player) return;
    const master = this.engine && this.engine.volume != null ? Math.min(1, this.engine.volume / 0.9) : 1;
    const v = Math.round(Math.max(0, Math.min(1, this.vol * this.duck * master)) * 100);
    try { this.player.setVolume(v); if (v > 0 && this.player.isMuted()) this.player.unMute(); } catch (e) {}
  }
  play() {
    this.want = true;
    try { this.apply(); this.player.unMute(); this.apply(); this.player.playVideo(); } catch (e) {}
    return Promise.resolve();
  }
  pause() { this.want = false; try { this.player && this.player.pauseVideo(); } catch (e) {} }
  setGain(v, at = 0, ramp = 0.05) {
    v = Math.max(0, Math.min(1, v));
    clearInterval(this._fade);
    if (!ramp) { this.vol = v; this.apply(); return; }
    const from = this.vol, t0 = performance.now() + at * 1000, dur = ramp * 1000;
    this._fade = setInterval(() => {
      const p = Math.max(0, Math.min(1, (performance.now() - t0) / dur));
      this.vol = from + (v - from) * p; this.apply();
      if (p >= 1) clearInterval(this._fade);
    }, 50);
  }
  setDuck(on) { this.duck = on ? 0.4 : 1; this.apply(); }
  level() { return this.playing ? 0.12 * Math.max(0.2, this.vol) : 0; }
  beatPhase() { return 0; }
  resetEq() {}
  stop() { this.pause(); this.track = null; this.info = null; this.loaded = false; this.vol = 0; clearInterval(this._fade); try { this.player && this.player.mute(); this.player && this.player.stopVideo(); } catch (e) {} }
}
