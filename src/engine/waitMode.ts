// WAIT mode: the song moves at the chosen speed until the next note (or
// chord) for the hand(s) you're practicing reaches the keyboard, then stops
// there until you play it. Play it early and the song catches up to you.
// It never moves past a note you haven't played.

import type { NoteDetector } from '../audio/NoteDetector';
import type { Step } from '../song/steps';
import type { Transport } from './transport';

export interface WaitStats {
  hits: number;
  /** Seconds from when the song reached the note to when you played it. */
  lastWait: number;
}

export class WaitController {
  private idx = 0;
  private id = 0;
  private armedAt = 0;
  private offs: (() => void)[] = [];
  current: Step | null = null;
  /** Notes of the current step heard so far (chords can arrive a note at a time). */
  heard = new Set<number>();
  stats: WaitStats = { hits: 0, lastWait: 0 };
  onChange: (() => void) | null = null;
  /**
   * Called when you play a step: when you started playing it, and how long
   * the song had been stopped waiting for you (0 if you were on time or early).
   */
  onStep: ((step: Step, at: number, waited: number) => void) | null = null;
  /**
   * If you play ahead by no more than this many beats, don't jump the song
   * to you; let something else (FOLLOW mode) glide it there. 0 = always jump.
   */
  glideBeats = 0;

  constructor(
    private t: Transport,
    private det: NoteDetector,
    private steps: Step[],
    private now: () => number,
  ) {
    this.offs.push(
      t.on((e) => {
        if (e === 'wrap') this.resetTo(t.loop?.start ?? 0);
        else if (e === 'seek') this.resetTo(t.beat());
        else if (e === 'play') this.arm(); // fresh start time for what counts
        else if (e === 'end') this.det.expect(null);
      }),
      det.on((ev) => {
        if (ev.type === 'match' && ev.id === this.id) this.onMatch(ev.firstStrike);
        if (ev.type === 'progress' && ev.id === this.id) {
          this.heard = new Set(ev.got);
          this.onChange?.();
        }
      }),
    );
    this.resetTo(t.beat());
  }

  dispose() {
    this.offs.forEach((f) => f());
    this.det.expect(null);
    this.t.setHold(null);
  }

  private resetTo(beat: number) {
    this.idx = this.steps.findIndex((s) => s.beat >= beat - 1e-6);
    if (this.idx < 0) this.idx = this.steps.length;
    this.arm();
  }

  private arm() {
    this.heard = new Set();
    const s = this.steps[this.idx];
    const loopEnd = this.t.loop?.end ?? Infinity;
    if (!s || s.beat >= loopEnd - 1e-6) {
      // Nothing left to play in this pass: run on to the loop end (or the song end).
      this.current = null;
      this.t.setHold(null);
      this.det.expect(null);
      this.onChange?.();
      return;
    }
    this.current = s;
    this.t.setHold(s.beat);
    this.id++;
    this.armedAt = this.now();
    this.det.expect({ id: this.id, pitches: s.notes.map((n) => n.pitch), since: this.armedAt });
    this.onChange?.();
  }

  private onMatch(at: number) {
    const s = this.current;
    if (!s) return;
    if (!this.t.isPlaying) {
      // Played while paused: don't move; listen again once you press Play.
      this.arm();
      return;
    }
    const reachedAt = this.t.isWaiting ? this.armedAt : this.now();
    const played = Math.min(at, this.now());
    const waited = this.t.isWaiting ? Math.max(0, played - this.t.timeOfBeat(s.beat)) : 0;
    this.stats = { hits: this.stats.hits + 1, lastWait: Math.max(0, this.now() - reachedAt) };
    // Played ahead of the song: catch up to you (jump, unless it's close
    // enough to glide).
    const behind = s.beat - this.t.beat();
    if (behind > 1e-6 && behind > this.glideBeats) this.t.jump(s.beat);
    this.idx++;
    this.arm();
    this.onStep?.(s, played, waited);
  }
}
