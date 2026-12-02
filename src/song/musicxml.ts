// MusicXML (.musicxml / .xml / compressed .mxl) → Song.
//
// What it handles: chords, multiple voices (<backup>/<forward>), two-staff
// piano parts (staff 1 = right hand, staff 2 = left hand), ties (merged into
// one long note), grace and cue notes (skipped), tempo marks, and the playing
// order: repeat signs, 1st/2nd endings, D.C./D.S. al Fine and al Coda.

import { strFromU8, unzipSync } from 'fflate';
import {
  finishSong,
  MIDDLE_C,
  type Hand,
  type HandSource,
  type MeasureInfo,
  type NoteEvent,
  type ParsedSong,
  type TempoPoint,
} from './types';

const STEP: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const ACCIDENTAL: Record<number, string> = { [-2]: '𝄫', [-1]: '♭', 0: '', 1: '♯', 2: '𝄪' };

interface RawNote {
  pitch: number;
  name: string;
  start: number; // beats from the start of its measure
  dur: number;
  staff: number;
  part: number;
  tieStart: boolean;
  tieStop: boolean;
}

interface RawMeasure {
  number: string;
  length: number;
  notes: RawNote[];
  tempos: { at: number; bpm: number }[];
  repeatStart: boolean;
  repeatEnd: boolean;
  repeatTimes: number;
  endings: number[] | null;
  segno: boolean;
  coda: boolean;
  fine: boolean;
  daCapo: boolean;
  dalSegno: boolean;
  toCoda: boolean;
}

/** Turn the file's bytes into MusicXML text, unzipping .mxl if needed. */
export function musicXmlText(bytes: Uint8Array): string {
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    const files = unzipSync(bytes);
    let path: string | undefined;
    const container = files['META-INF/container.xml'];
    if (container) path = strFromU8(container).match(/full-path="([^"]+)"/)?.[1];
    if (!path || !files[path]) {
      path = Object.keys(files).find((k) => !k.startsWith('META-INF') && /\.(xml|musicxml)$/i.test(k));
    }
    if (!path) throw new Error('This .mxl file has no score inside it.');
    return strFromU8(files[path]);
  }
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  return new TextDecoder('utf-8').decode(bytes);
}

const kids = (el: Element, name?: string) =>
  Array.from(el.children).filter((c) => !name || c.tagName === name);
const kid = (el: Element, name: string) => kids(el, name)[0] as Element | undefined;
const num = (el: Element | undefined, name: string): number | undefined => {
  const t = el && kid(el, name)?.textContent;
  if (t == null || t.trim() === '') return undefined;
  const v = Number(t);
  return Number.isFinite(v) ? v : undefined;
};

export function parseMusicXml(text: string, fileName: string, splitPoint = MIDDLE_C): ParsedSong {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) {
    throw new Error('This file is not valid MusicXML.');
  }
  const root = doc.documentElement;
  if (root.tagName === 'score-timewise') {
    throw new Error('This MusicXML is in "timewise" layout, which isn\'t supported. Re-export it from MuseScore.');
  }
  if (root.tagName !== 'score-partwise') throw new Error('This file is not a MusicXML score.');

  const parts = kids(root, 'part');
  if (!parts.length) throw new Error('This score has no parts.');

  const staves: number[] = [];
  const perPart: RawMeasure[][] = parts.map((p, pi) => {
    const r = parsePart(p, pi);
    staves[pi] = r.staves;
    return r.measures;
  });

  // Merge parts measure by measure. Repeat marks come from the first part.
  const count = Math.max(...perPart.map((m) => m.length));
  const measures: RawMeasure[] = [];
  for (let i = 0; i < count; i++) {
    const first = perPart.find((m) => m[i])![i];
    const merged: RawMeasure = { ...first, notes: [], tempos: [...first.tempos] };
    merged.length = Math.max(...perPart.map((m) => m[i]?.length ?? 0));
    for (const pm of perPart) if (pm[i]) merged.notes.push(...pm[i].notes);
    measures.push(merged);
  }

  // Decide hands.
  let handSource: HandSource;
  let handOf: (n: RawNote) => Hand;
  const pitchedParts = perPart.filter((m) => m.some((x) => x.notes.length)).length;
  if (staves.some((s) => s >= 2)) {
    handSource = 'staff';
    handOf = (n) => (staves[n.part] >= 2 ? (n.staff === 1 ? 'R' : 'L') : n.pitch >= splitPoint ? 'R' : 'L');
  } else if (parts.length === 2 && pitchedParts === 2) {
    handSource = 'staff';
    handOf = (n) => (n.part === 0 ? 'R' : 'L');
  } else {
    handSource = 'split';
    handOf = (n) => (n.pitch >= splitPoint ? 'R' : 'L');
  }

  // Unroll repeats into playing order and lay measures end to end.
  const order = playingOrder(measures);
  const infos: MeasureInfo[] = [];
  const passes = new Map<number, number>();
  const tempos: TempoPoint[] = [];
  const notes: (NoteEvent & { tieStart: boolean; tieStop: boolean })[] = [];
  let beat = 0;
  order.forEach((mi, index) => {
    const m = measures[mi];
    const pass = (passes.get(mi) ?? 0) + 1;
    passes.set(mi, pass);
    infos.push({ index, number: m.number, pass, source: mi, startBeat: beat, beats: m.length });
    for (const t of m.tempos) tempos.push({ beat: beat + t.at, bpm: t.bpm });
    for (const n of m.notes) {
      notes.push({
        pitch: n.pitch,
        name: n.name,
        startBeat: beat + n.start,
        durationBeats: n.dur,
        hand: handOf(n),
        measure: index,
        tieStart: n.tieStart,
        tieStop: n.tieStop,
      });
    }
    beat += m.length;
  });

  const title =
    root.querySelector('work > work-title')?.textContent?.trim() ||
    root.querySelector('movement-title')?.textContent?.trim() ||
    fileName.replace(/\.(mxl|musicxml|xml)$/i, '');

  return finishSong(
    {
      title,
      fileName,
      source: 'musicxml',
      measures: infos,
      tempos: cleanTempos(tempos),
      handSource,
      splitPoint,
    },
    mergeTies(notes),
  );
}

function parsePart(part: Element, partIndex: number): { measures: RawMeasure[]; staves: number } {
  let divisions = 1;
  let timeBeats = 4;
  let staves = 1;
  let openEnding: number[] | null = null;
  const out: RawMeasure[] = [];

  for (const mEl of kids(part, 'measure')) {
    const m: RawMeasure = {
      number: mEl.getAttribute('number') ?? String(out.length + 1),
      length: 0,
      notes: [],
      tempos: [],
      repeatStart: false,
      repeatEnd: false,
      repeatTimes: 2,
      endings: openEnding,
      segno: false,
      coda: false,
      fine: false,
      daCapo: false,
      dalSegno: false,
      toCoda: false,
    };
    let closeEndingAfter = false;
    let cursor = 0;
    let maxCursor = 0;
    let lastStart = 0;

    const readSound = (s: Element, at: number) => {
      const t = Number(s.getAttribute('tempo'));
      if (s.hasAttribute('tempo') && t > 0) m.tempos.push({ at, bpm: t });
      if (s.hasAttribute('segno')) m.segno = true;
      if (s.hasAttribute('coda')) m.coda = true;
      if (s.hasAttribute('tocoda')) m.toCoda = true;
      if (s.hasAttribute('fine')) m.fine = true;
      if (s.getAttribute('dacapo') === 'yes') m.daCapo = true;
      if (s.hasAttribute('dalsegno')) m.dalSegno = true;
    };

    for (const c of kids(mEl)) {
      switch (c.tagName) {
        case 'attributes': {
          divisions = num(c, 'divisions') ?? divisions;
          const time = kid(c, 'time');
          const b = num(time, 'beats');
          const bt = num(time, 'beat-type');
          if (b && bt) timeBeats = (b * 4) / bt;
          staves = Math.max(staves, num(c, 'staves') ?? 1);
          break;
        }
        case 'note': {
          if (kid(c, 'grace')) break; // ornaments: no time of their own
          const isChord = !!kid(c, 'chord');
          const dur = (num(c, 'duration') ?? 0) / divisions;
          const start = isChord ? lastStart : cursor;
          const pitchEl = kid(c, 'pitch');
          if (pitchEl && !kid(c, 'cue')) {
            const step = kid(pitchEl, 'step')?.textContent?.trim() ?? 'C';
            const alter = Math.round(num(pitchEl, 'alter') ?? 0);
            const octave = num(pitchEl, 'octave') ?? 4;
            const ties = [
              ...kids(c, 'tie'),
              ...kids(c, 'notations').flatMap((nt) => kids(nt, 'tied')),
            ].map((t) => t.getAttribute('type'));
            m.notes.push({
              pitch: (octave + 1) * 12 + STEP[step] + alter,
              name: step + (ACCIDENTAL[alter] ?? '') + octave,
              start,
              dur,
              staff: num(c, 'staff') ?? 1,
              part: partIndex,
              tieStart: ties.includes('start'),
              tieStop: ties.includes('stop'),
            });
          }
          if (!isChord) {
            lastStart = cursor;
            cursor += dur;
          }
          maxCursor = Math.max(maxCursor, cursor);
          break;
        }
        case 'backup':
          cursor -= (num(c, 'duration') ?? 0) / divisions;
          break;
        case 'forward':
          cursor += (num(c, 'duration') ?? 0) / divisions;
          maxCursor = Math.max(maxCursor, cursor);
          break;
        case 'direction': {
          const at = cursor + (num(c, 'offset') ?? 0) / divisions;
          const sound = kid(c, 'sound');
          if (sound) readSound(sound, at);
          for (const dt of kids(c, 'direction-type')) {
            if (kid(dt, 'segno')) m.segno = true;
            if (kid(dt, 'coda')) m.coda = true;
            const metro = kid(dt, 'metronome');
            const perMin = num(metro, 'per-minute');
            if (metro && perMin && !sound?.hasAttribute('tempo')) {
              const unit = kid(metro, 'beat-unit')?.textContent?.trim() ?? 'quarter';
              const q = UNIT_QUARTERS[unit] ?? 1;
              const dotted = kid(metro, 'beat-unit-dot') ? 1.5 : 1;
              m.tempos.push({ at, bpm: perMin * q * dotted });
            }
          }
          break;
        }
        case 'sound':
          readSound(c, cursor);
          break;
        case 'barline': {
          const rep = kid(c, 'repeat');
          if (rep?.getAttribute('direction') === 'forward') m.repeatStart = true;
          if (rep?.getAttribute('direction') === 'backward') {
            m.repeatEnd = true;
            m.repeatTimes = Number(rep.getAttribute('times')) || 2;
          }
          const ending = kid(c, 'ending');
          if (ending) {
            const nums = (ending.getAttribute('number') ?? '1')
              .split(/[,\s]+/)
              .map(Number)
              .filter((x) => x > 0);
            const type = ending.getAttribute('type');
            if (type === 'start') {
              openEnding = nums;
              m.endings = nums;
            } else {
              m.endings = m.endings ?? nums;
              closeEndingAfter = true;
            }
          }
          if (kid(c, 'segno')) m.segno = true;
          if (kid(c, 'coda')) m.coda = true;
          break;
        }
      }
    }

    // A measure is as long as its content (so pickup bars stay short);
    // an empty measure falls back to the time signature.
    m.length = maxCursor > 0 ? maxCursor : timeBeats;
    if (closeEndingAfter) openEnding = null;
    out.push(m);
  }
  return { measures: out, staves };
}

const UNIT_QUARTERS: Record<string, number> = {
  whole: 4,
  half: 2,
  quarter: 1,
  eighth: 0.5,
  '16th': 0.25,
};

/** The order measures are actually played in, as indexes into `measures`. */
export function playingOrder(
  measures: Pick<
    RawMeasure,
    'repeatStart' | 'repeatEnd' | 'repeatTimes' | 'endings' | 'segno' | 'coda' | 'fine' | 'daCapo' | 'dalSegno' | 'toCoda'
  >[],
): number[] {
  const n = measures.length;
  // For D.C./D.S. we take only the last ending of each bracket group.
  const lastEnding: boolean[] = measures.map(() => false);
  for (let i = 0; i < n; ) {
    if (!measures[i].endings) {
      i++;
      continue;
    }
    let j = i;
    let max = 0;
    while (j < n && measures[j].endings) max = Math.max(max, ...measures[j++].endings!);
    for (let k = i; k < j; k++) lastEnding[k] = measures[k].endings!.includes(max);
    i = j;
  }

  const order: number[] = [];
  let i = 0;
  let repStart = 0;
  let pass = 1;
  let lastBackJumpFrom = -1;
  let jumped = false;
  let guard = 0;
  while (i < n && guard++ < 20000) {
    const m = measures[i];
    if (m.repeatStart && i !== repStart && !jumped) {
      repStart = i;
      pass = 1;
    }
    if (!m.endings && i > lastBackJumpFrom) pass = 1;
    if (m.endings) {
      const play = jumped ? lastEnding[i] : m.endings.includes(pass);
      if (!play) {
        i++;
        continue;
      }
    }
    order.push(i);
    if (jumped && m.fine) break;
    if (jumped && m.toCoda) {
      const coda = measures.findIndex((x, k) => k > i && x.coda);
      if (coda >= 0) {
        i = coda;
        continue;
      }
    }
    if (m.repeatEnd && !jumped) {
      if (pass < m.repeatTimes) {
        pass++;
        lastBackJumpFrom = i;
        i = repStart;
        continue;
      }
      repStart = i + 1;
    }
    if (!jumped && (m.daCapo || m.dalSegno)) {
      jumped = true;
      const segno = m.dalSegno ? measures.findIndex((x) => x.segno) : 0;
      i = Math.max(0, segno);
      continue;
    }
    i++;
  }
  return order;
}

/** Join tied notes into single long notes. */
function mergeTies(notes: (NoteEvent & { tieStart: boolean; tieStop: boolean })[]): NoteEvent[] {
  notes.sort((a, b) => a.startBeat - b.startBeat || a.pitch - b.pitch);
  const open = new Map<string, NoteEvent>();
  const out: NoteEvent[] = [];
  for (const { tieStart, tieStop, ...n } of notes) {
    const key = `${n.hand}${n.pitch}`;
    const prev = open.get(key);
    if (tieStop && prev && Math.abs(prev.startBeat + prev.durationBeats - n.startBeat) < 1e-3) {
      prev.durationBeats += n.durationBeats;
      if (!tieStart) open.delete(key);
      continue;
    }
    out.push(n);
    if (tieStart) open.set(key, n);
    else open.delete(key);
  }
  return out;
}

function cleanTempos(t: TempoPoint[]): TempoPoint[] {
  t.sort((a, b) => a.beat - b.beat);
  const out: TempoPoint[] = [];
  for (const p of t) {
    if (out.length && Math.abs(out[out.length - 1].beat - p.beat) < 1e-6) out[out.length - 1] = p;
    else if (!out.length || out[out.length - 1].bpm !== p.bpm) out.push(p);
  }
  if (!out.length || out[0].beat > 0) out.unshift({ beat: 0, bpm: out[0]?.bpm ?? 120 });
  return out;
}
