/**
 * Procedural soundscape of Praia do Norte, synthesised with the Web Audio API (no audio
 * files): breaking waves, the roar of the whitewater, the open sea, wind, gulls by day and
 * crickets on summer nights.
 *
 * This module only makes sounds. What to play, where and how loud is decided each frame by
 * components/Soundscape.tsx from the simulated swell, the weather and the camera.
 */

let sharedContext: AudioContext | null = null;

/** The page's one AudioContext, created on first use */
export function audioContext(): AudioContext {
  if (!sharedContext) {
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    sharedContext = new Ctor();
  }
  return sharedContext;
}

/**
 * Browsers (Safari above all) only start audio from inside a user gesture: call this from
 * the click that turns the sound on, before React re-renders.
 */
export function unlockAudio() {
  try {
    const ctx = audioContext();
    if (ctx.state !== 'running') void ctx.resume();
  } catch {
    // No Web Audio: the soundscape stays silent
  }
}

function noiseBuffer(ctx: AudioContext, seconds: number, color: 'white' | 'pink' | 'brown') {
  const length = Math.floor(ctx.sampleRate * seconds);
  // A little more is generated than kept: the extra tail is crossfaded into the head, so
  // that the last sample runs on into the first one and the loop has no seam to click on
  const fade = Math.floor(ctx.sampleRate * 0.1);
  const raw = new Float32Array(length + fade);
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    // Paul Kellet's pink filter, and integrated (leaky) white noise for brown
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, last = 0;
    let mean = 0;
    for (let i = 0; i < raw.length; i++) {
      const white = Math.random() * 2 - 1;
      if (color === 'white') {
        raw[i] = white * 0.5;
      } else if (color === 'pink') {
        b0 = 0.99886 * b0 + white * 0.0555179;
        b1 = 0.99332 * b1 + white * 0.0750759;
        b2 = 0.969 * b2 + white * 0.153852;
        b3 = 0.8665 * b3 + white * 0.3104856;
        b4 = 0.55 * b4 + white * 0.5329522;
        b5 = -0.7616 * b5 - white * 0.016898;
        raw[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
        b6 = white * 0.115926;
      } else {
        last = (last + 0.02 * white) / 1.02;
        raw[i] = last * 3.5;
      }
      mean += raw[i];
    }
    // No DC offset: it would thump whenever a bed's gain moves
    mean /= raw.length;
    const data = buffer.getChannelData(ch);
    let peak = 0;
    for (let i = 0; i < length; i++) {
      // Equal-power crossfade of the tail into the head
      const t = i < fade ? i / fade : 1;
      const head = raw[i] - mean;
      const tail = i < fade ? raw[length + i] - mean : 0;
      data[i] = head * Math.sin((t * Math.PI) / 2) + tail * Math.cos((t * Math.PI) / 2);
      peak = Math.max(peak, Math.abs(data[i]));
    }
    // Fixed peak per colour, whatever the random draw
    const target = { white: 0.5, pink: 0.55, brown: 0.75 }[color];
    for (let i = 0; i < length; i++) data[i] *= target / peak;
  }
  return buffer;
}

/** A looping noise bed through a filter chain into a panned gain */
interface Bed {
  source: AudioBufferSourceNode;
  filter: BiquadFilterNode;
  gain: GainNode;
  pan: StereoPannerNode;
}

/** Smoothing time constant of continuous parameters, seconds */
const GLIDE = 0.25;

export interface CrashSound {
  /** Breaking height of the wave, metres */
  height: number;
  /** Distance from the listener, metres */
  distance: number;
  /** -1 left .. 1 right */
  pan: number;
}

export interface AmbientState {
  /** Whitewater roar from the surf zone: 0..1 level, pan and mean distance in metres */
  roar: number;
  roarPan: number;
  roarDistance: number;
  /** Open sea around the listener: swell sloshing (0..1) and whitecap hiss (0..1) */
  sea: number;
  whitecaps: number;
  /** Wind at the listener: 0..1 strength and 0..1 gust */
  wind: number;
  gust: number;
  windPan: number;
  /** Rates of gull calls per minute and loudness of crickets (0..1) */
  gulls: number;
  crickets: number;
}

const MAX_CRASHES = 16;
/** Seconds between crash sounds; crashes in between join the next one */
const MIN_CRASH_GAP = 0.15;
/** Peak gain of one crash sound, leaving headroom for the beds under it */
const MAX_CRASH_LEVEL = 0.5;

/** Peak gain of a crash before capping: bigger and nearer is louder */
function crashLevel({ height, distance }: CrashSound) {
  return Math.pow(Math.min(1, height / 9), 0.7) * attenuation(distance) * 1.6;
}

export class SoundscapeEngine {
  private ctx: AudioContext;
  private master: GainNode;
  private compressor: DynamicsCompressorNode;
  private rumbleCut: BiquadFilterNode;
  private limiter: DynamicsCompressorNode;
  private clipper: WaveShaperNode;
  /** Crashes heard in the same moment, played as one (a long wall closing out) */
  private pending: CrashSound[] = [];
  private lastCrash = 0;
  private white: AudioBuffer;
  private roar: Bed;
  private roarLow: Bed;
  private sea: Bed;
  private hiss: Bed;
  private wind: Bed;
  private whistle: Bed;
  private crashes = 0;
  private crickets = [
    { next: 0, pan: -0.6, pitch: 4400 },
    { next: 0, pan: 0.5, pitch: 4750 },
    { next: 0, pan: 0.1, pitch: 4200 },
  ];
  private disposed = false;

  constructor(ctx: AudioContext) {
    this.ctx = ctx;
    this.white = noiseBuffer(ctx, 4, 'white');
    const pink = noiseBuffer(ctx, 5, 'pink');
    const brown = noiseBuffer(ctx, 6, 'brown');

    this.compressor = ctx.createDynamicsCompressor();
    this.compressor.threshold.value = -18;
    this.compressor.knee.value = 12;
    this.compressor.ratio.value = 4;
    this.compressor.attack.value = 0.01;
    this.compressor.release.value = 0.4;
    // Catches the peaks the compressor lets through...
    this.limiter = ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -6;
    this.limiter.knee.value = 0;
    this.limiter.ratio.value = 20;
    this.limiter.attack.value = 0.001;
    this.limiter.release.value = 0.15;
    // ...and whatever still gets past it is rounded off instead of clipped hard
    this.clipper = ctx.createWaveShaper();
    this.clipper.curve = softClipCurve();
    this.clipper.oversample = '2x';
    // Deep noise is mostly energy below 40 Hz: inaudible, but it eats headroom and makes
    // small speakers flap and distort. Cut before the dynamics, so it cannot pump them either.
    this.rumbleCut = ctx.createBiquadFilter();
    this.rumbleCut.type = 'highpass';
    this.rumbleCut.frequency.value = 40;
    this.rumbleCut.Q.value = 0.7;
    this.master = ctx.createGain();
    this.master.gain.value = 0;
    this.master.connect(this.rumbleCut).connect(this.compressor).connect(this.limiter).connect(this.clipper).connect(ctx.destination);

    // Whitewater: broadband rush, plus its low rumble
    this.roar = this.bed(pink, 'lowpass', 2500, 0.5);
    this.roarLow = this.bed(brown, 'lowpass', 220, 0.7);
    // Open sea: slow slosh of the swell, and the hiss of whitecaps in the wind
    this.sea = this.bed(brown, 'lowpass', 500, 0.6);
    this.hiss = this.bed(this.white, 'highpass', 3500, 0.5);
    // Wind: a wandering band of noise, and a whistle in strong wind
    this.wind = this.bed(pink, 'bandpass', 500, 0.8);
    this.whistle = this.bed(this.white, 'bandpass', 900, 28);
  }

  private bed(buffer: AudioBuffer, type: BiquadFilterType, frequency: number, q: number): Bed {
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    const filter = this.ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = frequency;
    filter.Q.value = q;
    const gain = this.ctx.createGain();
    gain.gain.value = 0;
    const pan = this.ctx.createStereoPanner();
    source.connect(filter).connect(gain).connect(pan).connect(this.master);
    // Random offsets, so that beds sharing a buffer do not play in step
    source.start(0, Math.random() * buffer.duration);
    return { source, filter, gain, pan };
  }

  private glide(param: AudioParam, value: number, time = GLIDE) {
    param.setTargetAtTime(value, this.ctx.currentTime, time);
  }

  setVolume(volume: number) {
    this.glide(this.master.gain, volume * volume * 0.9, 0.3);
  }

  /** Continuous layers, called every frame */
  update(state: AmbientState, dt: number) {
    if (this.disposed) return;
    const { ctx } = this;

    // Distant whitewater loses its highs to the air first
    const air = airCutoff(state.roarDistance);
    this.glide(this.roar.gain.gain, 0.45 * state.roar);
    this.glide(this.roar.filter.frequency, Math.min(2500, air));
    this.glide(this.roar.pan.pan, state.roarPan * 0.7);
    this.glide(this.roarLow.gain.gain, 0.45 * state.roar);
    this.glide(this.roarLow.pan.pan, state.roarPan * 0.4);

    this.glide(this.sea.gain.gain, 0.3 * state.sea, 0.8);
    this.glide(this.sea.filter.frequency, 250 + 450 * state.sea, 0.8);
    this.glide(this.hiss.gain.gain, 0.07 * state.whitecaps, 0.6);

    this.glide(this.wind.gain.gain, 0.35 * state.wind * (0.45 + 0.55 * state.gust), 0.15);
    this.glide(this.wind.filter.frequency, 280 + 900 * state.wind * (0.4 + 0.6 * state.gust), 0.2);
    this.glide(this.wind.pan.pan, state.windPan * 0.5, 0.5);
    const whistle = Math.max(0, state.wind - 0.45) * state.gust * state.gust;
    this.glide(this.whistle.gain.gain, 0.12 * whistle, 0.2);
    this.glide(this.whistle.filter.frequency, 650 + 700 * state.gust, 0.3);
    this.glide(this.whistle.pan.pan, state.windPan * 0.6, 0.5);

    this.flushCrashes();

    // Gulls come and go as a Poisson process
    if (state.gulls > 0 && Math.random() < (state.gulls / 60) * dt) this.gull();

    // Each cricket chirps on its own beat
    for (const cricket of this.crickets) {
      if (state.crickets <= 0.02) {
        cricket.next = 0;
        continue;
      }
      if (cricket.next < ctx.currentTime) cricket.next = ctx.currentTime + Math.random();
      if (cricket.next - ctx.currentTime < 0.2) {
        this.chirp(cricket.next, cricket.pitch, cricket.pan, state.crickets);
        cricket.next += 0.65 + Math.random() * 0.5;
      }
    }
  }

  /** One wave breaking, heard after the sound has travelled from it */
  crash(sound: CrashSound) {
    if (!this.disposed) this.pending.push(sound);
  }

  /**
   * Crashes that arrive together are played as one, as loud as their summed energy: a
   * wall closing out along the beach is one roar, not twenty sounds stacking past full scale.
   */
  private flushCrashes() {
    if (this.pending.length === 0 || this.ctx.currentTime - this.lastCrash < MIN_CRASH_GAP) return;
    let energy = 0;
    let pan = 0;
    let loudest = this.pending[0];
    let loudestLevel = 0;
    for (const sound of this.pending) {
      const level = crashLevel(sound);
      energy += level * level;
      pan += level * level * sound.pan;
      if (level > loudestLevel) {
        loudestLevel = level;
        loudest = sound;
      }
    }
    this.pending.length = 0;
    if (energy <= 0) return;
    this.lastCrash = this.ctx.currentTime;
    this.playCrash(loudest.height, loudest.distance, pan / energy, Math.min(MAX_CRASH_LEVEL, Math.sqrt(energy)));
  }

  /** The crash, the fizz of the foam and, for big ones, the thump */
  private playCrash(height: number, distance: number, pan: number, level: number) {
    if (this.crashes >= MAX_CRASHES || level < 0.004) return;
    const { ctx } = this;
    // Sound travels at 343 m/s: a wave seen breaking 700 m off is heard two seconds later
    const t0 = ctx.currentTime + distance / 343;
    const size = Math.min(1, height / 12);
    const attack = 0.12 + 0.5 * size;
    const decay = 1.6 + 5 * size;
    const air = airCutoff(distance);

    const source = ctx.createBufferSource();
    source.buffer = this.white;
    source.loop = true;
    const panner = ctx.createStereoPanner();
    panner.pan.value = pan;
    panner.connect(this.master);

    // Body of the crash: bright as the lip hits, darkening as it turns to whitewater
    const body = ctx.createBiquadFilter();
    body.type = 'lowpass';
    body.Q.value = 0.6;
    body.frequency.setValueAtTime(Math.min(air, 1800 + 2500 * size), t0);
    body.frequency.exponentialRampToValueAtTime(Math.max(120, Math.min(air, 450)), t0 + attack + decay);
    const bodyGain = silentGain(ctx);
    envelope(bodyGain.gain, t0, attack, decay, level);
    source.connect(body).connect(bodyGain).connect(panner);

    // Fizz of the foam, drawn out behind it
    const fizz = ctx.createBiquadFilter();
    fizz.type = 'highpass';
    fizz.frequency.value = 2800;
    const fizzGain = silentGain(ctx);
    envelope(fizzGain.gain, t0 + attack * 0.6, attack + 0.3, decay * 1.3, level * 0.3 * Math.min(1, air / 6000));
    source.connect(fizz).connect(fizzGain).connect(panner);

    const end = t0 + attack + decay * 1.6 + 0.6;
    source.start(t0, Math.random() * (this.white.duration - 0.1));
    source.stop(end);
    this.crashes++;
    const nodes: AudioNode[] = [source, body, bodyGain, fizz, fizzGain, panner];

    // The ground shakes on big days: tons of water landing in one go
    if (height > 3) {
      const thump = ctx.createOscillator();
      thump.type = 'sine';
      thump.frequency.setValueAtTime(72 - 10 * size, t0 + attack * 0.6);
      thump.frequency.exponentialRampToValueAtTime(42, t0 + attack + 1.6);
      const thumpGain = silentGain(ctx);
      envelope(thumpGain.gain, t0 + attack * 0.6, 0.18, 0.6 + 1.2 * size, level * 0.6 * Math.min(1, (height - 3) / 7));
      thump.connect(thumpGain).connect(panner);
      thump.start(t0 + attack * 0.6);
      thump.stop(end);
      nodes.push(thump, thumpGain);
    }

    source.onended = () => {
      this.crashes--;
      for (const node of nodes) node.disconnect();
    };
  }

  /** A gull flying past: two to four "kyow" calls */
  private gull() {
    const { ctx } = this;
    const distance = 40 + Math.random() * 300;
    const level = 0.5 * attenuation(distance);
    const pan = Math.random() * 1.6 - 0.8;
    const pitch = 1250 + Math.random() * 500;
    const calls = 2 + Math.floor(Math.random() * 3);
    let t = ctx.currentTime + 0.05;
    for (let i = 0; i < calls; i++) {
      const length = 0.22 + Math.random() * 0.18;
      this.gullCall(t, length, pitch * (1 + (Math.random() - 0.5) * 0.08), level * (0.7 + 0.3 * Math.random()), pan);
      t += length + 0.08 + Math.random() * 0.25;
    }
  }

  private gullCall(t: number, length: number, pitch: number, level: number, pan: number) {
    const { ctx } = this;
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(pitch * 0.7, t);
    osc.frequency.linearRampToValueAtTime(pitch, t + length * 0.2);
    osc.frequency.exponentialRampToValueAtTime(pitch * 0.55, t + length);
    // Raspy throat: a fast warble on the pitch
    const warble = ctx.createOscillator();
    warble.frequency.value = 28 + Math.random() * 10;
    const warbleDepth = ctx.createGain();
    warbleDepth.gain.value = pitch * 0.04;
    warble.connect(warbleDepth).connect(osc.frequency);

    const formant = ctx.createBiquadFilter();
    formant.type = 'bandpass';
    formant.frequency.value = pitch * 1.6;
    formant.Q.value = 1.8;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(level, t + 0.05);
    gain.gain.setValueAtTime(level, t + length * 0.5);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + length);
    const panner = ctx.createStereoPanner();
    panner.pan.value = pan;
    osc.connect(formant).connect(gain).connect(panner).connect(this.master);
    osc.start(t);
    warble.start(t);
    osc.stop(t + length + 0.05);
    warble.stop(t + length + 0.05);
    osc.onended = () => {
      for (const node of [osc, warble, warbleDepth, formant, gain, panner]) node.disconnect();
    };
  }

  /** A cricket chirp: three quick pulses of one high tone */
  private chirp(t: number, pitch: number, pan: number, level: number) {
    const { ctx } = this;
    const osc = ctx.createOscillator();
    osc.frequency.value = pitch;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, t);
    for (let p = 0; p < 3; p++) {
      const start = t + p * 0.045;
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(0.025 * level, start + 0.008);
      gain.gain.linearRampToValueAtTime(0, start + 0.03);
    }
    const panner = ctx.createStereoPanner();
    panner.pan.value = pan;
    osc.connect(gain).connect(panner).connect(this.master);
    osc.start(t);
    osc.stop(t + 0.16);
    osc.onended = () => {
      for (const node of [osc, gain, panner]) node.disconnect();
    };
  }

  /** Fades out and releases every node */
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    const { ctx } = this;
    this.master.gain.cancelScheduledValues(ctx.currentTime);
    this.master.gain.setTargetAtTime(0, ctx.currentTime, 0.1);
    window.setTimeout(() => {
      for (const bed of [this.roar, this.roarLow, this.sea, this.hiss, this.wind, this.whistle]) {
        bed.source.stop();
        bed.source.disconnect();
      }
      this.master.disconnect();
      this.rumbleCut.disconnect();
      this.compressor.disconnect();
      this.limiter.disconnect();
      this.clipper.disconnect();
    }, 600);
  }
}

/** Gain of a source at this distance, 1 close up (inverse distance past ~120 m) */
export function attenuation(distance: number) {
  return 120 / (120 + distance);
}

/** Air absorbs high frequencies over distance: low-pass cutoff in Hz */
export function airCutoff(distance: number) {
  return Math.max(350, 14000 * Math.exp(-distance / 450));
}

/** tanh, reaching ±0.9 (headroom for the oversampling filter): transparent at low levels, rounding the loudest peaks */
function softClipCurve() {
  const n = 2048;
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    curve[i] = (0.9 * Math.tanh(1.5 * x)) / Math.tanh(1.5);
  }
  return curve;
}

/**
 * A gain that starts silent. A GainNode starts at 1, full level, until its first scheduled
 * value: a sound started before its envelope would blast out at full level and then cut off.
 */
function silentGain(ctx: BaseAudioContext) {
  const gain = ctx.createGain();
  gain.gain.value = 0;
  return gain;
}

function envelope(param: AudioParam, t0: number, attack: number, decay: number, peak: number) {
  // Linear rise: an exponential one crams most of it into its last milliseconds, a knock
  param.setValueAtTime(0, t0);
  param.linearRampToValueAtTime(Math.max(0.0002, peak), t0 + attack);
  param.exponentialRampToValueAtTime(0.0001, t0 + attack + decay);
  param.setValueAtTime(0, t0 + attack + decay);
}
