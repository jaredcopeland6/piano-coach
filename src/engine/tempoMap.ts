// Converts between beats and seconds, following every tempo change in the
// song. Seconds here are "song seconds" at 100% speed.

import type { TempoPoint } from '../song/types';

interface Segment {
  beat: number;
  sec: number;
  bpm: number;
}

export class TempoMap {
  private segs: Segment[] = [];

  constructor(tempos: TempoPoint[]) {
    const sorted = [...tempos].filter((t) => t.bpm > 0).sort((a, b) => a.beat - b.beat);
    if (!sorted.length || sorted[0].beat > 0) sorted.unshift({ beat: 0, bpm: sorted[0]?.bpm ?? 120 });
    let sec = 0;
    for (let i = 0; i < sorted.length; i++) {
      if (i > 0) sec += ((sorted[i].beat - sorted[i - 1].beat) * 60) / sorted[i - 1].bpm;
      this.segs.push({ beat: sorted[i].beat, sec, bpm: sorted[i].bpm });
    }
  }

  private find(key: 'beat' | 'sec', v: number): Segment {
    let lo = 0;
    let hi = this.segs.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.segs[mid][key] <= v) lo = mid;
      else hi = mid - 1;
    }
    return this.segs[lo];
  }

  secondsAt(beat: number): number {
    const s = this.find('beat', beat);
    return s.sec + ((beat - s.beat) * 60) / s.bpm;
  }

  beatAt(sec: number): number {
    const s = this.find('sec', sec);
    return s.beat + ((sec - s.sec) * s.bpm) / 60;
  }

  bpmAt(beat: number): number {
    return this.find('beat', beat).bpm;
  }
}
