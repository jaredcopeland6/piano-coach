import { describe, expect, it } from 'vitest';
import { renderFakeFrame, type FakeNote, type FakeOptions } from '../src/video/fakeTutorial';
import { blankImg } from '../src/video/image';
import { buildLayout, detectKeyboard, sampleFrame, SAMPLE_BYTES, type KeyLayout } from '../src/video/keyboard';
import { extractNotes } from '../src/video/notes';
import { estimateTempo, guessHands, snapChords, videoSong } from '../src/video/videoSong';
import { pitchName } from '../src/song/types';

const W = 640;
const H = 360;
const FULL: FakeOptions = { width: W, height: H, lowWhite: 5, whiteCount: 52 }; // A0–C8

function layoutFor(o: FakeOptions, octaveShift = 0): KeyLayout {
  const img = blankImg(o.width, o.height);
  renderFakeFrame(img, [], 0, o);
  const box = detectKeyboard(img);
  if (!box) throw new Error('no keyboard found');
  const l = buildLayout(img, box, octaveShift);
  if ('error' in l) throw new Error(l.error);
  return l;
}

/** "Play" the fake video at `fps` and read it back. */
function read(notes: FakeNote[], o: FakeOptions, fps = 30, extra?: (img: ReturnType<typeof blankImg>, t: number) => void) {
  const layout = layoutFor(o);
  const end = Math.max(...notes.map((n) => n.end)) + 0.5;
  const times: number[] = [];
  const frames = Math.ceil(end * fps);
  const samples = new Uint8Array(frames * layout.keys.length * SAMPLE_BYTES);
  const img = blankImg(o.width, o.height);
  for (let f = 0; f < frames; f++) {
    const t = f / fps;
    renderFakeFrame(img, notes, t, o);
    extra?.(img, t);
    sampleFrame(img, layout, samples, f * layout.keys.length * SAMPLE_BYTES);
    times.push(t);
  }
  return { layout, ...extractNotes(samples, times, layout.keys) };
}

const n = (pitch: number, start: number, dur: number, hand: 'L' | 'R'): FakeNote => ({ pitch, start, end: start + dur, hand });

// A little two-hand piece: a C chord, a melody with a repeated note, a black-key note, bass notes.
const PIECE: FakeNote[] = [
  n(48, 0.5, 0.9, 'L'),
  n(52, 0.5, 0.9, 'L'),
  n(55, 0.5, 0.9, 'L'),
  n(72, 0.5, 0.4, 'R'),
  n(74, 1.0, 0.4, 'R'),
  n(76, 1.5, 0.3, 'R'),
  n(76, 1.9, 0.3, 'R'), // repeated: 0.1 s gap
  n(78, 2.3, 0.4, 'R'), // F♯5, a black key
  n(43, 1.5, 1.0, 'L'),
  n(61, 2.8, 0.5, 'R'), // C♯4
  n(36, 2.8, 0.5, 'L'),
];

const summary = (notes: { pitch: number; start: number }[]) =>
  notes.map((x) => `${pitchName(x.pitch)}@${x.start.toFixed(2)}`).sort();

describe('finding the keyboard in a video frame', () => {
  it('finds a full 88-key keyboard and names every key', () => {
    const l = layoutFor(FULL);
    expect(l.box.yTop).toBeCloseTo(0.78, 1);
    expect(l.box.yBottom).toBeCloseTo(0.97, 1);
    expect(l.keys.length).toBe(88);
    expect(pitchName(l.keys[0].pitch)).toBe('A0');
    expect(pitchName(l.keys[87].pitch)).toBe('C8');
    // Middle C is where the drawing put it: white key 23 from A0.
    const c4 = l.keys.find((k) => k.pitch === 60)!;
    expect(c4.x).toBeCloseTo(0.02 + (23.5 / 52) * 0.96, 2);
  });

  it('guesses the octave of a smaller keyboard, and lets you shift it', () => {
    const o: FakeOptions = { width: W, height: H, lowWhite: 14, whiteCount: 36, x0: 0.1, x1: 0.9 }; // C2–C7
    const l = layoutFor(o);
    expect(l.keys.length).toBe(61);
    expect(pitchName(l.keys[0].pitch)).toBe('C2');
    expect(pitchName(layoutFor(o, 1).keys[0].pitch)).toBe('C3');
    const mid: FakeOptions = { width: W, height: H, lowWhite: 21, whiteCount: 22, yTop: 0.7, yBottom: 0.9 }; // C3–C6
    expect(pitchName(layoutFor(mid).keys[0].pitch)).toBe('C3');
  });

  it('says so when there is no keyboard', () => {
    const img = blankImg(W, H);
    img.data.fill(30);
    expect(detectKeyboard(img)).toBeNull();
  });
});

describe('reading notes from a tutorial video', () => {
  it('reads every note, chord and repeated note, at the right time', () => {
    const r = read(PIECE, { ...FULL, noise: 6 });
    expect(r.readFrom).toBe('keys');
    expect(summary(snapChords(r.notes))).toEqual(summary(PIECE));
    for (const want of PIECE) {
      const got = r.notes.find((x) => x.pitch === want.pitch && Math.abs(x.start - want.start) < 0.05)!;
      expect(got.end - want.end).toBeLessThanOrEqual(0.05);
      expect(got.end - want.end).toBeGreaterThanOrEqual(-0.05);
    }
  });

  it('tells the hands apart by colour', () => {
    const r = read(PIECE, FULL);
    const notes = snapChords(r.notes);
    const g = guessHands(notes);
    expect(g.source).toBe('color');
    notes.forEach((x, i) => {
      const want = PIECE.find((p) => p.pitch === x.pitch && Math.abs(p.start - x.start) < 0.05)!;
      expect(g.hands[i]).toBe(want.hand);
    });
  });

  it('splits by pitch when both hands are the same colour', () => {
    const r = read(PIECE, { ...FULL, colors: { L: [90, 200, 70], R: [90, 200, 70] } });
    const g = guessHands(r.notes);
    expect(g.source).toBe('split');
    r.notes.forEach((x, i) => expect(g.hands[i]).toBe(x.pitch >= 60 ? 'R' : 'L'));
  });

  it('splits a repeated note when the key stays lit but the bars show a gap', () => {
    const r = read(PIECE, { ...FULL, holdThroughRepeats: true });
    const e5 = r.notes.filter((x) => x.pitch === 76);
    expect(e5.length).toBe(2);
    expect(e5[1].start).toBeCloseTo(1.9, 1);
  });

  it('reads videos that only have falling bars (no lit keys)', () => {
    const r = read(PIECE, { ...FULL, litKeys: false });
    expect(r.readFrom).toBe('bars');
    // Bars are watched a little above the keys, so everything is a bit early, by the same amount.
    const got = snapChords(r.notes);
    const shift = got[0].start - 0.5;
    expect(got.map((x) => `${pitchName(x.pitch)}@${(x.start - shift).toFixed(1)}`).sort()).toEqual(
      PIECE.map((x) => `${pitchName(x.pitch)}@${x.start.toFixed(1)}`).sort(),
    );
  });

  it('ignores a title card or ad that covers the keyboard', () => {
    const r = read(PIECE, FULL, 30, (img, t) => {
      if (t < 0.3 || (t > 3.4 && t < 3.6)) img.data.fill(250); // white title card
    });
    expect(summary(snapChords(r.notes))).toEqual(summary(PIECE));
  });

  it('works on a video with fewer frames per second', () => {
    const r = read(PIECE, FULL, 24);
    expect(snapChords(r.notes).length).toBe(PIECE.length);
  });
});

describe('making a song from the notes', () => {
  it('guesses the tempo of a steady rhythm', () => {
    const beat = 60 / 90;
    const starts: number[] = [];
    const pattern = [0, 1, 1.5, 2, 3, 3.5];
    for (let bar = 0; bar < 8; bar++) for (const p of pattern) starts.push(1.2 + (bar * 4 + p) * beat);
    expect(estimateTempo(starts)).toBeGreaterThanOrEqual(88);
    expect(estimateTempo(starts)).toBeLessThanOrEqual(92);
  });

  it('turns seconds into beats and measures at the chosen tempo', () => {
    const notes = snapChords(PIECE.map((p) => ({ pitch: p.pitch, start: p.start, end: p.end, color: [0, 0, 0] as [number, number, number] })));
    const song = videoSong(notes, notes.map((x) => (x.pitch >= 60 ? 'R' : 'L')), {
      title: 't',
      fileName: 't.mp4',
      bpm: 120,
      handSource: 'split',
    });
    expect(song.source).toBe('video');
    expect(song.notes[0].startBeat).toBe(0); // the first note starts the song
    const e5 = song.notes.filter((x) => x.pitch === 76).map((x) => Math.round(x.startBeat * 100) / 100);
    expect(e5).toEqual([2, 2.8]); // 1.0 s and 1.4 s after the first note, at 2 beats per second
    expect(song.measures[0].beats).toBe(4);
    expect(song.measures.length).toBe(2);
  });
});
