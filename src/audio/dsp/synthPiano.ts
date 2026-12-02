// Synthetic piano-like notes, for tests and the fixture WAVs. Not meant to
// sound great: meant to have the features that make detection hard —
// stretched overtones, a fundamental that gets weak in the bass, fast
// decay of the upper partials, and background noise.

export interface ToneOpts {
  sampleRate?: number;
  /** Seconds from the start of the buffer. */
  start?: number;
  duration?: number;
  amp?: number;
  /** Detune of the whole piano, cents. */
  cents?: number;
  /** How weak the fundamental is relative to normal (bass on a phone mic). */
  fundamentalGain?: number;
}

export function addNote(buf: Float32Array, pitch: number, o: ToneOpts = {}): Float32Array {
  const sr = o.sampleRate ?? 48000;
  const start = Math.round((o.start ?? 0) * sr);
  const len = Math.round((o.duration ?? 1.5) * sr);
  const amp = o.amp ?? 0.2;
  const f0 = 440 * Math.pow(2, (pitch - 69) / 12 + (o.cents ?? 0) / 1200);
  const B = Math.min(0.004, 0.0002 * Math.pow(2, Math.max(0, pitch - 60) / 12));
  const fundGain = o.fundamentalGain ?? (pitch < 48 ? 0.35 : 1);
  for (let k = 1; k <= 10; k++) {
    const f = k * f0 * Math.sqrt(1 + B * k * k);
    if (f > sr * 0.45) break;
    const a = (amp / Math.pow(k, 1.1)) * (k === 1 ? fundGain : 1);
    const tau = 1.6 / (1 + 0.35 * k);
    const phase = (k * 1.7) % (2 * Math.PI);
    for (let i = 0; i < len && start + i < buf.length; i++) {
      const t = i / sr;
      // 3 ms attack, natural decay, and a 40 ms damper fade at the end.
      const release = Math.min(1, (len - i) / (0.04 * sr));
      const env = Math.min(1, t / 0.003) * Math.exp(-t / tau) * release;
      buf[start + i] += a * env * Math.sin(2 * Math.PI * f * t + phase);
    }
  }
  return buf;
}

/** Deterministic noise (so tests are repeatable). */
export function addNoise(buf: Float32Array, level = 0.002, seed = 1): Float32Array {
  let s = seed;
  for (let i = 0; i < buf.length; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    buf[i] += ((s / 4294967296) * 2 - 1) * level;
  }
  return buf;
}

export function silence(seconds: number, sampleRate = 48000): Float32Array {
  return new Float32Array(Math.round(seconds * sampleRate));
}
