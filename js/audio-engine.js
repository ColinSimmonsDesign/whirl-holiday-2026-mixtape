// Web Audio "analog" engine.
//
//   track source ─┬─► wow/flutter delay ──► tape tone (HP, LP, soft saturation) ──► master   (tape effect on)
//                 └─► master                                                                 (tape effect off)
//   tape hiss ─────────────────────────────────────────────────────────────────► master
//   mechanical SFX + shuttle motor ────────────────────────────────────────────► master
//
// The track source for each side is either the built-in procedural synth or recorded
// audio files. Both feed the same input node, so recordings inherit the hiss, the
// wow/flutter and the mechanical sounds without any extra work.

const midiToHz = (note) => 440 * 2 ** ((note - 69) / 12);

/** Deterministic 0..1 noise so the "tape" always holds the same music at the same spot. */
function hash(a, b = 0) {
  let h = Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// Placeholder compositions. Chords are MIDI notes; `scale` feeds the bell melody.
const SYNTH_SIDES = {
  A: {
    bpm: 84,
    chords: [
      { bass: 38, notes: [50, 54, 57, 61] }, // Dmaj7
      { bass: 35, notes: [47, 50, 54, 57] }, // Bm7
      { bass: 31, notes: [43, 47, 50, 54] }, // Gmaj7
      { bass: 33, notes: [45, 50, 52, 55] }, // A7sus4
    ],
    scale: [62, 64, 66, 69, 71, 74, 76, 78],
    arpWave: 'square',
    arpPattern: [0, 1, 2, 3, 2, 1, 2, 3],
    bassSteps: [0, 6, 8, 14],
    kickSteps: [0, 8, 10],
    snareSteps: [4, 12],
    bellChance: 0.42,
  },
  B: {
    bpm: 72,
    chords: [
      { bass: 41, notes: [53, 57, 60, 64] }, // Fmaj7
      { bass: 43, notes: [55, 59, 62, 64] }, // G6
      { bass: 40, notes: [52, 55, 59, 62] }, // Em7
      { bass: 45, notes: [57, 60, 64, 71] }, // Am9
    ],
    scale: [60, 62, 64, 67, 69, 72, 74, 76],
    arpWave: 'triangle',
    arpPattern: [0, 2, 1, 3, 2, 3, 1, 2],
    bassSteps: [0, 10],
    kickSteps: [0, 10],
    snareSteps: [8],
    bellChance: 0.6,
  },
};

export class AudioEngine {
  /**
   * @param {object} options
   * @param {{A: string[], B: string[]}} options.sources  recorded files per side (empty = synth)
   * @param {{A: number, B: number}} options.synthDurations  length of each placeholder side
   * @param {(side: 'A'|'B', seconds: number) => void} options.onDuration
   * @param {(side: 'A'|'B', message: string) => void} [options.onSourceStatus]
   */
  constructor({ sources, synthDurations = { A: 180, B: 180 }, tapeEffects = false, onDuration, onSourceStatus }) {
    this.tapeEffects = tapeEffects;
    this.synthDurations = { ...synthDurations };
    this.volume = 1;
    this.onDuration = onDuration || (() => {});
    this.onSourceStatus = onSourceStatus || (() => {});
    this.ctx = null;
    this.tracks = { A: [], B: [] }; // [{ url, duration, start }]
    this.session = null; // the currently sounding music source
    this.probeToken = { A: 0, B: 0 };
    this.el = null;
    this.setSources('A', sources?.A || []);
    this.setSources('B', sources?.B || []);

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => this.session?.schedule?.());
    }
  }

  // --- Sources ---------------------------------------------------------------------

  usesFiles(side) {
    return this.tracks[side].length > 0;
  }

  /** Swap a side's audio. An empty list (or any file that fails to load) means the synth. */
  async setSources(side, urls) {
    const token = ++this.probeToken[side];
    const list = (urls || []).filter(Boolean);
    const wasActive = this.session?.side === side;
    const resumeAt = wasActive ? this.getPosition() ?? 0 : 0;

    if (list.length === 0) {
      this.tracks[side] = [];
      this.onDuration(side, this.synthDurations[side]);
      this.onSourceStatus(side, 'Built-in synth placeholder');
    } else {
      this.onSourceStatus(side, 'Loading audio…');
      try {
        const durations = await Promise.all(list.map((url) => probeDuration(url)));
        if (token !== this.probeToken[side]) return;
        let start = 0;
        this.tracks[side] = list.map((url, index) => {
          const track = { url, duration: durations[index], start };
          start += durations[index];
          return track;
        });
        this.onDuration(side, start);
        this.onSourceStatus(side, `${list.length} recorded file${list.length > 1 ? 's' : ''} loaded`);
      } catch (error) {
        if (token !== this.probeToken[side]) return;
        console.warn(`[mixtape] Side ${side} audio could not be loaded; using the synth placeholder.`, error);
        this.tracks[side] = [];
        this.onDuration(side, this.synthDurations[side]);
        this.onSourceStatus(side, 'Audio file could not be loaded. Using the synth placeholder.');
      }
    }
    if (wasActive && this.session?.side === side) this.play(side, Math.min(resumeAt, this.sideDuration(side) - 0.05));
  }

  sideDuration(side) {
    const tracks = this.tracks[side];
    if (tracks.length === 0) return this.synthDurations[side];
    const last = tracks[tracks.length - 1];
    return last.start + last.duration;
  }

  // --- Setup -----------------------------------------------------------------------

  /** Must be called from a user gesture (the "Insert mixtape" click). */
  unlock() {
    if (!this.ctx) this.buildGraph();
    if (!this.ctx) return;
    if (this.ctx.state !== 'running') this.ctx.resume().catch(() => {});
    this.allowPlaybackInSilentMode();
    this.primeMediaElement();
  }

  /**
   * iPhones mute Web Audio while the ring/silent switch is on silent. Two things move the
   * page into the "media playback" category that ignores the switch: the Audio Session API
   * (iOS 17+), and for older versions a looping, silent media element started in the gesture.
   */
  allowPlaybackInSilentMode() {
    if (this.silentModeHandled) return;
    this.silentModeHandled = true;
    try {
      if (navigator.audioSession) navigator.audioSession.type = 'playback';
    } catch {
      /* not supported */
    }
    if (!/iPhone|iPad|iPod/.test(navigator.userAgent) && !(navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent))) return;
    const keepAlive = new Audio(silentWavUrl());
    keepAlive.loop = true;
    keepAlive.playsInline = true;
    keepAlive.setAttribute('x-webkit-airplay', 'deny');
    keepAlive.play().catch(() => {
      this.silentModeHandled = false; // try again on the next tap
    });
    this.keepAlive = keepAlive;
  }

  buildGraph() {
    const Ctx = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!Ctx) return;
    const ctx = (this.ctx = new Ctx({ latencyHint: 'interactive' }));

    this.master = ctx.createGain();
    this.master.gain.value = 0.9 * this.volume;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -10;
    limiter.knee.value = 12;
    limiter.ratio.value = 4;
    limiter.attack.value = 0.005;
    limiter.release.value = 0.25;
    this.master.connect(limiter).connect(ctx.destination);

    this.noise = createNoiseBuffer(ctx, 2);
    this.impulse = createImpulse(ctx, 2.4);

    // Music bus: every track source connects to musicIn.
    this.musicIn = ctx.createGain();
    this.meter = ctx.createAnalyser();
    this.meter.fftSize = 512;
    this.meterData = new Float32Array(this.meter.fftSize);
    this.musicIn.connect(this.meter);
    const wow = ctx.createDelay(0.1);
    wow.delayTime.value = 0.02;
    // A modulated delay line bends pitch: deviation = 2π · rate · depth.
    for (const [rate, depth] of [
      [0.55, 0.0009], // wow, about ±0.3 %
      [0.13, 0.0016], // slow speed drift
      [6.3, 0.00003], // flutter, about ±0.1 %
    ]) {
      const lfo = ctx.createOscillator();
      lfo.frequency.value = rate;
      const amount = ctx.createGain();
      amount.gain.value = depth;
      lfo.connect(amount).connect(wow.delayTime);
      lfo.start();
    }
    const highpass = ctx.createBiquadFilter();
    highpass.type = 'highpass';
    highpass.frequency.value = 55;
    const lowpass = ctx.createBiquadFilter();
    lowpass.type = 'lowpass';
    lowpass.frequency.value = 8200;
    lowpass.Q.value = 0.4;
    const saturation = ctx.createWaveShaper();
    saturation.curve = softClipCurve(1.6);
    saturation.oversample = '2x';
    // Two paths out of the music bus: through the tape effect, or straight to the output.
    this.tapeWet = ctx.createGain();
    this.tapeWet.gain.value = this.tapeEffects ? 1 : 0;
    this.tapeDry = ctx.createGain();
    this.tapeDry.gain.value = this.tapeEffects ? 0 : 1;
    this.musicIn.connect(this.tapeWet).connect(wow).connect(highpass).connect(lowpass).connect(saturation).connect(this.master);
    this.musicIn.connect(this.tapeDry).connect(this.master);

    // Tape hiss, audible only while the tape is moving past the head.
    const hiss = ctx.createBufferSource();
    hiss.buffer = this.noise;
    hiss.loop = true;
    const hissHigh = ctx.createBiquadFilter();
    hissHigh.type = 'highpass';
    hissHigh.frequency.value = 2600;
    const hissLow = ctx.createBiquadFilter();
    hissLow.type = 'lowpass';
    hissLow.frequency.value = 10500;
    this.hissGain = ctx.createGain();
    this.hissGain.gain.value = 0;
    hiss.connect(hissHigh).connect(hissLow).connect(this.hissGain).connect(this.master);
    hiss.start();

    this.sfxBus = ctx.createGain();
    this.sfxBus.gain.value = 0.8;
    this.sfxBus.connect(this.master);

    // Shuttle: servo motor whirr plus the chattering garble of tape skimming the head.
    this.motorOsc = ctx.createOscillator();
    this.motorOsc.type = 'sawtooth';
    this.motorOsc.frequency.value = 70;
    const motorFilter = ctx.createBiquadFilter();
    motorFilter.type = 'lowpass';
    motorFilter.frequency.value = 520;
    this.motorGain = ctx.createGain();
    this.motorGain.gain.value = 0;
    this.motorOsc.connect(motorFilter).connect(this.motorGain).connect(this.sfxBus);
    this.motorOsc.start();

    const chatter = ctx.createBufferSource();
    chatter.buffer = this.noise;
    chatter.loop = true;
    this.chatterFilter = ctx.createBiquadFilter();
    this.chatterFilter.type = 'bandpass';
    this.chatterFilter.frequency.value = 2400;
    this.chatterFilter.Q.value = 3;
    const chatterLfo = ctx.createOscillator();
    chatterLfo.type = 'square';
    chatterLfo.frequency.value = 23;
    const chatterDepth = ctx.createGain();
    chatterDepth.gain.value = 800;
    chatterLfo.connect(chatterDepth).connect(this.chatterFilter.frequency);
    chatterLfo.start();
    this.chatterGain = ctx.createGain();
    this.chatterGain.gain.value = 0;
    chatter.connect(this.chatterFilter).connect(this.chatterGain).connect(this.sfxBus);
    chatter.start();
  }

  ensureMediaElement() {
    if (this.el || !this.ctx) return;
    const el = (this.el = new Audio());
    el.preload = 'auto';
    el.playsInline = true;
    this.fileGain = this.ctx.createGain();
    this.fileGain.gain.value = 0;
    this.ctx.createMediaElementSource(el).connect(this.fileGain).connect(this.musicIn);
    el.addEventListener('ended', () => this.onTrackEnded());
    el.addEventListener('error', () => {
      const session = this.session;
      if (session?.kind !== 'file') return;
      // A recording broke mid-play: finish the side on the synth instead of going silent.
      console.warn(`[mixtape] Playback failed for ${el.currentSrc}; falling back to the synth.`);
      this.setSources(session.side, []);
    });
  }

  /**
   * Start loading a recording at a position ahead of time (while the tape winds or flips):
   * it plays silently there, so the browser fetches that part of the file and playback can
   * begin at once when the tape arrives.
   */
  prepare(side, positionSec) {
    if (!this.ctx || !this.usesFiles(side)) return;
    this.ensureMediaElement();
    const el = this.el;
    const tracks = this.tracks[side];
    let index = tracks.findIndex((track) => positionSec < track.start + track.duration);
    if (index === -1) index = tracks.length - 1;
    const track = tracks[index];
    const offset = Math.min(Math.max(0, positionSec - track.start), Math.max(0, track.duration - 0.05));
    this.prerolling = true;
    this.loadTrack(track);
    el.muted = true;
    const go = () => {
      if (!this.prerolling || this.session) return;
      try {
        if (Math.abs(el.currentTime - offset) > 0.25) el.currentTime = offset;
      } catch {
        /* not seekable yet */
      }
      el.play().catch(() => {});
    };
    if (el.readyState >= 1) go();
    else el.addEventListener('loadedmetadata', go, { once: true });
  }

  /** iOS only lets a media element start inside a gesture, so wake it up during the click. */
  primeMediaElement() {
    const first = this.tracks.A[0] || this.tracks.B[0];
    if (!first || this.primed) return;
    this.ensureMediaElement();
    if (!this.el) return;
    this.primed = true;
    this.loadTrack(first);
    this.el.muted = true;
    this.el
      .play()
      .then(() => {
        if (this.session?.kind !== 'file') this.el.pause();
      })
      .catch(() => {})
      .finally(() => {
        this.el.muted = false;
      });
  }

  loadTrack(track) {
    if (this.el.dataset.url === track.url) return;
    this.el.dataset.url = track.url;
    const crossOrigin = /^https?:/i.test(track.url) && new URL(track.url).origin !== location.origin;
    if (crossOrigin) this.el.crossOrigin = 'anonymous';
    else this.el.removeAttribute('crossorigin');
    this.el.src = track.url;
  }

  // --- Transport ---------------------------------------------------------------------

  play(side, positionSec = 0) {
    this.stop({ keepHiss: true });
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    this.hissGain.gain.cancelScheduledValues(now);
    this.hissGain.gain.setTargetAtTime(this.tapeEffects ? 0.011 : 0, now, 0.08);
    if (this.usesFiles(side)) this.startFileSession(side, positionSec);
    else this.startSynthSession(side, positionSec);
  }

  stop({ keepHiss = false } = {}) {
    const session = this.session;
    this.session = null;
    if (session) session.end();
    if (this.prerolling && this.el) {
      this.prerolling = false;
      this.el.pause();
    }
    if (this.ctx && !keepHiss) {
      const now = this.ctx.currentTime;
      this.hissGain.gain.cancelScheduledValues(now);
      this.hissGain.gain.setTargetAtTime(0, now, 0.04);
    }
  }

  /** Tape position of the sounding source in seconds, or null when nothing is playing. */
  /** 0..1, set by the volume wheel. */
  /** Tape hiss, wobble and warmth on or off. Off plays the recordings exactly as mastered. */
  setTapeEffects(on) {
    this.tapeEffects = Boolean(on);
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    this.tapeWet.gain.setTargetAtTime(this.tapeEffects ? 1 : 0, now, 0.05);
    this.tapeDry.gain.setTargetAtTime(this.tapeEffects ? 0 : 1, now, 0.05);
    this.hissGain.gain.cancelScheduledValues(now);
    this.hissGain.gain.setTargetAtTime(this.tapeEffects && this.session ? 0.011 : 0, now, 0.05);
  }

  setVolume(value) {
    this.volume = Math.min(1, Math.max(0, value));
    if (this.ctx) this.master.gain.setTargetAtTime(0.9 * this.volume, this.ctx.currentTime, 0.03);
  }

  /** Rough loudness of the music right now (0..1), for things that move with it. */
  getLevel() {
    if (!this.meter || !this.session) return 0;
    this.meter.getFloatTimeDomainData(this.meterData);
    let sum = 0;
    for (let i = 0; i < this.meterData.length; i += 1) sum += this.meterData[i] ** 2;
    return Math.min(1, Math.sqrt(sum / this.meterData.length) * 4);
  }

  getPosition() {
    return this.session ? this.session.position() : null;
  }

  /** direction: 'rew' | 'ff' | null */
  shuttle(direction) {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const on = direction === 'rew' || direction === 'ff';
    this.motorGain.gain.setTargetAtTime(on ? 0.05 : 0, now, on ? 0.12 : 0.05);
    this.chatterGain.gain.setTargetAtTime(on ? 0.05 : 0, now, on ? 0.1 : 0.03);
    if (on) {
      this.motorOsc.frequency.setTargetAtTime(direction === 'ff' ? 96 : 78, now, 0.25);
      this.chatterFilter.frequency.setTargetAtTime(direction === 'ff' ? 3100 : 2100, now, 0.1);
    }
  }

  // --- Recorded audio ------------------------------------------------------------------

  startFileSession(side, positionSec) {
    this.ensureMediaElement();
    const el = this.el;
    const tracks = this.tracks[side];
    const total = this.sideDuration(side);
    const ctx = this.ctx;
    const session = {
      kind: 'file',
      side,
      index: 0,
      pending: positionSec, // reported until the element has actually seeked
      finished: false,
      position: () => {
        if (session.finished) return total + 0.01;
        if (session.pending !== null) return session.pending;
        return tracks[session.index].start + el.currentTime;
      },
      end: () => {
        el.pause();
        this.fileGain.gain.cancelScheduledValues(ctx.currentTime);
        this.fileGain.gain.setTargetAtTime(0, ctx.currentTime, 0.015);
      },
    };
    this.session = session;
    this.playTrackAt(session, positionSec);
  }

  playTrackAt(session, positionSec) {
    const el = this.el;
    const tracks = this.tracks[session.side];
    let index = tracks.findIndex((track) => positionSec < track.start + track.duration);
    if (index === -1) index = tracks.length - 1;
    const track = tracks[index];
    const offset = Math.min(Math.max(0, positionSec - track.start), Math.max(0, track.duration - 0.05));
    session.index = index;
    session.pending = positionSec;

    const begin = () => {
      if (this.session !== session) return;
      // Seek only when the playhead is really somewhere else. A seek to where it already is
      // still throws away the buffered audio, and Safari stutters as it restarts.
      if (Math.abs(el.currentTime - offset) > 0.25) {
        try {
          el.currentTime = offset;
        } catch {
          /* not seekable yet; play from where it is */
        }
      }
      session.pending = null;
      el.muted = false; // it may have been loading silently ahead of time
      this.fileGain.gain.setTargetAtTime(1, this.ctx.currentTime, 0.03);
      el.play().catch((error) => console.warn('[mixtape] Audio playback was blocked.', error));
    };
    this.loadTrack(track);
    if (el.readyState >= 1) begin();
    else el.addEventListener('loadedmetadata', begin, { once: true });
  }

  onTrackEnded() {
    const session = this.session;
    if (session?.kind !== 'file') return;
    const tracks = this.tracks[session.side];
    if (session.index < tracks.length - 1) this.playTrackAt(session, tracks[session.index + 1].start);
    else session.finished = true;
  }

  // --- Procedural synth ----------------------------------------------------------------

  startSynthSession(side, positionSec) {
    const ctx = this.ctx;
    const song = SYNTH_SIDES[side];
    const stepDur = 60 / song.bpm / 4; // one sixteenth note
    const duration = this.synthDurations[side];
    const startTime = ctx.currentTime + 0.06;

    const out = ctx.createGain();
    out.gain.setValueAtTime(0, ctx.currentTime);
    out.gain.linearRampToValueAtTime(1, startTime + 0.12);
    out.connect(this.musicIn);

    const reverb = ctx.createConvolver();
    reverb.buffer = this.impulse;
    const reverbSend = ctx.createGain();
    reverbSend.gain.value = 0.5;
    reverbSend.connect(reverb).connect(out);

    const echo = ctx.createDelay(1.5);
    echo.delayTime.value = stepDur * 3;
    const feedback = ctx.createGain();
    feedback.gain.value = 0.36;
    const echoTone = ctx.createBiquadFilter();
    echoTone.type = 'lowpass';
    echoTone.frequency.value = 2400;
    const echoSend = ctx.createGain();
    echoSend.gain.value = 0.42;
    echoSend.connect(echo).connect(echoTone).connect(feedback).connect(echo);
    echoTone.connect(out);
    echoTone.connect(reverbSend);

    const voices = new Voices(ctx, this.noise, { dry: out, reverb: reverbSend, echo: echoSend });
    const timeOfStep = (step) => startTime + step * stepDur - positionSec;
    const lastStep = Math.floor((duration - 0.01) / stepDur);
    let nextStep = Math.ceil(positionSec / stepDur - 1e-6);
    const lastBar = Math.floor(lastStep / 16);

    // Starting mid-bar: sound the current chord right away so the pad is never missing.
    if (nextStep % 16 !== 0 && nextStep <= lastStep) {
      const bar = Math.floor(positionSec / stepDur / 16);
      const chord = song.chords[bar % song.chords.length];
      voices.pad(startTime, chord.notes, timeOfStep((bar + 1) * 16) - startTime);
    }

    const scheduleStep = (step, time) => {
      const bar = Math.floor(step / 16);
      const beat = step % 16;
      const chord = song.chords[bar % song.chords.length];
      const barsLeft = lastBar - bar;
      const section = Math.floor(bar / 8) % 4; // 8-bar sections cycle through four moods
      const outro = barsLeft < 2;
      const breakdown = section === 3 && bar % 8 >= 4;
      const withArp = bar >= 2 && !outro;
      const withRhythm = bar >= 4 && !breakdown && barsLeft >= 2;

      if (beat === 0) voices.pad(time, chord.notes, stepDur * 16);
      if (beat % 4 === 0 && !outro) voices.sleigh(time, beat === 0 ? 0.035 : 0.022);

      if (withArp && beat % 2 === 0) {
        const tone = chord.notes[song.arpPattern[(beat / 2 + (section === 2 ? 1 : 0)) % song.arpPattern.length]];
        voices.pluck(time, midiToHz(tone + 12), song.arpWave);
      }
      if (withRhythm) {
        if (song.bassSteps.includes(beat)) voices.bass(time, midiToHz(chord.bass), stepDur * 3);
        if (song.kickSteps.includes(beat)) voices.kick(time);
        if (song.snareSteps.includes(beat)) voices.snare(time);
        if (beat % 4 === 2) voices.hat(time, 0.03 + 0.02 * hash(step, 7));
      }
      // Bell melody: a sparse, deterministic phrase on off-beats.
      if (bar >= 4 && !outro && beat % 2 === 0 && hash(step, 11 + side.charCodeAt(0)) < song.bellChance * (beat % 4 === 0 ? 0.55 : 0.3)) {
        const degree = Math.floor(hash(step, 29) * song.scale.length);
        voices.bell(time, midiToHz(song.scale[degree] + 12));
      }
    };

    const session = {
      kind: 'synth',
      side,
      position: () => Math.max(positionSec, positionSec + (ctx.currentTime - startTime)),
      schedule: () => {
        if (this.session !== session) return;
        // Background tabs only get a timer tick about once a second, so look further ahead.
        const horizon = ctx.currentTime + (document.hidden ? 2.5 : 0.45);
        while (nextStep <= lastStep && timeOfStep(nextStep) < horizon) {
          scheduleStep(nextStep, Math.max(timeOfStep(nextStep), ctx.currentTime));
          nextStep += 1;
        }
      },
      end: () => {
        clearInterval(timer);
        const now = ctx.currentTime;
        out.gain.cancelScheduledValues(now);
        out.gain.setTargetAtTime(0, now, 0.012);
        // Notes already queued are silenced by the gain; drop the nodes once they ring out.
        setTimeout(() => {
          out.disconnect();
          reverb.disconnect();
          echoTone.disconnect();
        }, 400);
      },
    };
    const timer = setInterval(session.schedule, 60);
    this.session = session;
    session.schedule();
  }

  // --- Mechanical foley ------------------------------------------------------------------

  sfx(name) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const t = this.ctx.currentTime + 0.005;
    switch (name) {
      case 'key':
        this.click(t, 2600, 0.22, 0.02);
        this.thunk(t, 150, 0.3, 0.06);
        break;
      case 'keyUp':
        this.click(t, 3400, 0.12, 0.015);
        break;
      case 'doorOpen':
        this.click(t, 1900, 0.3, 0.03);
        this.thunk(t + 0.02, 120, 0.4, 0.12);
        this.spring(t + 0.03, 520, 260, 0.1);
        break;
      case 'doorClose':
        this.thunk(t, 95, 0.55, 0.11);
        this.click(t + 0.01, 1500, 0.3, 0.03);
        this.click(t + 0.07, 3000, 0.2, 0.02);
        break;
      case 'cassetteIn':
        this.click(t, 1200, 0.2, 0.04);
        this.click(t + 0.09, 2100, 0.14, 0.03);
        this.thunk(t + 0.16, 180, 0.3, 0.07);
        break;
      case 'cassetteOut':
        this.thunk(t, 200, 0.26, 0.06);
        this.click(t + 0.05, 1700, 0.16, 0.03);
        break;
      case 'stop':
        this.thunk(t, 85, 0.6, 0.14);
        this.click(t + 0.015, 2200, 0.28, 0.03);
        break;
      default:
        break;
    }
  }

  click(time, frequency, gain, decay) {
    const ctx = this.ctx;
    const source = ctx.createBufferSource();
    source.buffer = this.noise;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = frequency;
    filter.Q.value = 1.2;
    const amp = ctx.createGain();
    amp.gain.setValueAtTime(gain, time);
    amp.gain.exponentialRampToValueAtTime(0.0001, time + decay);
    source.connect(filter).connect(amp).connect(this.sfxBus);
    source.start(time, Math.random());
    source.stop(time + decay + 0.02);
  }

  thunk(time, frequency, gain, decay) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    osc.frequency.setValueAtTime(frequency * 1.6, time);
    osc.frequency.exponentialRampToValueAtTime(frequency, time + decay * 0.5);
    const amp = ctx.createGain();
    amp.gain.setValueAtTime(gain, time);
    amp.gain.exponentialRampToValueAtTime(0.0001, time + decay);
    osc.connect(amp).connect(this.sfxBus);
    osc.start(time);
    osc.stop(time + decay + 0.02);
  }

  spring(time, from, to, decay) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(from, time);
    osc.frequency.exponentialRampToValueAtTime(to, time + decay);
    const amp = ctx.createGain();
    amp.gain.setValueAtTime(0.08, time);
    amp.gain.exponentialRampToValueAtTime(0.0001, time + decay);
    osc.connect(amp).connect(this.sfxBus);
    osc.start(time);
    osc.stop(time + decay + 0.02);
  }
}

// --- Synth voices ----------------------------------------------------------------------------

class Voices {
  constructor(ctx, noise, sends) {
    this.ctx = ctx;
    this.noise = noise;
    this.sends = sends;
  }

  route(node, { dry = 1, reverb = 0, echo = 0 }) {
    if (dry) node.connect(this.sends.dry);
    if (reverb) node.connect(this.gain(reverb)).connect(this.sends.reverb);
    if (echo) node.connect(this.gain(echo)).connect(this.sends.echo);
  }

  gain(value) {
    const node = this.ctx.createGain();
    node.gain.value = value;
    return node;
  }

  noiseSource(time, length) {
    const source = this.ctx.createBufferSource();
    source.buffer = this.noise;
    source.start(time, Math.random() * 1.5);
    source.stop(time + length);
    return source;
  }

  pad(time, notes, length) {
    const ctx = this.ctx;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.value = 0.8;
    filter.frequency.setValueAtTime(520, time);
    filter.frequency.linearRampToValueAtTime(1500, time + length * 0.6);
    filter.frequency.linearRampToValueAtTime(700, time + length + 1.2);
    const amp = ctx.createGain();
    const attack = Math.min(0.7, length * 0.4);
    amp.gain.setValueAtTime(0, time);
    amp.gain.linearRampToValueAtTime(0.05, time + attack);
    amp.gain.setValueAtTime(0.05, time + length);
    amp.gain.linearRampToValueAtTime(0, time + length + 1.4);
    for (const note of notes) {
      for (const detune of [-8, 7]) {
        const osc = ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.value = midiToHz(note);
        osc.detune.value = detune;
        osc.connect(filter);
        osc.start(time);
        osc.stop(time + length + 1.5);
      }
    }
    filter.connect(amp);
    this.route(amp, { dry: 1, reverb: 0.7 });
  }

  pluck(time, frequency, wave) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    osc.type = wave;
    osc.frequency.value = frequency;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(2600, time);
    filter.frequency.exponentialRampToValueAtTime(700, time + 0.3);
    const amp = ctx.createGain();
    const level = wave === 'square' ? 0.03 : 0.07;
    amp.gain.setValueAtTime(0, time);
    amp.gain.linearRampToValueAtTime(level, time + 0.006);
    amp.gain.exponentialRampToValueAtTime(0.0001, time + 0.34);
    osc.connect(filter).connect(amp);
    osc.start(time);
    osc.stop(time + 0.38);
    this.route(amp, { dry: 1, reverb: 0.3, echo: 0.8 });
  }

  bass(time, frequency, length) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.value = frequency;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 420;
    const amp = ctx.createGain();
    amp.gain.setValueAtTime(0, time);
    amp.gain.linearRampToValueAtTime(0.22, time + 0.012);
    amp.gain.exponentialRampToValueAtTime(0.0001, time + length);
    osc.connect(filter).connect(amp);
    osc.start(time);
    osc.stop(time + length + 0.05);
    this.route(amp, { dry: 1 });
  }

  kick(time) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    osc.frequency.setValueAtTime(125, time);
    osc.frequency.exponentialRampToValueAtTime(44, time + 0.13);
    const amp = ctx.createGain();
    amp.gain.setValueAtTime(0.42, time);
    amp.gain.exponentialRampToValueAtTime(0.0001, time + 0.26);
    osc.connect(amp);
    osc.start(time);
    osc.stop(time + 0.3);
    this.route(amp, { dry: 1 });
  }

  snare(time) {
    const ctx = this.ctx;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 1700;
    filter.Q.value = 0.7;
    const amp = ctx.createGain();
    amp.gain.setValueAtTime(0.13, time);
    amp.gain.exponentialRampToValueAtTime(0.0001, time + 0.2);
    this.noiseSource(time, 0.22).connect(filter).connect(amp);
    this.route(amp, { dry: 1, reverb: 0.5 });
  }

  hat(time, level) {
    const ctx = this.ctx;
    const filter = ctx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.value = 7200;
    const amp = ctx.createGain();
    amp.gain.setValueAtTime(level, time);
    amp.gain.exponentialRampToValueAtTime(0.0001, time + 0.045);
    this.noiseSource(time, 0.06).connect(filter).connect(amp);
    this.route(amp, { dry: 1 });
  }

  /** Sleigh bells: three quick, bright shakes. */
  sleigh(time, level) {
    const ctx = this.ctx;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 7800;
    filter.Q.value = 5;
    const amp = ctx.createGain();
    amp.gain.setValueAtTime(0, time);
    for (let shake = 0; shake < 3; shake += 1) {
      const at = time + shake * 0.028;
      amp.gain.setValueAtTime(level * (1 - shake * 0.25), at);
      amp.gain.exponentialRampToValueAtTime(0.0001, at + 0.024);
    }
    this.noiseSource(time, 0.14).connect(filter).connect(amp);
    this.route(amp, { dry: 1, reverb: 0.4 });
  }

  bell(time, frequency) {
    const ctx = this.ctx;
    const amp = ctx.createGain();
    amp.gain.setValueAtTime(0, time);
    amp.gain.linearRampToValueAtTime(0.045, time + 0.004);
    amp.gain.exponentialRampToValueAtTime(0.0001, time + 1.5);
    for (const [ratio, level] of [
      [1, 1],
      [2.76, 0.3],
      [5.4, 0.1],
    ]) {
      const osc = ctx.createOscillator();
      osc.frequency.value = frequency * ratio;
      osc.connect(this.gain(level)).connect(amp);
      osc.start(time);
      osc.stop(time + 1.6);
    }
    this.route(amp, { dry: 1, reverb: 0.9, echo: 0.35 });
  }
}

// --- Helpers ---------------------------------------------------------------------------------

const durationCache = new Map();

/** Reads a file's length once per URL (the same file may appear on both sides). */
function probeDuration(url) {
  if (!durationCache.has(url)) {
    const pending = readDuration(url);
    durationCache.set(url, pending);
    pending.catch(() => durationCache.delete(url)); // allow a retry once the file exists
  }
  return durationCache.get(url);
}

function readDuration(url) {
  return new Promise((resolve, reject) => {
    const probe = new Audio();
    probe.preload = 'metadata';
    const done = (fn, value) => {
      clearTimeout(timeout);
      // Abort the probe's download so it cannot hold up the real playback request.
      probe.removeAttribute('src');
      probe.load();
      fn(value);
    };
    const timeout = setTimeout(() => done(reject, new Error(`Could not read the length of ${url}`)), 20000);
    // Some servers only reveal the length after a little data has arrived, so keep
    // listening on durationchange instead of giving up at the first metadata event.
    const onDuration = () => {
      if (Number.isFinite(probe.duration) && probe.duration > 0) done(resolve, probe.duration);
    };
    probe.addEventListener('loadedmetadata', onDuration);
    probe.addEventListener('durationchange', onDuration);
    probe.addEventListener('error', () => done(reject, new Error(`Could not load ${url}`)));
    probe.src = url;
  });
}

/** A one-second silent WAV, built in memory. */
function silentWavUrl() {
  const sampleRate = 8000;
  const bytes = new Uint8Array(44 + sampleRate);
  const view = new DataView(bytes.buffer);
  const text = (offset, value) => [...value].forEach((char, i) => view.setUint8(offset + i, char.charCodeAt(0)));
  text(0, 'RIFF');
  view.setUint32(4, 36 + sampleRate, true);
  text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true); // 8-bit
  text(36, 'data');
  view.setUint32(40, sampleRate, true);
  bytes.fill(128, 44); // 8-bit silence
  return URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
}

function createNoiseBuffer(ctx, seconds) {
  const buffer = ctx.createBuffer(1, Math.floor(ctx.sampleRate * seconds), ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i += 1) data[i] = Math.random() * 2 - 1;
  return buffer;
}

function createImpulse(ctx, seconds) {
  const length = Math.floor(ctx.sampleRate * seconds);
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let channel = 0; channel < 2; channel += 1) {
    const data = buffer.getChannelData(channel);
    for (let i = 0; i < length; i += 1) {
      data[i] = (Math.random() * 2 - 1) * (1 - i / length) ** 3;
    }
  }
  return buffer;
}

function softClipCurve(drive) {
  const samples = 1024;
  const curve = new Float32Array(samples);
  const norm = Math.tanh(drive);
  for (let i = 0; i < samples; i += 1) {
    const x = (i / (samples - 1)) * 2 - 1;
    curve[i] = Math.tanh(x * drive) / norm;
  }
  return curve;
}
