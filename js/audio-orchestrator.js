window.Theatre = window.Theatre || {};

/**
 * 4-Channel AudioOrchestrator (Web Audio API + seamless file:// offline support)
 * Buses:
 *  - music    (with mid-range vocal scoop filter on HTTP/HTTPS; direct volume ducking on file://)
 *  - ambience (custom file or procedural breathing wind)
 *  - sfx      (singleBeat + drop, footsteps, ash, epilogue heartbeat — custom files with procedural fallback)
 *  - voice    (per-chapter narration with automatic sidechain ducking of music & ambience)
 */
class AudioOrchestrator {
  constructor() {
    this.ctx = null;
    this.enabled = false;
    this.autoPlayVoice = true;
    this.currentScene = null;
    this.isFileProtocol = window.location.protocol === 'file:';

    this.volumes = {
      music: 0.55,
      ambience: 0.60,
      sfx: 0.72,
      voice: 0.95,
    };

    this.buses = {};
    this.isDucking = false;

    // HTMLMediaElements / buffers
    this.musicEl = null;
    this.ambienceEl = null;
    this.voiceEl = null;
    this.voicePlaying = false;
    this.voiceListeners = new Set();
    this.voiceProgressListeners = new Set();
    this._hiddenSuspendState = null;

    // Procedural nodes & timers
    this.procWindNode = null;
    this.dropTimer = null;
    this.dropFallTimer = null;
    this.heartbeatTimer = null;
    this.voiceAutoTimer = null;
    this.oneShotTimer = null;

    // File availability cache
    this.fileCache = new Map();
    this.sfxBuffers = new Map();
    this.dropUrls = [
      'assets/audio/sfx-drop.mp3',
      'assets/audio/sfx-drop-2.mp3',
      'assets/audio/sfx-drop-3.mp3',
      'assets/audio/sfx-drop-4.mp3',
    ];
    this.dropBuffers = [];
    this.lastDropIdx = -1;
    this.procPad = null;
  }

  async init() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }
      return;
    }

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    this.ctx = new AudioCtx();

    // Master bus
    this.buses.master = this.ctx.createGain();
    this.buses.master.gain.value = 1.0;
    this.buses.master.connect(this.ctx.destination);

    // Music bus with gentle mid-scoop (1800 Hz, -3 dB) for vocal clarity
    this.buses.musicScoop = this.ctx.createBiquadFilter();
    this.buses.musicScoop.type = 'peaking';
    this.buses.musicScoop.frequency.value = 1800;
    this.buses.musicScoop.Q.value = 1.0;
    this.buses.musicScoop.gain.value = -3.0;

    this.buses.music = this.ctx.createGain();
    this.buses.music.gain.value = 0.0001;
    this.buses.music.connect(this.buses.musicScoop);
    this.buses.musicScoop.connect(this.buses.master);

    // Ambience bus
    this.buses.ambience = this.ctx.createGain();
    this.buses.ambience.gain.value = 0.0001;
    this.buses.ambience.connect(this.buses.master);

    // Rotunda stone reverb (programmatic ConvolverNode)
    this.buses.reverb = this._createRotundaReverb(2.35, 2.8);
    this.buses.reverbReturn = this.ctx.createGain();
    this.buses.reverbReturn.gain.value = 0.28;
    this.buses.reverb.connect(this.buses.reverbReturn);
    this.buses.reverbReturn.connect(this.buses.master);

    // SFX bus (dry + wet send to rotunda reverb)
    this.buses.sfx = this.ctx.createGain();
    this.buses.sfx.gain.value = this.volumes.sfx;
    this.buses.sfx.connect(this.buses.master);
    this.buses.sfx.connect(this.buses.reverb);

    // Voice bus
    this.buses.voice = this.ctx.createGain();
    this.buses.voice.gain.value = this.volumes.voice;
    this.buses.voice.connect(this.buses.master);

    // Prepare custom loops & SFX if present
    await Promise.all([
      this._setupMusicTrack('assets/audio/music.mp3'),
      this._setupAmbienceTrack('assets/audio/ambience.mp3'),
      this._preloadSfx('singleBeat', 'assets/audio/sfx-single-beat.mp3'),
      this._preloadDropPool(),
      this._preloadSfx('steps', 'assets/audio/sfx-steps.mp3'),
      this._preloadSfx('ash', 'assets/audio/sfx-ash.mp3'),
      this._preloadSfx('heartbeat', 'assets/audio/sfx-heartbeat.mp3'),
    ]);

    // If no custom music file exists, build subtle reactive rotunda pad
    if (!this.musicEl) {
      this._startProceduralPad();
    }

    // If no custom ambience file exists, build procedural rotunda wind
    if (!this.ambienceEl) {
      this._startProceduralWind();
    }
  }

  async enable() {
    await this.init();
    this.enabled = true;
    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
    this._fadeParam(this.buses.master.gain, 1.0, 0.5);

    if (this.musicEl) {
      this.musicEl.play().catch(() => {});
    }
    if (this.ambienceEl) {
      this.ambienceEl.play().catch(() => {});
    }

    if (this.currentScene) {
      this.applyScene(this.currentScene, { allowVoice: true });
    }
  }

  disable() {
    this.enabled = false;
    this.stopCue(false);
    this.stopVoice();
    this._clearTimers();
    if (this.ctx && this.buses.master) {
      this._fadeParam(this.buses.master.gain, 0.0001, 0.35);
    }
    if (this.isFileProtocol) {
      if (this.musicEl) this.musicEl.pause();
      if (this.ambienceEl) this.ambienceEl.pause();
    }
  }

  async toggle() {
    if (this.enabled) {
      this.disable();
      return false;
    } else {
      await this.enable();
      return true;
    }
  }

  setBusVolume(busName, val) {
    this.volumes[busName] = Math.max(0, Math.min(1, Number(val)));
    if (!this.ctx || !this.enabled) return;

    if (busName === 'sfx') {
      this._fadeParam(this.buses.sfx.gain, this.volumes.sfx, 0.15);
    } else if (busName === 'voice') {
      if (this.isFileProtocol && this.voiceEl) {
        this.voiceEl.volume = this.volumes.voice;
      } else {
        this._fadeParam(this.buses.voice.gain, this.volumes.voice, 0.15);
      }
    } else {
      this._updateBedGains();
    }
  }

  setAutoPlayVoice(flag) {
    this.autoPlayVoice = Boolean(flag);
  }

  onVoiceStateChange(fn) {
    this.voiceListeners.add(fn);
  }

  onVoiceProgress(fn) {
    this.voiceProgressListeners.add(fn);
  }

  _notifyVoiceState() {
    for (const fn of this.voiceListeners) {
      fn(this.voicePlaying, this.currentScene ? this.currentScene.id : null);
    }
  }

  _notifyVoiceProgress(ratio) {
    const clamped = Math.max(0, Math.min(1, Number(ratio) || 0));
    const sceneId = this.currentScene ? this.currentScene.id : null;
    for (const fn of this.voiceProgressListeners) {
      fn(clamped, sceneId);
    }
  }

  setTabHidden(hidden) {
    if (!this.ctx || !this.enabled) return;
    if (hidden) {
      const wasVoicePlaying = Boolean(this.voiceEl && !this.voiceEl.paused);
      const wasCuePlaying = Boolean(this.cueEl && !this.cueEl.paused);
      this._hiddenSuspendState = { wasVoicePlaying, wasCuePlaying };
      if (wasVoicePlaying) {
        try { this.voiceEl.pause(); } catch {}
      }
      if (wasCuePlaying) {
        try { this.cueEl.pause(); } catch {}
      }
      if (this.musicEl && !this.musicEl.paused) {
        try { this.musicEl.pause(); } catch {}
      }
      if (this.ambienceEl && !this.ambienceEl.paused) {
        try { this.ambienceEl.pause(); } catch {}
      }
      if (this.ctx.state === 'running') {
        this.ctx.suspend().catch(() => {});
      }
    } else {
      const st = this._hiddenSuspendState;
      this._hiddenSuspendState = null;
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      if (this.musicEl) this.musicEl.play().catch(() => {});
      if (this.ambienceEl) this.ambienceEl.play().catch(() => {});
      if (st?.wasCuePlaying && this.cueEl) {
        this.cueEl.play().catch(() => {});
      } else if (st?.wasVoicePlaying && this.voiceEl) {
        this.voiceEl.play().catch(() => {});
      }
    }
  }

  applyScene(scene, opts = { allowVoice: true }) {
    this.currentScene = scene;
    if (!this.enabled || !this.ctx) return;

    this._clearTimers();
    this.stopCue(false);
    this.stopVoice();
    this._updateBedGains();
    this._updatePadHarmony(scene);

    const cfg = scene.audio || {};

    // Schedule droplets (Chapters I–VI; silent in VII–VIII)
    if (cfg.drops) {
      this._scheduleNextDrop(cfg.dropInterval || [5000, 9000], true);
    }

    // Schedule calm epilogue heartbeat (Chapter VIII)
    if (cfg.heartbeat) {
      this._startHeartbeatLoop();
    }

    // One-shot cinematic cue
    if (cfg.oneShot) {
      this.oneShotTimer = setTimeout(() => {
        this.oneShotTimer = null;
        if (this.enabled && this.currentScene && this.currentScene.id === scene.id) {
          this.triggerSfx(cfg.oneShot);
        }
      }, 650);
    }

    // Autoplay narration for this sheet if available
    if (opts.allowVoice && this.autoPlayVoice && scene.voice) {
      this.voiceAutoTimer = setTimeout(() => {
        this.voiceAutoTimer = null;
        if (this.enabled && this.currentScene && this.currentScene.id === scene.id) {
          this.playVoice(scene.voice);
        }
      }, 550);
    }
  }

  _updateBedGains() {
    if (!this.ctx || !this.enabled) return;
    const cfg = (this.currentScene && this.currentScene.audio) || {};
    const sceneMusic = cfg.musicLevel !== undefined ? cfg.musicLevel : 0.55;
    const sceneAmb = cfg.ambienceLevel !== undefined ? cfg.ambienceLevel : 0.55;

    const duckMusic = this.isDucking ? 0.42 : 1.0;
    const duckAmb = this.isDucking ? 0.68 : 1.0;

    const targetMusic = Math.max(0.0001, Math.min(1, this.volumes.music * sceneMusic * duckMusic));
    const targetAmb = Math.max(0.0001, Math.min(1, this.volumes.ambience * sceneAmb * duckAmb));

    const fadeTime = this.isDucking ? 0.45 : 0.85;

    if (this.isFileProtocol) {
      if (this.musicEl) {
        this.musicEl.volume = targetMusic;
      } else {
        this._fadeParam(this.buses.music.gain, targetMusic, fadeTime);
      }
      if (this.ambienceEl) {
        this.ambienceEl.volume = targetAmb;
      } else {
        this._fadeParam(this.buses.ambience.gain, targetAmb, fadeTime);
      }
    } else {
      this._fadeParam(this.buses.music.gain, targetMusic, fadeTime);
      this._fadeParam(this.buses.ambience.gain, targetAmb, fadeTime);
    }
  }

  _setDucking(active) {
    if (this.isDucking === active) return;
    this.isDucking = active;
    this._updateBedGains();
  }

  async playVoice(url) {
    if (!url) return false;
    if (!this.enabled || !this.ctx) {
      return false;
    }

    // On HTTP/HTTPS, check quietly via HEAD first. On file://, attempt direct Audio playback.
    if (!this.isFileProtocol) {
      const exists = await this._checkFile(url);
      if (!exists) {
        this.voicePlaying = false;
        this._notifyVoiceState();
        return false;
      }
    }

    this.stopVoice();

    const audio = new Audio(url);
    if (this.isFileProtocol) {
      audio.volume = this.volumes.voice;
    } else {
      audio.crossOrigin = 'anonymous';
      const src = this.ctx.createMediaElementSource(audio);
      src.connect(this.buses.voice);
    }

    this.voiceEl = audio;
    audio.addEventListener('play', () => {
      this.voicePlaying = true;
      this._setDucking(true);
      this._notifyVoiceState();
    });
    audio.addEventListener('timeupdate', () => {
      if (audio.duration && isFinite(audio.duration) && audio.duration > 0) {
        this._notifyVoiceProgress(audio.currentTime / audio.duration);
      }
    });
    audio.addEventListener('ended', () => {
      this.voicePlaying = false;
      this._setDucking(false);
      this._notifyVoiceProgress(0);
      this._notifyVoiceState();
    });
    audio.addEventListener('pause', () => {
      this.voicePlaying = false;
      this._setDucking(false);
      this._notifyVoiceState();
    });
    audio.addEventListener('error', () => {
      this.voicePlaying = false;
      this._setDucking(false);
      this._notifyVoiceState();
    });

    try {
      await audio.play();
      return true;
    } catch {
      this.voicePlaying = false;
      this._setDucking(false);
      this._notifyVoiceState();
      return false;
    }
  }

  async toggleCurrentVoice() {
    if (!this.currentScene || !this.currentScene.voice) return false;
    if (this.voiceEl && this.voicePlaying) {
      this.voiceEl.pause();
      return false;
    }
    return this.playVoice(this.currentScene.voice);
  }


  async playCue(url) {
    if (!url || !this.enabled || !this.ctx) return false;
    // Pause chapter voice if playing so cue doesn't overlap
    this._pausedVoiceSrc = null;
    this._pausedVoiceTime = 0;
    if (this.voiceEl && this.voicePlaying) {
      this._pausedVoiceSrc = this.voiceEl.src;
      this._pausedVoiceTime = this.voiceEl.currentTime || 0;
      try { this.voiceEl.pause(); } catch {}
    }
    this.stopCue();

    if (!this.isFileProtocol) {
      const exists = await this._checkFile(url);
      if (!exists) return false;
    }

    const cue = new Audio(url);
    if (this.isFileProtocol) {
      cue.volume = this.volumes.voice;
    } else {
      cue.crossOrigin = 'anonymous';
      const src = this.ctx.createMediaElementSource(cue);
      src.connect(this.buses.voice);
    }

    this.cueEl = cue;
    this._setDucking(true);
    cue.addEventListener('ended', () => {
      this.cueEl = null;
      this._setDucking(false);
    });
    cue.addEventListener('error', () => {
      this.cueEl = null;
      this._setDucking(false);
    });
    try {
      await cue.play();
      return true;
    } catch {
      this.cueEl = null;
      this._setDucking(false);
      return false;
    }
  }

  stopCue(resumeChapter = false) {
    if (this.cueEl) {
      try {
        this.cueEl.pause();
        this.cueEl.currentTime = 0;
      } catch {}
      this.cueEl = null;
    }
    this._setDucking(false);
    if (resumeChapter && this._pausedVoiceSrc && this.enabled && this.currentScene && this.currentScene.voice) {
      const resumeTime = this._pausedVoiceTime;
      this._pausedVoiceSrc = null;
      this._pausedVoiceTime = 0;
      this.playVoice(this.currentScene.voice).then((ok) => {
        if (ok && this.voiceEl && resumeTime > 0) {
          try { this.voiceEl.currentTime = resumeTime; } catch {}
        }
      });
    } else {
      this._pausedVoiceSrc = null;
      this._pausedVoiceTime = 0;
    }
  }

    stopVoice() {
    if (this.voiceEl) {
      try {
        this.voiceEl.pause();
        this.voiceEl.currentTime = 0;
      } catch {}
      this.voiceEl = null;
    }
    this._notifyVoiceProgress(0);
    if (this.voicePlaying) {
      this.voicePlaying = false;
      this._setDucking(false);
      this._notifyVoiceState();
    }
  }

  async _checkFile(url) {
    if (this.isFileProtocol) return true;
    if (this.fileCache.has(url)) return this.fileCache.get(url);
    try {
      const res = await fetch(url, { method: 'HEAD' });
      const ok = res.ok && !(res.headers.get('content-type') || '').includes('text/html');
      this.fileCache.set(url, ok);
      return ok;
    } catch {
      this.fileCache.set(url, false);
      return false;
    }
  }

  _probeAudioElement(url, loop = false) {
    return new Promise((resolve) => {
      const el = new Audio();
      el.loop = loop;
      if (!this.isFileProtocol) {
        el.crossOrigin = 'anonymous';
      }
      const onOk = () => {
        cleanup();
        resolve(el);
      };
      const onErr = () => {
        cleanup();
        resolve(null);
      };
      const cleanup = () => {
        el.removeEventListener('canplaythrough', onOk);
        el.removeEventListener('loadedmetadata', onOk);
        el.removeEventListener('error', onErr);
      };
      el.addEventListener('canplaythrough', onOk, { once: true });
      el.addEventListener('loadedmetadata', onOk, { once: true });
      el.addEventListener('error', onErr, { once: true });
      el.src = url;
      el.load();
    });
  }

  async _setupMusicTrack(url) {
    if (this.isFileProtocol) {
      const el = await this._probeAudioElement(url, true);
      if (el) {
        el.volume = this.volumes.music * 0.55;
        this.musicEl = el;
      }
      return;
    }
    const ok = await this._checkFile(url);
    if (!ok) return;
    const el = new Audio(url);
    el.loop = true;
    el.crossOrigin = 'anonymous';
    const src = this.ctx.createMediaElementSource(el);
    src.connect(this.buses.music);
    this.musicEl = el;
  }

  async _setupAmbienceTrack(url) {
    if (this.isFileProtocol) {
      const el = await this._probeAudioElement(url, true);
      if (el) {
        el.volume = this.volumes.ambience * 0.55;
        this.ambienceEl = el;
      }
      return;
    }
    const ok = await this._checkFile(url);
    if (!ok) return;
    const el = new Audio(url);
    el.loop = true;
    el.crossOrigin = 'anonymous';
    const src = this.ctx.createMediaElementSource(el);
    src.connect(this.buses.ambience);
    this.ambienceEl = el;
  }

  async _preloadSfx(key, url) {
    if (this.isFileProtocol) return; // On file:// use crisp procedural Web Audio SFX
    const ok = await this._checkFile(url);
    if (!ok) return;
    try {
      const res = await fetch(url);
      const arr = await res.arrayBuffer();
      const buf = await this.ctx.decodeAudioData(arr);
      this.sfxBuffers.set(key, buf);
    } catch {
      // Fall back to procedural SFX
    }
  }

  _createRotundaReverb(seconds = 2.35, decay = 2.8) {
    const sr = this.ctx.sampleRate;
    const len = Math.floor(sr * seconds);
    const impulse = this.ctx.createBuffer(2, len, sr);
    for (let ch = 0; ch < 2; ch++) {
      const data = impulse.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const env = Math.pow(1 - i / len, decay);
        const white = Math.random() * 2 - 1;
        // Dark stone damping (simple lowpass)
        lp = lp + 0.18 * (white - lp);
        data[i] = lp * env * 0.85;
      }
    }
    const convolver = this.ctx.createConvolver();
    convolver.buffer = impulse;
    return convolver;
  }

  async _preloadDropPool() {
    if (this.isFileProtocol) return;
    const loaded = await Promise.all(
      this.dropUrls.map(async (url) => {
        const ok = await this._checkFile(url);
        if (!ok) return null;
        try {
          const res = await fetch(url);
          const arr = await res.arrayBuffer();
          return await this.ctx.decodeAudioData(arr);
        } catch {
          return null;
        }
      })
    );
    this.dropBuffers = loaded.filter(Boolean);
  }

  _pickNextDropIndex(count) {
    if (count <= 1) return 0;
    let idx = Math.floor(Math.random() * count);
    if (idx === this.lastDropIdx) {
      idx = (idx + 1 + Math.floor(Math.random() * (count - 1))) % count;
    }
    this.lastDropIdx = idx;
    return idx;
  }

  _playDropSample() {
    if (this.dropBuffers.length > 0) {
      const idx = this._pickNextDropIndex(this.dropBuffers.length);
      const src = this.ctx.createBufferSource();
      src.buffer = this.dropBuffers[idx];
      src.playbackRate.value = 0.94 + Math.random() * 0.12;

      const gain = this.ctx.createGain();
      gain.gain.value = 0.78 + Math.random() * 0.22;

      src.connect(gain);
      gain.connect(this.buses.sfx);
      src.start();
      return true;
    }

    if (this.isFileProtocol && this.dropUrls.length > 0) {
      const idx = this._pickNextDropIndex(this.dropUrls.length);
      const el = new Audio(this.dropUrls[idx]);
      el.volume = Math.max(0, Math.min(1, this.volumes.sfx * (0.78 + Math.random() * 0.22)));
      el.playbackRate = 0.94 + Math.random() * 0.12;
      el.play().catch(() => this._synthDrop());
      return true;
    }

    return false;
  }

  _startProceduralPad() {
    const freqs = [73.42, 110.0, 174.61]; // D2, A2, F3 (D minor)
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 460;
    filter.Q.value = 0.7;

    const padGain = this.ctx.createGain();
    padGain.gain.value = 0.095;

    // Gentle breathing LFO on filter cutoff
    const lfo = this.ctx.createOscillator();
    const lfoGain = this.ctx.createGain();
    lfo.frequency.value = 0.065;
    lfoGain.gain.value = 110;
    lfo.connect(lfoGain);
    lfoGain.connect(filter.frequency);
    lfo.start();

    const oscs = freqs.map((f, i) => {
      const osc = this.ctx.createOscillator();
      osc.type = i === 0 ? 'sine' : 'triangle';
      osc.frequency.value = f;
      osc.detune.value = i === 1 ? -4 : (i === 2 ? 5 : 0);
      const g = this.ctx.createGain();
      g.gain.value = i === 0 ? 0.55 : (i === 1 ? 0.3 : 0.22);
      osc.connect(g);
      g.connect(filter);
      osc.start();
      return osc;
    });

    filter.connect(padGain);
    padGain.connect(this.buses.music);

    this.procPad = { oscs, filter, padGain };
  }

  _updatePadHarmony(scene) {
    if (!this.procPad || !scene || !this.ctx) return;
    const id = scene.id || 'cover';
    let targetFreqs = [73.42, 110.0, 174.61]; // D minor (I–II, cover)
    let targetCutoff = 460;

    if (id === 'ch03' || id === 'ch04' || id === 'ch05a' || id === 'ch05b' || id === 'ch06') {
      targetFreqs = [69.30, 103.83, 164.81]; // C#m / darker tension
      targetCutoff = 380;
    } else if (id === 'ch07' || id === 'ch08') {
      targetFreqs = [73.42, 110.0, 185.00]; // D major (warm resolution)
      targetCutoff = 620;
    }

    const now = this.ctx.currentTime;
    this.procPad.oscs.forEach((osc, i) => {
      osc.frequency.cancelScheduledValues(now);
      osc.frequency.setValueAtTime(osc.frequency.value, now);
      osc.frequency.exponentialRampToValueAtTime(targetFreqs[i], now + 2.4);
    });
    this.procPad.filter.frequency.cancelScheduledValues(now);
    this.procPad.filter.frequency.setValueAtTime(this.procPad.filter.frequency.value, now);
    this.procPad.filter.frequency.exponentialRampToValueAtTime(targetCutoff, now + 2.4);
  }

  triggerSfx(key) {
    if (!this.enabled || !this.ctx) return;

    if (key === 'drop') {
      if (this._playDropSample()) return;
      this._synthDrop();
      return;
    }

    if (this.sfxBuffers.has(key)) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.sfxBuffers.get(key);
      src.connect(this.buses.sfx);
      src.start();
      return;
    }

    // Procedural fallbacks
    if (key === 'singleBeat') this._synthSingleBeat();
    else if (key === 'steps') this._synthSoftStep();
    else if (key === 'ash') this._synthAshWhisper();
    else if (key === 'heartbeat') this._synthHeartbeat();
  }

  _startProceduralWind() {
    const sr = this.ctx.sampleRate;
    const len = sr * 4;
    const buffer = this.ctx.createBuffer(1, len, sr);
    const data = buffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.02 * white) / 1.02;
      data[i] = last * 2.6;
    }

    const noise = this.ctx.createBufferSource();
    noise.buffer = buffer;
    noise.loop = true;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 260;
    filter.Q.value = 1.6;

    const lfo = this.ctx.createOscillator();
    const lfoGain = this.ctx.createGain();
    lfo.frequency.value = 0.09;
    lfoGain.gain.value = 85;
    lfo.connect(lfoGain);
    lfoGain.connect(filter.frequency);
    lfo.start();

    const level = this.ctx.createGain();
    level.gain.value = 0.24;

    noise.connect(filter);
    filter.connect(level);
    level.connect(this.buses.ambience);
    noise.start();

    this.procWindNode = noise;
  }

  _synthSingleBeat() {
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const body = this.ctx.createOscillator();
    const filter = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();
    const bodyGain = this.ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(74, now);
    osc.frequency.exponentialRampToValueAtTime(36, now + 0.18);

    body.type = 'triangle';
    body.frequency.setValueAtTime(135, now);
    body.frequency.exponentialRampToValueAtTime(58, now + 0.09);

    filter.type = 'lowpass';
    filter.frequency.value = 230;

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.28, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.25);

    bodyGain.gain.value = 0.28;

    osc.connect(filter);
    body.connect(bodyGain);
    bodyGain.connect(filter);
    filter.connect(gain);
    gain.connect(this.buses.sfx);

    osc.start(now);
    body.start(now);
    osc.stop(now + 0.27);
    body.stop(now + 0.12);
  }

  _synthDrop() {
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    const baseFreq = 680 + Math.random() * 220;
    osc.type = 'sine';
    osc.frequency.setValueAtTime(baseFreq, now);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.9, now + 0.065);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.16, now + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.28);

    osc.connect(gain);
    gain.connect(this.buses.sfx);
    osc.start(now);
    osc.stop(now + 0.3);
  }

  _synthSoftStep() {
    [0, 0.72].forEach((offset) => {
      const now = this.ctx.currentTime + offset;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(92, now);
      osc.frequency.exponentialRampToValueAtTime(38, now + 0.14);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.08, now + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);
      osc.connect(gain);
      gain.connect(this.buses.sfx);
      osc.start(now);
      osc.stop(now + 0.2);
    });
  }

  _synthAshWhisper() {
    const now = this.ctx.currentTime;
    const sr = this.ctx.sampleRate;
    const len = Math.floor(sr * 1.6);
    const buf = this.ctx.createBuffer(1, len, sr);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.sin((i / len) * Math.PI);
    }
    const src = this.ctx.createBufferSource();
    src.buffer = buf;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.value = 1800;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.045, now);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.buses.sfx);
    src.start(now);
  }

  _synthHeartbeat() {
    const now = this.ctx.currentTime;
    const pulse = (offset, freq, amp) => {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + offset);
      osc.frequency.exponentialRampToValueAtTime(32, now + offset + 0.22);
      gain.gain.setValueAtTime(0.0001, now + offset);
      gain.gain.linearRampToValueAtTime(amp, now + offset + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + 0.28);
      osc.connect(gain);
      gain.connect(this.buses.sfx);
      osc.start(now + offset);
      osc.stop(now + offset + 0.3);
    };
    pulse(0, 58, 0.17);
    pulse(0.24, 48, 0.11);
  }

  _scheduleNextDrop(interval, isFirst = false) {
    const [minMs, maxMs] = interval;
    const delay = isFirst ? 1100 : (minMs + Math.random() * (maxMs - minMs));
    this.dropTimer = setTimeout(() => {
      if (!this.enabled) return;
      this.triggerSfx('singleBeat');
      const fallMs = 750 + Math.random() * 250;
      this.dropFallTimer = setTimeout(() => {
        if (!this.enabled) return;
        this.triggerSfx('drop');
        this._scheduleNextDrop(interval, false);
      }, fallMs);
    }, delay);
  }

  _startHeartbeatLoop() {
    const beat = () => {
      if (!this.enabled) return;
      this.triggerSfx('heartbeat');
      this.heartbeatTimer = setTimeout(beat, 1120);
    };
    this.heartbeatTimer = setTimeout(beat, 900);
  }

  _clearTimers() {
    if (this.dropTimer) {
      clearTimeout(this.dropTimer);
      this.dropTimer = null;
    }
    if (this.dropFallTimer) {
      clearTimeout(this.dropFallTimer);
      this.dropFallTimer = null;
    }
    if (this.heartbeatTimer) {
      clearTimeout(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.voiceAutoTimer) {
      clearTimeout(this.voiceAutoTimer);
      this.voiceAutoTimer = null;
    }
    if (this.oneShotTimer) {
      clearTimeout(this.oneShotTimer);
      this.oneShotTimer = null;
    }
  }

  _fadeParam(param, target, duration) {
    const now = this.ctx.currentTime;
    param.cancelScheduledValues(now);
    param.setValueAtTime(Math.max(0.0001, param.value), now);
    param.exponentialRampToValueAtTime(Math.max(0.0001, target), now + duration);
  }
}

window.Theatre.AudioOrchestrator = AudioOrchestrator;
