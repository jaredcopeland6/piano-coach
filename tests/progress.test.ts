import { describe, expect, it } from 'vitest';
import { ProgressTracker, statusOf, summarize, troubleLoop } from '../src/engine/progress';
import type { MeasureInfo } from '../src/song/types';

// Printed measures 1 2 3 with a repeat of 1–2: playing order 1 2 1 2 3, 4 beats each.
const nums = ['1', '2', '1', '2', '3'];
const measures: MeasureInfo[] = nums.map((number, index) => ({
  index,
  number,
  pass: index >= 2 && index < 4 ? 2 : 1,
  startBeat: index * 4,
  beats: 4,
}));

describe('per-measure progress', () => {
  it('a measure is finished only once the playhead has passed its end', () => {
    const p = new ProgressTracker(measures);
    p.record(0, true);
    expect(p.passed(3.9, 0.6)).toBe(false);
    expect(p.passed(4, 0.6)).toBe(true);
    expect(p.data['1']).toMatchObject({ plays: 1, clean: 1, recent: [1], bestCleanSpeed: 0.6 });
  });

  it('one stumbled note makes the measure rough', () => {
    const p = new ProgressTracker(measures);
    p.record(1, true);
    p.record(1, false);
    p.record(1, true);
    p.passed(8, 0.5);
    expect(p.data['2']).toMatchObject({ plays: 1, clean: 0, recent: [0], bestCleanSpeed: 0 });
  });

  it('both times through a repeat count toward the same printed measure', () => {
    const p = new ProgressTracker(measures);
    p.record(0, true);
    p.record(2, false);
    p.passed(12, 0.5);
    expect(p.data['1']).toMatchObject({ plays: 2, recent: [1, 0] });
  });

  it('jumping elsewhere forgets an unfinished measure', () => {
    const p = new ProgressTracker(measures);
    p.record(0, false);
    p.discard();
    p.passed(20, 0.5);
    expect(p.data['1']).toBeUndefined();
  });

  it('status comes from the last three passes', () => {
    const mk = (recent: number[]) => ({ plays: recent.length, clean: 0, recent, bestCleanSpeed: 0, lastPlayed: 0 });
    expect(statusOf(undefined)).toBe('new');
    expect(statusOf(mk([0]))).toBe('trouble');
    expect(statusOf(mk([1]))).toBe('learning');
    expect(statusOf(mk([0, 0, 1, 1, 1]))).toBe('solid');
    expect(statusOf(mk([1, 1, 1, 0, 0]))).toBe('trouble');
    expect(statusOf(mk([1, 0, 1]))).toBe('learning');
  });

  it('summarises printed measures for the song list, and finds trouble spots to loop', () => {
    const solid = { plays: 3, clean: 3, recent: [1, 1, 1], bestCleanSpeed: 0.6, lastPlayed: 0 };
    const rough = { plays: 2, clean: 0, recent: [0, 0], bestCleanSpeed: 0, lastPlayed: 0 };
    const data = { '1': solid, '3': rough };
    expect(summarize(measures, data)).toEqual({ total: 3, solid: 1, learning: 0, trouble: 1, new: 1 });
    expect(troubleLoop(measures, data)).toEqual({ from: 4, to: 4 });
    expect(troubleLoop(measures, { '1': solid })).toBeNull();
    // Trouble measures at most one OK measure apart join into one loop…
    expect(troubleLoop(measures, { '2': rough })).toEqual({ from: 1, to: 3 });
    expect(troubleLoop(measures, { '1': rough, '3': rough })).toEqual({ from: 0, to: 4 });
    // …but far apart (Ode to Joy: measure 2 is played at positions 2 and 6), loop just the first.
    const ode = ['1', '2', '3', '4', '1', '2', '3', '5'].map((number, index) => ({ index, number, pass: 1, startBeat: index * 4, beats: 4 }));
    expect(troubleLoop(ode, { '2': rough })).toEqual({ from: 1, to: 1 });
  });
});
