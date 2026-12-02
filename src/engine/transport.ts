// The playhead: where in the song we are, in beats.
//
// It is driven by a clock (the audio clock in the app, a fake one in tests),
// so the picture and the sound can never drift apart. Speed is a fraction of
// the score's own tempo (0.25 – 1.0). The loop, when set, wraps exactly at
// its end so the next pass starts on time.

import { TempoMap } from './tempoMap';

export interface Clock {
  /** Seconds, increasing. */
  now(): number;
}

export type TransportEvent = 'play' | 'pause' | 'seek' | 'jump' | 'wrap' | 'end' | 'speed';

export interface Loop {
  start: number;
  end: number;
}

export class Transport {
  private playing = false;
  private anchorTime = 0;
  private anchorBeat = 0;
  private _speed = 1;
  private _loop: Loop | null = null;
  private _hold: number | null = null;
  private listeners = new Set<(e: TransportEvent) => void>();
  loopCount = 0;

  constructor(
    readonly map: TempoMap,
    private clock: Clock,
    readonly totalBeats: number,
  ) {}

  on(fn: (e: TransportEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(e: TransportEvent) {
    for (const fn of this.listeners) fn(e);
  }

  get isPlaying() {
    return this.playing;
  }

  get speed() {
    return this._speed;
  }

  get loop() {
    return this._loop;
  }

  /** WAIT mode: the beat the playhead stops at until you play it (null = none). */
  get hold() {
    return this._hold;
  }

  /** True while playing but stopped at the hold point, waiting for you. */
  get isWaiting(): boolean {
    return this.playing && this._hold !== null && this.rawBeatAt(this.clock.now()) >= this._hold;
  }

  /**
   * Set where the playhead must stop. If it was already stopped at the old
   * hold, it moves on from there now (not from where the clock would have it).
   */
  setHold(beat: number | null) {
    if (this.playing) this.anchor(this.beat());
    this._hold = beat;
  }

  /** Move while playing without counting as a seek (e.g. you played ahead). */
  jump(beat: number) {
    this.anchor(beat);
    this.emit('jump');
  }

  /** Current position in beats. */
  beat(): number {
    if (!this.playing) return this.anchorBeat;
    return this.beatAtTime(this.clock.now());
  }

  /** Where the playhead will be at clock time `t` if nothing changes. */
  beatAtTime(t: number): number {
    if (!this.playing) return this.anchorBeat;
    const raw = this.rawBeatAt(t);
    return this._hold !== null && raw > this._hold ? Math.max(this._hold, this.anchorBeat) : raw;
  }

  private rawBeatAt(t: number): number {
    const sec = this.map.secondsAt(this.anchorBeat) + (t - this.anchorTime) * this._speed;
    return this.map.beatAt(sec);
  }

  /** Clock time at which the playhead reaches `beat` (while playing). */
  timeOfBeat(beat: number): number {
    return this.anchorTime + (this.map.secondsAt(beat) - this.map.secondsAt(this.anchorBeat)) / this._speed;
  }

  /** Length in clock seconds of a span of beats starting at `beat`. */
  spanSeconds(beat: number, beats: number): number {
    return (this.map.secondsAt(beat + beats) - this.map.secondsAt(beat)) / this._speed;
  }

  private anchor(beat: number, time = this.clock.now()) {
    this.anchorBeat = beat;
    this.anchorTime = time;
  }

  play() {
    if (this.playing) return;
    let b = this.anchorBeat;
    if (b >= this.totalBeats - 1e-6) b = this._loop?.start ?? 0;
    if (this._loop && (b < this._loop.start - 1e-6 || b >= this._loop.end)) b = this._loop.start;
    this.anchor(b);
    this.playing = true;
    this.emit('play');
  }

  pause() {
    if (!this.playing) return;
    this.anchor(this.beat());
    this.playing = false;
    this.emit('pause');
  }

  seek(beat: number) {
    const lo = this._loop?.start ?? 0;
    const hi = this._loop?.end ?? this.totalBeats;
    this.anchor(Math.min(Math.max(beat, Math.min(lo, 0)), hi));
    this.emit('seek');
  }

  setSpeed(speed: number) {
    const s = Math.min(Math.max(speed, 0.1), 2);
    if (s === this._speed) return;
    this.anchor(this.beat());
    this._speed = s;
    this.emit('speed');
  }

  setLoop(loop: Loop | null) {
    this._loop = loop && loop.end > loop.start ? loop : null;
    this.loopCount = 0;
    if (this._loop) {
      const b = this.beat();
      if (b < this._loop.start || b >= this._loop.end) this.seek(this._loop.start);
    }
  }

  /**
   * Call often (every frame / scheduler tick). Handles the loop wrap and the
   * end of the song. Returns true if the position jumped.
   */
  update(): boolean {
    if (!this.playing) return false;
    const now = this.clock.now();
    let jumped = false;
    if (this._loop) {
      let guard = 0;
      while (this.beatAtTime(now) >= this._loop.end && guard++ < 1000) {
        // Re-anchor at the exact moment the end was reached, not "now", so
        // the next pass keeps perfect time. (If we were held waiting at the
        // end, the next pass starts now.)
        const heldAtEnd = this._hold !== null && this.rawBeatAt(now) > this._hold;
        this.anchor(this._loop.start, heldAtEnd ? now : this.timeOfBeat(this._loop.end));
        this.loopCount++;
        jumped = true;
        if (heldAtEnd) this._hold = null;
      }
      if (jumped) this.emit('wrap');
    } else if (this.beatAtTime(now) >= this.totalBeats) {
      this.anchor(this.totalBeats);
      this.playing = false;
      this.emit('end');
      jumped = true;
    }
    return jumped;
  }
}
