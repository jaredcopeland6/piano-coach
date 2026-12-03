// Finding the on-screen keyboard in a "falling notes" tutorial video, and
// working out which key is which.
//
// 1. detectKeyboard: look for the band of rows that look like piano keys:
//    rows striped with black keys, then rows of plain white keys below them.
// 2. buildLayout: in that box, find the black keys. Their spacing pattern
//    (groups of two and three) says where the Cs and Fs are, and a straight-
//    line fit gives every key's position, even keys that were hard to see.
//    Which octave is a guess (the keyboard's middle is put near middle C) that
//    the reader can shift.
// 3. sampleFrame: for each key, average the colour of the key itself and of a
//    spot just above the keyboard where the falling bars land.
//
// All positions are kept as fractions of the frame (0–1), so they still fit
// when the video is drawn at a different size.

import { lum, type Img } from './image';

export interface KeyboardBox {
  x0: number;
  x1: number;
  /** Top edge of the keys. */
  yTop: number;
  /** Bottom edge of the keys. */
  yBottom: number;
  /** The row just above the keyboard where falling bars are watched. */
  barY: number;
}

export interface VideoKey {
  pitch: number;
  black: boolean;
  /** Centre, as a fraction of the frame width. */
  x: number;
  /** Where the key itself is read: centre (fraction of the frame width) and half the width to average over. */
  keyX: number;
  keyHalf: number;
  /**
   * White keys are read near the top, in the gap between their black
   * neighbours, where drawn hands don't reach. When that gap is too narrow
   * to read, they're read lower down instead (`low`).
   */
  low: boolean;
  /** Half the width to average over in the bar row. */
  barHalf: number;
}

export interface KeyLayout {
  box: KeyboardBox;
  keys: VideoKey[];
  /** Rows the keys are read at (fractions of the frame height): near the top, and lower down for white keys with a narrow top. */
  blackY: number;
  whiteY: number;
  /** Width of one white key, as a fraction of the frame width. */
  unit: number;
  /** Octave shift the reader applied to the automatic guess. */
  octaveShift: number;
  /** Share of the black keys that were seen directly (0–1): how clear this frame was. */
  clarity: number;
}

// Where the black keys sit within an octave, in white-key widths from C.
const BLACK_SPOTS = new Set([1, 2, 4, 5, 6]);
const WHITE_SEMITONES = [0, 2, 4, 5, 7, 9, 11];
/** White keys counted from C0: C4 (middle C) is 28, so E4/F4's border is 31. */
const MIDDLE = 31;
const A0 = 5;
const C8 = 56;

/** Pitch of a white key counted from C0 (C0 = 0, D0 = 1, … C4 = 28). */
export function whitePitch(w: number): number {
  const oct = Math.floor(w / 7);
  return 12 * (oct + 1) + WHITE_SEMITONES[((w % 7) + 7) % 7];
}

interface RowInfo {
  y: number;
  a: number;
  b: number;
  /** Share of the stretch covered by dark runs wide enough to be black keys (not the thin lines between white keys). */
  darkFrac: number;
  /** How many such wide dark runs. */
  darkRuns: number;
}

/**
 * The longest stretch of the row that could be keyboard, and how striped it
 * is. "Bright" is decided per row by splitting its pixels into a light and
 * a dark group, since some videos draw the white keys in a dim grey that
 * darkens towards the top, and hands drawn over the keys can be brighter
 * than the keys.
 * Thin dark lines between white keys don't count as stripes: only runs at
 * least 0.4 of the usual spacing between dark runs do (black keys are about
 * half a white key wide; the lines between white keys are much thinner).
 */
function rowInfo(img: Img, y: number): RowInfo {
  const { width: W, data } = img;
  const none = { y, a: 0, b: 0, darkFrac: 1, darkRuns: 0 };
  const ls = new Float32Array(W);
  for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    ls[x] = lum(data[i], data[i + 1], data[i + 2]);
  }
  const t = splitLevel(ls);
  if (t === null) return none;
  const maxDark = Math.max(3, W * 0.05);
  // Longest stretch where no dark gap is longer than maxDark.
  let best = { a: 0, b: 0 };
  let a = -1;
  let run = 0;
  for (let x = 0; x <= W; x++) {
    const bright = x < W && ls[x] > t;
    if (bright) {
      if (a < 0) a = x;
      run = 0;
    } else if (a >= 0) {
      run++;
      if (run > maxDark || x === W) {
        const end = x - run + 1;
        if (end - a > best.b - best.a) best = { a, b: end };
        a = -1;
        run = 0;
      }
    }
  }
  const len = best.b - best.a;
  if (len <= 0) return none;
  const runs: { c: number; w: number }[] = [];
  let s0 = -1;
  for (let x = best.a; x <= best.b; x++) {
    const dark = x < best.b && ls[x] <= t;
    if (dark && s0 < 0) s0 = x;
    else if (!dark && s0 >= 0) {
      runs.push({ c: (s0 + x - 1) / 2, w: x - s0 });
      s0 = -1;
    }
  }
  let wide = runs;
  if (runs.length >= 3) {
    const gaps = runs.slice(1).map((r, i) => r.c - runs[i].c).sort((p, q) => p - q);
    const spacing = gaps[gaps.length >> 1];
    wide = runs.filter((r) => r.w > spacing * 0.4 && r.w >= 2);
  } else wide = runs.filter((r) => r.w >= 2);
  const dark = wide.reduce((n, r) => n + r.w, 0);
  return { y, a: best.a, b: best.b, darkFrac: dark / len, darkRuns: wide.length };
}

/**
 * The brightness that best splits a row into light and dark (Otsu's
 * method), or null when the row has nothing light enough to be keys.
 */
function splitLevel(ls: Float32Array): number | null {
  const hist = new Float64Array(64);
  for (const v of ls) hist[Math.min(63, v >> 2)]++;
  const n = ls.length;
  let total = 0;
  for (let i = 0; i < 64; i++) total += i * hist[i];
  let wB = 0;
  let sumB = 0;
  let best = -1;
  let level = 0;
  for (let i = 0; i < 63; i++) {
    wB += hist[i];
    if (!wB) continue;
    const wF = n - wB;
    if (!wF) break;
    sumB += i * hist[i];
    const mB = sumB / wB;
    const mF = (total - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > best) {
      best = between;
      level = i;
    }
  }
  const t = (level + 1) * 4;
  // The light group must be light enough to be keys.
  let lightSum = 0;
  let lightN = 0;
  for (const v of ls)
    if (v > t) {
      lightSum += v;
      lightN++;
    }
  if (!lightN || lightSum / lightN < 70) return null;
  return Math.max(45, t);
}

/**
 * Find the keyboard in a frame where it's visible (ideally with no keys lit).
 * Looks over the whole picture, since in a portrait phone recording the video
 * (and its keyboard) sits in a band near the top. Every band that looks like
 * keys is checked for a real piano pattern of black keys; the biggest one
 * that has it wins, so lines of text on a web page don't fool it.
 */
export function detectKeyboard(img: Img): KeyboardBox | null {
  const { width: W, height: H } = img;
  const kinds: ('black' | 'white' | null)[] = new Array(H).fill(null);
  const infos: RowInfo[] = [];
  for (let y = 0; y < H; y++) {
    const r = rowInfo(img, y);
    infos[y] = r;
    const long = r.b - r.a >= W * 0.3;
    if (long && r.darkFrac < 0.12) kinds[y] = 'white';
    else if (long && r.darkFrac > 0.25 && r.darkFrac < 0.7 && r.darkRuns >= 5) kinds[y] = 'black';
  }
  const found: { top: number; bottom: number; score: number }[] = [];
  for (let y = 0; y < H; y++) {
    if (kinds[y] !== 'black') continue;
    if (kinds[y - 1] === 'black') continue; // only start at the top of a striped band
    let yb = y;
    while (yb + 1 < H && kinds[yb + 1] === 'black') yb++;
    const blackRows = yb - y + 1;
    // A seam of a row or two may sit between the black keys' bottoms and the white rows.
    let yw = yb + 1;
    while (yw < H && yw <= yb + 3 && kinds[yw] !== 'white') yw++;
    if (kinds[yw] !== 'white') continue;
    let ye = yw;
    let misses = 0;
    // White keys are shorter than the black keys are tall, give or take: stop
    // well before a long white page below the keyboard counts as keys.
    const maxWhite = Math.max(4, Math.round(blackRows * 1.2));
    while (ye + 1 < H && ye - yw + 1 < maxWhite && (kinds[ye + 1] === 'white' || (misses < 2 && ye + 2 < H && kinds[ye + 2] === 'white'))) {
      if (kinds[ye + 1] !== 'white') misses++;
      ye++;
    }
    const whiteRows = ye - yw + 1;
    if (blackRows < 3 || whiteRows < 2) continue;
    found.push({ top: y, bottom: ye, score: blackRows + whiteRows });
  }
  found.sort((p, q) => q.score - p.score);
  for (const c of found.slice(0, 8)) {
    // The keyboard's width, from the rows that show the most of it (hands
    // drawn over the keys, or lit keys, can cut other rows short).
    const rows = infos.slice(c.top, c.bottom + 1).filter(Boolean).sort((p, q) => q.b - q.a - (p.b - p.a));
    const widest = rows.slice(0, Math.max(1, Math.ceil(rows.length * 0.3)));
    const as = widest.map((r) => r.a).sort((p, q) => p - q);
    const bs = widest.map((r) => r.b).sort((p, q) => p - q);
    const yTop = c.top / H;
    const yBottom = (c.bottom + 1) / H;
    const box = { x0: as[as.length >> 1] / W, x1: bs[bs.length >> 1] / W, yTop, yBottom, barY: defaultBarY(yTop, yBottom) };
    if (!('error' in buildLayout(img, box))) return box;
  }
  return null;
}

/** A little above the keys: clear of the red felt strip and the sparks some videos draw there. */
export function defaultBarY(yTop: number, yBottom: number): number {
  return Math.max(0.01, yTop - Math.max(0.025, (yBottom - yTop) * 0.15));
}

interface Run {
  c: number;
  w: number;
}

function darkRunsIn(img: Img, y: number, x0: number, x1: number): Run[] {
  const { width: W, data } = img;
  const ls: number[] = [];
  for (let x = x0; x < x1; x++) {
    const i = (y * W + x) * 4;
    ls.push(lum(data[i], data[i + 1], data[i + 2]));
  }
  const sorted = [...ls].sort((p, q) => p - q);
  const lo = sorted[Math.floor(sorted.length * 0.1)];
  const hi = sorted[Math.floor(sorted.length * 0.9)];
  if (hi - lo < 40) return [];
  const t = (lo + hi) / 2;
  const runs: Run[] = [];
  let s = -1;
  for (let k = 0; k <= ls.length; k++) {
    const isDark = k < ls.length && ls[k] < t;
    if (isDark && s < 0) s = k;
    else if (!isDark && s >= 0) {
      runs.push({ c: x0 + (s + k - 1) / 2, w: k - s });
      s = -1;
    }
  }
  return runs;
}

/**
 * Work out every key's position from the keyboard box. Fails (returns a
 * reason) when the black keys can't be found or their pattern doesn't fit.
 */
export function buildLayout(img: Img, box: KeyboardBox, octaveShift = 0): KeyLayout | { error: string } {
  const { width: W, height: H } = img;
  const px0 = Math.max(0, Math.round(box.x0 * W));
  const px1 = Math.min(W, Math.round(box.x1 * W));
  const h = box.yBottom - box.yTop;
  const blackY = box.yTop + h * 0.22;
  const whiteY = box.yTop + h * 0.85;
  // Black keys: look on a few rows and keep the row that shows the most.
  let runs: Run[] = [];
  for (const f of [0.2, 0.3, 0.4]) {
    const y = Math.min(H - 1, Math.round((box.yTop + h * f) * H));
    const r = darkRunsIn(img, y, px0, px1);
    // Drop the thin lines between white keys: black keys are several times wider.
    const ws = r.map((q) => q.w).sort((p, q) => p - q);
    const wide = ws[Math.floor(ws.length * 0.8)] ?? 0;
    const kept = r.filter((q) => q.w >= Math.max(2, wide * 0.45));
    if (kept.length > runs.length) runs = kept;
  }
  if (runs.length < 4) return { error: "Couldn't find the black keys. Move the box so it covers the keys, on a frame where few keys are lit." };

  const gaps = runs.slice(1).map((r, i) => r.c - runs[i].c);
  const U = [0];
  for (const n of gapUnits(gaps)) U.push(U[U.length - 1] + n);

  // Which white-key boundary is the first black key on? Try all seven.
  let shift = 0;
  let bestFit = -1;
  let tie = false;
  for (let c = 0; c < 7; c++) {
    const fit = U.filter((u) => BLACK_SPOTS.has((u + c) % 7)).length;
    if (fit > bestFit) {
      bestFit = fit;
      shift = c;
      tie = false;
    } else if (fit === bestFit) tie = true;
  }
  if (tie || bestFit < U.length * 0.8) {
    return { error: "The black keys don't make a piano pattern here. Try a frame with fewer keys lit, or adjust the box." };
  }

  // Straight-line fit: x = a + b·u (u in white-key widths from some C).
  const us = U.map((u) => u + shift);
  const n = us.length;
  const mu = us.reduce((t, u) => t + u, 0) / n;
  const mx = runs.reduce((t, r) => t + r.c, 0) / n;
  let sxy = 0;
  let sxx = 0;
  us.forEach((u, i) => {
    sxy += (u - mu) * (runs[i].c - mx);
    sxx += (u - mu) ** 2;
  });
  const b = sxy / sxx;
  const a = mx - b * mu;

  const nL = Math.round((px0 - a) / b);
  const nR = Math.round((px1 - a) / b) - 1;
  if (nR - nL < 6) return { error: 'The keyboard looks too small. Make the box cover all the keys.' };
  let k = Math.round((MIDDLE - (nL + nR + 1) / 2) / 7) + octaveShift;
  // Keep it on a real piano.
  while (nL + 7 * k < A0) k++;
  while (nR + 7 * k > C8) k--;

  const keys: VideoKey[] = [];
  const unit = b / W;
  const found = runs.map((r, i) => ({ u: us[i], c: r.c }));
  // Black keys sit a little off their white-key border (pushed apart within
  // their groups on most keyboards). Learn each spot's usual offset from the
  // keys that were seen, for placing the ones that weren't.
  const offsetOf = new Map<number, number>();
  for (const spot of BLACK_SPOTS) {
    const rs = found.filter((f) => (((f.u % 7) + 7) % 7) === spot).map((f) => f.c - (a + b * f.u));
    if (rs.length) offsetOf.set(spot, rs.sort((p, q) => p - q)[rs.length >> 1]);
  }
  for (let w = nL; w <= nR; w++) {
    keys.push({
      pitch: whitePitch(w + 7 * k),
      black: false,
      x: (a + b * (w + 0.5)) / W,
      keyX: (a + b * (w + 0.5)) / W,
      keyHalf: unit * 0.25,
      low: true,
      barHalf: unit * 0.15,
    });
    const boundary = w + 1;
    if (boundary <= nR && BLACK_SPOTS.has(((boundary % 7) + 7) % 7)) {
      const seen = found.find((f) => f.u === boundary);
      const bx = (seen ? seen.c : a + b * boundary + (offsetOf.get(((boundary % 7) + 7) % 7) ?? 0)) / W;
      keys.push({
        pitch: whitePitch(w + 7 * k) + 1,
        black: true,
        x: bx,
        keyX: bx,
        keyHalf: unit * 0.13,
        low: false,
        barHalf: unit * 0.1,
      });
    }
  }
  // White keys: read in the gap between the black neighbours, near the top.
  const bw = runs.map((r) => r.w).sort((p, q) => p - q)[runs.length >> 1] / W;
  const pad = unit * 0.05;
  keys.forEach((k, i) => {
    if (k.black) return;
    const left = keys[i - 1]?.black ? keys[i - 1].x + bw / 2 + pad : k.x - unit / 2 + pad;
    const right = keys[i + 1]?.black ? keys[i + 1].x - bw / 2 - pad : k.x + unit / 2 - pad;
    if ((right - left) * W >= 3) {
      k.keyX = (left + right) / 2;
      k.keyHalf = (right - left) * 0.3;
      k.low = false;
    }
  });
  const blacks = keys.filter((k) => k.black).length;
  return { box, keys, blackY, whiteY, unit, octaveShift, clarity: blacks ? Math.min(1, runs.length / blacks) : 0 };
}

/**
 * How many white keys apart each pair of neighbouring black keys is. The
 * gaps come in two sizes, "one white key" (C♯–D♯, F♯–G♯, G♯–A♯) and "two"
 * (D♯–F♯, A♯–C♯), but on a real piano the black keys are pushed apart
 * within their groups, so the two sizes can be as close as 1.2 and 1.7 white
 * keys. Sort the gaps into a short and a long group instead of dividing by
 * the shortest. A gap well beyond the long ones means a black key was missed.
 */
export function gapUnits(gaps: number[]): number[] {
  if (!gaps.length) return [];
  const sorted = [...gaps].sort((p, q) => p - q);
  const pct = (f: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * f))];
  // Ignore gaps from missed keys while finding the two sizes.
  const usable = sorted.filter((g) => g <= pct(0.1) * 2.1);
  let m1 = usable[0];
  let m2 = usable[usable.length - 1];
  for (let it = 0; it < 20 && m2 > m1; it++) {
    const cut = (m1 + m2) / 2;
    const lo = usable.filter((g) => g < cut);
    const hi = usable.filter((g) => g >= cut);
    if (!lo.length || !hi.length) break;
    m1 = lo.reduce((t, g) => t + g, 0) / lo.length;
    m2 = hi.reduce((t, g) => t + g, 0) / hi.length;
  }
  // No clear second size: fall back to multiples of the shortest gap.
  if (!(m2 > m1 * 1.15)) return gaps.map((g) => Math.max(1, Math.round(g / m1)));
  // An octave is 3 short gaps and 2 long ones, 7 white keys in all.
  const white = (3 * m1 + 2 * m2) / 7;
  return gaps.map((g) => (g < (m1 + m2) / 2 ? 1 : Math.max(2, Math.round(g / white))));
}

export const SAMPLE_BYTES = 6;

/**
 * Average colours for every key into `out` at `offset`: bar-row RGB then
 * key RGB, 6 bytes per key.
 */
export function sampleFrame(img: Img, layout: KeyLayout, out: Uint8Array, offset: number) {
  const { width: W, height: H } = img;
  const rowOf = (f: number) => Math.min(H - 2, Math.max(1, Math.round(f * H)));
  const barRow = rowOf(layout.box.barY);
  const blackRow = rowOf(layout.blackY);
  const whiteRow = rowOf(layout.whiteY);
  const at = (i: number) => offset + i * SAMPLE_BYTES;
  layout.keys.forEach((k, i) => {
    const kx = k.keyX * W;
    avg(img, kx - Math.max(1, k.keyHalf * W), kx + Math.max(1, k.keyHalf * W), k.low ? whiteRow : blackRow, out, at(i) + 3);
    const cx = k.x * W;
    if (!k.black) avg(img, cx - Math.max(1, k.barHalf * W), cx + Math.max(1, k.barHalf * W), barRow, out, at(i));
  });
  // The bar row's usual colour (the background between bars), from the white keys.
  const ch: number[][] = [[], [], []];
  layout.keys.forEach((k, i) => {
    if (!k.black) for (let c = 0; c < 3; c++) ch[c].push(out[at(i) + c]);
  });
  const bg = ch.map((v) => v.sort((p, q) => p - q)[v.length >> 1]);
  // A white key's bar is as wide as the key and reaches under its black
  // neighbours, so it can cover one side of a black key's spot. A black key's
  // own bar covers both sides: keep whichever side looks more like background.
  const side = new Uint8Array(6);
  layout.keys.forEach((k, i) => {
    if (!k.black) return;
    const cx = k.x * W;
    const half = Math.max(2, k.barHalf * W);
    avg(img, cx - half, cx, barRow, side, 0);
    avg(img, cx, cx + half, barRow, side, 3);
    const d = (o: number) => Math.hypot(side[o] - bg[0], side[o + 1] - bg[1], side[o + 2] - bg[2]);
    const o = d(0) <= d(3) ? 0 : 3;
    out[at(i)] = side[o];
    out[at(i) + 1] = side[o + 1];
    out[at(i) + 2] = side[o + 2];
  });
}

function avg(img: Img, xFrom: number, xTo: number, row: number, out: Uint8Array, at: number) {
  const { width: W, data } = img;
  const xa = Math.max(0, Math.round(xFrom));
  const xb = Math.min(W - 1, Math.max(xa, Math.round(xTo)));
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let y = row - 1; y <= row + 1; y++) {
    for (let x = xa; x <= xb; x++) {
      const i = (y * W + x) * 4;
      r += data[i];
      g += data[i + 1];
      b += data[i + 2];
      n++;
    }
  }
  out[at] = r / n;
  out[at + 1] = g / n;
  out[at + 2] = b / n;
}
