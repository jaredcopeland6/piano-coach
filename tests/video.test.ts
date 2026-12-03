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

/**
 * A portrait screen recording of the YouTube app: status bar, the video in a
 * band near the top, then a white page of titles and thumbnails below it.
 */
function phoneRecording(dark = false) {
  const vw = 480;
  const vh = 270;
  const video = blankImg(vw, vh);
  renderFakeFrame(video, [], 0, { ...FULL, width: vw, height: vh });
  const W = 480;
  const H = 1040;
  const img = blankImg(W, H);
  const page = dark ? 15 : 255;
  const ink = dark ? 235 : 20;
  const fill = (xa: number, ya: number, xb: number, yb: number, v: number | [number, number, number]) => {
    for (let y = ya; y < yb; y++)
      for (let x = xa; x < xb; x++) {
        const i = (y * W + x) * 4;
        const c = typeof v === 'number' ? [v, v, v] : v;
        img.data[i] = c[0];
        img.data[i + 1] = c[1];
        img.data[i + 2] = c[2];
        img.data[i + 3] = 255;
      }
  };
  fill(0, 0, W, H, page);
  fill(0, 0, W, 60, 0); // status bar
  const top = 60;
  for (let y = 0; y < vh; y++) img.data.set(video.data.subarray(y * vw * 4, (y + 1) * vw * 4), ((top + y) * W) * 4);
  // Lines of "words" under the video, and thumbnails.
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let y = top + vh + 20; y < H - 200; y += 26) {
    for (let x = 12; x < W - 30; ) {
      const w = 12 + Math.floor(rnd() * 40);
      fill(x, y, Math.min(W - 12, x + w), y + 11, ink);
      x += w + 6 + Math.floor(rnd() * 4);
    }
  }
  fill(12, H - 190, W - 12, H - 20, [200, 60, 60]);
  return { img, videoTop: top / H, videoBottom: (top + vh) / H };
}

describe('phone screen recordings', () => {
  for (const dark of [false, true]) {
    it(`finds the keyboard in a portrait YouTube recording (${dark ? 'dark' : 'light'} page)`, () => {
      const { img, videoTop, videoBottom } = phoneRecording(dark);
      const box = detectKeyboard(img);
      expect(box).not.toBeNull();
      expect(box!.yTop).toBeGreaterThan(videoTop);
      expect(box!.yBottom).toBeLessThanOrEqual(videoBottom + 0.01);
      const l = buildLayout(img, box!, 0);
      if ('error' in l) throw new Error(l.error);
      expect(l.keys.length).toBe(88);
      expect(pitchName(l.keys[0].pitch)).toBe('A0');
    });
  }
});

describe('keyboards drawn like a real piano', () => {
  // Black keys pushed apart within their groups, as on a real piano (and in
  // Jared's first real video): the short and long gaps between black keys
  // are much closer in size than 1 and 2 white keys.
  const REAL: FakeOptions = { ...FULL, width: 960, height: 540, blackOffsets: { 1: -0.17, 2: 0.17, 4: -0.22, 5: 0, 6: 0.22 } };

  it('names every key and puts every black key on its key', () => {
    const l = layoutFor(REAL);
    expect(l.keys.length).toBe(88);
    expect(pitchName(l.keys[0].pitch)).toBe('A0');
    expect(pitchName(l.keys[87].pitch)).toBe('C8');
    const unit = 0.96 / 52;
    const spotOf = [0, 1, 1, 2, 2, 3, 4, 4, 5, 5, 6, 6]; // semitone → white-key border it sits on
    for (const k of l.keys.filter((k) => k.black)) {
      const oct = Math.floor(k.pitch / 12) - 1;
      const spot = spotOf[k.pitch % 12];
      const border = oct * 7 + spot - 5; // white keys from A0
      const want = 0.02 + (border + REAL.blackOffsets![spot]) * unit;
      expect(Math.abs(k.x - want)).toBeLessThan(unit * 0.12);
    }
  });

  it('reads the piece correctly', () => {
    const r = read(PIECE, REAL);
    expect(summary(snapChords(r.notes))).toEqual(summary(PIECE));
  });
});

describe('a shaded keyboard with glow and hands drawn over it', () => {
  // Like Jared's first real recording: dim grey keys with thick lines between
  // them, a glow that tints the keys next to a played one, and hands over the
  // lower half of the keys.
  const SHADED: FakeOptions = { ...FULL, width: 960, height: 540, shaded: true, blackOffsets: { 1: -0.17, 2: 0.17, 4: -0.22, 5: 0, 6: 0.22 } };

  it('finds all 88 keys', () => {
    const l = layoutFor(SHADED);
    expect(l.keys.length).toBe(88);
    expect(pitchName(l.keys[0].pitch)).toBe('A0');
  });

  it('reads only the played keys, not the glow around them or the hands', () => {
    const r = read(PIECE, { ...SHADED, noise: 4 });
    expect(r.readFrom).toBe('keys');
    expect(summary(snapChords(r.notes))).toEqual(summary(PIECE));
    expect(guessHands(snapChords(r.notes)).source).toBe('color');
  });
});
