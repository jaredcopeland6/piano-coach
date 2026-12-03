// From notes read off a video to a song: which hand plays each note (by
// colour), a tempo guess, and measures.

import { buildMeasures } from '../song/midi';
import { finishSong, MIDDLE_C, pitchName, type Hand, type NoteEvent, type ParsedSong } from '../song/types';
import { hsv, type Rgb } from './image';
import { median, type VideoNote } from './notes';

export interface HandGuess {
  hands: Hand[];
  /** 'color' = the video colours each hand; 'split' = one colour, split by pitch. */
  source: 'color' | 'split';
  /** Typical colour of each hand's notes (color only). */
  colors?: Record<Hand, Rgb>;
}

const angle = (a: number, b: number) => {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
};

/**
 * Most tutorials colour each hand differently (often green and blue; notes on
 * black keys in a darker shade of the same colour). Group the notes into two
 * colours; the lower-sounding group is the left hand.
 */
export function guessHands(notes: VideoNote[], splitPoint = MIDDLE_C): HandGuess {
  const bySplit = (): HandGuess => ({ hands: notes.map((n) => (n.pitch >= splitPoint ? 'R' : 'L')), source: 'split' });
  const hs = notes.map((n) => hsv(n.color));
  const coloured = hs.map(([, s, v]) => s > 0.25 && v > 0.2);
  if (notes.length < 2 || coloured.filter(Boolean).length < notes.length * 0.6) return bySplit();

  // Two-group split on the colour wheel.
  const idx = notes.map((_, i) => i).filter((i) => coloured[i]);
  let c1 = hs[idx[0]][0];
  let c2 = idx.map((i) => hs[i][0]).reduce((far, h) => (angle(h, c1) > angle(far, c1) ? h : far), c1);
  let group = new Map<number, 0 | 1>();
  for (let it = 0; it < 12; it++) {
    group = new Map(idx.map((i) => [i, angle(hs[i][0], c1) <= angle(hs[i][0], c2) ? 0 : 1]));
    const mean = (g: 0 | 1) => {
      let x = 0;
      let y = 0;
      for (const i of idx)
        if (group.get(i) === g) {
          x += Math.cos((hs[i][0] * Math.PI) / 180);
          y += Math.sin((hs[i][0] * Math.PI) / 180);
        }
      return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
    };
    c1 = mean(0);
    c2 = mean(1);
  }
  const n0 = idx.filter((i) => group.get(i) === 0);
  const n1 = idx.filter((i) => group.get(i) === 1);
  if (angle(c1, c2) < 30 || Math.min(n0.length, n1.length) < Math.max(2, idx.length * 0.05)) return bySplit();

  const meanPitch = (g: number[]) => g.reduce((t, i) => t + notes[i].pitch, 0) / g.length;
  const lowIs0 = meanPitch(n0) <= meanPitch(n1);
  const handOf = (g: 0 | 1): Hand => ((g === 0) === lowIs0 ? 'L' : 'R');
  const typical = (g: number[]): Rgb => [0, 1, 2].map((c) => median(g.map((i) => notes[i].color[c]))) as Rgb;
  // Notes with no clear colour go by pitch, around the border between the hands.
  const border = (meanPitch(n0) + meanPitch(n1)) / 2;
  return {
    hands: notes.map((n, i) => (coloured[i] ? handOf(group.get(i)!) : n.pitch >= border ? 'R' : 'L')),
    source: 'color',
    colors: { L: typical(lowIs0 ? n0 : n1), R: typical(lowIs0 ? n1 : n0) },
  };
}

/** Notes of a chord light up a frame or so apart: start them together. */
export function snapChords(notes: VideoNote[], window = 0.045): VideoNote[] {
  const out = notes.map((n) => ({ ...n })).sort((a, b) => a.start - b.start);
  let groupStart = -Infinity;
  for (const n of out) {
    if (n.start - groupStart <= window) n.start = groupStart;
    else groupStart = n.start;
  }
  return out;
}

/**
 * A tempo guess (beats per minute) from when notes start: the beat length
 * that the most gaps between notes are whole multiples of, beyond chance,
 * leaning toward common tempos. Often off by double or half; the reader can fix it.
 */
export function estimateTempo(starts: number[]): number {
  const t = [...new Set(starts.map((s) => Math.round(s * 1000) / 1000))].sort((a, b) => a - b);
  if (t.length < 8) return 100;
  const diffs: number[] = [];
  for (let i = 0; i < t.length; i++)
    for (let j = i + 1; j < t.length && t[j] - t[i] <= 4; j++) diffs.push(t[j] - t[i]);
  const sigma = 0.03;
  let best = 100;
  let bestScore = -Infinity;
  for (let bpm = 50; bpm <= 180; bpm += 0.5) {
    const p = 60 / bpm;
    let hits = 0;
    for (const d of diffs) {
      const off = d - Math.round(d / p) * p;
      if (Math.round(d / p) >= 1) hits += Math.exp(-(off * off) / (2 * sigma * sigma));
    }
    const chance = (diffs.length * sigma * Math.sqrt(2 * Math.PI)) / p;
    const prior = Math.exp(-(Math.log2(bpm / 100) ** 2) / (2 * 0.6 ** 2));
    const score = (hits - chance) * prior;
    if (score > bestScore) {
      bestScore = score;
      best = bpm;
    }
  }
  return Math.round(best);
}

/** Build the song. Beat 0 is the first note; measures are 4 beats. */
export function videoSong(
  notes: VideoNote[],
  hands: Hand[],
  opts: { title: string; fileName: string; bpm: number; handSource: 'color' | 'split'; splitPoint?: number },
): ParsedSong {
  const t0 = notes.reduce((m, n) => Math.min(m, n.start), Infinity);
  const perSec = opts.bpm / 60;
  const events: NoteEvent[] = notes.map((n, i) => ({
    pitch: n.pitch,
    name: pitchName(n.pitch),
    startBeat: (n.start - t0) * perSec,
    durationBeats: Math.max(0.05, (n.end - n.start) * perSec),
    hand: hands[i],
    measure: 0,
  }));
  const last = events.reduce((m, n) => Math.max(m, n.startBeat + n.durationBeats), 0);
  return finishSong(
    {
      title: opts.title,
      fileName: opts.fileName,
      source: 'video',
      measures: buildMeasures([{ beat: 0, beats: 4 }], last),
      tempos: [{ beat: 0, bpm: opts.bpm }],
      handSource: opts.handSource,
      splitPoint: opts.splitPoint ?? MIDDLE_C,
    },
    events,
  );
}
