import { describe, expect, it } from 'vitest';
import { TapDetector } from '../src/audio/tapDetector';
import { FollowController } from '../src/engine/followMode';
import { Player } from '../src/engine/player';
import { TempoMap } from '../src/engine/tempoMap';
import { Transport } from '../src/engine/transport';
import { buildSteps } from '../src/song/steps';
import type { NoteEvent } from '../src/song/types';

// 32 right-hand notes, one per beat, at a written tempo of 60 bpm (1 beat/s).
const notes: NoteEvent[] = Array.from({ length: 32 }, (_, i) => ({
  pitch: 60 + (i % 12),
  startBeat: i,
  durationBeats: 1,
  hand: 'R',
  measure: Math.floor(i / 4),
}));

function setup(startSpeed = 1) {
  const clock = { t: 10 };
  const now = () => clock.t;
  const t = new Transport(new TempoMap([{ beat: 0, bpm: 60 }]), { now }, 32);
  const det = new TapDetector(now);
  det.chordWindow = 0.2;
  det.start();
  const p = new Player(notes, t, { play() {}, stopAll() {} }, now);
  const f = new FollowController(t, det, buildSteps(notes, ['R']), now, { startSpeed });
  let maxAhead = -Infinity;
  const advance = (sec: number) => {
    for (let i = 0; i < sec / 0.01; i++) {
      clock.t += 0.01;
      p.tick();
      f.tick();
      // how far the song is past the next note you haven't played
      const next = f.wait.current?.beat ?? Infinity;
      maxAhead = Math.max(maxAhead, t.beat() - next);
    }
  };
  /** Play note i of the song "now". */
  const play = (i: number) => det.press(notes[i].pitch);
  return { t, f, advance, play, ahead: () => maxAhead, dispose: () => (f.dispose(), p.dispose()) };
}

describe('FOLLOW mode', () => {
  it('learns a slower tempo from your playing (you play at half speed)', () => {
    const s = setup(1);
    s.t.play();
    for (let i = 0; i < 12; i++) {
      s.play(i);
      s.advance(2); // one note every 2 s = half the written tempo
    }
    expect(s.f.userSpeed).toBeGreaterThan(0.42);
    expect(s.f.userSpeed).toBeLessThan(0.58);
    s.dispose();
  });

  it('speeds up when you speed up', () => {
    const s = setup(0.5);
    s.t.play();
    for (let i = 0; i < 12; i++) {
      s.play(i);
      s.advance(i < 4 ? 2 : 1.25); // half speed, then 80%
    }
    expect(s.f.userSpeed).toBeGreaterThan(0.72);
    expect(s.f.userSpeed).toBeLessThan(0.9);
    s.dispose();
  });

  it('never runs past a note you have not played', () => {
    const s = setup(1);
    s.t.play();
    for (let i = 0; i < 6; i++) {
      s.play(i);
      s.advance(i === 3 ? 4 : 1); // a long pause after the 4th note
    }
    expect(s.ahead()).toBeLessThanOrEqual(1e-6);
    s.dispose();
  });

  it('one long hesitation does not crash the tempo', () => {
    const s = setup(1);
    s.t.play();
    for (let i = 0; i < 10; i++) {
      s.play(i);
      s.advance(i === 6 ? 6 : 1);
    }
    expect(s.f.userSpeed).toBeGreaterThan(0.8);
    s.dispose();
  });

  it('keeps the song moving with you between notes (it does not stop and start)', () => {
    const s = setup(0.5);
    s.t.play();
    for (let i = 0; i < 8; i++) {
      s.play(i);
      s.advance(2);
    }
    // Halfway between your notes, the song should be roughly halfway too.
    s.play(8);
    s.advance(1);
    expect(s.t.beat()).toBeGreaterThan(8.3);
    expect(s.t.beat()).toBeLessThan(9);
    s.dispose();
  });
});
