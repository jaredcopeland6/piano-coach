// The listening brain. Pure code (no browser APIs) so it runs the same in
// the AudioWorklet on the phone and in the automated tests.
//
// It does NOT try to work out everything you're playing. It answers one
// question: "were the notes I'm waiting for just played?"
//
// Every hop (~10.7 ms at 48 kHz) it:
//  1. takes an FFT of the last ~85 ms of sound;
//  2. for each of the 88 keys, measures how far above the background noise
//     that key's overtones are (fundamental + up to 6 harmonics, allowing for
//     your piano's tuning and the slight stretch of piano overtones);
//  3. marks a "strike" when a key's odd overtones jump suddenly. A note held
//     on the pedal doesn't jump, so it can't be mistaken for a new press;
//  4. if strikes cover every note it's waiting for, within a short window,
//     and none of them is just an overtone of a lower note struck at the same
//     moment (the octave-below mistake), it reports a match.

import FFT from 'fft.js';
import { PitchDetector } from 'pitchy';

export const LOW_PITCH = 21;
export const HIGH_PITCH = 108;
const NP = HIGH_PITCH - LOW_PITCH + 1;
const K = 6; // harmonics per note
const HIST = 32; // frames of history (~340 ms)
const RISE_LOOKBACK = 12; // frames (~130 ms)

export interface DetectorConfig {
  /** Your piano's offset from A440, in cents (+ = sharp). */
  tuningCents: number;
  /** Extra sensitivity per octave (index 0 = A0–B0 … 8 = C8), in dB. */
  octaveGainDb: number[];
  /** How far above the background a note must be to count as sounding, dB. */
  presentDb: number;
  /** How sudden a jump counts as a new key press, dB. */
  riseDb: number;
  /** Notes of a chord must all arrive within this many seconds of each other
   * (generous by default: in WAIT mode there's no hurry, and hands are rarely
   * exactly together). */
  chordWindowSec: number;
  /** Notes below this pitch are assumed, not listened for (0 = off). */
  assumeBelow: number;
}

export const DEFAULT_CONFIG: DetectorConfig = {
  tuningCents: 0,
  octaveGainDb: [6, 6, 3, 0, 0, 0, 0, 0, 0],
  presentDb: 10,
  riseDb: 6,
  chordWindowSec: 0.6,
  assumeBelow: 0,
};

export interface Expectation {
  id: number;
  pitches: number[];
  /** Clock time from which a press counts (shortly before is allowed too). */
  since: number;
}

export type AnalyzerEvent =
  | { type: 'match'; id: number; pitches: number[]; time: number; firstStrike: number }
  /** Some notes of the chord have been heard (not all yet). */
  | { type: 'progress'; id: number; got: number[] }
  | { type: 'strike'; pitch: number; time: number; rise: number; level: number }
  | { type: 'onset'; time: number; strength: number }
  | { type: 'noise'; floor: Float32Array; levelDb: number };

export interface FrameInfo {
  time: number;
  /** Loudness of the last ~20 ms, dBFS. */
  rmsDb: number;
  /** Single-note pitch estimate (Hz) and how sure (0–1). */
  freq: number;
  clarity: number;
  /** Per-key strength above background, dB (index 0 = A0). */
  strength: Float32Array;
}

const WARMUP_FRAMES = 40;
const EARLY_GRACE = 0.15;
const FRESH = 0.2; // a key press is checked within this many seconds of happening
const octaveIndex = (i: number) => Math.floor((i + LOW_PITCH) / 12) - 1;
const REFRACTORY = 0.12;
const ECHO_WINDOW = 0.25;

export class Analyzer {
  readonly fftSize: number;
  readonly hop: number;
  private cfg: DetectorConfig;
  private ring: Float32Array;
  private ringPos = 0;
  private filled = 0;
  private sinceHop = 0;
  private frame: Float32Array;
  private window: Float32Array;
  private fft: FFT;
  private spec: number[];
  private logMag: Float32Array;
  private prevLogMag: Float32Array;
  private adaptiveFloor: Float32Array;
  private floorPow: Float32Array;
  private rel: Float32Array;
  private pow3: Float32Array;
  private pw: Float32Array;
  private peakGap = new Int32Array(NP);
  private floor3: Float32Array;
  private riseNow = new Float32Array(NP);
  private pv = new Float32Array(NP * K); // this frame's strength per key per overtone
  private pvHist = new Float32Array(HIST * NP * K);
  private pf = new Float32Array(NP * K); // overtone frequencies
  private hBase = new Float32Array(NP);
  private oBase = new Float32Array(NP);
  private calibratedFloor: Float32Array | null = null;
  private floorInit = false;
  private ranges: Int32Array; // per pitch/harmonic: lo, hi bin (-1 = unused)
  private weights: Float32Array;
  private H: Float32Array; // history: strength
  private O: Float32Array; // history: odd-partial strength
  private histPos = 0;
  private frames = 0;
  private lastStrike: Float64Array;
  private armed = new Uint8Array(NP).fill(1);
  private armedFrame = new Float64Array(NP).fill(-1e9);
  private peak = new Float32Array(NP);
  private strikes: { pitch: number; time: number }[] = [];
  private onsets: number[] = [];
  private fluxHist: number[] = [];
  private lastOnset = -1;
  private synthNotes: { pitch: number; time: number }[] = [];
  private exp: (Expectation & { required: number[]; done: boolean; got: Map<number, number> }) | null = null;
  private lastAccept = -Infinity;
  private noise: { framesLeft: number; sum: Float64Array; n: number; rmsSum: number } | null = null;
  private pitchDetector: PitchDetector<Float32Array>;
  private pitchBuf: Float32Array;
  readonly last: FrameInfo;

  constructor(
    readonly sampleRate: number,
    cfg: Partial<DetectorConfig> = {},
  ) {
    this.cfg = { ...DEFAULT_CONFIG, ...cfg };
    this.fftSize = sampleRate > 60000 ? 8192 : 4096;
    this.hop = this.fftSize / 8;
    this.ring = new Float32Array(this.fftSize);
    this.frame = new Float32Array(this.fftSize);
    this.window = new Float32Array(this.fftSize);
    for (let i = 0; i < this.fftSize; i++) this.window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (this.fftSize - 1));
    this.fft = new FFT(this.fftSize);
    this.spec = this.fft.createComplexArray();
    const bins = this.fftSize / 2;
    this.logMag = new Float32Array(bins);
    this.prevLogMag = new Float32Array(bins);
    this.adaptiveFloor = new Float32Array(bins);
    this.floorPow = new Float32Array(bins);
    this.rel = new Float32Array(bins);
    this.pow3 = new Float32Array(bins);
    this.pw = new Float32Array(bins);
    this.floor3 = new Float32Array(bins);
    this.ranges = new Int32Array(NP * K * 2);
    this.weights = new Float32Array(K);
    for (let k = 0; k < K; k++) this.weights[k] = 1 / Math.pow(k + 1, 0.6);
    this.H = new Float32Array(NP * HIST);
    this.O = new Float32Array(NP * HIST);
    this.lastStrike = new Float64Array(NP).fill(-Infinity);
    this.pitchBuf = new Float32Array(2048);
    this.pitchDetector = PitchDetector.forFloat32Array(this.pitchBuf.length);
    this.last = { time: 0, rmsDb: -120, freq: 0, clarity: 0, strength: new Float32Array(NP) };
    this.computeRanges();
  }

  get config(): DetectorConfig {
    return this.cfg;
  }

  setConfig(patch: Partial<DetectorConfig>) {
    const retune = patch.tuningCents !== undefined && patch.tuningCents !== this.cfg.tuningCents;
    this.cfg = { ...this.cfg, ...patch };
    if (retune) this.computeRanges();
  }

  /** Background noise per FFT bin, in dB (from a quiet-room measurement). */
  setFloor(floor: Float32Array | null) {
    this.calibratedFloor = floor && floor.length === this.logMag.length ? floor : null;
  }

  /** Measure the background noise for `seconds`; emits a 'noise' event. */
  measureNoise(seconds: number) {
    this.noise = {
      framesLeft: Math.ceil((seconds * this.sampleRate) / this.hop),
      sum: new Float64Array(this.logMag.length),
      n: 0,
      rmsSum: 0,
    };
  }

  expect(e: Expectation | null) {
    if (!e) {
      this.exp = null;
      return;
    }
    const required = this.cfg.assumeBelow > 0 ? e.pitches.filter((p) => p >= this.cfg.assumeBelow) : [...e.pitches];
    this.exp = { ...e, required, done: false, got: new Map() };
  }

  /** Tell the listener the app's own speaker is playing a note (so it can ignore it). */
  synthNote(pitch: number, time: number) {
    this.synthNotes.push({ pitch, time });
    if (this.synthNotes.length > 64) this.synthNotes.splice(0, this.synthNotes.length - 64);
  }

  /** Frequency of a key on this piano, in Hz. */
  freqOf(pitch: number): number {
    return 440 * Math.pow(2, (pitch - 69) / 12 + this.cfg.tuningCents / 1200);
  }

  private computeRanges() {
    const binHz = this.sampleRate / this.fftSize;
    const maxHz = Math.min(10000, this.sampleRate * 0.45);
    for (let i = 0; i < NP; i++) {
      const p = LOW_PITCH + i;
      const f0 = this.freqOf(p);
      this.peakGap[i] = Math.max(2, Math.min(5, Math.floor((0.5 * f0) / binHz)));
      // Piano overtones run slightly sharp of exact multiples ("inharmonicity"),
      // more so in the treble.
      const B = Math.min(0.004, 0.0002 * Math.pow(2, Math.max(0, p - 60) / 12));
      for (let k = 1; k <= K; k++) {
        const f = k * f0 * Math.sqrt(1 + B * k * k);
        const idx = (i * K + (k - 1)) * 2;
        this.pf[i * K + (k - 1)] = f;
        if (f < 45 || f > maxHz) {
          this.ranges[idx] = -1;
          this.ranges[idx + 1] = -1;
          continue;
        }
        const tol = Math.pow(2, (25 + 4 * k) / 1200);
        let lo = Math.ceil(f / tol / binHz);
        let hi = Math.floor((f * tol) / binHz);
        const centre = Math.round(f / binHz);
        lo = Math.min(lo, centre);
        hi = Math.max(hi, centre);
        this.ranges[idx] = Math.max(1, lo);
        this.ranges[idx + 1] = Math.min(this.logMag.length - 1, hi);
      }
    }
  }

  /** Feed audio. `endTime` is the clock time of the last sample. */
  push(samples: Float32Array, endTime: number): AnalyzerEvent[] {
    const out: AnalyzerEvent[] = [];
    const n = samples.length;
    for (let i = 0; i < n; i++) {
      this.ring[this.ringPos] = samples[i];
      this.ringPos = (this.ringPos + 1) % this.fftSize;
      if (this.filled < this.fftSize) this.filled++;
      if (++this.sinceHop >= this.hop) {
        this.sinceHop = 0;
        if (this.filled >= this.fftSize) {
          const t = endTime - (n - 1 - i) / this.sampleRate;
          this.analyze(t, out);
        }
      }
    }
    return out;
  }

  private analyze(t: number, out: AnalyzerEvent[]) {
    const N = this.fftSize;
    const bins = N / 2;
    // Unroll the ring into time order and window it.
    for (let i = 0; i < N; i++) this.frame[i] = this.ring[(this.ringPos + i) % N] * this.window[i];
    this.fft.realTransform(this.spec, this.frame);
    this.prevLogMag.set(this.logMag);
    for (let b = 0; b < bins; b++) {
      const re = this.spec[2 * b];
      const im = this.spec[2 * b + 1];
      this.pw[b] = re * re + im * im + 1e-20;
      this.logMag[b] = 10 * Math.log10(this.pw[b]);
    }

    // Background noise per bin: a smoothed average of the power, updated
    // only while that bin isn't sounding a note (so held notes don't become
    // "background"). Starts fast, then settles.
    const alpha = this.frames < 20 ? 0.3 : 0.03;
    for (let b = 0; b < bins; b++) {
      const pw = Math.pow(10, this.logMag[b] / 10);
      const f = this.floorPow[b];
      if (!this.floorInit) this.floorPow[b] = pw;
      else if (pw < f * 4) this.floorPow[b] = f + alpha * (pw - f);
      else this.floorPow[b] = f * 1.0007; // slow drift up if the room gets louder
      this.adaptiveFloor[b] = 10 * Math.log10(this.floorPow[b] + 1e-20);
    }
    this.floorInit = true;

    if (this.noise) {
      for (let b = 0; b < bins; b++) this.noise.sum[b] += Math.pow(10, this.logMag[b] / 10);
      this.noise.n++;
      this.noise.rmsSum += this.rmsDb(1024);
      if (--this.noise.framesLeft <= 0) {
        const floor = new Float32Array(bins);
        for (let b = 0; b < bins; b++) floor[b] = 10 * Math.log10(this.noise.sum[b] / this.noise.n + 1e-20) + 1;
        out.push({ type: 'noise', floor, levelDb: this.noise.rmsSum / this.noise.n });
        this.calibratedFloor = floor;
        this.noise = null;
      }
    }

    // Broadband onset (spectral flux), used for "any key pressed" and FOLLOW later.
    const b0 = Math.floor(50 / (this.sampleRate / N));
    const b1 = Math.min(bins - 1, Math.floor(5000 / (this.sampleRate / N)));
    let flux = 0;
    for (let b = b0; b <= b1; b++) {
      const d = this.logMag[b] - this.prevLogMag[b];
      if (d > 0 && this.logMag[b] > this.floorAt(b) + 6) flux += d;
    }
    flux /= b1 - b0 + 1;
    const sorted = [...this.fluxHist].sort((a, b) => a - b);
    const median = sorted.length ? sorted[sorted.length >> 1] : 0;
    this.fluxHist.push(flux);
    if (this.fluxHist.length > 40) this.fluxHist.shift();
    if (this.frames >= WARMUP_FRAMES && flux > median * 2 + 0.6 && t - this.lastOnset > 0.08) {
      this.lastOnset = t;
      this.onsets.push(t);
      if (this.onsets.length > 32) this.onsets.shift();
      out.push({ type: 'onset', time: t, strength: flux });
    }

    // For each bin: how far above the background it is, but only counting
    // energy that forms a sharp peak (a musical tone). A hammer thump or a
    // click spreads energy evenly across all frequencies; it has no peaks,
    // so it doesn't light up every key at once.
    for (let b = 1; b < bins - 1; b++) {
      this.pow3[b] =
        Math.pow(10, this.logMag[b - 1] / 10) + Math.pow(10, this.logMag[b] / 10) + Math.pow(10, this.logMag[b + 1] / 10);
      this.floor3[b] =
        Math.pow(10, this.floorAt(b - 1) / 10) + Math.pow(10, this.floorAt(b) / 10) + Math.pow(10, this.floorAt(b + 1) / 10);
    }
    for (let b = 1; b < bins - 1; b++) {
      this.rel[b] = 10 * Math.log10(this.pow3[b] / (this.floor3[b] + 1e-20) + 1e-20);
    }

    // Per-key strength, measured against that key's own usual noise level
    // (so keys whose overtones span many noisy bins aren't favoured).
    const slot = this.histPos;
    const gain = this.cfg.octaveGainDb;
    const baseAlpha = this.frames < 20 ? 0.3 : 0.02;
    for (let i = 0; i < NP; i++) {
      let hs = 0;
      let hw = 0;
      let os = 0;
      let on = 0;
      for (let k = 0; k < K; k++) {
        const idx = (i * K + k) * 2;
        const lo = this.ranges[idx];
        if (lo < 0) continue;
        const hi = this.ranges[idx + 1];
        let best = -60;
        let bb = lo;
        for (let b = lo; b <= hi; b++) {
          if (this.rel[b] > best) {
            best = this.rel[b];
            bb = b;
          }
        }
        // Count only a sharp peak (a musical tone), compared with the dip
        // halfway to this key's neighbouring overtones. A hammer thump or a
        // click is flat across frequencies, so it scores nothing.
        const d = this.peakGap[i];
        const side = 0.5 * (this.pw[Math.max(0, bb - d)] + this.pw[Math.min(bins - 1, bb + d)]);
        const prom = 10 * Math.log10(this.pw[bb] / (side + 1e-20) + 1e-20);
        if (best > prom + 5) best = prom + 5;
        if (best > 60) best = 60;
        if (best < 0) best = 0;
        this.pv[i * K + k] = best;
        this.pvHist[(slot * NP + i) * K + k] = best;
        hs += best * this.weights[k];
        hw += this.weights[k];
        // Odd overtones (1st, 3rd, 5th) decide "was it just pressed". Below
        // 80 Hz a phone mic barely hears the 1st, so judge by the 3rd and 5th.
        if ((k === 0 && this.pf[i * K] >= 80) || k === 2 || k === 4) {
          os += best;
          on++;
        }
      }
      const hRaw = hw ? hs / hw : 0;
      const oRaw = on ? os / on : 0;
      // Baselines follow the key's quiet level, not its notes.
      if (hRaw < this.hBase[i] + 4) this.hBase[i] += baseAlpha * (hRaw - this.hBase[i]);
      if (oRaw < this.oBase[i] + 4) this.oBase[i] += baseAlpha * (oRaw - this.oBase[i]);
      const h = Math.max(0, hRaw - this.hBase[i]);
      const o = Math.max(0, oRaw - this.oBase[i]);
      this.H[slot * NP + i] = h;
      this.O[slot * NP + i] = o;
      this.last.strength[i] = h + (gain[octaveIndex(i)] ?? 0);
    }

    // How much each key has jumped over the last ~130 ms.
    if (this.frames >= RISE_LOOKBACK) {
      for (let i = 0; i < NP; i++) this.riseNow[i] = this.jump(i, RISE_LOOKBACK);
    }

    // Strikes: a sudden jump in a key's odd overtones while it's clearly
    // sounding. Extra sensitivity for an octave lowers its thresholds.
    // (Nothing counts for the first ~0.4 s while it learns the room.)
    if (this.frames >= WARMUP_FRAMES) {
      for (let i = 0; i < NP; i++) {
        const o = this.O[slot * NP + i];
        const h = this.H[slot * NP + i];
        const g = gain[octaveIndex(i)] ?? 0;
        // After a strike, a key must fade a little (2 dB from its peak) before
        // it can strike again, so one press that keeps swelling for a few
        // frames is never counted twice. Then look back only to that point.
        // (Checked before the loudness test: a key that fades right out must
        // still re-arm, or its next real press would be ignored.)
        if (!this.armed[i]) {
          if (o > this.peak[i]) this.peak[i] = o;
          if (o < this.peak[i] - 2) {
            this.armed[i] = 1;
            this.armedFrame[i] = this.frames;
          }
          continue;
        }
        if (h < this.cfg.presentDb - g) continue;
        const look = Math.min(RISE_LOOKBACK, this.frames - this.armedFrame[i]);
        if (look < 1) continue;
        const rise = this.jump(i, look, (this.cfg.presentDb - g) * 0.8);
        if (rise >= this.cfg.riseDb && t - this.lastStrike[i] > REFRACTORY) {
          this.lastStrike[i] = t;
          this.armed[i] = 0;
          this.peak[i] = o;
          const pitch = i + LOW_PITCH;
          this.strikes.push({ pitch, time: t });
          out.push({ type: 'strike', pitch, time: t, rise, level: h });
        }
      }
      while (this.strikes.length && this.strikes[0].time < t - 2) this.strikes.shift();
    }

    this.histPos = (slot + 1) % HIST;
    this.frames++;

    // Single-note pitch (for the live view, tuning and the one-note fallback).
    const P = this.pitchBuf.length;
    for (let i = 0; i < P; i++) this.pitchBuf[i] = this.ring[(this.ringPos + N - P + i) % N];
    const [freq, clarity] = this.pitchDetector.findPitch(this.pitchBuf, this.sampleRate);
    this.last.time = t;
    this.last.freq = freq;
    this.last.clarity = clarity;
    this.last.rmsDb = this.rmsDb(1024);

    this.checkExpectation(t, out);
  }

  /**
   * How much a key jumped over the last `look` frames: the average of its two
   * biggest odd-overtone jumps. Judging overtones one by one means a single
   * overtone already filled by another ringing note (A3's 3rd = E5) can't
   * hide a real key press.
   */
  private jump(i: number, look: number, minLevel = -Infinity): number {
    const slot = (this.histPos - 0 + HIST) % HIST; // current frame (histPos not yet advanced)
    let a = -Infinity;
    let b = -Infinity;
    for (const k of [0, 2, 4]) {
      if (this.ranges[(i * K + k) * 2] < 0) continue;
      if (k === 0 && this.pf[i * K] < 80) continue;
      const now = this.pvHist[(slot * NP + i) * K + k];
      if (now < minLevel) continue; // only overtones that are clearly sounding count
      let min = Infinity;
      for (let j = 1; j <= look; j++) {
        const v = this.pvHist[(((slot - j + HIST) % HIST) * NP + i) * K + k];
        if (v < min) min = v;
      }
      const r = now - min;
      if (r > a) {
        b = a;
        a = r;
      } else if (r > b) b = r;
    }
    if (a === -Infinity) return 0;
    return b === -Infinity ? a : (a + b) / 2;
  }

  private floorAt(b: number): number {
    const a = this.adaptiveFloor[b];
    const c = this.calibratedFloor ? this.calibratedFloor[b] : -Infinity;
    return a > c ? a : c;
  }

  private rmsDb(n: number): number {
    const N = this.fftSize;
    let s = 0;
    for (let i = 0; i < n; i++) {
      const v = this.ring[(this.ringPos + N - n + i) % N];
      s += v * v;
    }
    return 10 * Math.log10(s / n + 1e-20);
  }

  private isEcho(pitch: number, time: number): boolean {
    for (const s of this.synthNotes) {
      const dt = time - s.time;
      if (dt < -0.05 || dt > ECHO_WINDOW) continue;
      const d = pitch - s.pitch;
      if (d === 0 || d === 12 || d === 19 || d === 24 || d === -12) return true;
    }
    return false;
  }

  /**
   * Did this key jump more than the keys either side (unless they're wanted
   * too)? Neighbouring keys leak into each other's overtones. Jumps, not
   * loudness, are compared: notes ringing on the pedal make keys loud
   * without making them jump.
   */
  private dominates(p: number, strikeTime: number, allowed: number[]): boolean {
    const i = p - LOW_PITCH;
    const H = (x: number) => this.H[((this.histPos - 1 + HIST) % HIST) * NP + x];
    for (const d of [-1, 1]) {
      const j = i + d;
      if (j < 0 || j >= NP || allowed.includes(p + d) || this.isGhost(p + d, allowed)) continue;
      if (this.riseNow[j] > this.riseNow[i] + 1) return false;
      // A neighbour struck at the same moment and louder is what was really played.
      if (Math.abs(this.lastStrike[j] - strikeTime) < 0.15 && H(j) > H(i)) return false;
    }
    return true;
  }

  /**
   * Above ~150 Hz a phone mic hears fundamentals well, so a real note there
   * has its own fundamental. Overtones of other notes (C4+E4 contain G4's
   * upper partials) don't supply it.
   */
  private hasFundamental(p: number): boolean {
    const i = p - LOW_PITCH;
    if (this.pf[i * K] < 150 || this.ranges[i * K * 2] < 0) return true;
    return this.pv[i * K] >= this.cfg.presentDb * 0.6;
  }

  /**
   * The octave above shares only this key's even overtones (2nd, 4th, 6th).
   * A real note has odd and even overtones of similar strength; if the even
   * ones are far stronger, what was played is the octave above.
   */
  private isReallyOctaveAbove(p: number, allowed: number[]): boolean {
    if (allowed.includes(p + 12)) return false;
    const i = p - LOW_PITCH;
    if (this.pf[i * K] < 80) return false; // phone mics barely hear the bass fundamental
    let odd = 0;
    let no = 0;
    let even = 0;
    let ne = 0;
    for (let k = 0; k < K; k++) {
      if (this.ranges[(i * K + k) * 2] < 0) continue;
      if (k % 2 === 0) {
        odd += this.pv[i * K + k];
        no++;
      } else {
        even += this.pv[i * K + k];
        ne++;
      }
    }
    if (!no || !ne) return false;
    return even / ne - odd / no > 15;
  }

  /** Is this strike really an overtone of a lower key struck at the same moment? */
  private isOvertoneOfLower(pitch: number, time: number, allowed: number[]): boolean {
    const now = (p: number) => this.H[((this.histPos - 1 + HIST) % HIST) * NP + (p - LOW_PITCH)];
    for (const s of this.strikes) {
      if (s.pitch >= pitch || Math.abs(s.time - time) > 0.1 || allowed.includes(s.pitch)) continue;
      const d = pitch - s.pitch;
      if (!(d === 12 || d === 19 || d === 24 || d === 28 || d === 31)) continue;
      if (now(s.pitch) < now(pitch) - 3 || this.isGhost(s.pitch, allowed)) continue;
      return true;
    }
    return false;
  }

  /**
   * A "ghost" is a lower key that only looks struck because the notes we
   * expect share its overtones (C4+E4+G4 contain most of C3's). A real
   * lower note also has overtones the expected notes can't explain.
   */
  private isGhost(q: number, expected: number[]): boolean {
    const qi = q - LOW_PITCH;
    let sum = 0;
    let n = 0;
    for (let k = 0; k < K; k++) {
      if (this.ranges[(qi * K + k) * 2] < 0) continue;
      const f = this.pf[qi * K + k];
      let shared = false;
      for (const p of expected) {
        const pi = p - LOW_PITCH;
        for (let k2 = 0; k2 < K && !shared; k2++) {
          if (Math.abs(1200 * Math.log2(f / this.pf[pi * K + k2])) < 50) shared = true;
        }
        if (shared) break;
      }
      if (!shared) {
        sum += this.pv[qi * K + k];
        n++;
      }
    }
    return n === 0 || sum / n < this.cfg.presentDb * 0.5;
  }

  private checkExpectation(t: number, out: AnalyzerEvent[]) {
    const e = this.exp;
    if (!e || e.done) return;
    const from = Math.max(e.since - EARLY_GRACE, this.lastAccept + 0.03);

    let firstStrike = Infinity;
    let ok = false;
    if (e.required.length === 0) {
      // Every note is "assumed": wait for any key press at all.
      const any = this.onsets.find((x) => x >= from) ?? this.strikes.find((s) => s.time >= from)?.time;
      if (any !== undefined) {
        ok = true;
        firstStrike = any;
      }
    } else {
      // Confirm each wanted note while its key press is fresh (so the checks
      // see what else was struck at that moment), then remember it. A chord
      // can arrive in any order, e.g. left hand first, then right.
      let changed = false;
      for (const p of e.required) {
        if (e.got.has(p) || !this.hasFundamental(p) || this.isReallyOctaveAbove(p, e.pitches)) continue;
        for (let j = this.strikes.length - 1; j >= 0; j--) {
          const s = this.strikes[j];
          if (s.time < t - FRESH) break;
          if (s.pitch !== p || s.time < from) continue;
          if (!this.dominates(p, s.time, e.pitches)) continue;
          if (this.isEcho(p, s.time) || this.isOvertoneOfLower(p, s.time, e.pitches)) continue;
          e.got.set(p, s.time);
          changed = true;
          break;
        }
      }
      // One-note fallback: a clear single pitch right after a key press.
      if (e.required.length === 1 && !e.got.size) {
        const p = e.required[0];
        const onset = this.onsets.find((x) => x >= from && t - x < 0.3);
        const audible =
          this.frames >= WARMUP_FRAMES && this.H[((this.histPos - 1 + HIST) % HIST) * NP + (p - LOW_PITCH)] >= this.cfg.presentDb;
        if (onset !== undefined && audible && this.last.clarity >= 0.93 && this.last.freq > 0) {
          const cents = 1200 * Math.log2(this.last.freq / this.freqOf(p));
          if (Math.abs(cents) <= 40 && !this.isEcho(p, onset)) {
            e.got.set(p, onset);
            changed = true;
          }
        }
      }
      // Notes heard too long before the latest one no longer count together.
      if (e.got.size > 1) {
        const latest = Math.max(...e.got.values());
        for (const [p, at] of e.got) {
          if (latest - at > this.cfg.chordWindowSec) {
            e.got.delete(p);
            changed = true;
          }
        }
      }
      if (e.got.size === e.required.length) {
        ok = true;
        firstStrike = Math.min(...e.got.values());
      } else if (changed) {
        out.push({ type: 'progress', id: e.id, got: [...e.got.keys()] });
      }
    }

    if (ok) {
      e.done = true;
      this.lastAccept = t;
      out.push({ type: 'match', id: e.id, pitches: e.pitches, time: t, firstStrike });
    }
  }
}

/** Cents between a frequency and the nearest key (positive = sharp). */
export function centsFromNearest(freq: number, tuningCents = 0): { pitch: number; cents: number } {
  const exact = 69 + 12 * Math.log2(freq / 440) - tuningCents / 100;
  const pitch = Math.round(exact);
  return { pitch, cents: (exact - pitch) * 100 };
}
