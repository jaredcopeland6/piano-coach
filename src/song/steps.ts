// A "step" is everything that has to be pressed together: one note, or a
// chord. WAIT mode stops at each step until you play it.

import type { Hand, NoteEvent } from './types';

export interface Step {
  beat: number;
  measure: number;
  notes: NoteEvent[];
}

/**
 * Group notes that start together. `tolerance` (in beats) absorbs the small
 * timing spread of MIDI files recorded by a real player.
 */
export function buildSteps(notes: NoteEvent[], hands: readonly Hand[], tolerance = 0.04): Step[] {
  const steps: Step[] = [];
  for (const n of notes) {
    if (!hands.includes(n.hand)) continue;
    const last = steps[steps.length - 1];
    if (last && n.startBeat - last.beat <= tolerance) last.notes.push(n);
    else steps.push({ beat: n.startBeat, measure: n.measure, notes: [n] });
  }
  return steps;
}
