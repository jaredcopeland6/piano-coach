// Progress per measure. Each time you play through a measure in a listening
// mode it's marked clean (every note played without a miss or a long
// hesitation) or rough. A measure's status comes from its last three passes.
// Progress is kept per PRINTED measure, so both times through a repeat count
// toward the same measure.

import type { MeasureInfo } from '../song/types';

export interface MeasureProgress {
  plays: number;
  clean: number;
  /** Last few passes, oldest first: 1 = clean, 0 = rough. */
  recent: number[];
  /** Fastest speed (fraction of written tempo) at which it went clean. */
  bestCleanSpeed: number;
  lastPlayed: number;
}

export type SongProgress = Record<string, MeasureProgress>;
export type MeasureStatus = 'new' | 'trouble' | 'learning' | 'solid';

/** Waiting longer than this for a note (WAIT / FOLLOW) counts as a stumble. */
export const HESITATION_SEC = 1.5;

export function statusOf(p: MeasureProgress | undefined): MeasureStatus {
  if (!p || !p.recent.length) return 'new';
  const last3 = p.recent.slice(-3);
  if (last3.length === 3 && last3.every((x) => x === 1)) return 'solid';
  if (last3.filter((x) => x === 0).length >= 2 || (last3.length === 1 && last3[0] === 0)) return 'trouble';
  return 'learning';
}

export class ProgressTracker {
  private pending = new Map<number, boolean>();

  constructor(
    private measures: MeasureInfo[],
    public data: SongProgress = {},
  ) {}

  /** A note/chord in measure `index` (playing order) was played well or not. */
  record(index: number, ok: boolean) {
    this.pending.set(index, (this.pending.get(index) ?? true) && ok);
  }

  /**
   * The playhead is at `beat`: finish every measure it has fully passed.
   * Returns true if anything was saved.
   */
  passed(beat: number, speed: number): boolean {
    let changed = false;
    for (const [i, ok] of [...this.pending]) {
      const m = this.measures[i];
      if (m && m.startBeat + m.beats <= beat + 1e-6) {
        this.finish(i, ok, speed);
        changed = true;
      }
    }
    return changed;
  }

  /** Finish everything pending (end of a loop pass or of the song). */
  finishAll(speed: number): boolean {
    const had = this.pending.size > 0;
    for (const [i, ok] of [...this.pending]) this.finish(i, ok, speed);
    return had;
  }

  /** Forget unfinished measures (you jumped somewhere else). */
  discard() {
    this.pending.clear();
  }

  private finish(i: number, ok: boolean, speed: number) {
    this.pending.delete(i);
    const key = this.measures[i]?.number;
    if (key === undefined) return;
    const d = this.data[key] ?? { plays: 0, clean: 0, recent: [], bestCleanSpeed: 0, lastPlayed: 0 };
    d.plays++;
    if (ok) {
      d.clean++;
      d.bestCleanSpeed = Math.max(d.bestCleanSpeed, Math.round(speed * 100) / 100);
    }
    d.recent = [...d.recent, ok ? 1 : 0].slice(-5);
    d.lastPlayed = Date.now();
    this.data[key] = d;
  }

  status(index: number): MeasureStatus {
    return statusOf(this.data[this.measures[index]?.number]);
  }
}

/** Counts of printed measures by status, for the song list. */
export function summarize(measures: MeasureInfo[], data: SongProgress | undefined) {
  const out = { total: 0, solid: 0, learning: 0, trouble: 0, new: 0 };
  const seen = new Set<string>();
  for (const m of measures) {
    if (seen.has(m.number)) continue;
    seen.add(m.number);
    out.total++;
    out[statusOf(data?.[m.number])]++;
  }
  return out;
}

/**
 * A tight stretch to loop for the trouble spots: starting at the first
 * trouble measure (playing order), taking in following trouble measures
 * while there's at most one OK measure between them, up to `max` measures.
 * Null if there's no trouble.
 */
export function troubleLoop(measures: MeasureInfo[], data: SongProgress, max = 6): { from: number; to: number } | null {
  const idx = measures.map((m, i) => (statusOf(data[m.number]) === 'trouble' ? i : -1)).filter((i) => i >= 0);
  if (!idx.length) return null;
  const from = idx[0];
  let to = from;
  for (const i of idx.slice(1)) {
    if (i - to > 2 || i - from >= max) break;
    to = i;
  }
  return { from, to };
}
