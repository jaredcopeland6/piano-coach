// The one shape every song is turned into, whatever file it came from.
// A "beat" is always a quarter note, so 3/4 measures are 3 beats long and
// 6/8 measures are 3 beats long too.

export type Hand = 'L' | 'R';

export interface NoteEvent {
  /** MIDI note number: 60 = middle C (C4), 21 = lowest A, 108 = top C. */
  pitch: number;
  startBeat: number;
  durationBeats: number;
  hand: Hand;
  /** Index into Song.measures (playing order, after repeats are unrolled). */
  measure: number;
  /** Spelled name from the score when we have one, e.g. "F♯4" or "B♭3". */
  name?: string;
  velocity?: number;
}

export interface MeasureInfo {
  /** Position in playing order, 0-based. */
  index: number;
  /** The number printed in the score, e.g. "12". */
  number: string;
  /** 1 the first time this printed measure is played, 2 on the repeat, … */
  pass: number;
  /** Position of this measure in the file (MusicXML), before repeats are unrolled. */
  source?: number;
  startBeat: number;
  beats: number;
}

export interface TempoPoint {
  beat: number;
  /** Quarter notes per minute. */
  bpm: number;
}

/** staff/track = from the file · color = from the video's note colours · split = by pitch. */
export type HandSource = 'staff' | 'track' | 'color' | 'split';

export interface Song {
  id: string;
  title: string;
  fileName: string;
  source: 'musicxml' | 'midi' | 'video';
  notes: NoteEvent[];
  measures: MeasureInfo[];
  tempos: TempoPoint[];
  totalBeats: number;
  /** How hands were decided. "split" means by pitch, around splitPoint. */
  handSource: HandSource;
  splitPoint: number;
  addedAt: number;
}

export type ParsedSong = Omit<Song, 'id' | 'addedAt'>;

export const MIDDLE_C = 60;

const SHARP_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];

export function pitchName(pitch: number): string {
  return SHARP_NAMES[((pitch % 12) + 12) % 12] + (Math.floor(pitch / 12) - 1);
}

export function noteLabel(n: NoteEvent): string {
  return n.name ?? pitchName(n.pitch);
}

export function measureLabel(m: MeasureInfo): string {
  return m.pass > 1 ? `${m.number} (${ordinal(m.pass)})` : m.number;
}

function ordinal(n: number): string {
  return n === 2 ? '2nd' : n === 3 ? '3rd' : `${n}th`;
}

/** Put notes in a stable order and give each its measure index. */
export function finishSong(
  base: Omit<ParsedSong, 'notes' | 'totalBeats'>,
  notes: NoteEvent[],
): ParsedSong {
  notes.sort((a, b) => a.startBeat - b.startBeat || a.pitch - b.pitch);
  for (const n of notes) n.measure = measureIndexAt(base.measures, n.startBeat);
  const last = base.measures[base.measures.length - 1];
  const measuresEnd = last ? last.startBeat + last.beats : 0;
  const notesEnd = notes.reduce((m, n) => Math.max(m, n.startBeat + n.durationBeats), 0);
  return { ...base, notes, totalBeats: Math.max(measuresEnd, notesEnd) };
}

export function measureIndexAt(measures: MeasureInfo[], beat: number): number {
  let lo = 0;
  let hi = measures.length - 1;
  if (hi < 0) return 0;
  const b = beat + 1e-6;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (measures[mid].startBeat <= b) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Re-decide hands by pitch: at or above the split point is the right hand. */
export function splitHands(song: Song, splitPoint: number): Song {
  return {
    ...song,
    splitPoint,
    notes: song.notes.map((n) => ({ ...n, hand: n.pitch >= splitPoint ? 'R' : 'L' })),
  };
}
