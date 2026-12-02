// What every way of hearing you play looks like to the rest of the app:
// the microphone, on-screen keys (for testing), and later a MIDI keyboard.
// The practice modes only ever talk to this interface.

import type { AnalyzerEvent, Expectation, FrameInfo } from './dsp/analyzer';

export type { Expectation };

export type DetectorEvent =
  | AnalyzerEvent
  | { type: 'frame'; frame: FrameInfo }
  | { type: 'recording'; samples: Float32Array; sampleRate: number }
  | { type: 'state'; running: boolean; error?: string };

export interface NoteDetector {
  readonly kind: 'mic' | 'tap' | 'midi';
  readonly running: boolean;
  /** Start listening. Call from a tap (iPhone needs that for audio). */
  start(): Promise<void>;
  stop(): void;
  /** What to listen for next (null = nothing). */
  expect(e: Expectation | null): void;
  /** The app's own speaker is about to play this note at this clock time. */
  synthNote(pitch: number, time: number): void;
  on(fn: (e: DetectorEvent) => void): () => void;
}

export class Emitter<E> {
  private fns = new Set<(e: E) => void>();
  on(fn: (e: E) => void): () => void {
    this.fns.add(fn);
    return () => this.fns.delete(fn);
  }
  emit(e: E) {
    for (const fn of this.fns) fn(e);
  }
}
