import { describe, expect, it } from 'vitest';
import { TempoMap } from '../src/engine/tempoMap';
import { Transport } from '../src/engine/transport';

class FakeClock {
  t = 100;
  now = () => this.t;
}

describe('TempoMap', () => {
  const map = new TempoMap([
    { beat: 0, bpm: 60 },
    { beat: 4, bpm: 120 },
  ]);
  it('converts beats to seconds across a tempo change', () => {
    expect(map.secondsAt(2)).toBe(2);
    expect(map.secondsAt(4)).toBe(4);
    expect(map.secondsAt(6)).toBe(5);
  });
  it('converts back', () => {
    expect(map.beatAt(5)).toBe(6);
    expect(map.beatAt(1)).toBe(1);
  });
  it('fills in a default when the first tempo starts late', () => {
    const m = new TempoMap([{ beat: 8, bpm: 90 }]);
    expect(m.bpmAt(0)).toBe(90);
  });
});

describe('Transport', () => {
  const setup = (total = 16) => {
    const clock = new FakeClock();
    const t = new Transport(new TempoMap([{ beat: 0, bpm: 60 }]), clock, total);
    return { clock, t };
  };

  it('advances with the clock and stops when paused', () => {
    const { clock, t } = setup();
    t.play();
    clock.t += 3;
    expect(t.beat()).toBeCloseTo(3);
    t.pause();
    clock.t += 10;
    expect(t.beat()).toBeCloseTo(3);
  });

  it('runs at half speed', () => {
    const { clock, t } = setup();
    t.setSpeed(0.5);
    t.play();
    clock.t += 4;
    expect(t.beat()).toBeCloseTo(2);
    expect(t.timeOfBeat(3)).toBeCloseTo(clock.t + 2);
  });

  it('changing speed mid-play keeps the position', () => {
    const { clock, t } = setup();
    t.play();
    clock.t += 2;
    t.setSpeed(0.25);
    expect(t.beat()).toBeCloseTo(2);
    clock.t += 4;
    expect(t.beat()).toBeCloseTo(3);
  });

  it('wraps the A–B loop at exactly the right time', () => {
    const { clock, t } = setup();
    t.setLoop({ start: 4, end: 8 });
    expect(t.beat()).toBe(4);
    t.play();
    clock.t += 5.5; // 1.5 beats past the end
    expect(t.update()).toBe(true);
    expect(t.beat()).toBeCloseTo(5.5);
    expect(t.loopCount).toBe(1);
  });

  it('stops at the end of the song', () => {
    const { clock, t } = setup(8);
    let ended = false;
    t.on((e) => e === 'end' && (ended = true));
    t.play();
    clock.t += 9;
    t.update();
    expect(ended).toBe(true);
    expect(t.isPlaying).toBe(false);
    expect(t.beat()).toBe(8);
    t.play(); // starts over
    expect(t.beat()).toBe(0);
  });
});

import { Player } from '../src/engine/player';
import type { NoteEvent } from '../src/song/types';

describe('Player (sound scheduling)', () => {
  const notes: NoteEvent[] = Array.from({ length: 8 }, (_, i) => ({
    pitch: 60 + i,
    startBeat: i,
    durationBeats: 1,
    hand: i % 2 ? 'L' : 'R',
    measure: 0,
  }));

  function run(setup: (t: Transport, p: Player) => void, seconds: number) {
    const clock = new FakeClock();
    const t = new Transport(new TempoMap([{ beat: 0, bpm: 60 }]), clock, 8);
    const played: { pitch: number; time: number }[] = [];
    const p = new Player(notes, t, { play: (pitch, _d, time) => played.push({ pitch, time: time - 100 }), stopAll() {} }, clock.now);
    setup(t, p);
    t.play();
    for (let i = 0; i < seconds / 0.025; i++) {
      clock.t += 0.025;
      p.tick();
    }
    p.dispose();
    return played;
  }

  it('plays every note once, on time', () => {
    const played = run(() => {}, 9);
    expect(played.map((x) => x.pitch)).toEqual([60, 61, 62, 63, 64, 65, 66, 67]);
    played.forEach((x, i) => expect(x.time).toBeCloseTo(i, 6));
  });

  it('loops seamlessly: the next pass is scheduled exactly when the last ends', () => {
    const played = run((t) => t.setLoop({ start: 2, end: 5 }), 9.5);
    expect(played.map((x) => x.pitch)).toEqual([62, 63, 64, 62, 63, 64, 62, 63, 64, 62]);
    played.forEach((x, i) => expect(x.time).toBeCloseTo(i, 6));
  });

  it('can mute one hand', () => {
    const played = run((_, p) => (p.hear = { L: false, R: true }), 9);
    expect(played.map((x) => x.pitch)).toEqual([60, 62, 64, 66]);
  });
});
