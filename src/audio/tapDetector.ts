// "Play" by tapping the on-screen keyboard. For trying WAIT mode without a
// piano, and for the automated tests. Chords: tap the notes within a second.

import { Emitter, type DetectorEvent, type Expectation, type NoteDetector } from './NoteDetector';


export class TapDetector implements NoteDetector {
  readonly kind = 'tap' as const;
  running = false;
  private events = new Emitter<DetectorEvent>();
  private exp: (Expectation & { done: boolean }) | null = null;
  private presses: { pitch: number; time: number }[] = [];
  /** Seconds a chord's taps may be spread over (follows the "Chords" setting). */
  chordWindow = 0.6;

  constructor(private now: () => number) {}

  async start() {
    this.running = true;
    this.events.emit({ type: 'state', running: true });
  }

  stop() {
    this.running = false;
    this.events.emit({ type: 'state', running: false });
  }

  expect(e: Expectation | null) {
    this.exp = e ? { ...e, done: false } : null;
    this.presses = [];
  }

  synthNote() {}

  on(fn: (e: DetectorEvent) => void) {
    return this.events.on(fn);
  }

  press(pitch: number) {
    if (!this.running) return;
    const time = this.now();
    this.events.emit({ type: 'strike', pitch, time, rise: 20, level: 30 });
    const e = this.exp;
    if (!e || e.done) return;
    this.presses = this.presses.filter((p) => time - p.time <= this.chordWindow && p.pitch !== pitch);
    this.presses.push({ pitch, time });
    const got = e.pitches.filter((p) => this.presses.some((x) => x.pitch === p));
    if (got.length < e.pitches.length) {
      if (got.length) this.events.emit({ type: 'progress', id: e.id, got });
      return;
    }
    e.done = true;
    const first = Math.min(...this.presses.map((x) => x.time));
    this.presses = [];
    this.events.emit({ type: 'match', id: e.id, pitches: e.pitches, time, firstStrike: first });
  }
}
