// FOLLOW mode: the song keeps moving, at YOUR tempo.
//
// Every time you play a note (or chord) it measures how fast you got there
// from the previous one and updates its idea of your tempo (smoothed, so one
// rushed or late note doesn't yank it around). Between notes it steers the
// song toward where it thinks you are: the last note you played plus the time
// since, at your tempo. It speeds up if you're ahead and eases off if you're
// behind, but it never goes past a note you haven't played yet (WAIT mode's
// hold does that part). A long pause doesn't crash the tempo: it's treated as
// a hesitation, not as you suddenly playing very slowly.

import type { NoteDetector } from '../audio/NoteDetector';
import type { Step } from '../song/steps';
import type { Transport } from './transport';
import { WaitController } from './waitMode';

export interface FollowOptions {
  /** Your starting tempo, as a fraction of the written tempo (the speed slider). */
  startSpeed: number;
  minSpeed?: number;
  maxSpeed?: number;
}

/** How hard it steers toward you: per second of song-time you're apart. */
const GAIN = 1.5;
const TICK_MS = 25;

export class FollowController {
  readonly wait: WaitController;
  /** Passed on from WAIT mode: each step you play and how long it waited. */
  onPlayed: ((s: Step, waited: number) => void) | null = null;
  /** Your current tempo estimate, as a fraction of the written tempo. */
  userSpeed: number;
  private minSpeed: number;
  private maxSpeed: number;
  private last: { beat: number; time: number } | null = null;
  private recent: number[] = [];
  private timer: ReturnType<typeof setInterval>;
  private off: () => void;

  constructor(
    private t: Transport,
    det: NoteDetector,
    steps: Step[],
    private now: () => number,
    opts: FollowOptions,
  ) {
    this.userSpeed = opts.startSpeed;
    this.minSpeed = opts.minSpeed ?? 0.15;
    this.maxSpeed = opts.maxSpeed ?? 1.3;
    this.wait = new WaitController(t, det, steps, now);
    this.wait.glideBeats = 1; // a little ahead: glide to you; further: jump
    this.wait.onStep = (s, at, waited) => {
      this.onStep(s, at);
      this.onPlayed?.(s, waited);
    };
    this.off = t.on((e) => {
      // After a jump in position, the next interval isn't a real tempo sample.
      if (e === 'seek' || e === 'wrap' || e === 'pause') this.last = null;
    });
    t.setSpeed(this.userSpeed);
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  dispose() {
    clearInterval(this.timer);
    this.off();
    this.wait.dispose();
  }

  /** Called with each step you play and when you started playing it. */
  onStep(s: Step, at: number) {
    const last = this.last;
    this.last = { beat: s.beat, time: at };
    if (!last || s.beat <= last.beat) return;
    const songSec = this.t.map.secondsAt(s.beat) - this.t.map.secondsAt(last.beat);
    const dt = at - last.time;
    if (dt < 0.03 || songSec <= 0) return;
    const sample = songSec / dt;
    const expected = songSec / this.userSpeed;
    if (dt > expected * 2.5 && dt - expected > 0.6) {
      // A hesitation (looking for the note): ease off a little, don't crash.
      this.userSpeed = this.clamp(this.userSpeed * 0.92);
      return;
    }
    this.recent.push(this.clamp(sample));
    if (this.recent.length > 4) this.recent.shift();
    const sorted = [...this.recent].sort((a, b) => a - b);
    const median = sorted[sorted.length >> 1];
    this.userSpeed = this.clamp(this.userSpeed + 0.5 * (median - this.userSpeed));
  }

  /** Steer the song toward where you are. */
  tick() {
    const t = this.t;
    if (!t.isPlaying) return;
    const p = t.beat();
    let target = p;
    if (this.last) {
      const sec = t.map.secondsAt(this.last.beat) + (this.now() - this.last.time) * this.userSpeed;
      target = t.map.beatAt(sec);
      if (t.hold !== null) target = Math.min(target, t.hold);
    }
    const apart = t.map.secondsAt(target) - t.map.secondsAt(p); // + = you're ahead of the song
    const speed = this.clamp(this.userSpeed + GAIN * apart);
    if (Math.abs(speed - t.speed) > 0.005) t.setSpeed(speed);
  }

  private clamp(v: number) {
    return Math.min(this.maxSpeed, Math.max(this.minSpeed, v));
  }
}
