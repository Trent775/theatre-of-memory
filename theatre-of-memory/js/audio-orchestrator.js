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

    // Procedural nodes & timers
    this.procWindNode = null;
    this.dropTimer = null;
    this.dropFallTimer = null;
    this.heartbeatTimer = null;

    // File availability cache
    this.fileCache = new Map();
    this.sfxBuffers = new Map();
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

    // SFX bus
    this.buses.sfx = this.ctx.createGain();
    this.buses.sfx.gain.value = this.volumes.sfx;
    this.buses.sfx.connect(this.buses.master);

    // Voice bus
    this.buses.voice = this.ctx.createGain();
    this.buses.voice.gain.value = this.volumes.voice;
    this.buses.voice.connect(this.buses.master);

    // Prepare custom loops & SFX if present
    await Promise.all([
      this._setupMusicTrack('assets/audio/music.mp3'),
      this._setupAmbienceTrack('assets/audio/ambience.mp3'),
      this._preloadSfx('singleBeat', 'assets/audio/sfx-single-beat.mp3'),
      this._preloadSfx('drop', 'assets/audio/sfx-drop.mp3'),
      this._preloadSfx('steps', 'assets/audio/sfx-steps.mp3'),
      this._preloadSfx('ash', 'assets/audio/sfx-ash.mp3'),
      this._preloadSfx('heartbeat', 'assets/audio/sfx-heartbeat.mp3'),
    ]);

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

  _notifyVoiceState() {
    for (const fn of this.voiceListeners) {
      fn(this.voicePlaying, this.currentScene ? this.currentScene.id : null);
    }
  }

  applyScene(scene, opts = { allowVoice: true }) {
    this.currentScene = scene;
    if (!this.enabled || !this.ctx) return;

    this._clearTimers();
    this.stopVoice();
    this._updateBedGains();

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
      setTimeout(() => {
        if (this.enabled && this.currentScene && this.currentScene.id === scene.id) {
          this.triggerSfx(cfg.oneShot);
        }
      }, 650);
    }

    // Autoplay narration for this sheet if available
    if (opts.allowVoice && this.autoPlayVoice && scene.voice) {
      setTimeout(() => {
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
      if (this.musicEl) this.musicEl.volume = targetMusic;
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
    if (!this.enabled) {
      await this.enable();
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
    audio.addEventListener('ended', () => {
      this.voicePlaying = false;
      this._setDucking(false);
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

  stopVoice() {
    if (this.voiceEl) {
      try {
        this.voiceEl.pause();
        this.voiceEl.currentTime = 0;
      } catch {}
      this.voiceEl = null;
    }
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

  triggerSfx(key) {
    if (!this.enabled || !this.ctx) return;

    if (this.sfxBuffers.has(key)) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.sfxBuffers.get(key);
      src.connect(this.buses.sfx);
      src.start();
      return;
    }

    // Procedural fallbacks
    if (key === 'singleBeat') this._synthSingleBeat();
    else if (key === 'drop') this._synthDrop();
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
  }

  _fadeParam(param, target, duration) {
    const now = this.ctx.currentTime;
    param.cancelScheduledValues(now);
    param.setValueAtTime(Math.max(0.0001, param.value), now);
    param.exponentialRampToValueAtTime(Math.max(0.0001, target), now + duration);
  }
}

window.Theatre.AudioOrchestrator = AudioOrchestrator;
