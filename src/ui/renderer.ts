// Draws one frame of the falling-notes view onto a canvas.
// Pure drawing: everything it needs comes in through `FrameState`.

import { measureIndexAt, measureLabel, noteLabel, type Hand, type MeasureInfo, type NoteEvent } from '../song/types';
import { lowerBound } from '../engine/player';
import type { KeyLayout } from './keyboardLayout';

export interface Palette {
  bg: string;
  lane: string;
  measureLine: string;
  measureText: string;
  hitLine: string;
  white: string;
  whiteEdge: string;
  black: string;
  keyText: string;
  handR: string;
  handL: string;
  noteText: string;
  loop: string;
}

export interface FrameState {
  width: number;
  height: number;
  beat: number;
  notes: NoteEvent[];
  maxDuration: number;
  measures: MeasureInfo[];
  layout: KeyLayout;
  keyboardH: number;
  /** Vertical pixels per beat. */
  pxPerBeat: number;
  practiceHands: readonly Hand[];
  loop: { start: number; end: number } | null;
  /** WAIT mode: keys it's waiting for you to play (drawn with a pulsing ring). */
  waiting: number[];
  /** Keys the microphone just heard, with how fresh (1 = now, 0 = faded). */
  heard: Map<number, number>;
  /** TEMPO mode: keys to flash green (hit) or red (missed), with freshness 0–1. */
  flashes: Map<number, { hit: boolean; fresh: number }>;
  /** Show the beat dots (a visual metronome). */
  metronome: boolean;
  palette: Palette;
}

export function drawFrame(ctx: CanvasRenderingContext2D, s: FrameState) {
  const { width, height, beat, layout, palette: P, pxPerBeat: ppb } = s;
  const hitY = height - s.keyboardH;
  const yOf = (b: number) => hitY - (b - beat) * ppb;
  const visibleEnd = beat + hitY / ppb;

  ctx.fillStyle = P.bg;
  ctx.fillRect(0, 0, width, height);

  // Lanes behind black keys help the eye line notes up with keys.
  ctx.fillStyle = P.lane;
  for (const k of layout.keys) if (k.black) ctx.fillRect(k.x, 0, k.w, hitY);

  // Loop region.
  if (s.loop) {
    const top = Math.max(0, yOf(s.loop.end));
    const bottom = Math.min(hitY, yOf(s.loop.start));
    if (bottom > 0 && top < hitY) {
      ctx.fillStyle = P.loop;
      ctx.globalAlpha = 0.08;
      ctx.fillRect(0, top, width, bottom - top);
      ctx.globalAlpha = 1;
    }
    for (const [b, label] of [
      [s.loop.start, 'A'],
      [s.loop.end, 'B'],
    ] as const) {
      const y = yOf(b);
      if (y < 0 || y > hitY) continue;
      ctx.fillStyle = P.loop;
      ctx.fillRect(0, y - 1.5, width, 3);
      ctx.font = '700 13px system-ui, sans-serif';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'bottom';
      ctx.fillText(label, width - 8, y - 4);
    }
  }

  // Measure lines and numbers.
  ctx.font = '600 12px system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'bottom';
  for (const m of s.measures) {
    if (m.startBeat > visibleEnd) break;
    const y = yOf(m.startBeat);
    if (y > hitY) continue;
    ctx.fillStyle = P.measureLine;
    ctx.fillRect(0, y, width, 1);
    ctx.fillStyle = P.measureText;
    ctx.fillText(measureLabel(m), 6, y - 3);
  }

  // Falling notes.
  const sounding = new Map<number, Hand>();
  const firstIdx = lowerBound(s.notes, beat - s.maxDuration);
  for (let i = firstIdx; i < s.notes.length; i++) {
    const n = s.notes[i];
    if (n.startBeat > visibleEnd) break;
    const end = n.startBeat + n.durationBeats;
    if (end < beat) continue;
    const key = layout.key(n.pitch);
    if (!key) continue;
    const active = s.practiceHands.includes(n.hand);
    if (n.startBeat <= beat + 1e-3) sounding.set(n.pitch, n.hand);

    const yBottom = Math.min(hitY, yOf(n.startBeat));
    const yTop = yOf(end);
    const h = yBottom - yTop - 1;
    if (h <= 0) continue;
    const inset = key.black ? 1 : Math.max(1.5, key.w * 0.08);
    const x = key.x + inset;
    const w = key.w - inset * 2;
    ctx.globalAlpha = active ? 1 : 0.28;
    ctx.fillStyle = n.hand === 'R' ? P.handR : P.handL;
    roundRect(ctx, x, yTop, w, h, Math.min(5, w / 3));
    ctx.fill();
    if (key.black) {
      ctx.fillStyle = 'rgba(0,0,0,0.22)';
      roundRect(ctx, x, yTop, w, h, Math.min(5, w / 3));
      ctx.fill();
    }
    // Name on the note, near its bottom edge (the part that arrives first).
    if (active && w >= 13 && h >= 15) {
      const size = Math.min(13, Math.max(8, w * 0.42));
      ctx.font = `700 ${size}px system-ui, sans-serif`;
      ctx.fillStyle = P.noteText;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText(shortName(noteLabel(n)), x + w / 2, yBottom - 3);
    }
    ctx.globalAlpha = 1;
  }

  // Hit line.
  ctx.fillStyle = P.hitLine;
  ctx.fillRect(0, hitY - 2, width, 2);

  drawKeyboard(ctx, s, hitY, sounding);

  // Hit / miss flashes (TEMPO mode).
  for (const [p, f] of s.flashes) {
    const k = layout.key(p);
    if (!k || f.fresh <= 0) continue;
    ctx.globalAlpha = 0.75 * f.fresh;
    ctx.fillStyle = f.hit ? '#7ad69a' : '#ef6b6b';
    ctx.fillRect(k.x + 1, hitY, k.w - 2, k.black ? s.keyboardH * 0.62 : s.keyboardH);
    ctx.globalAlpha = 1;
  }

  if (s.metronome) drawMetronome(ctx, s, hitY);

  // Waiting: pulsing ring on the keys to play.
  if (s.waiting.length) {
    const pulse = 0.55 + 0.45 * Math.sin(performance.now() / 160);
    ctx.strokeStyle = P.hitLine;
    ctx.lineWidth = 3;
    ctx.globalAlpha = pulse;
    for (const p of s.waiting) {
      const k = layout.key(p);
      if (!k) continue;
      const h = k.black ? s.keyboardH * 0.62 : s.keyboardH;
      ctx.strokeRect(k.x + 1.5, hitY + 1.5, k.w - 3, h - 3);
    }
    ctx.globalAlpha = 1;
    ctx.lineWidth = 1;
  }
  // Heard by the mic: a small dot at the bottom of the key.
  for (const [p, fresh] of s.heard) {
    const k = layout.key(p);
    if (!k || fresh <= 0) continue;
    ctx.globalAlpha = fresh;
    ctx.fillStyle = s.waiting.includes(p) ? '#7ad69a' : '#ef6b6b';
    const r = Math.max(3, Math.min(6, k.w * 0.25));
    const y = hitY + (k.black ? s.keyboardH * 0.62 : s.keyboardH) - r - 6;
    ctx.beginPath();
    ctx.arc(k.x + k.w / 2, y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
  }
}

/** Beat dots at the top right: the current beat lights up, the first beat of the measure is bigger. */
function drawMetronome(ctx: CanvasRenderingContext2D, s: FrameState, hitY: number) {
  const m = s.measures[measureIndexAt(s.measures, s.beat)];
  if (!m) return;
  const count = Math.max(1, Math.min(12, Math.round(m.beats)));
  const into = s.beat - m.startBeat;
  const cur = Math.min(count - 1, Math.max(0, Math.floor(into + 1e-6)));
  const pulse = Math.max(0, 1 - (into - cur) * 2.5); // bright on the beat, fades fast
  const gap = 22;
  const x0 = s.width - 18 - (count - 1) * gap;
  for (let i = 0; i < count; i++) {
    const r = i === 0 ? 8 : 6;
    ctx.beginPath();
    ctx.arc(x0 + i * gap, 22, r, 0, Math.PI * 2);
    ctx.fillStyle = i === cur ? s.palette.hitLine : s.palette.measureLine;
    ctx.globalAlpha = i === cur ? 0.35 + 0.65 * pulse : 1;
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  // The hit line glows on each beat too.
  if (pulse > 0) {
    ctx.globalAlpha = pulse * (cur === 0 ? 0.9 : 0.5);
    ctx.fillStyle = s.palette.hitLine;
    ctx.fillRect(0, hitY - 5, s.width, 5);
    ctx.globalAlpha = 1;
  }
}

function drawKeyboard(ctx: CanvasRenderingContext2D, s: FrameState, top: number, sounding: Map<number, Hand>) {
  const { layout, palette: P, keyboardH: h } = s;
  const color = (p: number) => {
    const hand = sounding.get(p);
    return hand ? (hand === 'R' ? P.handR : P.handL) : null;
  };
  for (const k of layout.keys) {
    if (k.black) continue;
    ctx.fillStyle = color(k.pitch) ?? P.white;
    ctx.fillRect(k.x, top, k.w, h);
    ctx.fillStyle = P.whiteEdge;
    ctx.fillRect(k.x + k.w - 1, top, 1, h);
    if (k.pitch % 12 === 0 && k.w >= 12) {
      ctx.fillStyle = P.keyText;
      ctx.font = `600 ${Math.min(11, k.w * 0.42)}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText(`C${k.pitch / 12 - 1}`, k.x + k.w / 2, top + h - 4);
    }
  }
  const bh = h * 0.62;
  for (const k of layout.keys) {
    if (!k.black) continue;
    ctx.fillStyle = color(k.pitch) ?? P.black;
    roundRect(ctx, k.x, top, k.w, bh, 3, true);
    ctx.fill();
  }
}

/** "F♯4" → "F♯": the keyboard already shows octaves. */
function shortName(name: string): string {
  return name.replace(/-?\d+$/, '');
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  bottomOnly = false,
) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  if (bottomOnly) {
    ctx.moveTo(x, y);
    ctx.lineTo(x + w, y);
    ctx.lineTo(x + w, y + h - rr);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
    ctx.lineTo(x + rr, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  } else {
    ctx.moveTo(x + rr, y);
    ctx.lineTo(x + w - rr, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
    ctx.lineTo(x + w, y + h - rr);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
    ctx.lineTo(x + rr, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
    ctx.lineTo(x, y + rr);
    ctx.quadraticCurveTo(x, y, x + rr, y);
  }
  ctx.closePath();
}
