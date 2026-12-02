import { describe, expect, it } from 'vitest';
import { Analyzer, centsFromNearest, type AnalyzerEvent, type DetectorConfig } from '../src/audio/dsp/analyzer';
import { addNoise, addNote, silence } from '../src/audio/dsp/synthPiano';
import { decodeWav, encodeWav } from '../src/audio/wav';

const SR = 48000;
const C3 = 48, C4 = 60, Cs4 = 61, E4 = 64, G4 = 67, A4 = 69, C5 = 72, G5 = 79, A1 = 33;

interface RunOpts {
  expect?: { pitches: number[]; at: number };
  cfg?: Partial<DetectorConfig>;
  synth?: { pitch: number; time: number }[];
}

/** Feed a signal through the analyzer in 128-sample blocks, like the AudioWorklet does. */
function run(signal: Float32Array, o: RunOpts = {}) {
  const a = new Analyzer(SR, o.cfg);
  const events: AnalyzerEvent[] = [];
  let armed = false;
  for (const s of o.synth ?? []) a.synthNote(s.pitch, s.time);
  for (let i = 0; i + 128 <= signal.length; i += 128) {
    const startT = i / SR;
    if (o.expect && !armed && startT >= o.expect.at) {
      a.expect({ id: 1, pitches: o.expect.pitches, since: o.expect.at });
      armed = true;
    }
    events.push(...a.push(signal.subarray(i, i + 128), (i + 127) / SR));
  }
  const matches = events.filter((e) => e.type === 'match') as Extract<AnalyzerEvent, { type: 'match' }>[];
  const strikes = events.filter((e) => e.type === 'strike') as Extract<AnalyzerEvent, { type: 'strike' }>[];
  return { a, events, matches, strikes };
}

const scene = (seconds: number, notes: [number, number, Partial<Parameters<typeof addNote>[2]>?][]) => {
  const buf = silence(seconds);
  addNoise(buf, 0.003);
  for (const [p, start, opts] of notes) addNote(buf, p, { start, ...opts });
  return buf;
};

describe('expected-note verification', () => {
  it('hears a single middle C quickly', () => {
    const { matches } = run(scene(1.5, [[C4, 0.5]]), { expect: { pitches: [C4], at: 0.2 } });
    expect(matches).toHaveLength(1);
    const latency = matches[0].time - 0.5;
    expect(latency).toBeGreaterThan(0);
    expect(latency).toBeLessThan(0.12);
  });

  it('hears a three-note chord, and not when one note is missing', () => {
    const full = run(scene(1.5, [[C4, 0.5], [E4, 0.5], [G4, 0.51]]), { expect: { pitches: [C4, E4, G4], at: 0.2 } });
    expect(full.matches).toHaveLength(1);
    expect(full.matches[0].time - 0.5).toBeLessThan(0.15);
    const missing = run(scene(1.5, [[C4, 0.5], [E4, 0.5]]), { expect: { pitches: [C4, E4, G4], at: 0.2 } });
    expect(missing.matches).toHaveLength(0);
  });

  it.each([
    ['the octave above', C4, C5],
    ['the octave below', C4, C3],
    ['the next key up', C4, Cs4],
    ['a note whose overtone matches (C4 for G5)', G5, C4],
    ['the octave below (C4 for C5)', C5, C4],
  ])('rejects %s', (_label, expected, played) => {
    const { matches } = run(scene(1.5, [[played, 0.5]]), { expect: { pitches: [expected], at: 0.2 } });
    expect(matches).toHaveLength(0);
  });

  it('a note held on the pedal does not count as pressed again', () => {
    const held = run(scene(2, [[C4, 0.2, { duration: 1.8 }]]), { expect: { pitches: [C4], at: 0.8 } });
    expect(held.matches).toHaveLength(0);
    const again = run(scene(2, [[C4, 0.2, { duration: 1.8 }], [C4, 1.2]]), { expect: { pitches: [C4], at: 0.8 } });
    expect(again.matches).toHaveLength(1);
    expect(again.matches[0].time).toBeGreaterThan(1.2);
    expect(again.matches[0].time - 1.2).toBeLessThan(0.15);
  });

  it('a new note is heard while other notes ring on the pedal', () => {
    const { matches } = run(scene(2, [[C3, 0.2, { duration: 1.8 }], [G4, 0.2, { duration: 1.8 }], [E4, 1.0]]), {
      expect: { pitches: [E4], at: 0.7 },
    });
    expect(matches).toHaveLength(1);
    expect(matches[0].time - 1.0).toBeLessThan(0.12);
  });

  it('works on an out-of-tune piano once the tuning offset is set', () => {
    const sharp = scene(1.5, [[E4, 0.5, { cents: 35 }]]);
    expect(run(sharp, { expect: { pitches: [E4], at: 0.2 }, cfg: { tuningCents: 35 } }).matches).toHaveLength(1);
  });

  it('hears a low bass note with a weak fundamental', () => {
    const { matches } = run(scene(1.5, [[A1, 0.5, { fundamentalGain: 0.1 }]]), { expect: { pitches: [A1], at: 0.2 } });
    expect(matches).toHaveLength(1);
  });

  it('can assume low notes instead of requiring them', () => {
    // Bass note so quiet it can't be heard; with assumeBelow it isn't needed.
    const sig = scene(1.5, [[A1, 0.5, { amp: 0.002 }], [E4, 0.5]]);
    expect(run(sig, { expect: { pitches: [A1, E4], at: 0.2 } }).matches).toHaveLength(0);
    expect(run(sig, { expect: { pitches: [A1, E4], at: 0.2 }, cfg: { assumeBelow: 40 } }).matches).toHaveLength(1);
  });

  it("ignores the app's own speaker playing the same note", () => {
    const sig = scene(2, [[C4, 0.5, { duration: 0.5 }], [C4, 1.3]]);
    const { matches } = run(sig, { expect: { pitches: [C4], at: 0.3 }, synth: [{ pitch: C4, time: 0.5 }] });
    expect(matches).toHaveLength(1);
    expect(matches[0].time).toBeGreaterThan(1.3);
  });

  it('does not invent notes from background noise', () => {
    const { strikes, matches } = run(scene(2, []), { expect: { pitches: [C4], at: 0.2 } });
    expect(strikes).toHaveLength(0);
    expect(matches).toHaveLength(0);
  });

  it('hears quick repeated notes separately', () => {
    const { strikes } = run(scene(1.8, [[A4, 0.5, { duration: 0.25 }], [A4, 0.8, { duration: 0.25 }], [A4, 1.1]]));
    expect(strikes.filter((s) => s.pitch === A4)).toHaveLength(3);
  });
});

describe('measurements', () => {
  it('estimates single-note pitch (for tuning)', () => {
    const { a } = run(scene(1, [[A4, 0.1, { cents: 20 }]]));
    expect(a.last.clarity).toBeGreaterThan(0.9);
    const { pitch, cents } = centsFromNearest(a.last.freq);
    expect(pitch).toBe(A4);
    expect(cents).toBeGreaterThan(14);
    expect(cents).toBeLessThan(26);
  });

  it('measures the background noise', () => {
    const sig = addNoise(silence(1.2), 0.01);
    const a = new Analyzer(SR);
    a.measureNoise(0.5);
    const events: AnalyzerEvent[] = [];
    for (let i = 0; i + 128 <= sig.length; i += 128) events.push(...a.push(sig.subarray(i, i + 128), (i + 127) / SR));
    const noise = events.find((e) => e.type === 'noise');
    expect(noise).toBeDefined();
    if (noise?.type === 'noise') expect(noise.levelDb).toBeGreaterThan(-50);
  });
});

describe('WAV files', () => {
  it('round-trips', () => {
    const sig = scene(0.2, [[A4, 0]]);
    const back = decodeWav(encodeWav(sig, SR));
    expect(back.sampleRate).toBe(SR);
    expect(back.samples.length).toBe(sig.length);
    expect(Math.abs(back.samples[5000] - sig[5000])).toBeLessThan(1e-4);
  });
});
