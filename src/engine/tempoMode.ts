// TEMPO mode: the song plays at a fixed speed and does NOT wait. Each note
// (or chord) of the hand(s) you're practicing is judged: a hit if you play it
// within a short window around its time, a miss if the window passes. Each
// loop pass gets a score, and (if you like) a rough pass slows the song down.

import type { NoteDetector } from '../audio/NoteDetector';
import type { Step } from '../song/steps';
import type { Transport } from './transport';

export interface PassStats {
  hits: number;
  misses: number;
  /** Average timing of hits, seconds (negative = early). */
  avgOffset: number;
}

export interface Judgement {
  step: Step;
  hit: boolean;
  /** Seconds early (−) or late (+); only for hits. */
  offset: number;
}

const EARLY = 0.3; // seconds before a note that playing it counts
const LATE = 0.35; // seconds after (detection itself takes ~0.05 s)
const TICK_MS = 20;

export class TempoController {
  private idx = 0;
  private id = 0;
  private armedIdx = -1;
  private offsets: number[] = [];
  private offs: (() => void)[] = [];
  private timer: ReturnType<typeof setInterval>;
  stats: PassStats = { hits: 0, misses: 0, avgOffset: 0 };
  /** The step being listened for right now (for the on-screen ring). */
  current: Step | null = null;
  heard = new Set<number>();
  onJudge: ((j: Judgement) => void) | null = null;
  /** Called at the end of each loop pass (and the end of the song). */
  onPass: ((s: PassStats) => void) | null = null;

  constructor(
    private t: Transport,
    private det: NoteDetector,
    private steps: Step[],
    private now: () => number,
  ) {
    this.offs.push(
      t.on((e) => {
        if (e === 'wrap' || e === 'end') {
          if (e === 'end') this.tick(true);
          this.finishPass();
          if (e === 'wrap') this.resetTo(t.loop?.start ?? 0);
        } else if (e === 'seek' || e === 'play') {
          this.resetTo(t.beat());
          this.stats = { hits: 0, misses: 0, avgOffset: 0 };
          this.offsets = [];
          if (e === 'play') this.tick(); // listen for the first note right away
        }
      }),
      det.on((ev) => {
        if (ev.type === 'match' && ev.id === this.id && this.armedIdx === this.idx) this.judge(true, ev.firstStrike);
        if (ev.type === 'progress' && ev.id === this.id) this.heard = new Set(ev.got);
      }),
    );
    t.setHold(null);
    this.resetTo(t.beat());
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  dispose() {
    clearInterval(this.timer);
    this.offs.forEach((f) => f());
    this.det.expect(null);
  }

  private resetTo(beat: number) {
    this.idx = this.steps.findIndex((s) => s.beat >= beat - 1e-6);
    if (this.idx < 0) this.idx = this.steps.length;
    this.armedIdx = -1;
    this.current = null;
    this.heard = new Set();
    this.det.expect(null);
  }

  private inPass(s: Step | undefined): s is Step {
    return !!s && s.beat < (this.t.loop?.end ?? Infinity) - 1e-6;
  }

  tick(final = false) {
    if (!this.t.isPlaying && !final) return;
    const now = this.now();
    for (let guard = 0; guard < 64; guard++) {
      const s = this.steps[this.idx];
      if (!this.inPass(s)) return;
      const due = this.t.timeOfBeat(s.beat);
      if (final || now > due + LATE) {
        this.judge(false, 0);
        continue;
      }
      if (this.armedIdx !== this.idx && now >= due - EARLY) {
        this.armedIdx = this.idx;
        this.current = s;
        this.heard = new Set();
        this.id++;
        // The listener also accepts presses shortly before `since`.
        this.det.expect({ id: this.id, pitches: s.notes.map((n) => n.pitch), since: due - EARLY + 0.15 });
      }
      return;
    }
  }

  private judge(hit: boolean, at: number) {
    const s = this.steps[this.idx];
    if (!s) return;
    const offset = hit ? at - this.t.timeOfBeat(s.beat) : 0;
    if (hit) {
      this.stats.hits++;
      this.offsets.push(offset);
      this.stats.avgOffset = this.offsets.reduce((a, b) => a + b, 0) / this.offsets.length;
    } else this.stats.misses++;
    this.onJudge?.({ step: s, hit, offset });
    this.idx++;
    this.armedIdx = -1;
    this.current = null;
    this.heard = new Set();
    this.det.expect(null);
    if (hit) this.tick(); // the next note may already be due
  }

  private finishPass() {
    if (this.stats.hits + this.stats.misses > 0) this.onPass?.({ ...this.stats });
    this.stats = { hits: 0, misses: 0, avgOffset: 0 };
    this.offsets = [];
  }
}

/**
 * Automatic speed after a loop pass: a rough pass (under 70%) slows down by
 * 10 points; two clean passes in a row (95%+) speed back up by 5, but never
 * past the speed you chose. Returns the new speed and why.
 */
export function autoSpeed(
  pass: PassStats,
  speed: number,
  chosen: number,
  cleanStreak: number,
): { speed: number; cleanStreak: number; note: string | null } {
  const total = pass.hits + pass.misses;
  if (!total) return { speed, cleanStreak, note: null };
  const acc = pass.hits / total;
  if (acc < 0.7) {
    const next = Math.max(0.25, Math.round((speed - 0.1) * 20) / 20);
    return { speed: next, cleanStreak: 0, note: next < speed ? `Slowing to ${Math.round(next * 100)}%` : null };
  }
  if (acc >= 0.95) {
    const streak = cleanStreak + 1;
    if (streak >= 2 && speed < chosen - 1e-6) {
      const next = Math.min(chosen, Math.round((speed + 0.05) * 20) / 20);
      return { speed: next, cleanStreak: 0, note: `Clean! Back up to ${Math.round(next * 100)}%` };
    }
    return { speed, cleanStreak: streak, note: null };
  }
  return { speed, cleanStreak: 0, note: null };
}
