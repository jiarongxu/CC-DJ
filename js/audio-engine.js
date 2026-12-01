/**
 * Coca-Cola Remixer — Studio Web Audio Engine (UI/UX Enhanced Edition)
 *
 * Features:
 * - 4 stem channels (DRUMS, BASS, CHORDS, MELODY), each independently switchable
 *   across 6 genres:
 *     Pack A (Classic): COUNTRY, HIP HOP, EDM
 *     Pack B (Groove):  DISCO FUNK, REGGAETON, LO-FI
 * - Custom MP3 / WAV / Audio File Turntable Deck with real-time DJ filter, EQ,
 *   reverse spinback, and vinyl scratch scrubbing
 * - 4 synthesized stereo Coca-Cola FX sample buffers (AHH, POP, CLINK, FIZZ)
 * - 8-step beat-synced Sequencer (GUITAR, PIANO, SYNTH) & LOW/HIGH timbre filter
 * - Master Biquad Equalizer (BASS low-shelf, TREBLE high-shelf, ON/OFF bypass)
 * - Master stereo analyser + MediaRecorder mix capture for PUBLISH export
 */

export class CokeAudioEngine {
  constructor() {
    this.ctx = null;
    this.isPlaying = false;
    this.bpm = 120;
    this.playbackRate = 1.0;
    this.reverseMode = false;

    // Transport timing
    this.startTime = 0;
    this.elapsedOffset = 11.7119;
    this.hasStartedOnce = false;
    this.currentStep16 = 0;
    this.currentSeqStep8 = 5; // 0-indexed: step 6 highlighted initially like reference photo
    this.nextNoteTime = 0;
    this.schedulerTimer = null;
    this.totalBeats = 4.6156;

    // Stem states
    this.stems = {
      drums:  { active: true, genre: 'EDM', db: -3, gainNode: null, analyserL: null, analyserR: null, splitter: null },
      bass:   { active: true, genre: 'EDM', db: -3, gainNode: null, analyserL: null, analyserR: null, splitter: null },
      chords: { active: true, genre: 'EDM', db: -3, gainNode: null, analyserL: null, analyserR: null, splitter: null },
      melody: { active: true, genre: 'EDM', db: -3, gainNode: null, analyserL: null, analyserR: null, splitter: null },
    };

    // Remixer section state
    this.selectedFx = 'ahh';
    this.remixerSlider = 0.46; // 0..1 (LOW..HIGH)
    this.fxBuffers = {};
    this.fxBuffersRev = {};
    this.noiseBuffer = null;

    // Custom uploaded MP3 / WAV Deck state
    this.customTrackName = null;
    this.customTrackBuffer = null;
    this.customTrackBufferRev = null;
    this.customTrackSource = null;
    this.customTrackStartCtxTime = 0;
    this.customTrackOffset = 0;
    this.deckGain = null;

    // Sequencer state
    this.seqSteps = [true, true, true, false, true, false, false, false];
    this.seqInstrument = 'guitar'; // 'guitar' | 'piano' | 'synth'
    this.seqSlider = 0.76; // 0..1 (LOW..HIGH)

    // Equalizer state
    this.eqEnabled = true;
    this.eqBass = 0.72;   // 0..1 -> -13dB..+13dB
    this.eqTreble = 0.72; // 0..1 -> -13dB..+13dB

    // Scratch state
    this.lastScratchTime = 0;

    // Recording state
    this.mediaDest = null;
    this.mediaRecorder = null;
    this.recordedChunks = [];
    this.isRecording = false;
    this.lastRecordedBlob = null;

    // Callbacks
    this.onStepChange = null;
    this.onFxTrigger = null;
  }

  init() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended' || this.ctx.state === 'interrupted') {
        this.ctx.resume();
      }
      return;
    }

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    this.ctx = new AudioCtx();

    // iOS / iPadOS Safari silent 1-frame buffer unlock on initial user gesture
    try {
      const unlockBuf = this.ctx.createBuffer(1, 1, 22050);
      const unlockSrc = this.ctx.createBufferSource();
      unlockSrc.buffer = unlockBuf;
      unlockSrc.connect(this.ctx.destination);
      unlockSrc.start(0);
    } catch {
      // Ignore if not needed
    }

    // Master chain: (stemsBus + deckGain) -> remixerFilter -> eqBassNode -> eqTrebleNode -> masterCompressor -> masterGain -> destination
    this.stemsBus = this.ctx.createGain();
    this.stemsBus.gain.value = 0.9;

    this.deckGain = this.ctx.createGain();
    this.deckGain.gain.value = 0.92;

    this.remixerFilter = this.ctx.createBiquadFilter();
    this.remixerFilter.type = 'peaking';
    this.remixerFilter.frequency.value = 1200;
    this.remixerFilter.Q.value = 1.2;
    this.remixerFilter.gain.value = 0;

    this.eqBassNode = this.ctx.createBiquadFilter();
    this.eqBassNode.type = 'lowshelf';
    this.eqBassNode.frequency.value = 150;

    this.eqTrebleNode = this.ctx.createBiquadFilter();
    this.eqTrebleNode.type = 'highshelf';
    this.eqTrebleNode.frequency.value = 3600;

    this.masterCompressor = this.ctx.createDynamicsCompressor();
    this.masterCompressor.threshold.value = -10;
    this.masterCompressor.knee.value = 12;
    this.masterCompressor.ratio.value = 4;
    this.masterCompressor.attack.value = 0.005;
    this.masterCompressor.release.value = 0.15;

    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = 0.88;

    this.masterAnalyser = this.ctx.createAnalyser();
    this.masterAnalyser.fftSize = 1024;
    this.masterAnalyser.smoothingTimeConstant = 0.75;

    this.fxBus = this.ctx.createGain();
    this.fxBus.gain.value = 0.95;

    this.seqFilter = this.ctx.createBiquadFilter();
    this.seqFilter.type = 'lowpass';
    this.seqBus = this.ctx.createGain();
    this.seqBus.gain.value = 0.55;
    this.seqFilter.connect(this.seqBus);

    // Wire graph
    this.stemsBus.connect(this.remixerFilter);
    this.deckGain.connect(this.remixerFilter);
    this.remixerFilter.connect(this.eqBassNode);
    this.fxBus.connect(this.eqBassNode);
    this.seqBus.connect(this.eqBassNode);

    this.eqBassNode.connect(this.eqTrebleNode);
    this.eqTrebleNode.connect(this.masterCompressor);
    this.masterCompressor.connect(this.masterGain);
    this.masterGain.connect(this.masterAnalyser);
    this.masterAnalyser.connect(this.ctx.destination);

    if (this.ctx.createMediaStreamDestination) {
      this.mediaDest = this.ctx.createMediaStreamDestination();
      this.masterGain.connect(this.mediaDest);
    }

    for (const key of Object.keys(this.stems)) {
      const stem = this.stems[key];
      stem.gainNode = this.ctx.createGain();
      stem.splitter = this.ctx.createChannelSplitter(2);
      stem.analyserL = this.ctx.createAnalyser();
      stem.analyserR = this.ctx.createAnalyser();
      stem.analyserL.fftSize = 256;
      stem.analyserR.fftSize = 256;
      stem.analyserL.smoothingTimeConstant = 0.68;
      stem.analyserR.smoothingTimeConstant = 0.68;

      stem.gainNode.connect(this.stemsBus);
      stem.gainNode.connect(stem.splitter);
      stem.splitter.connect(stem.analyserL, 0);
      stem.splitter.connect(stem.analyserR, 1);

      this._applyStemGain(key);
    }

    this._buildNoiseBuffer();
    this._buildCokeFxBuffers();
    this.updateEq();
    this.updateRemixerSlider(this.remixerSlider);
    this.updateSeqSlider(this.seqSlider);
  }

  dbToLinear(db) {
    if (db <= -24) return 0;
    return Math.pow(10, db / 20);
  }

  _applyStemGain(key) {
    const stem = this.stems[key];
    if (!stem || !stem.gainNode || !this.ctx) return;
    const target = stem.active ? this.dbToLinear(stem.db) : 0;
    stem.gainNode.gain.setTargetAtTime(target, this.ctx.currentTime, 0.018);
  }

  setStemActive(key, active) {
    this.init();
    this.stems[key].active = active;
    this._applyStemGain(key);
    if (!this.isPlaying && active) {
      this.start();
    }
  }

  setStemGenre(key, genre) {
    this.init();
    this.stems[key].genre = genre;
    if (!this.isPlaying) {
      this.start();
    }
  }

  setAllGenres(genre) {
    this.init();
    for (const key of Object.keys(this.stems)) {
      this.stems[key].genre = genre;
    }
    if (!this.isPlaying) {
      this.start();
    }
  }

  setStemDb(key, db) {
    this.init();
    this.stems[key].db = Math.max(-24, Math.min(0, db));
    this._applyStemGain(key);
  }

  updateRemixerSlider(val) {
    this.remixerSlider = Math.max(0, Math.min(1, val));
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    if (this.remixerSlider < 0.44) {
      const norm = this.remixerSlider / 0.44;
      this.remixerFilter.type = 'lowpass';
      const freq = 220 * Math.pow(75, norm);
      this.remixerFilter.frequency.setTargetAtTime(freq, now, 0.02);
      this.remixerFilter.Q.setTargetAtTime(2.6 - norm * 1.8, now, 0.02);
    } else if (this.remixerSlider > 0.56) {
      const norm = (this.remixerSlider - 0.56) / 0.44;
      this.remixerFilter.type = 'highpass';
      const freq = 25 * Math.pow(38, norm);
      this.remixerFilter.frequency.setTargetAtTime(freq, now, 0.02);
      this.remixerFilter.Q.setTargetAtTime(1.2 + norm * 2.4, now, 0.02);
    } else {
      this.remixerFilter.type = 'peaking';
      this.remixerFilter.frequency.setTargetAtTime(1500, now, 0.02);
      this.remixerFilter.gain.setTargetAtTime(0, now, 0.02);
      this.remixerFilter.Q.setTargetAtTime(0.7, now, 0.02);
    }
  }

  getRemixerFilterReadout() {
    if (this.remixerSlider < 0.44) {
      const norm = this.remixerSlider / 0.44;
      const freq = 220 * Math.pow(75, norm);
      return `DJ FILTER: LPF ${freq >= 1000 ? `${(freq / 1000).toFixed(1)} kHz` : `${Math.round(freq)} Hz`}`;
    }
    if (this.remixerSlider > 0.56) {
      const norm = (this.remixerSlider - 0.56) / 0.44;
      const freq = 25 * Math.pow(38, norm);
      return `DJ FILTER: HPF ${Math.round(freq)} Hz`;
    }
    return 'DJ FILTER: FLAT (BYPASS)';
  }

  updateSeqSlider(val) {
    this.seqSlider = Math.max(0, Math.min(1, val));
    if (!this.ctx) return;
    const freq = 420 * Math.pow(28, this.seqSlider);
    this.seqFilter.frequency.setTargetAtTime(freq, this.ctx.currentTime, 0.02);
    this.seqFilter.Q.setTargetAtTime(1.4 + this.seqSlider * 2.2, this.ctx.currentTime, 0.02);
  }

  getSeqSliderReadout() {
    const freq = 420 * Math.pow(28, this.seqSlider);
    const oct = this.seqSlider > 0.72 ? ' (+1 OCT)' : this.seqSlider < 0.25 ? ' (-1 OCT)' : '';
    const fStr = freq >= 1000 ? `${(freq / 1000).toFixed(1)} kHz` : `${Math.round(freq)} Hz`;
    return `SEQ TONE: ${fStr}${oct}`;
  }

  updateEq() {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    if (!this.eqEnabled) {
      this.eqBassNode.gain.setTargetAtTime(0, now, 0.02);
      this.eqTrebleNode.gain.setTargetAtTime(0, now, 0.02);
    } else {
      const bassDb = (this.eqBass - 0.5) * 26;
      const trebleDb = (this.eqTreble - 0.5) * 26;
      this.eqBassNode.gain.setTargetAtTime(bassDb, now, 0.02);
      this.eqTrebleNode.gain.setTargetAtTime(trebleDb, now, 0.02);
    }
  }

  getEqReadout(band, val) {
    const db = (val - 0.5) * 26;
    const sign = db > 0.05 ? '+' : '';
    const state = this.eqEnabled ? '' : ' (BYP)';
    return `${band} EQ: ${sign}${db.toFixed(1)} dB${state}`;
  }

  // =========================================================================
  // CUSTOM MP3 / AUDIO FILE TURNTABLE DECK
  // =========================================================================

  async loadCustomTrack(file) {
    this.init();
    const arrayBuffer = await file.arrayBuffer();
    const decoded = await this.ctx.decodeAudioData(arrayBuffer);

    this._stopCustomTrackNode();
    this.customTrackBuffer = decoded;
    this.customTrackBufferRev = this._createReversedBuffer(decoded);
    this.customTrackName = file.name.replace(/\.[^.]+$/, '');
    this.customTrackOffset = 0;

    if (!this.isPlaying) {
      this.start();
    } else {
      this._startCustomTrackNode();
    }
    return this.customTrackName;
  }

  ejectCustomTrack() {
    this._stopCustomTrackNode();
    this.customTrackBuffer = null;
    this.customTrackBufferRev = null;
    this.customTrackName = null;
    this.customTrackOffset = 0;
  }

  _startCustomTrackNode() {
    if (!this.ctx || !this.customTrackBuffer) return;
    this._stopCustomTrackNode(false);

    const src = this.ctx.createBufferSource();
    src.buffer = this.reverseMode ? this.customTrackBufferRev : this.customTrackBuffer;
    src.loop = true;
    src.playbackRate.value = Math.max(0.25, Math.abs(this.playbackRate));
    src.connect(this.deckGain);

    const dur = src.buffer.duration;
    const startOffset = ((this.customTrackOffset % dur) + dur) % dur;
    const actualOffset = this.reverseMode ? (dur - startOffset) % dur : startOffset;

    this.customTrackStartCtxTime = this.ctx.currentTime;
    src.start(0, actualOffset);
    this.customTrackSource = src;
  }

  _stopCustomTrackNode(saveOffset = true) {
    if (this.customTrackSource && this.ctx && this.customTrackBuffer) {
      if (saveOffset) {
        const dt = (this.ctx.currentTime - this.customTrackStartCtxTime) * Math.abs(this.playbackRate);
        const dur = this.customTrackBuffer.duration;
        if (this.reverseMode) {
          this.customTrackOffset = (((this.customTrackOffset - dt) % dur) + dur) % dur;
        } else {
          this.customTrackOffset = (this.customTrackOffset + dt) % dur;
        }
      }
      try {
        this.customTrackSource.stop();
        this.customTrackSource.disconnect();
      } catch {
        // Ignore already stopped source
      }
      this.customTrackSource = null;
    }
  }

  // =========================================================================
  // TRANSPORT CONTROLS
  // =========================================================================

  start() {
    this.init();
    if (this.ctx.state === 'suspended') {
      this.ctx.resume();
    }
    if (this.isPlaying) return;

    this.isPlaying = true;
    if (!this.hasStartedOnce) {
      this.hasStartedOnce = true;
      this.elapsedOffset = 0;
      this.totalBeats = 0;
      this.currentStep16 = 0;
      this.currentSeqStep8 = 0;
    }
    this.startTime = this.ctx.currentTime;
    this.nextNoteTime = this.ctx.currentTime + 0.04;

    if (this.customTrackBuffer) {
      this._startCustomTrackNode();
    }

    this.schedulerTimer = setInterval(() => this._scheduler(), 22);
  }

  pause() {
    if (!this.isPlaying) return;
    this.isPlaying = false;
    if (this.ctx) {
      this.elapsedOffset += this.ctx.currentTime - this.startTime;
    }
    this._stopCustomTrackNode(true);
    if (this.schedulerTimer) {
      clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
  }

  togglePlay() {
    if (this.isPlaying) {
      this.pause();
    } else {
      this.start();
    }
    return this.isPlaying;
  }

  restart() {
    this.init();
    if (this.schedulerTimer) {
      clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
    this._stopCustomTrackNode(false);
    this.customTrackOffset = 0;
    this.isPlaying = false;
    this.hasStartedOnce = true;
    this.elapsedOffset = 0;
    this.totalBeats = 0;
    this.currentStep16 = 0;
    this.currentSeqStep8 = 0;
    if (this.onStepChange) this.onStepChange(0);
    this.triggerFx('fizz', 0.45);
    this.start();
  }

  getTransportDisplay() {
    if (!this.hasStartedOnce && !this.isPlaying) {
      return {
        beat: '4.6156',
        bpm: String(Math.round(this.bpm * this.playbackRate)),
        time: '11:7119',
      };
    }
    const elapsed = this.isPlaying && this.ctx
      ? this.elapsedOffset + (this.ctx.currentTime - this.startTime)
      : this.elapsedOffset;

    const effectiveBpm = this.bpm * Math.abs(this.playbackRate);
    const totalQuarterBeats = elapsed * (effectiveBpm / 60);
    const beatInBar = (totalQuarterBeats % 4) + 1;
    const secs = Math.floor(elapsed);
    const sub = Math.floor((elapsed - secs) * 10000);
    return {
      beat: beatInBar.toFixed(4),
      bpm: String(Math.round(effectiveBpm)),
      time: `${String(secs).padStart(2, '0')}:${String(sub).padStart(4, '0')}`,
    };
  }

  // =========================================================================
  // LOOKAHEAD BEAT SCHEDULER
  // =========================================================================

  _scheduler() {
    if (!this.isPlaying || !this.ctx) return;
    const scheduleAhead = 0.11;
    while (this.nextNoteTime < this.ctx.currentTime + scheduleAhead) {
      this._scheduleStep(this.currentStep16, this.nextNoteTime);
      const effectiveBpm = Math.max(60, Math.min(200, this.bpm * Math.abs(this.playbackRate)));
      const secondsPer16th = 60.0 / effectiveBpm / 4.0;
      this.nextNoteTime += secondsPer16th;

      if (this.reverseMode) {
        this.currentStep16 = (this.currentStep16 + 15) % 16;
      } else {
        this.currentStep16 = (this.currentStep16 + 1) % 16;
      }
    }
  }

  _scheduleStep(step16, time) {
    if (step16 % 2 === 0) {
      const step8 = (step16 / 2) % 8;
      const delayMs = Math.max(0, (time - this.ctx.currentTime) * 1000);
      setTimeout(() => {
        this.currentSeqStep8 = step8;
        if (this.onStepChange) this.onStepChange(step8);
      }, delayMs);

      if (this.seqSteps[step8]) {
        this._playSequencerStep(step8, time);
      }
    }

    this._scheduleDrums(this.stems.drums.genre, step16, time);
    this._scheduleBass(this.stems.bass.genre, step16, time);
    this._scheduleChords(this.stems.chords.genre, step16, time);
    this._scheduleMelody(this.stems.melody.genre, step16, time);
  }

  // =========================================================================
  // STEM 1: DRUMS — 6 GENRES (EDM, HIP HOP, COUNTRY, DISCO FUNK, REGGAETON, LO-FI)
  // =========================================================================

  _scheduleDrums(genre, step, time) {
    const out = this.stems.drums.gainNode;
    if (!out) return;

    if (genre === 'EDM') {
      if (step % 4 === 0) this._synthKick(out, time, 148, 44, 0.28, 0.95);
      if (step === 4 || step === 12) this._synthClapSnare(out, time, 0.78, true);
      if (step % 4 === 2) this._synthHat(out, time, 0.17, 0.48);
      else this._synthHat(out, time, 0.04, step % 2 === 1 ? 0.22 : 0.14);
      if (step === 15) this._synthSnareFill(out, time, 0.35);
    } else if (genre === 'HIP HOP') {
      if (step === 0 || step === 3 || step === 6 || step === 10) {
        this._synthKick(out, time, 115, 36, 0.36, 0.98);
      }
      if (step === 4 || step === 12) {
        this._synthClapSnare(out, time, 0.85, false);
      }
      if (step % 2 === 0) {
        this._synthHat(out, time, 0.045, 0.32);
      } else if (step === 7 || step === 13 || step === 15) {
        this._synthHat(out, time, 0.03, 0.26);
        this._synthHat(out, time + 0.055, 0.025, 0.2);
      }
    } else if (genre === 'DISCO FUNK') {
      // Classic 70s Studio 54 disco four-on-the-floor + sizzling open offbeat hats & handclaps
      if (step % 4 === 0) this._synthKick(out, time, 132, 48, 0.24, 0.9);
      if (step === 4 || step === 12) {
        this._synthClapSnare(out, time, 0.82, true);
        this._synthClapSnare(out, time + 0.014, 0.42, true);
      }
      if (step % 4 === 2) {
        this._synthHat(out, time, 0.2, 0.52);
      } else {
        this._synthHat(out, time, 0.035, 0.24);
      }
      if (step === 11 || step === 14) this._synthTambourine(out, time, 0.28);
    } else if (genre === 'REGGAETON') {
      // Iconic Latin Dembow pattern (kick on every quarter + syncopated dembow snare on 3, 6, 11, 14)
      if (step % 4 === 0) this._synthKick(out, time, 136, 40, 0.31, 0.96);
      if (step === 3 || step === 6 || step === 11 || step === 14) {
        const accent = (step === 3 || step === 11) ? 0.82 : 0.68;
        this._synthRimSnare(out, time, accent);
      }
      if (step % 2 === 0) this._synthHat(out, time, 0.035, 0.22);
    } else if (genre === 'LO-FI') {
      // Laid-back swung J-Dilla dusty pocket (+20ms swing on odd 16th steps)
      const swing = step % 2 === 1 ? 0.02 : 0;
      const t = time + swing;
      if (step === 0 || step === 7 || step === 10) {
        this._synthKick(out, t, 98, 42, 0.26, 0.82);
      }
      if (step === 4 || step === 12) {
        this._synthRimSnare(out, t, 0.58);
      }
      if (step % 2 === 0 || step === 15) {
        this._synthLoFiHat(out, t, 0.05, 0.2);
      }
    } else {
      // COUNTRY
      if (step === 0 || step === 8 || step === 10) {
        this._synthKick(out, time, 118, 52, 0.22, 0.86);
      }
      if (step === 4 || step === 12) {
        this._synthCountrySnare(out, time, 0.72);
      } else if (step % 2 === 1) {
        this._synthCountrySnare(out, time + 0.012, 0.22);
      }
      if (step % 4 === 2) {
        this._synthTambourine(out, time, 0.32);
      }
    }
  }

  _synthKick(dest, time, startFreq, endFreq, dur, amp) {
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    const pan = this.ctx.createStereoPanner();
    pan.pan.value = (Math.random() - 0.5) * 0.08;

    osc.type = 'sine';
    osc.frequency.setValueAtTime(startFreq, time);
    osc.frequency.exponentialRampToValueAtTime(endFreq, time + 0.075);
    osc.frequency.exponentialRampToValueAtTime(28, time + dur);

    gain.gain.setValueAtTime(amp, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + dur);

    osc.connect(gain);
    gain.connect(pan);
    pan.connect(dest);
    osc.start(time);
    osc.stop(time + dur + 0.02);
  }

  _synthClapSnare(dest, time, amp, bright) {
    const noise = this.ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = bright ? 2100 : 1450;
    filter.Q.value = 0.85;

    const nGain = this.ctx.createGain();
    nGain.gain.setValueAtTime(amp * 0.8, time);
    nGain.gain.exponentialRampToValueAtTime(0.001, time + (bright ? 0.21 : 0.16));

    const pan = this.ctx.createStereoPanner();
    pan.pan.value = (Math.random() - 0.5) * 0.22;

    noise.connect(filter);
    filter.connect(nGain);
    nGain.connect(pan);
    pan.connect(dest);
    noise.start(time);
    noise.stop(time + 0.24);

    const osc = this.ctx.createOscillator();
    const oGain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(210, time);
    osc.frequency.exponentialRampToValueAtTime(110, time + 0.08);
    oGain.gain.setValueAtTime(amp * 0.5, time);
    oGain.gain.exponentialRampToValueAtTime(0.001, time + 0.1);
    osc.connect(oGain);
    oGain.connect(dest);
    osc.start(time);
    osc.stop(time + 0.11);
  }

  _synthRimSnare(dest, time, amp) {
    // Tight woody Latin / Lo-Fi rim-snare transient
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(340, time);
    osc.frequency.exponentialRampToValueAtTime(145, time + 0.065);
    gain.gain.setValueAtTime(amp * 0.78, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.09);
    osc.connect(gain);
    gain.connect(dest);
    osc.start(time);
    osc.stop(time + 0.1);

    const noise = this.ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1750;
    bp.Q.value = 1.4;
    const nGain = this.ctx.createGain();
    nGain.gain.setValueAtTime(amp * 0.55, time);
    nGain.gain.exponentialRampToValueAtTime(0.001, time + 0.11);
    noise.connect(bp);
    bp.connect(nGain);
    nGain.connect(dest);
    noise.start(time);
    noise.stop(time + 0.13);
  }

  _synthLoFiHat(dest, time, dur, amp) {
    const noise = this.ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 3900;
    bp.Q.value = 1.1;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(amp, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + dur);
    noise.connect(bp);
    bp.connect(gain);
    gain.connect(dest);
    noise.start(time);
    noise.stop(time + dur + 0.02);
  }

  _synthCountrySnare(dest, time, amp) {
    const noise = this.ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 900;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(amp * 0.65, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.12);
    const pan = this.ctx.createStereoPanner();
    pan.pan.value = -0.14;
    noise.connect(hp);
    hp.connect(gain);
    gain.connect(pan);
    pan.connect(dest);
    noise.start(time);
    noise.stop(time + 0.14);
  }

  _synthSnareFill(dest, time, amp) {
    this._synthCountrySnare(dest, time, amp);
  }

  _synthHat(dest, time, dur, amp) {
    const noise = this.ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 6800;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(amp, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + dur);
    const pan = this.ctx.createStereoPanner();
    pan.pan.value = 0.22;

    noise.connect(hp);
    hp.connect(gain);
    gain.connect(pan);
    pan.connect(dest);
    noise.start(time);
    noise.stop(time + dur + 0.02);
  }

  _synthTambourine(dest, time, amp) {
    this._synthHat(dest, time, 0.09, amp);
    this._synthHat(dest, time + 0.028, 0.07, amp * 0.65);
  }

  // =========================================================================
  // STEM 2: BASS — 6 GENRES (Key: A minor / C major)
  // =========================================================================

  _scheduleBass(genre, step, time) {
    const out = this.stems.bass.gainNode;
    if (!out) return;

    const barIdx = Math.floor(step / 4);
    const rootsMidi = [45, 41, 48, 43]; // A2, F2, C3, G2
    const root = rootsMidi[barIdx];

    if (genre === 'EDM') {
      const pattern = [0, null, 12, 0, 0, null, 12, 7, 0, null, 12, 0, 0, 7, 12, 7];
      const offset = pattern[step];
      if (offset !== null) {
        const vel = step % 4 === 2 ? 0.72 : 0.48;
        this._playBassNote(out, this._midiToFreq(root + offset - 12), time, 0.13, 'sawtooth', 950, vel);
      }
    } else if (genre === 'HIP HOP') {
      const hits = { 0: 0, 3: 0, 6: 7, 8: 0, 10: 0, 14: 3 };
      if (step in hits) {
        const midi = root + hits[step] - 12;
        this._playBassNote(out, this._midiToFreq(midi), time, 0.34, 'triangle', 380, 0.85);
      }
    } else if (genre === 'DISCO FUNK') {
      // Syncopated octave-slap funk bassline with envelope pop
      const funkPat = [0, 12, null, 0, 10, 12, null, 7, 0, 12, null, 0, 5, 7, 10, 12];
      const off = funkPat[step];
      if (off !== null) {
        const isPop = off >= 10;
        this._playBassNote(out, this._midiToFreq(root + off - 12), time, isPop ? 0.11 : 0.16, 'sawtooth', isPop ? 1650 : 880, 0.76);
      }
    } else if (genre === 'REGGAETON') {
      // Deep Latin tumbado sub-bass hitting on 0, 6, 8, 14
      const tumbado = { 0: 0, 6: 7, 8: 0, 14: 5 };
      if (step in tumbado) {
        const midi = root + tumbado[step] - 12;
        this._playBassNote(out, this._midiToFreq(midi), time, 0.38, 'sine', 320, 0.9);
      }
    } else if (genre === 'LO-FI') {
      // Warm muted round jazz-hop bass with lazy pocket
      const swing = step % 2 === 1 ? 0.02 : 0;
      const lofiHits = { 0: 0, 5: 7, 8: 0, 11: 4, 14: 7 };
      if (step in lofiHits) {
        const midi = root + lofiHits[step] - 12;
        this._playBassNote(out, this._midiToFreq(midi), time + swing, 0.36, 'triangle', 290, 0.78);
      }
    } else {
      // COUNTRY
      if (step % 2 === 0) {
        const isFifth = (step % 4 === 2);
        const midi = root + (isFifth ? 7 : 0) - 12;
        this._playBassNote(out, this._midiToFreq(midi), time, 0.21, 'sawtooth', 620, 0.68);
      }
    }
  }

  _playBassNote(dest, freq, time, dur, type, cutoff, amp) {
    const osc = this.ctx.createOscillator();
    const sub = this.ctx.createOscillator();
    const filter = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(freq, time);
    sub.type = 'sine';
    sub.frequency.setValueAtTime(freq, time);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(cutoff * 1.8, time);
    filter.frequency.exponentialRampToValueAtTime(cutoff, time + dur);
    filter.Q.value = 2.2;

    gain.gain.setValueAtTime(0.001, time);
    gain.gain.linearRampToValueAtTime(amp, time + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.001, time + dur);

    osc.connect(filter);
    sub.connect(filter);
    filter.connect(gain);
    gain.connect(dest);

    osc.start(time);
    sub.start(time);
    osc.stop(time + dur + 0.02);
    sub.stop(time + dur + 0.02);
  }

  // =========================================================================
  // STEM 3: CHORDS — 6 GENRES
  // =========================================================================

  _scheduleChords(genre, step, time) {
    const out = this.stems.chords.gainNode;
    if (!out) return;

    const chords = [
      [57, 60, 64, 67], // Am7
      [53, 57, 60, 64], // Fmaj7
      [60, 64, 67, 71], // Cmaj7
      [55, 59, 62, 67], // G6
    ];
    const chord = chords[Math.floor(step / 4)];

    if (genre === 'EDM') {
      if (step % 4 === 0 || step % 4 === 2 || step === 15) {
        const dur = step % 4 === 2 ? 0.22 : 0.14;
        this._playChord(out, chord, time, dur, 'sawtooth', 2900, 0.22, true);
      }
    } else if (genre === 'HIP HOP') {
      if (step === 0 || step === 4 || step === 8 || step === 11 || step === 12) {
        this._playChord(out, chord, time, 0.42, 'sine', 1600, 0.28, false);
      }
    } else if (genre === 'DISCO FUNK') {
      // Tight Nile-Rodgers rhythm wah-guitar 16th stabs
      const funkSteps = [1, 3, 6, 7, 9, 11, 14, 15];
      if (funkSteps.includes(step)) {
        const hiChord = chord.map((n) => n + 12);
        this._playChord(out, hiChord, time, 0.095, 'sawtooth', 3600, 0.2, false);
      }
    } else if (genre === 'REGGAETON') {
      // Warm tropical offbeat plucked minor/major stabs (skank/marimba)
      if (step === 2 || step === 6 || step === 10 || step === 14) {
        this._playChord(out, chord, time, 0.16, 'triangle', 2400, 0.3, false);
      }
    } else if (genre === 'LO-FI') {
      // Lush tape-warbled 9th Rhodes chords sustaining gently
      if (step === 0 || step === 4 || step === 8 || step === 12) {
        const ninthChord = [...chord, chord[0] + 14];
        this._playLoFiTapeChord(out, ninthChord, time, 0.58, 0.24);
      }
    } else {
      // COUNTRY
      const strumSteps = [0, 2, 3, 4, 6, 7, 8, 10, 11, 12, 14, 15];
      if (strumSteps.includes(step)) {
        const isUp = step % 2 === 1;
        const notes = isUp ? [...chord].reverse() : chord;
        notes.forEach((m, idx) => {
          this._playPluck(out, this._midiToFreq(m), time + idx * 0.011, 0.18, isUp ? 0.14 : 0.19, 3200);
        });
      }
    }
  }

  _playChord(dest, midiNotes, time, dur, type, cutoff, amp, detuneSpread) {
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(cutoff, time);
    filter.frequency.exponentialRampToValueAtTime(cutoff * 0.55, time + dur);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, time);
    gain.gain.linearRampToValueAtTime(amp, time + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.001, time + dur);

    const pan = this.ctx.createStereoPanner();
    pan.pan.value = (Math.random() - 0.5) * 0.45;

    filter.connect(gain);
    gain.connect(pan);
    pan.connect(dest);

    midiNotes.forEach((m, idx) => {
      const osc = this.ctx.createOscillator();
      osc.type = type;
      osc.frequency.setValueAtTime(this._midiToFreq(m), time);
      if (detuneSpread) {
        osc.detune.value = (idx - 1.5) * 9;
      }
      osc.connect(filter);
      osc.start(time);
      osc.stop(time + dur + 0.02);
    });
  }

  _playLoFiTapeChord(dest, midiNotes, time, dur, amp) {
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1150, time);
    filter.frequency.exponentialRampToValueAtTime(680, time + dur);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, time);
    gain.gain.linearRampToValueAtTime(amp, time + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.001, time + dur);

    // Subtle analog tape pitch-flutter LFO
    const lfo = this.ctx.createOscillator();
    const lfoGain = this.ctx.createGain();
    lfo.frequency.value = 4.2;
    lfoGain.gain.value = 11; // cents detune warble
    lfo.connect(lfoGain);

    filter.connect(gain);
    gain.connect(dest);

    lfo.start(time);
    lfo.stop(time + dur + 0.02);

    midiNotes.forEach((m, idx) => {
      const osc = this.ctx.createOscillator();
      osc.type = idx % 2 === 0 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(this._midiToFreq(m), time + idx * 0.014);
      lfoGain.connect(osc.detune);
      osc.connect(filter);
      osc.start(time + idx * 0.014);
      osc.stop(time + dur + 0.02);
    });
  }

  // =========================================================================
  // STEM 4: MELODY — 6 GENRES
  // =========================================================================

  _scheduleMelody(genre, step, time) {
    const out = this.stems.melody.gainNode;
    if (!out) return;

    if (genre === 'EDM') {
      const hook = [72, null, 74, 76, 72, null, 79, null, 76, null, 74, 72, 74, null, 69, 71];
      if (hook[step] !== null) {
        this._playLead(out, this._midiToFreq(hook[step]), time, 0.16, 'sawtooth', 0.32, false);
      }
    } else if (genre === 'HIP HOP') {
      const hook = [76, null, null, 79, 81, null, 79, 76, 72, null, 74, null, 76, null, 71, null];
      if (hook[step] !== null) {
        this._playLead(out, this._midiToFreq(hook[step]), time, 0.24, 'sine', 0.36, true);
      }
    } else if (genre === 'DISCO FUNK') {
      // Bright disco brass / string synthesizer hook
      const hook = [81, null, 79, 76, null, 79, 81, null, 84, null, 81, 79, 76, null, 74, 76];
      if (hook[step] !== null) {
        this._playLead(out, this._midiToFreq(hook[step]), time, 0.18, 'sawtooth', 0.3, false);
      }
    } else if (genre === 'REGGAETON') {
      // Syncopated tropical synth-pluck & flute reggaeton motif
      const hook = [69, null, null, 76, null, 74, 72, null, 72, null, null, 79, null, 76, 74, null];
      if (hook[step] !== null) {
        this._playPluck(out, this._midiToFreq(hook[step]), time, 0.22, 0.4, 3400);
      }
    } else if (genre === 'LO-FI') {
      // Dreamy music-box / soft celesta bell melody
      const swing = step % 2 === 1 ? 0.02 : 0;
      const hook = [81, null, null, 76, null, null, 79, null, 76, null, 72, null, 74, null, null, null];
      if (hook[step] !== null) {
        this._playLead(out, this._midiToFreq(hook[step]), time + swing, 0.38, 'sine', 0.26, true);
      }
    } else {
      // COUNTRY
      const lick = [69, 72, 74, 76, null, 79, 76, 74, 72, 74, 76, null, 79, 76, 74, 72];
      if (lick[step] !== null) {
        this._playPluck(out, this._midiToFreq(lick[step]), time, 0.19, 0.36, 4400);
      }
    }
  }

  _playLead(dest, freq, time, dur, type, amp, glide) {
    const osc = this.ctx.createOscillator();
    const osc2 = this.ctx.createOscillator();
    const filter = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();
    const pan = this.ctx.createStereoPanner();
    pan.pan.value = Math.sin(time * 3) * 0.35;

    osc.type = type;
    osc2.type = 'triangle';
    if (glide) {
      osc.frequency.setValueAtTime(freq * 0.96, time);
      osc.frequency.exponentialRampToValueAtTime(freq, time + 0.035);
      osc2.frequency.setValueAtTime(freq * 0.96, time);
      osc2.frequency.exponentialRampToValueAtTime(freq, time + 0.035);
    } else {
      osc.frequency.setValueAtTime(freq, time);
      osc2.frequency.setValueAtTime(freq * 1.004, time);
    }

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(4800, time);
    filter.frequency.exponentialRampToValueAtTime(1600, time + dur);

    gain.gain.setValueAtTime(0.001, time);
    gain.gain.linearRampToValueAtTime(amp, time + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, time + dur);

    osc.connect(filter);
    osc2.connect(filter);
    filter.connect(gain);
    gain.connect(pan);
    pan.connect(dest);

    osc.start(time);
    osc2.start(time);
    osc.stop(time + dur + 0.02);
    osc2.stop(time + dur + 0.02);
  }

  _playPluck(dest, freq, time, dur, amp, brightness) {
    const osc = this.ctx.createOscillator();
    const filter = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();
    const pan = this.ctx.createStereoPanner();
    pan.pan.value = (Math.random() - 0.5) * 0.4;

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(freq * 0.985, time);
    osc.frequency.exponentialRampToValueAtTime(freq, time + 0.018);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(brightness, time);
    filter.frequency.exponentialRampToValueAtTime(520, time + dur);
    filter.Q.value = 2.5;

    gain.gain.setValueAtTime(amp, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + dur);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(pan);
    pan.connect(dest);

    osc.start(time);
    osc.stop(time + dur + 0.02);
  }

  // =========================================================================
  // 8-STEP SEQUENCER (GUITAR, PIANO, SYNTH)
  // =========================================================================

  _playSequencerStep(step8, time) {
    if (!this.ctx) return;
    const notes = [69, 72, 76, 74, 79, 76, 72, 81];
    const octaveShift = this.seqSlider > 0.72 ? 12 : (this.seqSlider < 0.25 ? -12 : 0);
    const freq = this._midiToFreq(notes[step8] + octaveShift);

    if (this.seqInstrument === 'guitar') {
      this._playPluck(this.seqFilter, freq, time, 0.19, 0.62, 3800);
      this._playPluck(this.seqFilter, freq * 1.5, time + 0.006, 0.14, 0.28, 3200);
    } else if (this.seqInstrument === 'piano') {
      this._playChord(this.seqFilter, [notes[step8], notes[step8] + 7, notes[step8] + 12], time, 0.25, 'triangle', 4200, 0.42, true);
    } else {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'square';
      osc.frequency.setValueAtTime(freq, time);
      gain.gain.setValueAtTime(0.45, time);
      gain.gain.exponentialRampToValueAtTime(0.001, time + 0.2);
      osc.connect(gain);
      gain.connect(this.seqFilter);
      osc.start(time);
      osc.stop(time + 0.22);
    }
  }

  previewSeqStep(step8) {
    this.init();
    if (this.seqSteps[step8]) {
      this._playSequencerStep(step8, this.ctx.currentTime + 0.01);
    }
  }

  // =========================================================================
  // COCA-COLA ICONIC SOUND FX SAMPLER + TURNTABLE SCRATCH ENGINE
  // =========================================================================

  _buildNoiseBuffer() {
    const len = this.ctx.sampleRate * 1.5;
    this.noiseBuffer = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = this.noiseBuffer.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = Math.random() * 2 - 1;
    }
  }

  _buildCokeFxBuffers() {
    const sr = this.ctx.sampleRate;

    // 1. AHH
    {
      const dur = 1.05;
      const buf = this.ctx.createBuffer(2, Math.floor(sr * dur), sr);
      const L = buf.getChannelData(0);
      const R = buf.getChannelData(1);
      const chimeFreqs = [587.33, 659.25, 739.99, 587.33, 880.0];
      for (let i = 0; i < buf.length; i++) {
        const t = i / sr;
        const env = Math.sin(Math.min(1, t / 0.08) * Math.PI * 0.5) * Math.exp(-t * 2.4);
        const white = Math.random() * 2 - 1;
        const vocal = (
          Math.sin(2 * Math.PI * 220 * t) * 0.25 +
          Math.sin(2 * Math.PI * 730 * t + white * 0.35) * 0.35 +
          Math.sin(2 * Math.PI * 1090 * t + white * 0.5) * 0.25 +
          white * 0.16
        ) * env;

        let chime = 0;
        const idx = Math.min(4, Math.floor(t / 0.14));
        const localT = t - idx * 0.14;
        if (localT >= 0) {
          chime = Math.sin(2 * Math.PI * chimeFreqs[idx] * t) * Math.exp(-localT * 9) * 0.28;
        }
        L[i] = Math.tanh((vocal + chime) * 1.3);
        R[i] = Math.tanh((vocal * 0.95 + chime * 1.05) * 1.3);
      }
      this._storeFxBuffer('ahh', buf);
    }

    // 2. POP
    {
      const dur = 0.75;
      const buf = this.ctx.createBuffer(2, Math.floor(sr * dur), sr);
      const L = buf.getChannelData(0);
      const R = buf.getChannelData(1);
      for (let i = 0; i < buf.length; i++) {
        const t = i / sr;
        const click1 = t < 0.025
          ? (Math.sin(2 * Math.PI * 2900 * t) + Math.sin(2 * Math.PI * 4700 * t)) * Math.exp(-t * 190) * 0.85
          : 0;
        const dt = t - 0.055;
        const pop = dt >= 0 && dt < 0.09
          ? (Math.sin(2 * Math.PI * (420 - dt * 2600) * dt) * 0.9 + (Math.random() * 2 - 1) * 0.5) * Math.exp(-dt * 55)
          : 0;
        const ht = t - 0.065;
        const hiss = ht >= 0
          ? (Math.random() * 2 - 1) * Math.exp(-ht * 5.2) * 0.42
          : 0;

        L[i] = Math.tanh((click1 + pop + hiss) * 1.4);
        R[i] = Math.tanh((click1 * 0.9 + pop + hiss * 1.08) * 1.4);
      }
      this._storeFxBuffer('pop', buf);
    }

    // 3. CLINK
    {
      const dur = 0.85;
      const buf = this.ctx.createBuffer(2, Math.floor(sr * dur), sr);
      const L = buf.getChannelData(0);
      const R = buf.getChannelData(1);
      const modes = [
        [2140, 1.0, 9.0],
        [3385, 0.72, 12.0],
        [5190, 0.48, 17.0],
        [6840, 0.3, 24.0],
      ];
      for (let i = 0; i < buf.length; i++) {
        const t = i / sr;
        let s1 = 0;
        let s2 = 0;
        for (const [f, a, decay] of modes) {
          s1 += Math.sin(2 * Math.PI * f * t) * a * Math.exp(-t * decay);
          if (t >= 0.115) {
            const t2 = t - 0.115;
            s2 += Math.sin(2 * Math.PI * (f * 1.06) * t2) * a * 0.75 * Math.exp(-t2 * (decay * 0.9));
          }
        }
        L[i] = Math.tanh((s1 * 0.65 + s2 * 0.45));
        R[i] = Math.tanh((s1 * 0.45 + s2 * 0.68));
      }
      this._storeFxBuffer('clink', buf);
    }

    // 4. FIZZ
    {
      const dur = 1.2;
      const buf = this.ctx.createBuffer(2, Math.floor(sr * dur), sr);
      const L = buf.getChannelData(0);
      const R = buf.getChannelData(1);
      const bubbles = Array.from({ length: 160 }, () => ({
        t0: Math.random() * 1.1,
        freq: 2200 + Math.random() * 5800,
        pan: Math.random(),
        amp: 0.15 + Math.random() * 0.35,
      }));
      for (let i = 0; i < buf.length; i++) {
        const t = i / sr;
        const env = Math.sin(Math.min(1, t / 0.15) * Math.PI * 0.5) * Math.exp(-t * 1.65);
        const shimmerNoise = (Math.random() * 2 - 1) * 0.28 * env;
        L[i] = shimmerNoise;
        R[i] = (Math.random() * 2 - 1) * 0.28 * env;
      }
      for (const b of bubbles) {
        const startIdx = Math.floor(b.t0 * sr);
        const len = Math.floor(0.012 * sr);
        for (let k = 0; k < len && startIdx + k < buf.length; k++) {
          const bt = k / sr;
          const sample = Math.sin(2 * Math.PI * (b.freq + bt * 65000) * bt) * Math.exp(-bt * 320) * b.amp;
          L[startIdx + k] += sample * (1 - b.pan * 0.5);
          R[startIdx + k] += sample * (0.5 + b.pan * 0.5);
        }
      }
      this._storeFxBuffer('fizz', buf);
    }
  }

  _createReversedBuffer(buf) {
    const rev = this.ctx.createBuffer(buf.numberOfChannels, buf.length, buf.sampleRate);
    for (let ch = 0; ch < buf.numberOfChannels; ch++) {
      const src = buf.getChannelData(ch);
      const dst = rev.getChannelData(ch);
      for (let i = 0; i < buf.length; i++) {
        dst[i] = src[buf.length - 1 - i];
      }
    }
    return rev;
  }

  _storeFxBuffer(name, buf) {
    this.fxBuffers[name] = buf;
    this.fxBuffersRev[name] = this._createReversedBuffer(buf);
  }

  triggerFx(name = this.selectedFx, volume = 0.9, reverse = false) {
    this.init();
    this.selectedFx = name;
    const buf = reverse ? this.fxBuffersRev[name] : this.fxBuffers[name];
    if (!buf) return;

    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = 0.78 + this.remixerSlider * 0.52;

    const gain = this.ctx.createGain();
    gain.gain.value = volume;

    src.connect(gain);
    gain.connect(this.fxBus);
    src.start();

    if (this.onFxTrigger) this.onFxTrigger(name);
  }

  scratch(angularVel) {
    this.init();
    const now = this.ctx.currentTime;
    const speed = Math.min(3.2, Math.max(0.25, Math.abs(angularVel) * 0.28));
    const isRev = angularVel < 0;

    this.playbackRate = isRev ? Math.max(0.65, 1 - speed * 0.18) : Math.min(1.45, 1 + speed * 0.18);
    if (this.customTrackSource) {
      this.customTrackSource.playbackRate.setTargetAtTime(Math.max(0.35, speed), now, 0.015);
    }

    if (now - this.lastScratchTime > 0.055 && Math.abs(angularVel) > 0.45) {
      this.lastScratchTime = now;
      // Scrub active custom track slice if loaded, plus subtle Coke FX vinyl chirp!
      const buf = this.customTrackBuffer
        ? (isRev ? this.customTrackBufferRev : this.customTrackBuffer)
        : (isRev ? this.fxBuffersRev[this.selectedFx] : this.fxBuffers[this.selectedFx]);

      if (buf) {
        const src = this.ctx.createBufferSource();
        src.buffer = buf;
        src.playbackRate.setValueAtTime(speed, now);
        src.playbackRate.exponentialRampToValueAtTime(Math.max(0.2, speed * 0.65), now + 0.09);

        const g = this.ctx.createGain();
        g.gain.setValueAtTime(0.65, now);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.11);

        src.connect(g);
        g.connect(this.fxBus);
        const offset = this.customTrackBuffer
          ? Math.min(buf.duration - 0.15, Math.max(0, this.customTrackOffset))
          : Math.min(buf.duration * 0.4, Math.random() * 0.15);
        src.start(now, Math.max(0, offset), 0.12);
      }
    }
  }

  releaseScratch() {
    this.playbackRate = 1.0;
    this.reverseMode = false;
    if (this.customTrackSource && this.ctx) {
      this.customTrackSource.playbackRate.setTargetAtTime(1.0, this.ctx.currentTime, 0.02);
    }
  }

  setNudge(mode) {
    this.init();
    if (!this.isPlaying) this.start();
    const prevRev = this.reverseMode;

    if (mode === 'rev') {
      this.reverseMode = true;
      this.playbackRate = 0.88;
      this.triggerFx(this.selectedFx, 0.7, true);
    } else if (mode === 'fwd') {
      this.reverseMode = false;
      this.playbackRate = 1.24;
      this.triggerFx(this.selectedFx, 0.7, false);
    } else {
      this.reverseMode = false;
      this.playbackRate = 1.0;
    }

    if (this.customTrackBuffer && this.isPlaying) {
      if (prevRev !== this.reverseMode) {
        this._stopCustomTrackNode(true);
        this._startCustomTrackNode();
      } else if (this.customTrackSource) {
        this.customTrackSource.playbackRate.setTargetAtTime(this.playbackRate, this.ctx.currentTime, 0.02);
      }
    }
  }

  // =========================================================================
  // METERING & WAVEFORM DATA
  // =========================================================================

  getStemLevels(key) {
    const stem = this.stems[key];
    if (!this.ctx || !stem || !stem.analyserL || !this.isPlaying || !stem.active || stem.db <= -24) {
      return { left: 0, right: 0 };
    }
    const bufL = new Uint8Array(stem.analyserL.frequencyBinCount);
    const bufR = new Uint8Array(stem.analyserR.frequencyBinCount);
    stem.analyserL.getByteTimeDomainData(bufL);
    stem.analyserR.getByteTimeDomainData(bufR);

    let sumL = 0;
    let sumR = 0;
    for (let i = 0; i < bufL.length; i++) {
      const vL = (bufL[i] - 128) / 128;
      const vR = (bufR[i] - 128) / 128;
      sumL += vL * vL;
      sumR += vR * vR;
    }
    const rmsL = Math.sqrt(sumL / bufL.length);
    const rmsR = Math.sqrt(sumR / bufR.length);

    const faderNorm = (stem.db + 24) / 24;
    const lvlL = Math.min(0.98, Math.pow(rmsL * 3.8, 0.65) * (0.35 + faderNorm * 0.7));
    const lvlR = Math.min(0.98, Math.pow(rmsR * 3.8, 0.65) * (0.35 + faderNorm * 0.7));
    return { left: lvlL, right: lvlR };
  }

  getMasterWaveform(targetArray) {
    if (!this.ctx || !this.masterAnalyser) {
      targetArray.fill(128);
      return;
    }
    this.masterAnalyser.getByteTimeDomainData(targetArray);
  }

  // =========================================================================
  // LIVE MIX RECORDING FOR "PUBLISH"
  // =========================================================================

  startRecording() {
    this.init();
    if (!this.isPlaying) this.start();
    if (!this.mediaDest || typeof MediaRecorder === 'undefined') return false;
    if (this.isRecording) return true;

    this.recordedChunks = [];
    const mimeTypes = [
      'audio/webm;codecs=opus',
      'audio/webm',
      'audio/mp4',
    ];
    const mimeType = mimeTypes.find((m) => MediaRecorder.isTypeSupported(m)) || '';
    this.mediaRecorder = mimeType
      ? new MediaRecorder(this.mediaDest.stream, { mimeType })
      : new MediaRecorder(this.mediaDest.stream);

    this.mediaRecorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) {
        this.recordedChunks.push(e.data);
      }
    };
    this.mediaRecorder.onstop = () => {
      this.lastRecordedBlob = new Blob(this.recordedChunks, {
        type: this.mediaRecorder.mimeType || 'audio/webm',
      });
    };

    this.mediaRecorder.start(200);
    this.isRecording = true;
    return true;
  }

  stopRecording() {
    return new Promise((resolve) => {
      if (!this.mediaRecorder || !this.isRecording) {
        resolve(this.lastRecordedBlob);
        return;
      }
      this.mediaRecorder.addEventListener(
        'stop',
        () => {
          this.isRecording = false;
          resolve(this.lastRecordedBlob);
        },
        { once: true }
      );
      this.mediaRecorder.stop();
    });
  }

  _midiToFreq(midi) {
    return 440 * Math.pow(2, (midi - 69) / 12);
  }
}
