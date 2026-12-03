// Draws frames of a made-up "falling notes" tutorial: a keyboard along the
// bottom, coloured bars falling onto it, and keys lighting up in each hand's
// colour. Used by the tests, and in development to make a test video.

import { whitePitch } from './keyboard';
import type { Img, Rgb } from './image';

export interface FakeNote {
  pitch: number;
  start: number;
  end: number;
  hand: 'L' | 'R';
}

export interface FakeOptions {
  width: number;
  height: number;
  /** Lowest white key, counted from C0 (A0 = 5, C2 = 14), and how many white keys. */
  lowWhite: number;
  whiteCount: number;
  /** Keyboard box as fractions of the frame. */
  x0?: number;
  x1?: number;
  yTop?: number;
  yBottom?: number;
  colors?: Record<'L' | 'R', Rgb>;
  litKeys?: boolean;
  bars?: boolean;
  /** Keys stay lit across a repeated note (only the bars show the gap). */
  holdThroughRepeats?: boolean;
  /** Fall speed, in frame heights per second. */
  speed?: number;
  noise?: number;
  /** How far each black key sits from its white-key border, in white-key widths (spots 1, 2, 4, 5, 6 from C). */
  blackOffsets?: Record<number, number>;
}

const BLACK_OFFSET: Record<number, number> = { 1: -0.08, 2: 0.08, 4: -0.1, 5: 0, 6: 0.1 };

export function renderFakeFrame(img: Img, notes: FakeNote[], t: number, o: FakeOptions) {
  const { width: W, height: H, data } = img;
  const x0 = (o.x0 ?? 0.02) * W;
  const x1 = (o.x1 ?? 0.98) * W;
  const yTop = Math.round((o.yTop ?? 0.78) * H);
  const yBottom = Math.round((o.yBottom ?? 0.97) * H);
  const unit = (x1 - x0) / o.whiteCount;
  const colors = o.colors ?? { L: [60, 140, 230], R: [90, 200, 70] };
  const speed = (o.speed ?? 0.5) * H;
  const set = (x: number, y: number, c: Rgb) => {
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const i = (y * W + x) * 4;
    data[i] = c[0];
    data[i + 1] = c[1];
    data[i + 2] = c[2];
    data[i + 3] = 255;
  };
  const rect = (xa: number, ya: number, xb: number, yb: number, c: Rgb) => {
    for (let y = Math.max(0, Math.round(ya)); y < Math.min(H, Math.round(yb)); y++)
      for (let x = Math.max(0, Math.round(xa)); x < Math.min(W, Math.round(xb)); x++) set(x, y, c);
  };
  const dark = (c: Rgb): Rgb => [c[0] * 0.6, c[1] * 0.6, c[2] * 0.6];

  // Background, with faint lines at each C like many tutorials.
  rect(0, 0, W, H, [18, 20, 26]);
  for (let w = 0; w < o.whiteCount; w++)
    if ((o.lowWhite + w) % 7 === 0) rect(x0 + w * unit, 0, x0 + w * unit + 1, yTop, [45, 48, 58]);

  // Where each key is.
  type K = { pitch: number; black: boolean; xa: number; xb: number };
  const keys: K[] = [];
  for (let w = 0; w < o.whiteCount; w++) {
    const abs = o.lowWhite + w;
    keys.push({ pitch: whitePitch(abs), black: false, xa: x0 + w * unit, xb: x0 + (w + 1) * unit });
    const spot = (abs + 1) % 7;
    const offsets = o.blackOffsets ?? BLACK_OFFSET;
    if (w + 1 < o.whiteCount && spot in offsets) {
      const c = x0 + (w + 1 + offsets[spot]) * unit;
      keys.push({ pitch: whitePitch(abs) + 1, black: true, xa: c - unit * 0.29, xb: c + unit * 0.29 });
    }
  }
  const keyOf = new Map(keys.map((k) => [k.pitch, k]));

  // Falling bars (white-key notes first, so black-key bars sit on top).
  if (o.bars !== false) {
    for (const blackPass of [false, true])
      for (const n of notes) {
        const k = keyOf.get(n.pitch);
        if (!k || k.black !== blackPass) continue;
        const bottom = yTop - (n.start - t) * speed;
        const top = yTop - (n.end - t) * speed;
        if (bottom < 0 || top > yTop) continue;
        const c = k.black ? dark(colors[n.hand]) : colors[n.hand];
        const inset = k.black ? 0 : unit * 0.06;
        rect(k.xa + inset, Math.max(0, top), k.xb - inset, Math.min(yTop - 3, bottom), c);
      }
  }
  // Red felt strip along the top of the keys.
  rect(x0, yTop - 3, x1, yTop, [140, 25, 25]);

  const litHand = new Map<number, 'L' | 'R'>();
  if (o.litKeys !== false) {
    for (const n of notes) {
      const repeatNext = o.holdThroughRepeats && notes.some((m) => m.pitch === n.pitch && m.start > n.end && m.start - n.end < 0.2);
      const end = repeatNext ? notes.find((m) => m.pitch === n.pitch && m.start > n.end)!.start : n.end;
      if (t >= n.start && t < end) litHand.set(n.pitch, n.hand);
    }
  }
  const blackBottom = yTop + (yBottom - yTop) * 0.62;
  for (const k of keys)
    if (!k.black) {
      const hand = litHand.get(k.pitch);
      rect(k.xa, yTop, k.xb, yBottom, hand ? colors[hand] : [236, 236, 232]);
      rect(k.xb - 1, yTop, k.xb, yBottom, [95, 95, 95]);
    }
  for (const k of keys)
    if (k.black) {
      const hand = litHand.get(k.pitch);
      rect(k.xa, yTop, k.xb, blackBottom, hand ? dark(colors[hand]) : [24, 24, 26]);
    }

  if (o.noise) {
    // Like video compression: a little random speckle.
    let seed = Math.floor(t * 1000) + 7;
    for (let i = 0; i < data.length; i += 4) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const d = ((seed % 1000) / 1000 - 0.5) * 2 * o.noise;
      data[i] = clamp(data[i] + d);
      data[i + 1] = clamp(data[i + 1] + d);
      data[i + 2] = clamp(data[i + 2] + d);
    }
  }
}

const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
