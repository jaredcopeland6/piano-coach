// Where each piano key sits on screen.

import type { NoteEvent } from '../song/types';

export const LOWEST = 21; // A0
export const HIGHEST = 108; // C8

const BLACK = new Set([1, 3, 6, 8, 10]);
export const isBlack = (p: number) => BLACK.has(((p % 12) + 12) % 12);

export interface KeyRect {
  pitch: number;
  x: number;
  w: number;
  black: boolean;
}

export interface KeyLayout {
  lo: number;
  hi: number;
  keys: KeyRect[];
  whiteW: number;
  /** Key for a pitch, or undefined if it's off the keyboard. */
  key(p: number): KeyRect | undefined;
}

/**
 * The keys to show: the song's range plus a little room, starting on a C or F
 * and ending on an E or B, at least two octaves wide.
 */
export function keyRange(notes: NoteEvent[], full: boolean): [number, number] {
  if (full || !notes.length) return [LOWEST, HIGHEST];
  let lo = Math.min(...notes.map((n) => n.pitch)) - 1;
  let hi = Math.max(...notes.map((n) => n.pitch)) + 1;
  while (hi - lo < 24) {
    lo--;
    hi++;
  }
  lo = Math.max(LOWEST, lo);
  hi = Math.min(HIGHEST, hi);
  while (lo > LOWEST && ![0, 5].includes(lo % 12)) lo--;
  while (hi < HIGHEST && ![4, 11].includes(hi % 12)) hi++;
  return [lo, hi];
}

export function layoutKeys(lo: number, hi: number, width: number): KeyLayout {
  if (isBlack(lo)) lo--;
  if (isBlack(hi)) hi++;
  let whites = 0;
  for (let p = lo; p <= hi; p++) if (!isBlack(p)) whites++;
  const whiteW = width / whites;
  const blackW = whiteW * 0.6;
  const keys: KeyRect[] = [];
  let wi = 0;
  for (let p = lo; p <= hi; p++) {
    if (isBlack(p)) {
      keys.push({ pitch: p, x: wi * whiteW - blackW / 2, w: blackW, black: true });
    } else {
      keys.push({ pitch: p, x: wi * whiteW, w: whiteW, black: false });
      wi++;
    }
  }
  return { lo, hi, keys, whiteW, key: (p) => keys[p - lo] };
}

/** Which key is under a point on the keyboard (black keys win where they overlap). */
export function keyAt(layout: KeyLayout, x: number, yFraction: number): number | undefined {
  if (yFraction < 0.62) {
    const b = layout.keys.find((k) => k.black && x >= k.x && x < k.x + k.w);
    if (b) return b.pitch;
  }
  return layout.keys.find((k) => !k.black && x >= k.x && x < k.x + k.w)?.pitch;
}
