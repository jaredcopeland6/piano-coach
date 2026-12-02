// Detectors that get exact key presses rather than sound: the on-screen
// keyboard (for testing without a piano) and a MIDI keyboard. Matching a
// chord is simple here: every wanted key pressed, within the chord spread.

import { Emitter, type DetectorEvent, type Expectation, type NoteDetector } from './NoteDetector';

/** A press up to this long before listening starts still counts (like the mic). */
const EARLY_GRACE = 0.15;

export class KeyPressDetector implements NoteDetector {
  running = false;
  /** Seconds a chord's notes may be spread over (follows the "Chords" setting). */
  chordWindow = 0.6;
  protected events = new Emitter<DetectorEvent>();
  private exp: (Expectation & { done: boolean }) | null = null;
  private presses: { pitch: number; time: number; used: boolean }[] = [];

  constructor(
    readonly kind: NoteDetector['kind'],
    protected now: () => number,
  ) {}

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
    if (e) this.check(this.now());
  }

  synthNote() {}

  on(fn: (e: DetectorEvent) => void) {
    return this.events.on(fn);
  }

  /** A key was pressed (at clock time `time`, default now). */
  press(pitch: number, time = this.now()) {
    if (!this.running) return;
    this.events.emit({ type: 'strike', pitch, time, rise: 20, level: 30 });
    this.presses = this.presses.filter((p) => time - p.time < 3);
    this.presses.push({ pitch, time, used: false });
    this.check(time);
  }

  private check(now: number) {
    const e = this.exp;
    if (!e || e.done) return;
    const from = e.since - EARLY_GRACE;
    // Latest unused press of each wanted key since listening started.
    const at = new Map<number, number>();
    for (const p of this.presses) if (!p.used && p.time >= from && e.pitches.includes(p.pitch)) at.set(p.pitch, p.time);
    if (!at.size) return;
    // Only presses within the chord spread of the latest one count together.
    const latest = Math.max(...at.values());
    for (const [p, t] of at) if (latest - t > this.chordWindow) at.delete(p);
    if (at.size < e.pitches.length) {
      this.events.emit({ type: 'progress', id: e.id, got: [...at.keys()] });
      return;
    }
    e.done = true;
    // Each press counts once.
    for (const p of this.presses) if (at.get(p.pitch) === p.time) p.used = true;
    this.events.emit({ type: 'match', id: e.id, pitches: e.pitches, time: now, firstStrike: Math.min(...at.values()) });
  }
}
