// Memory-safe, zero-leak procedural audio engine with pre-allocated buffers & visibility suspension
export class SoundSystem {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private bgMasterGain: GainNode | null = null;
  private sfxMasterGain: GainNode | null = null;
  private darkGain: GainNode | null = null;
  private lightGain: GainNode | null = null;
  private fireplaceGain: GainNode | null = null;
  private fireplaceActive = false;
  private fireplaceStarted = false;
  private fireplacePopBuffer: AudioBuffer | null = null;

  private softRustleBuffer: AudioBuffer | null = null;
  private whooshBuffer: AudioBuffer | null = null;
  private thumpNoiseBuffer: AudioBuffer | null = null;
  private crispPageBuffer: AudioBuffer | null = null;

  private isInitialized = false;
  private currentTheme: 'dark' | 'light' = 'dark';

  private bgEnabled = true;
  private bgVolume = 0.55;
  private sfxEnabled = true;
  private sfxVolume = 0.75;

  private pianoProgressionIndex = 0;
  private activeIntervals: number[] = [];

  private toPerceptualGain(val: number): number {
    return Math.pow(Math.max(0, Math.min(1, val)), 2.4);
  }

  private canScheduleBg(requiredTheme: 'dark' | 'light'): boolean {
    if (!this.ctx || this.ctx.state !== 'running') return false;
    if (typeof document !== 'undefined' && document.hidden) return false;
    return this.bgEnabled && this.currentTheme === requiredTheme && this.bgVolume > 0.005;
  }

  private canPlaySfx(): boolean {
    if (!this.ctx || !this.sfxMasterGain || !this.sfxEnabled || this.sfxVolume <= 0.005) return false;
    if (this.ctx.state !== 'running') return false;
    return true;
  }

  public init() {
    if (this.isInitialized) return;
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 1.0;
      this.masterGain.connect(this.ctx.destination);

      this.bgMasterGain = this.ctx.createGain();
      this.bgMasterGain.gain.value = this.bgEnabled ? this.toPerceptualGain(this.bgVolume) : 0;
      this.bgMasterGain.connect(this.masterGain);

      this.sfxMasterGain = this.ctx.createGain();
      this.sfxMasterGain.gain.value = this.sfxEnabled ? this.toPerceptualGain(this.sfxVolume) : 0;
      this.sfxMasterGain.connect(this.masterGain);

      this.darkGain = this.ctx.createGain();
      this.darkGain.gain.value = this.currentTheme === 'dark' ? 1.0 : 0.0;
      this.darkGain.connect(this.bgMasterGain);

      this.lightGain = this.ctx.createGain();
      this.lightGain.gain.value = this.currentTheme === 'light' ? 1.0 : 0.0;
      this.lightGain.connect(this.bgMasterGain);

      this.fireplaceGain = this.ctx.createGain();
      this.fireplaceGain.gain.value = this.fireplaceActive ? 1.0 : 0.0;
      this.fireplaceGain.connect(this.bgMasterGain);

      this.preallocateSfxBuffers();
      this.startDarkAmbience();
      this.startLightAmbience();

      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', () => {
          if (!this.ctx) return;
          if (document.hidden && this.ctx.state === 'running') {
            this.ctx.suspend().catch(() => {});
          } else if (!document.hidden && this.ctx.state === 'suspended' && (this.bgEnabled || this.sfxEnabled)) {
            this.ctx.resume().catch(() => {});
          }
        });
      }

      this.isInitialized = true;
    } catch (e) {
      console.warn('AudioContext initialization deferred:', e);
    }
  }

  private preallocateSfxBuffers() {
    if (!this.ctx) return;
    const sr = this.ctx.sampleRate;

    // 1. Soft background page rustle (0.42s)
    const rustleLen = Math.floor(sr * 0.42);
    this.softRustleBuffer = this.ctx.createBuffer(1, rustleLen, sr);
    const rData = this.softRustleBuffer.getChannelData(0);
    for (let i = 0; i < rustleLen; i++) {
      rData[i] = (Math.random() * 2 - 1) * Math.sin((i / rustleLen) * Math.PI);
    }

    // 2. Deep whoosh buffer (0.32s)
    const whooshLen = Math.floor(sr * 0.32);
    this.whooshBuffer = this.ctx.createBuffer(1, whooshLen, sr);
    const wData = this.whooshBuffer.getChannelData(0);
    for (let i = 0; i < whooshLen; i++) {
      wData[i] = (Math.random() * 2 - 1) * Math.sin((i / whooshLen) * Math.PI);
    }

    // 3. Thump transient buffer (0.09s)
    const thumpLen = Math.floor(sr * 0.09);
    this.thumpNoiseBuffer = this.ctx.createBuffer(1, thumpLen, sr);
    const tData = this.thumpNoiseBuffer.getChannelData(0);
    for (let i = 0; i < thumpLen; i++) {
      tData[i] = (Math.random() * 2 - 1) * Math.exp(-i / (sr * 0.018));
    }

    // 4. Crisp interactive paper page-flip buffer (0.24s)
    const pageLen = Math.floor(sr * 0.24);
    this.crispPageBuffer = this.ctx.createBuffer(1, pageLen, sr);
    const pData = this.crispPageBuffer.getChannelData(0);
    for (let i = 0; i < pageLen; i++) {
      const u = i / pageLen;
      const env = Math.pow(Math.sin(u * Math.PI), 0.7) * (1 - u * 0.45);
      pData[i] = (Math.random() * 2 - 1) * env;
    }

    // 5. Short dry wood-ember snap transient buffer for cozy fireplace crackle (0.045s)
    const popLen = Math.floor(sr * 0.045);
    this.fireplacePopBuffer = this.ctx.createBuffer(1, popLen, sr);
    const popData = this.fireplacePopBuffer.getChannelData(0);
    for (let i = 0; i < popLen; i++) {
      popData[i] = (Math.random() * 2 - 1) * Math.exp(-i / (sr * 0.0055));
    }
  }

  public resume() {
    if (!this.isInitialized) {
      this.init();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  public setTheme(theme: 'dark' | 'light') {
    this.currentTheme = theme;
    if (!this.ctx || !this.darkGain || !this.lightGain) return;
    const now = this.ctx.currentTime;

    this.darkGain.gain.cancelScheduledValues(now);
    this.darkGain.gain.setValueAtTime(this.darkGain.gain.value, now);
    this.darkGain.gain.linearRampToValueAtTime(theme === 'dark' ? 1.0 : 0.0, now + 0.5);

    this.lightGain.gain.cancelScheduledValues(now);
    this.lightGain.gain.setValueAtTime(this.lightGain.gain.value, now);
    this.lightGain.gain.linearRampToValueAtTime(theme === 'light' ? 1.0 : 0.0, now + 0.5);
  }

  public setBgEnabled(enabled: boolean) {
    this.bgEnabled = enabled;
    this.resume();
    if (!this.ctx || !this.bgMasterGain) return;
    const now = this.ctx.currentTime;
    this.bgMasterGain.gain.cancelScheduledValues(now);
    this.bgMasterGain.gain.setValueAtTime(this.bgMasterGain.gain.value, now);
    this.bgMasterGain.gain.linearRampToValueAtTime(enabled ? this.toPerceptualGain(this.bgVolume) : 0, now + 0.1);
  }

  public setBgVolume(vol: number) {
    this.bgVolume = vol;
    this.resume();
    if (!this.ctx || !this.bgMasterGain) return;
    const now = this.ctx.currentTime;
    if (this.bgEnabled) {
      this.bgMasterGain.gain.cancelScheduledValues(now);
      this.bgMasterGain.gain.setValueAtTime(this.bgMasterGain.gain.value, now);
      this.bgMasterGain.gain.linearRampToValueAtTime(this.toPerceptualGain(vol), now + 0.05);
    }
  }

  public setSfxEnabled(enabled: boolean) {
    this.sfxEnabled = enabled;
    this.resume();
    if (!this.ctx || !this.sfxMasterGain) return;
    const now = this.ctx.currentTime;
    this.sfxMasterGain.gain.cancelScheduledValues(now);
    this.sfxMasterGain.gain.setValueAtTime(this.sfxMasterGain.gain.value, now);
    this.sfxMasterGain.gain.linearRampToValueAtTime(enabled ? this.toPerceptualGain(this.sfxVolume) : 0, now + 0.1);
  }

  public setSfxVolume(vol: number) {
    this.sfxVolume = vol;
    this.resume();
    if (!this.ctx || !this.sfxMasterGain) return;
    const now = this.ctx.currentTime;
    if (this.sfxEnabled) {
      this.sfxMasterGain.gain.cancelScheduledValues(now);
      this.sfxMasterGain.gain.setValueAtTime(this.sfxMasterGain.gain.value, now);
      this.sfxMasterGain.gain.linearRampToValueAtTime(this.toPerceptualGain(vol), now + 0.05);
    }
  }

  private startDarkAmbience() {
    if (!this.ctx || !this.darkGain) return;

    const bufferSize = this.ctx.sampleRate * 2;
    const noiseBuffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
    const output = noiseBuffer.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < bufferSize; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.9976 * b0 + white * 0.04;
      b1 = 0.963 * b1 + white * 0.08;
      b2 = 0.57 * b2 + white * 0.22;
      output[i] = (b0 + b1 + b2) * 0.032;
    }
    const airSrc = this.ctx.createBufferSource();
    airSrc.buffer = noiseBuffer;
    airSrc.loop = true;
    const airFilter = this.ctx.createBiquadFilter();
    airFilter.type = 'lowpass';
    airFilter.frequency.value = 220;
    const airGain = this.ctx.createGain();
    airGain.gain.value = 0.035;

    airSrc.connect(airFilter);
    airFilter.connect(airGain);
    airGain.connect(this.darkGain);
    airSrc.start();

    const pageTurnTimer = window.setInterval(() => {
      if (this.canScheduleBg('dark')) {
        this.playBackgroundMutedTurn();
      }
    }, 7600);
    this.activeIntervals.push(pageTurnTimer);

    const pianoTimer = window.setInterval(() => {
      if (this.canScheduleBg('dark')) {
        this.playCalmPianoPhrase();
      }
    }, 5200);
    this.activeIntervals.push(pianoTimer);
  }

  private playBackgroundMutedTurn() {
    if (!this.ctx || !this.darkGain || !this.softRustleBuffer) return;
    const now = this.ctx.currentTime;
    const dur = 0.42;

    const src = this.ctx.createBufferSource();
    src.buffer = this.softRustleBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(420, now);
    filter.frequency.exponentialRampToValueAtTime(140, now + dur);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.022, now + 0.08);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.darkGain);

    src.onended = () => {
      src.disconnect();
      filter.disconnect();
      gain.disconnect();
    };
    src.start(now);
  }

  private playPianoNote(freq: number, startTime: number, duration: number, velocity: number) {
    if (!this.ctx || !this.darkGain || this.ctx.state !== 'running') return;

    const oscSine = this.ctx.createOscillator();
    const oscTri = this.ctx.createOscillator();

    oscSine.type = 'sine';
    oscSine.frequency.setValueAtTime(freq, startTime);

    oscTri.type = 'triangle';
    oscTri.frequency.setValueAtTime(freq, startTime);

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(Math.min(1800, freq * 3.2), startTime);
    filter.frequency.exponentialRampToValueAtTime(Math.max(220, freq * 1.1), startTime + duration);

    const noteGain = this.ctx.createGain();
    noteGain.gain.setValueAtTime(0.0001, startTime);
    noteGain.gain.linearRampToValueAtTime(velocity * 0.08, startTime + 0.022);
    noteGain.gain.exponentialRampToValueAtTime(velocity * 0.03, startTime + 0.45);
    noteGain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    const triGain = this.ctx.createGain();
    triGain.gain.value = 0.28;

    oscSine.connect(filter);
    oscTri.connect(triGain);
    triGain.connect(filter);
    filter.connect(noteGain);
    noteGain.connect(this.darkGain);

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      oscSine.disconnect();
      oscTri.disconnect();
      triGain.disconnect();
      filter.disconnect();
      noteGain.disconnect();
    };
    oscSine.onended = cleanup;

    oscSine.start(startTime);
    oscTri.start(startTime);
    oscSine.stop(startTime + duration + 0.05);
    oscTri.stop(startTime + duration + 0.05);
  }

  private playCalmPianoPhrase() {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const chords = [
      [174.61, 261.63, 329.63, 440.0],
      [130.81, 196.0, 293.66, 329.63, 493.88],
      [110.0, 164.81, 261.63, 392.0],
      [146.83, 220.0, 293.66, 369.99, 440.0]
    ];
    const chord = chords[this.pianoProgressionIndex % chords.length];
    this.pianoProgressionIndex++;

    const notesToPlay = Math.random() > 0.35 ? 3 : 2;
    for (let i = 0; i < notesToPlay; i++) {
      const noteFreq = chord[i % chord.length];
      const offset = i * (0.18 + Math.random() * 0.08);
      const dur = 3.6 + Math.random() * 1.2;
      const vel = 0.72 - i * 0.12 + Math.random() * 0.12;
      this.playPianoNote(noteFreq, now + offset, dur, vel);
    }
  }

  private startLightAmbience() {
    if (!this.ctx || !this.lightGain) return;

    const bufferSize = this.ctx.sampleRate * 2;
    const noiseBuffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
    const output = noiseBuffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      output[i] = (Math.random() * 2 - 1) * 0.026;
    }
    const breezeSrc = this.ctx.createBufferSource();
    breezeSrc.buffer = noiseBuffer;
    breezeSrc.loop = true;

    const breezeFilter = this.ctx.createBiquadFilter();
    breezeFilter.type = 'lowpass';
    breezeFilter.frequency.value = 650;
    const breezeGain = this.ctx.createGain();
    breezeGain.gain.value = 0.016;

    breezeSrc.connect(breezeFilter);
    breezeFilter.connect(breezeGain);
    breezeGain.connect(this.lightGain);
    breezeSrc.start();

    const chirpTimer = window.setInterval(() => {
      if (this.canScheduleBg('light')) {
        this.playVeryLowVolumeBirdSong();
      }
    }, 5400);
    this.activeIntervals.push(chirpTimer);
  }

  private playVeryLowVolumeBirdSong() {
    if (!this.ctx || !this.lightGain || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const notes = [2600, 3050, 3450];
    let t = now + Math.random() * 0.1;
    notes.forEach((freq, idx) => {
      const osc = this.ctx!.createOscillator();
      const gain = this.ctx!.createGain();
      const dur = 0.04 + Math.random() * 0.015;

      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq * 0.95, t);
      osc.frequency.exponentialRampToValueAtTime(freq * 1.05, t + dur * 0.35);

      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.linearRampToValueAtTime(0.0035 - idx * 0.0006, t + dur * 0.25);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);

      osc.connect(gain);
      gain.connect(this.lightGain!);

      osc.onended = () => {
        osc.disconnect();
        gain.disconnect();
      };

      osc.start(t);
      osc.stop(t + dur + 0.02);
      t += dur + 0.04;
    });
  }

  public playButtonHum() {
    this.resume();
    if (!this.canPlaySfx()) return;
    const now = this.ctx!.currentTime;
    const osc = this.ctx!.createOscillator();
    const gain = this.ctx!.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(140, now);
    osc.frequency.exponentialRampToValueAtTime(68, now + 0.11);

    gain.gain.setValueAtTime(0.14, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);

    osc.connect(gain);
    gain.connect(this.sfxMasterGain!);

    osc.onended = () => {
      osc.disconnect();
      gain.disconnect();
    };

    osc.start(now);
    osc.stop(now + 0.12);
  }

  public playDeepSoftWhoosh() {
    this.resume();
    if (!this.canPlaySfx() || !this.whooshBuffer) return;
    const now = this.ctx!.currentTime;
    const dur = 0.32;

    const src = this.ctx!.createBufferSource();
    src.buffer = this.whooshBuffer;

    const filter = this.ctx!.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(480, now);
    filter.frequency.exponentialRampToValueAtTime(110, now + dur);

    const gain = this.ctx!.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.18, now + 0.05);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    const subOsc = this.ctx!.createOscillator();
    const subGain = this.ctx!.createGain();
    subOsc.type = 'sine';
    subOsc.frequency.setValueAtTime(86, now);
    subOsc.frequency.exponentialRampToValueAtTime(42, now + dur);

    subGain.gain.setValueAtTime(0.0001, now);
    subGain.gain.linearRampToValueAtTime(0.06, now + 0.04);
    subGain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxMasterGain!);

    subOsc.connect(subGain);
    subGain.connect(this.sfxMasterGain!);

    src.onended = () => {
      src.disconnect();
      filter.disconnect();
      gain.disconnect();
      subOsc.disconnect();
      subGain.disconnect();
    };

    src.start(now);
    subOsc.start(now);
    subOsc.stop(now + dur + 0.02);
  }

  public playThump() {
    this.resume();
    if (!this.canPlaySfx() || !this.thumpNoiseBuffer) return;
    const now = this.ctx!.currentTime;

    const osc = this.ctx!.createOscillator();
    const oscGain = this.ctx!.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(115, now);
    osc.frequency.exponentialRampToValueAtTime(32, now + 0.19);

    oscGain.gain.setValueAtTime(0.28, now);
    oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.2);

    osc.connect(oscGain);
    oscGain.connect(this.sfxMasterGain!);

    const nSrc = this.ctx!.createBufferSource();
    nSrc.buffer = this.thumpNoiseBuffer;
    const nFilter = this.ctx!.createBiquadFilter();
    nFilter.type = 'lowpass';
    nFilter.frequency.value = 260;
    const nGain = this.ctx!.createGain();
    nGain.gain.value = 0.15;

    nSrc.connect(nFilter);
    nFilter.connect(nGain);
    nGain.connect(this.sfxMasterGain!);

    osc.onended = () => {
      osc.disconnect();
      oscGain.disconnect();
      nSrc.disconnect();
      nFilter.disconnect();
      nGain.disconnect();
    };

    osc.start(now);
    osc.stop(now + 0.21);
    nSrc.start(now);
  }

  public playPageTurn() {
    this.resume();
    if (!this.canPlaySfx() || !this.crispPageBuffer) return;
    const now = this.ctx!.currentTime;

    const src = this.ctx!.createBufferSource();
    src.buffer = this.crispPageBuffer;
    src.playbackRate.value = 0.94 + Math.random() * 0.14;

    const bp = this.ctx!.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1350, now);
    bp.frequency.exponentialRampToValueAtTime(680, now + 0.22);
    bp.Q.value = 0.85;

    const gain = this.ctx!.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.22, now + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);

    src.connect(bp);
    bp.connect(gain);
    gain.connect(this.sfxMasterGain!);

    src.onended = () => {
      src.disconnect();
      bp.disconnect();
      gain.disconnect();
    };

    src.start(now);
  }

  public playScanSuccess() {
    this.resume();
    if (!this.canPlaySfx()) return;
    const now = this.ctx!.currentTime;
    const freqs = [523.25, 659.25, 783.99]; // C5 - E5 - G5 warm triad

    freqs.forEach((f, i) => {
      const t = now + i * 0.055;
      const osc = this.ctx!.createOscillator();
      const gain = this.ctx!.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(f, t);

      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.linearRampToValueAtTime(0.11, t + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.26);

      osc.connect(gain);
      gain.connect(this.sfxMasterGain!);

      osc.onended = () => {
        osc.disconnect();
        gain.disconnect();
      };
      osc.start(t);
      osc.stop(t + 0.28);
    });
  }

  public playLampSwitch() {
    this.resume();
    if (!this.canPlaySfx()) return;
    const now = this.ctx!.currentTime;

    // Two-part mechanical brass pull-chain click
    [0, 0.048].forEach((offset, idx) => {
      const t = now + offset;
      const osc = this.ctx!.createOscillator();
      const gain = this.ctx!.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(idx === 0 ? 1150 : 1680, t);
      osc.frequency.exponentialRampToValueAtTime(idx === 0 ? 340 : 520, t + 0.028);

      gain.gain.setValueAtTime(0.12, t);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.032);

      osc.connect(gain);
      gain.connect(this.sfxMasterGain!);
      osc.onended = () => {
        osc.disconnect();
        gain.disconnect();
      };
      osc.start(t);
      osc.stop(t + 0.035);
    });
  }

  public playSpineTick() {
    this.resume();
    if (!this.canPlaySfx()) return;
    const now = this.ctx!.currentTime;
    const osc = this.ctx!.createOscillator();
    const gain = this.ctx!.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(210 + Math.random() * 35, now);
    osc.frequency.exponentialRampToValueAtTime(95, now + 0.045);

    gain.gain.setValueAtTime(0.045, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.048);

    osc.connect(gain);
    gain.connect(this.sfxMasterGain!);
    osc.onended = () => {
      osc.disconnect();
      gain.disconnect();
    };
    osc.start(now);
    osc.stop(now + 0.052);
  }

  public playTrashcanSlide(isExit = false) {
    this.resume();
    if (!this.canPlaySfx() || !this.whooshBuffer) return;
    const now = this.ctx!.currentTime;
    const dur = isExit ? 0.30 : 0.36;

    const src = this.ctx!.createBufferSource();
    src.buffer = this.whooshBuffer;

    const filter = this.ctx!.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(isExit ? 410 : 330, now);
    filter.frequency.exponentialRampToValueAtTime(isExit ? 760 : 510, now + dur * 0.7);
    filter.Q.value = 2.0;

    const gain = this.ctx!.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.11, now + 0.05);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxMasterGain!);
    src.onended = () => {
      src.disconnect();
      filter.disconnect();
      gain.disconnect();
    };
    src.start(now);
    src.stop(now + dur + 0.02);
  }

  public playWireTrashcanCatch() {
    this.resume();
    if (!this.canPlaySfx()) return;
    const now = this.ctx!.currentTime;

    const thudOsc = this.ctx!.createOscillator();
    const thudGain = this.ctx!.createGain();
    thudOsc.type = 'triangle';
    thudOsc.frequency.setValueAtTime(135, now);
    thudOsc.frequency.exponentialRampToValueAtTime(44, now + 0.16);
    thudGain.gain.setValueAtTime(0.24, now);
    thudGain.gain.exponentialRampToValueAtTime(0.0005, now + 0.18);
    thudOsc.connect(thudGain);
    thudGain.connect(this.sfxMasterGain!);
    thudOsc.onended = () => {
      thudOsc.disconnect();
      thudGain.disconnect();
    };
    thudOsc.start(now);
    thudOsc.stop(now + 0.19);

    const ringFreqs = [830, 1310, 1960, 2690];
    ringFreqs.forEach((freq, idx) => {
      const t = now + idx * 0.008;
      const osc = this.ctx!.createOscillator();
      const gain = this.ctx!.createGain();
      osc.type = idx % 2 === 0 ? 'sine' : 'triangle';
      osc.frequency.setValueAtTime(freq, t);
      osc.frequency.exponentialRampToValueAtTime(freq * 0.96, t + 0.22);
      gain.gain.setValueAtTime(0.05 / (idx + 1), t);
      gain.gain.exponentialRampToValueAtTime(0.0002, t + 0.24);
      osc.connect(gain);
      gain.connect(this.sfxMasterGain!);
      osc.onended = () => {
        osc.disconnect();
        gain.disconnect();
      };
      osc.start(t);
      osc.stop(t + 0.26);
    });

    // Crisp crumpled-paper rustle burst when the falling book scatters the paper balls inside
    if (this.crispPageBuffer) {
      const pSrc = this.ctx!.createBufferSource();
      pSrc.buffer = this.crispPageBuffer;
      pSrc.playbackRate.value = 1.25;

      const hp = this.ctx!.createBiquadFilter();
      hp.type = 'bandpass';
      hp.frequency.setValueAtTime(1850, now + 0.01);
      hp.Q.value = 1.1;

      const pGain = this.ctx!.createGain();
      pGain.gain.setValueAtTime(0.0001, now + 0.01);
      pGain.gain.linearRampToValueAtTime(0.14, now + 0.035);
      pGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.20);

      pSrc.connect(hp);
      hp.connect(pGain);
      pGain.connect(this.sfxMasterGain!);
      pSrc.onended = () => {
        pSrc.disconnect();
        hp.disconnect();
        pGain.disconnect();
      };
      pSrc.start(now + 0.01);
    }
  }

  // Soft, warm library desk-bell / celesta harmonic chime when the Reading Table timer reaches 00:00
  public playTimerCompleteChime() {
    this.resume();
    if (!this.canPlaySfx()) return;
    const now = this.ctx!.currentTime;
    const notes = [523.25, 659.25, 783.99, 1046.5]; // C5 -> E5 -> G5 -> C6

    notes.forEach((freq, idx) => {
      const t = now + idx * 0.13;
      const dur = 1.45 - idx * 0.08;

      const oscFund = this.ctx!.createOscillator();
      const oscHarm = this.ctx!.createOscillator();
      const harmGain = this.ctx!.createGain();
      const noteGain = this.ctx!.createGain();

      oscFund.type = 'sine';
      oscFund.frequency.setValueAtTime(freq, t);

      oscHarm.type = 'triangle';
      oscHarm.frequency.setValueAtTime(freq * 2, t);
      harmGain.gain.setValueAtTime(0.14, t);
      harmGain.gain.exponentialRampToValueAtTime(0.001, t + 0.35);

      noteGain.gain.setValueAtTime(0.0001, t);
      noteGain.gain.linearRampToValueAtTime(0.17 - idx * 0.02, t + 0.018);
      noteGain.gain.exponentialRampToValueAtTime(0.0002, t + dur);

      oscFund.connect(noteGain);
      oscHarm.connect(harmGain);
      harmGain.connect(noteGain);
      noteGain.connect(this.sfxMasterGain!);

      oscFund.onended = () => {
        oscFund.disconnect();
        oscHarm.disconnect();
        harmGain.disconnect();
        noteGain.disconnect();
      };

      oscFund.start(t);
      oscHarm.start(t);
      oscFund.stop(t + dur + 0.05);
      oscHarm.stop(t + dur + 0.05);
    });
  }

  // Warm celebratory arpeggio shimmer when reaching a Streak or Weekly Reading Goal milestone
  public playMilestoneChime() {
    this.resume();
    if (!this.canPlaySfx()) return;
    const now = this.ctx!.currentTime;
    const notes = [440.0, 554.37, 659.25, 880.0, 1108.73]; // A4 major 9th shimmer

    notes.forEach((freq, idx) => {
      const t = now + idx * 0.095;
      const dur = 1.25;
      const osc = this.ctx!.createOscillator();
      const gain = this.ctx!.createGain();

      osc.type = idx % 2 === 0 ? 'sine' : 'triangle';
      osc.frequency.setValueAtTime(freq, t);

      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.linearRampToValueAtTime(0.13, t + 0.016);
      gain.gain.exponentialRampToValueAtTime(0.0002, t + dur);

      osc.connect(gain);
      gain.connect(this.sfxMasterGain!);
      osc.onended = () => {
        osc.disconnect();
        gain.disconnect();
      };
      osc.start(t);
      osc.stop(t + dur + 0.04);
    });
  }

  private ensureFireplaceAmbienceStarted() {
    if (this.fireplaceStarted || !this.ctx || !this.fireplaceGain) return;
    this.fireplaceStarted = true;

    // Warm low-frequency chimney hearth draft rumble
    const bufferSize = this.ctx.sampleRate * 2;
    const hearthBuf = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
    const out = hearthBuf.getChannelData(0);
    let brown = 0;
    for (let i = 0; i < bufferSize; i++) {
      const white = Math.random() * 2 - 1;
      brown = (brown + 0.025 * white) / 1.025;
      out[i] = brown * 0.24;
    }

    const rumbleSrc = this.ctx.createBufferSource();
    rumbleSrc.buffer = hearthBuf;
    rumbleSrc.loop = true;

    const rumbleFilter = this.ctx.createBiquadFilter();
    rumbleFilter.type = 'lowpass';
    rumbleFilter.frequency.value = 145;

    const rumbleGain = this.ctx.createGain();
    rumbleGain.gain.value = 0.12;

    rumbleSrc.connect(rumbleFilter);
    rumbleFilter.connect(rumbleGain);
    rumbleGain.connect(this.fireplaceGain);
    rumbleSrc.start();

    // Organic stochastic dry-wood crackles & ember snaps
    const crackleTimer = window.setInterval(() => {
      if (
        !this.fireplaceActive ||
        !this.ctx ||
        this.ctx.state !== 'running' ||
        !this.bgEnabled ||
        this.bgVolume <= 0.005 ||
        (typeof document !== 'undefined' && document.hidden)
      ) {
        return;
      }
      if (Math.random() < 0.64) {
        const clusterCount = Math.random() < 0.28 ? 2 + Math.floor(Math.random() * 2) : 1;
        for (let c = 0; c < clusterCount; c++) {
          this.playFireplaceCrackleSnap(c * (0.028 + Math.random() * 0.055));
        }
      }
    }, 240);
    this.activeIntervals.push(crackleTimer);
  }

  private playFireplaceCrackleSnap(delaySec = 0) {
    if (!this.ctx || !this.fireplaceGain || !this.fireplacePopBuffer) return;
    const t = this.ctx.currentTime + delaySec;
    const isDeepWoodPop = Math.random() < 0.34;

    const src = this.ctx.createBufferSource();
    src.buffer = this.fireplacePopBuffer;
    src.playbackRate.value = isDeepWoodPop
      ? 0.65 + Math.random() * 0.35
      : 1.05 + Math.random() * 0.85;

    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(
      isDeepWoodPop ? 480 + Math.random() * 380 : 1450 + Math.random() * 1650,
      t
    );
    bp.Q.value = isDeepWoodPop ? 1.8 : 2.6;

    const amp = (isDeepWoodPop ? 0.14 : 0.095) * (0.55 + Math.random() * 0.65);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(amp, t + 0.0025);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + (isDeepWoodPop ? 0.042 : 0.024));

    src.connect(bp);
    bp.connect(gain);
    gain.connect(this.fireplaceGain);

    src.onended = () => {
      src.disconnect();
      bp.disconnect();
      gain.disconnect();
    };
    src.start(t);
  }

  public setFireplaceActive(active: boolean) {
    if (this.fireplaceActive === active && (!active || this.fireplaceStarted)) return;
    this.fireplaceActive = active;
    if (active) {
      this.resume();
      this.ensureFireplaceAmbienceStarted();
    }
    if (!this.ctx || !this.fireplaceGain) return;
    const now = this.ctx.currentTime;
    this.fireplaceGain.gain.cancelScheduledValues(now);
    this.fireplaceGain.gain.setValueAtTime(this.fireplaceGain.gain.value, now);
    this.fireplaceGain.gain.linearRampToValueAtTime(active ? 1.0 : 0.0, now + (active ? 0.75 : 0.45));
  }
}

export const audioManager = new SoundSystem();
