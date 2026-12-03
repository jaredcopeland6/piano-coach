// Turning the per-frame key colours into notes.
//
// Each key is compared with its resting colour (what it looks like when
// nothing is played). A key that clearly changes colour is lit; a bar in the
// row above the keyboard means a note is falling onto that key.
//
// Most videos light the keys up, which is the most exact signal, so notes
// come from lit keys. A key that stays lit for a repeated note is split where
// a new bar arrives after a gap. Videos that don't light keys are read from
// the bars alone.

import { colorDist, hsv, type Rgb } from './image';
import { SAMPLE_BYTES } from './keyboard';

export interface VideoNote {
  pitch: number;
  /** Seconds into the video. */
  start: number;
  end: number;
  /** The note's colour on screen (says which hand, in most videos). */
  color: Rgb;
}

export interface ExtractResult {
  notes: VideoNote[];
  /** What the notes were read from. */
  readFrom: 'keys' | 'bars';
}

export const LIT = 55;
export const BAR = 50;
/** How colourful a lit key must be: spread between its strongest and weakest colour channel, and its strongest channel. */
export const VIVID_CHROMA = 70;
export const VIVID_BRIGHT = 110;

export function extractNotes(samples: Uint8Array, times: number[], keys: { pitch: number; black: boolean }[]): ExtractResult {
  const F = times.length;
  const K = keys.length;
  if (!F || !K) return { notes: [], readFrom: 'keys' };
  const stride = K * SAMPLE_BYTES;
  const at = (f: number, k: number, part: 0 | 3) => f * stride + k * SAMPLE_BYTES + part;

  // Resting colours: first the typical colour across all keys of a kind, then
  // each key's own typical colour among the frames where it looks at rest.
  const barRest = restColours(samples, F, K, at, 0, () => true);
  const keyRest = restColours(samples, F, K, at, 3, (k) => keys[k].black);

  const lit = new Uint8Array(F * K);
  const bar = new Uint8Array(F * K);
  const whiteKeys = keys.filter((k) => !k.black).length;
  for (let f = 0; f < F; f++) {
    let whiteLit = 0;
    let anyLit = 0;
    let bars = 0;
    for (let k = 0; k < K; k++) {
      const l = colorDist(samples, at(f, k, 3), keyRest, k * 3) > LIT && vivid(samples, at(f, k, 3));
      const b = colorDist(samples, at(f, k, 0), barRest, k * 3) > BAR;
      lit[f * K + k] = l ? 1 : 0;
      bar[f * K + k] = b ? 1 : 0;
      if (l && !keys[k].black) whiteLit++;
      if (l) anyLit++;
      if (b) bars++;
    }
    // A white key's bar is as wide as the key, so it can spill into the spot
    // watched for a neighbouring black key. Same hue as a neighbour's bar at
    // the same moment: count it as the neighbour's. (Loses a black key played
    // together with a white neighbour by the same hand, in bars-only videos.)
    for (let k = 0; k < K; k++) {
      if (!keys[k].black || !bar[f * K + k]) continue;
      const mine = hsvAt(samples, at(f, k, 0));
      for (const j of [k - 1, k + 1]) {
        if (j < 0 || j >= K || keys[j].black || !bar[f * K + j]) continue;
        const theirs = hsvAt(samples, at(f, j, 0));
        const dh = Math.abs(mine[0] - theirs[0]) % 360;
        const sameColour = mine[1] < 0.2 || theirs[1] < 0.2 ? colorDist(samples, at(f, k, 0), samples, at(f, j, 0)) < 40 : Math.min(dh, 360 - dh) < 20;
        if (sameColour) {
          bar[f * K + k] = 0;
          break;
        }
      }
    }
    // Most of the keyboard changed at once: a title card, an ad, a scene cut.
    if (whiteLit > whiteKeys * 0.5 || anyLit > K * 0.5 || bars > K * 0.6) {
      lit.fill(0, f * K, (f + 1) * K);
      bar.fill(0, f * K, (f + 1) * K);
    }
  }

  const runsOf = (m: Uint8Array, k: number) => {
    const out: [number, number][] = [];
    let s = -1;
    for (let f = 0; f <= F; f++) {
      const on = f < F && m[f * K + k] === 1;
      if (on && s < 0) s = f;
      else if (!on && s >= 0) {
        out.push([s, f]);
        s = -1;
      }
    }
    return out.filter(([a, b]) => b - a >= 2);
  };

  const litRuns = keys.map((_, k) => runsOf(lit, k));
  const barRuns = keys.map((_, k) => runsOf(bar, k));
  const litCount = litRuns.reduce((t, r) => t + r.length, 0);
  const barCount = barRuns.reduce((t, r) => t + r.length, 0);
  const readFrom: 'keys' | 'bars' = litCount >= 4 && litCount >= barCount * 0.3 ? 'keys' : 'bars';

  const timeAt = (f: number) => (f < F ? times[f] : times[F - 1] + (F > 1 ? times[F - 1] - times[F - 2] : 1 / 30));
  const notes: VideoNote[] = [];
  const colourOf = (k: number, a: number, b: number): Rgb => {
    const pick = (m: Uint8Array, part: 0 | 3) => {
      const rs: number[] = [];
      const gs: number[] = [];
      const bs: number[] = [];
      for (let f = a; f < b; f++) {
        if (!m[f * K + k]) continue;
        const i = at(f, k, part);
        rs.push(samples[i]);
        gs.push(samples[i + 1]);
        bs.push(samples[i + 2]);
      }
      return rs.length ? ([median(rs), median(gs), median(bs)] as Rgb) : null;
    };
    return pick(bar, 0) ?? pick(lit, 3) ?? [128, 128, 128];
  };

  if (readFrom === 'bars') {
    keys.forEach((key, k) => {
      for (const [a, b] of barRuns[k]) notes.push({ pitch: key.pitch, start: timeAt(a), end: timeAt(b), color: colourOf(k, a, b) });
    });
  } else {
    // How long a bar takes from the watched row to the keys.
    const leads: number[] = [];
    keys.forEach((_, k) => {
      for (const [a] of litRuns[k]) {
        const before = barRuns[k].filter(([s]) => s <= a && timeAt(a) - timeAt(s) < 0.5);
        if (before.length) leads.push(timeAt(a) - timeAt(before[before.length - 1][0]));
      }
    });
    const lead = leads.length ? median(leads) : 0;
    keys.forEach((key, k) => {
      for (const [a, b] of litRuns[k]) {
        // A new bar arriving after a gap, while the key stays lit, is the same key played again.
        const cuts: number[] = [];
        let sawBar = false;
        for (let f = Math.max(1, a - 15); f < b; f++) {
          const on = bar[f * K + k] === 1;
          const was = bar[(f - 1) * K + k] === 1;
          if (on && !was && sawBar) {
            const t = timeAt(f) + lead;
            let g = f;
            while (g < b && timeAt(g) < t - 1e-6) g++;
            if (g - (cuts[cuts.length - 1] ?? a) >= 2 && b - g >= 2) cuts.push(g);
          }
          if (on) sawBar = true;
        }
        const edges = [a, ...cuts, b];
        for (let i = 0; i + 1 < edges.length; i++) {
          notes.push({ pitch: key.pitch, start: timeAt(edges[i]), end: timeAt(edges[i + 1]), color: colourOf(k, edges[i], edges[i + 1]) });
        }
      }
    });
  }
  notes.sort((p, q) => p.start - q.start || p.pitch - q.pitch);
  return { notes, readFrom };
}

/** Per-key resting colour (3 bytes per key), robust to keys that are often played. */
function restColours(
  samples: Uint8Array,
  F: number,
  K: number,
  at: (f: number, k: number, part: 0 | 3) => number,
  part: 0 | 3,
  group: (k: number) => boolean,
): Uint8Array {
  const step = Math.max(1, Math.floor(F / 400));
  const groupMedian = (g: boolean): Rgb => {
    const ch: number[][] = [[], [], []];
    for (let f = 0; f < F; f += step)
      for (let k = 0; k < K; k++) {
        if (group(k) !== g) continue;
        const i = at(f, k, part);
        for (let c = 0; c < 3; c++) ch[c].push(samples[i + c]);
      }
    return ch.map((v) => (v.length ? median(v) : 0)) as Rgb;
  };
  const typical = { true: groupMedian(true), false: groupMedian(false) };
  const out = new Uint8Array(K * 3);
  for (let k = 0; k < K; k++) {
    const t = typical[String(group(k)) as 'true' | 'false'];
    const ch: number[][] = [[], [], []];
    for (let f = 0; f < F; f += step) {
      const i = at(f, k, part);
      if (colorDist(samples, i, t, 0) > (part === 0 ? BAR : LIT)) continue;
      for (let c = 0; c < 3; c++) ch[c].push(samples[i + c]);
    }
    const enough = ch[0].length >= Math.max(3, (F / step) * 0.1);
    for (let c = 0; c < 3; c++) out[k * 3 + c] = enough ? median(ch[c]) : t[c];
  }
  return out;
}

export function median(v: number[]): number {
  const s = [...v].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const hsvAt = (s: Uint8Array, i: number) => hsv([s[i], s[i + 1], s[i + 2]]);

/**
 * A played key lights up in a strong colour. Many videos also spread a
 * glow over the keys around it, which only tints them (a greyish blue on
 * white keys, a dark blue on black ones): not vivid enough to count.
 */
function vivid(s: Uint8Array, i: number): boolean {
  const hi = Math.max(s[i], s[i + 1], s[i + 2]);
  const lo = Math.min(s[i], s[i + 1], s[i + 2]);
  return hi - lo >= VIVID_CHROMA && hi >= VIVID_BRIGHT;
}
