// Feeds the song's notes to the synth a little ahead of time, so the sound
// is exactly on the beat even if the screen stutters. It also pre-schedules
// the start of the next loop pass so the A–B loop has no hiccup at the seam.

import type { Hand, NoteEvent } from '../song/types';
import type { Transport } from './transport';

export interface NoteSink {
  play(pitch: number, durationSec: number, time: number, velocity?: number): void;
  stopAll(): void;
}

const LOOKAHEAD = 0.15; // seconds of sound scheduled in advance
const TICK_MS = 25;

export class Player {
  hear: Record<Hand, boolean> = { L: true, R: true };
  private scheduledTo = 0;
  private nextPassTo: number | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private off: () => void;

  constructor(
    private notes: NoteEvent[],
    private transport: Transport,
    private sink: NoteSink,
    private now: () => number,
  ) {
    this.off = transport.on((e) => {
      if (e === 'wrap') {
        this.scheduledTo = this.nextPassTo ?? transport.loop?.start ?? 0;
        this.nextPassTo = null;
        return;
      }
      if (e === 'speed') return;
      if (e !== 'play') this.sink.stopAll();
      this.scheduledTo = transport.beat();
      this.nextPassTo = null;
      if (e === 'play') this.tick(); // first notes sound right away, not a tick late
    });
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  setNotes(notes: NoteEvent[]) {
    this.notes = notes;
  }

  dispose() {
    this.off();
    if (this.timer) clearInterval(this.timer);
    this.sink.stopAll();
  }

  tick() {
    const t = this.transport;
    t.update();
    if (!t.isPlaying) return;
    const horizonT = this.now() + LOOKAHEAD;
    const horizon = t.beatAtTime(horizonT);
    const loop = t.loop;
    if (loop && horizon >= loop.end) {
      this.schedule(this.scheduledTo, loop.end, (b) => t.timeOfBeat(b));
      this.scheduledTo = loop.end;
      // The next pass starts the instant this one ends.
      const endT = t.timeOfBeat(loop.end);
      const startSec = t.map.secondsAt(loop.start);
      const into = Math.min(t.map.beatAt(startSec + (horizonT - endT) * t.speed), loop.end);
      const from = this.nextPassTo ?? loop.start;
      this.schedule(from, into, (b) => endT + (t.map.secondsAt(b) - startSec) / t.speed);
      this.nextPassTo = Math.max(from, into);
    } else if (horizon > this.scheduledTo) {
      this.schedule(this.scheduledTo, horizon, (b) => t.timeOfBeat(b));
      this.scheduledTo = horizon;
    }
  }

  private schedule(from: number, to: number, timeOf: (beat: number) => number) {
    if (to <= from) return;
    const now = this.now();
    for (let i = lowerBound(this.notes, from); i < this.notes.length; i++) {
      const n = this.notes[i];
      if (n.startBeat >= to) break;
      if (!this.hear[n.hand]) continue;
      this.sink.play(
        n.pitch,
        this.transport.spanSeconds(n.startBeat, n.durationBeats),
        Math.max(now, timeOf(n.startBeat)),
        n.velocity ?? 0.7,
      );
    }
  }
}

/** First index whose note starts at or after `beat`. */
export function lowerBound(notes: NoteEvent[], beat: number): number {
  let lo = 0;
  let hi = notes.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    // Exact comparison on purpose: scheduling windows are half-open
    // [from, to), and any tolerance here would schedule a note twice.
    if (notes[mid].startBeat < beat) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
