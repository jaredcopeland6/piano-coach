// Recordings of a real piano, as test cases.
//
// Put WAV files in tests/fixtures/recorded/, named after what's played:
//   C4__single.wav        one note
//   C3+G3+E5__chord.wav   a chord (any order of names)
//   none__room.wav        nothing played: must not match anything
// The Record button in Mic setup names files this way when you pick the
// notes first. Each file must be heard as exactly those notes, starting
// from silence (the first ~0.5 s should be quiet).

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Analyzer, type AnalyzerEvent } from '../src/audio/dsp/analyzer';
import { decodeWav } from '../src/audio/wav';
import { parseNoteName, pitchesFromFileName } from '../src/song/noteNames';

const DIR = resolve(__dirname, 'fixtures/recorded');
const files = existsSync(DIR) ? readdirSync(DIR).filter((f) => /\.wav$/i.test(f)) : [];

describe('note names in file names', () => {
  it('reads them', () => {
    expect(parseNoteName('C4')).toBe(60);
    expect(parseNoteName('Cs4')).toBe(61);
    expect(parseNoteName('Bb3')).toBe(58);
    expect(pitchesFromFileName('C3+G3+E5__chord.wav')).toEqual([48, 55, 76]);
    expect(pitchesFromFileName('none__room.wav')).toEqual([]);
    expect(pitchesFromFileName('piano-2026-12-02.wav')).toBeNull();
  });
});

describe.skipIf(files.length === 0)('recorded piano', () => {
  for (const f of files) {
    const pitches = pitchesFromFileName(f);
    it.skipIf(pitches === null)(f, () => {
      const buf = readFileSync(join(DIR, f));
      const { samples, sampleRate } = decodeWav(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
      const a = new Analyzer(sampleRate);
      a.expect({ id: 1, pitches: pitches!.length ? pitches! : [60], since: 0 });
      const events: AnalyzerEvent[] = [];
      for (let i = 0; i + 128 <= samples.length; i += 128) {
        events.push(...a.push(samples.subarray(i, i + 128), (i + 127) / sampleRate));
      }
      const matched = events.some((e) => e.type === 'match');
      expect(matched).toBe(pitches!.length > 0);
    });
  }
});
