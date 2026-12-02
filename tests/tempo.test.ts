import { describe, expect, it } from 'vitest';
import { TapDetector } from '../src/audio/tapDetector';
import { Player } from '../src/engine/player';
import { TempoMap } from '../src/engine/tempoMap';
import { autoSpeed, TempoController, type Judgement, type PassStats } from '../src/engine/tempoMode';
import { Transport } from '../src/engine/transport';
import { buildSteps } from '../src/song/steps';
import type { NoteEvent } from '../src/song/types';

// 8 right-hand notes, one per beat, at 60 bpm (1 beat per second).
const notes: NoteEvent[] = Array.from({ length: 8 }, (_, i) => ({
  pitch: 60 + i,
  startBeat: i,
  durationBeats: 1,
  hand: 'R',
  measure: Math.floor(i / 4),
}));

function setup() {
  const clock = { t: 10 };
  const now = () => clock.t;
  const t = new Transport(new TempoMap([{ beat: 0, bpm: 60 }]), { now }, 8);
  const det = new TapDetector(now);
  det.chordWindow = 0.2;
  det.start();
  const p = new Player(notes, t, { play() {}, stopAll() {} }, now);
  const c = new TempoController(t, det, buildSteps(notes, ['R']), now);
  const judged: Judgement[] = [];
  const passes: PassStats[] = [];
  c.onJudge = (j) => judged.push(j);
  c.onPass = (s) => passes.push(s);
  const advance = (sec: number) => {
    for (let i = 0; i < sec / 0.01; i++) {
      clock.t += 0.01;
      p.tick();
      c.tick();
    }
  };
  return { t, c, det, advance, judged, passes, dispose: () => (c.dispose(), p.dispose()) };
}

describe('TEMPO mode', () => {
  it('does not wait: the song keeps going whether you play or not', () => {
    const s = setup();
    s.t.play();
    s.advance(3.5);
    expect(s.t.beat()).toBeCloseTo(3.5, 1);
    // Beats 0–3 have all passed their window (each closes 0.35 s after the note).
    expect(s.judged.filter((j) => !j.hit)).toHaveLength(4);
    s.dispose();
  });

  it('scores hits with their timing, and misses', () => {
    const s = setup();
    s.t.play();
    s.det.press(60); // beat 0, on time
    s.advance(0.9);
    s.det.press(61); // beat 1, 0.1 s early
    s.advance(2.15); // skip beat 2 (missed); now 0.05 s after beat 3
    s.det.press(63); // beat 3, 0.05 s late
    s.advance(0.5);
    expect(s.judged.map((j) => (j.hit ? 'hit' : 'miss'))).toEqual(['hit', 'hit', 'miss', 'hit']);
    expect(s.judged[1].offset).toBeCloseTo(-0.1, 2);
    expect(s.judged[3].offset).toBeCloseTo(0.05, 2);
    s.dispose();
  });

  it('a wrong note is not a hit', () => {
    const s = setup();
    s.t.play();
    s.advance(0.9);
    s.det.press(70);
    s.advance(0.6);
    expect(s.judged[0]).toMatchObject({ hit: false });
    s.dispose();
  });

  it('reports a score at the end of each loop pass', () => {
    const s = setup();
    s.t.setLoop({ start: 0, end: 4 });
    s.t.play();
    for (let i = 0; i < 4; i++) {
      if (i !== 2) s.det.press(60 + i);
      s.advance(1);
    }
    s.advance(0.1);
    expect(s.passes).toHaveLength(1);
    expect(s.passes[0]).toMatchObject({ hits: 3, misses: 1 });
    s.dispose();
  });
});

describe('automatic speed', () => {
  const pass = (hits: number, misses: number): PassStats => ({ hits, misses, avgOffset: 0 });

  it('slows down after a rough pass, not below 25%', () => {
    expect(autoSpeed(pass(5, 5), 0.6, 0.6, 0).speed).toBe(0.5);
    expect(autoSpeed(pass(1, 9), 0.3, 0.6, 0).speed).toBe(0.25);
  });

  it('leaves the speed alone after an OK pass', () => {
    expect(autoSpeed(pass(8, 2), 0.6, 0.6, 0).speed).toBe(0.6);
  });

  it('speeds back up after two clean passes, never past your chosen speed', () => {
    const first = autoSpeed(pass(20, 0), 0.5, 0.6, 0);
    expect(first.speed).toBe(0.5);
    const second = autoSpeed(pass(20, 0), first.speed, 0.6, first.cleanStreak);
    expect(second.speed).toBe(0.55);
    expect(autoSpeed(pass(20, 0), 0.6, 0.6, 5).speed).toBe(0.6);
  });
});
