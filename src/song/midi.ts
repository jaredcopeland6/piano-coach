// MIDI (.mid) → Song.
//
// Hands: two or more tracks → by track (names like "Right"/"Left" win, else
// the higher-sounding track is the right hand). One track → split by pitch
// at the split point (middle C unless you change it).

import { Midi } from '@tonejs/midi';
import {
  finishSong,
  MIDDLE_C,
  pitchName,
  type Hand,
  type HandSource,
  type MeasureInfo,
  type NoteEvent,
  type ParsedSong,
} from './types';

const DRUM_CHANNEL = 9;

export function parseMidi(bytes: Uint8Array, fileName: string, splitPoint = MIDDLE_C): ParsedSong {
  let midi: Midi;
  try {
    midi = new Midi(bytes);
  } catch {
    throw new Error('This file is not a valid MIDI file.');
  }
  const ppq = midi.header.ppq;
  const tracks = midi.tracks.filter((t) => t.notes.length && t.channel !== DRUM_CHANNEL);
  if (!tracks.length) throw new Error('This MIDI file has no notes.');

  let handSource: HandSource;
  const trackHand: (Hand | null)[] = tracks.map(() => null);
  if (tracks.length >= 2) {
    handSource = 'track';
    const mean = tracks.map((t) => t.notes.reduce((s, n) => s + n.midi, 0) / t.notes.length);
    tracks.forEach((t, i) => {
      const name = t.name.toLowerCase();
      if (/right|\br\.?h\b|treble|upper/.test(name)) trackHand[i] = 'R';
      else if (/left|\bl\.?h\b|bass|lower/.test(name)) trackHand[i] = 'L';
    });
    const unnamed = trackHand.filter((h) => !h).length;
    if (unnamed > 0) {
      if (tracks.length === 2 && unnamed === 2) {
        const hi = mean[0] >= mean[1] ? 0 : 1;
        trackHand[hi] = 'R';
        trackHand[1 - hi] = 'L';
      } else {
        tracks.forEach((_, i) => (trackHand[i] ??= mean[i] >= splitPoint ? 'R' : 'L'));
      }
    }
  } else {
    handSource = 'split';
  }

  const notes: NoteEvent[] = [];
  tracks.forEach((t, ti) => {
    for (const n of t.notes) {
      if (n.durationTicks <= 0) continue;
      notes.push({
        pitch: n.midi,
        name: pitchName(n.midi),
        startBeat: n.ticks / ppq,
        durationBeats: n.durationTicks / ppq,
        hand: trackHand[ti] ?? (n.midi >= splitPoint ? 'R' : 'L'),
        measure: 0,
        velocity: n.velocity,
      });
    }
  });

  const lastBeat = notes.reduce((m, n) => Math.max(m, n.startBeat + n.durationBeats), 0);
  const measures = buildMeasures(
    midi.header.timeSignatures.map((ts) => ({
      beat: ts.ticks / ppq,
      beats: (ts.timeSignature[0] * 4) / ts.timeSignature[1],
    })),
    lastBeat,
  );

  const tempos = midi.header.tempos.map((t) => ({ beat: t.ticks / ppq, bpm: t.bpm }));
  if (!tempos.length || tempos[0].beat > 0) tempos.unshift({ beat: 0, bpm: tempos[0]?.bpm ?? 120 });

  const title =
    midi.header.name?.trim() ||
    fileName.replace(/\.(mid|midi)$/i, '');

  return finishSong(
    { title, fileName, source: 'midi', measures, tempos, handSource, splitPoint },
    notes,
  );
}

export function buildMeasures(sigs: { beat: number; beats: number }[], lastBeat: number): MeasureInfo[] {
  const changes = sigs.length ? [...sigs].sort((a, b) => a.beat - b.beat) : [{ beat: 0, beats: 4 }];
  if (changes[0].beat > 0) changes.unshift({ beat: 0, beats: 4 });
  const out: MeasureInfo[] = [];
  let beat = 0;
  let ci = 0;
  while (beat < lastBeat - 1e-6 || out.length === 0) {
    while (ci + 1 < changes.length && changes[ci + 1].beat <= beat + 1e-6) ci++;
    const len = changes[ci].beats;
    out.push({ index: out.length, number: String(out.length + 1), pass: 1, startBeat: beat, beats: len });
    beat += len;
  }
  return out;
}
