import { describe, expect, it } from 'vitest';
import { TapDetector } from '../src/audio/tapDetector';
import { Player } from '../src/engine/player';
import { TempoMap } from '../src/engine/tempoMap';
import { Transport } from '../src/engine/transport';
import { WaitController } from '../src/engine/waitMode';
import { buildSteps } from '../src/song/steps';
import type { NoteEvent } from '../src/song/types';

// Right hand plays one note per beat (C D E F); left hand plays on beats 0 and 2.
const notes: NoteEvent[] = [
  { pitch: 48, startBeat: 0, durationBeats: 2, hand: 'L', measure: 0 },
  { pitch: 60, startBeat: 0, durationBeats: 1, hand: 'R', measure: 0 },
  { pitch: 62, startBeat: 1, durationBeats: 1, hand: 'R', measure: 0 },
  { pitch: 43, startBeat: 2, durationBeats: 2, hand: 'L', measure: 0 },
  { pitch: 64, startBeat: 2, durationBeats: 1, hand: 'R', measure: 0 },
  { pitch: 65, startBeat: 3, durationBeats: 1, hand: 'R', measure: 0 },
];

function setup() {
  const clock = { t: 10, now() { return this.t; } };
  const now = () => clock.t;
  const t = new Transport(new TempoMap([{ beat: 0, bpm: 60 }]), { now }, 4);
  const det = new TapDetector(now);
  det.start();
  const played: number[] = [];
  const p = new Player(notes, t, { play: (pitch) => played.push(pitch), stopAll() {} }, now);
  p.hear = { L: true, R: false };
  const w = new WaitController(t, det, buildSteps(notes, ['R']), now);
  const advance = (sec: number) => {
    for (let i = 0; i < sec / 0.025; i++) {
      clock.t += 0.025;
      p.tick();
    }
  };
  return { clock, t, det, w, advance, played, p };
}

describe('WAIT mode', () => {
  it('stops at the first note until it is played', () => {
    const { t, det, advance } = setup();
    t.play();
    advance(3);
    expect(t.beat()).toBe(0);
    expect(t.isWaiting).toBe(true);
    det.press(60);
    advance(0.5);
    expect(t.beat()).toBeCloseTo(0.5, 1);
  });

  it('never runs past a note you have not played', () => {
    const { t, det, advance, w } = setup();
    t.play();
    det.press(60);
    advance(5);
    expect(t.beat()).toBe(1);
    expect(w.current?.notes[0].pitch).toBe(62);
  });

  it('a wrong note does not count', () => {
    const { t, det, advance } = setup();
    t.play();
    det.press(61);
    advance(1);
    expect(t.beat()).toBe(0);
  });

  it('plays the other hand only as the song moves, and holds it while waiting', () => {
    const { t, det, advance, played } = setup();
    t.play();
    advance(2);
    expect(played).toEqual([]); // left-hand C3 is at the same beat as the note we wait for
    det.press(60);
    advance(0.1);
    expect(played).toEqual([48]);
    det.press(62);
    advance(3);
    expect(played).toEqual([48]); // G2 at beat 2 waits with the right-hand E4
  });

  it('catches up when you play ahead', () => {
    const { t, det, advance } = setup();
    t.setSpeed(0.25);
    t.play();
    det.press(60);
    advance(0.4); // only ~0.1 beat along
    det.press(62); // you already played the next note
    expect(t.beat()).toBeCloseTo(1, 5);
  });

  it('loops: after the last note it goes back to the loop start and waits again', () => {
    const { t, det, advance, w } = setup();
    t.setLoop({ start: 2, end: 4 });
    t.play();
    det.press(64);
    det.press(65);
    advance(3);
    expect(t.loopCount).toBe(1);
    expect(t.beat()).toBeCloseTo(2, 6);
    expect(w.current?.notes[0].pitch).toBe(64);
  });

  it('playing while paused does not move the song', () => {
    const { t, det, advance } = setup();
    det.press(60);
    advance(1);
    expect(t.beat()).toBe(0);
    t.play();
    advance(1);
    expect(t.beat()).toBe(0); // still waiting for C4
  });
});

describe('WAIT mode hesitation (for progress)', () => {
  it('reports how long the song waited for each note', () => {
    const { t, det, advance, w } = setup();
    const waits: number[] = [];
    w.onStep = (_s, _at, waited) => waits.push(waited);
    t.play();
    advance(2); // the song has been waiting at the first note for 2 s
    det.press(60);
    advance(0.5); // you play the next note before the song reaches it
    det.press(62);
    expect(waits[0]).toBeCloseTo(2, 1);
    expect(waits[1]).toBe(0);
  });
});
