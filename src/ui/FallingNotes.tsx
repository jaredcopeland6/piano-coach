import { useEffect, useMemo, useRef } from 'react';
import type { Transport } from '../engine/transport';
import type { Hand, Song } from '../song/types';
import { keyAt, keyRange, layoutKeys } from './keyboardLayout';
import { drawFrame, type Palette } from './renderer';

interface Props {
  song: Song;
  transport: Transport;
  practiceHands: readonly Hand[];
  beatsVisible: number;
  fullKeyboard: boolean;
  onTogglePlay: () => void;
  onKeyTap: (pitch: number) => void;
  /** Read every frame: keys WAIT mode is waiting for, and keys just heard. */
  getWaiting?: () => number[];
  getHeard?: () => Map<number, number>;
  getFlashes?: () => Map<number, { hit: boolean; fresh: number }>;
  metronome?: boolean;
}

function readPalette(): Palette {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string) => css.getPropertyValue(name).trim();
  return {
    bg: v('--fall-bg'),
    lane: v('--fall-lane'),
    measureLine: v('--fall-measure'),
    measureText: v('--text-dim'),
    hitLine: v('--accent'),
    white: v('--key-white'),
    whiteEdge: v('--key-edge'),
    black: v('--key-black'),
    keyText: v('--key-text'),
    handR: v('--hand-r'),
    handL: v('--hand-l'),
    noteText: v('--note-text'),
    loop: v('--loop'),
  };
}

/**
 * The falling-notes canvas. Redraws every frame straight from the playhead,
 * outside React, so it stays smooth. Drag up/down to move through the song;
 * tap to play/pause; tap a key to hear it.
 */
export function FallingNotes(props: Props) {
  const { song, transport } = props;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const live = useRef(props);
  live.current = props;

  const maxDuration = useMemo(() => song.notes.reduce((m, n) => Math.max(m, n.durationBeats), 0), [song]);
  const range = useMemo(() => keyRange(song.notes, props.fullKeyboard), [song, props.fullKeyboard]);

  useEffect(() => {
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext('2d')!;
    let palette = readPalette();
    let width = 0;
    let height = 0;
    let layout = layoutKeys(range[0], range[1], 1);
    const keyboardH = () => Math.round(Math.min(150, Math.max(64, height * 0.24)));

    const resize = () => {
      const r = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      width = r.width;
      height = r.height;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      layout = layoutKeys(range[0], range[1], width);
      palette = readPalette();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    resize();

    let raf = 0;
    const frame = () => {
      transport.update();
      const p = live.current;
      const hitY = height - keyboardH();
      const loop = transport.loop;
      drawFrame(ctx, {
        width,
        height,
        beat: transport.beat(),
        notes: song.notes,
        maxDuration,
        measures: song.measures,
        layout,
        keyboardH: keyboardH(),
        pxPerBeat: hitY / p.beatsVisible,
        practiceHands: p.practiceHands,
        loop,
        waiting: p.getWaiting?.() ?? [],
        heard: p.getHeard?.() ?? new Map(),
        flashes: p.getFlashes?.() ?? new Map(),
        metronome: !!p.metronome,
        palette,
      });
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);

    // --- touch: drag to scrub, tap to play/pause, tap keys to hear them ---
    let drag: { y: number; beat: number; t: number; moved: boolean; wasPlaying: boolean } | null = null;
    const onDown = (e: PointerEvent) => {
      const r = canvas.getBoundingClientRect();
      const y = e.clientY - r.top;
      const kbTop = height - keyboardH();
      if (y >= kbTop) {
        const pitch = keyAt(layout, e.clientX - r.left, (y - kbTop) / keyboardH());
        if (pitch != null) live.current.onKeyTap(pitch);
        return;
      }
      canvas.setPointerCapture(e.pointerId);
      drag = { y: e.clientY, beat: transport.beat(), t: performance.now(), moved: false, wasPlaying: transport.isPlaying };
    };
    const onMove = (e: PointerEvent) => {
      if (!drag) return;
      const dy = e.clientY - drag.y;
      if (!drag.moved && Math.abs(dy) < 8) return;
      if (!drag.moved) {
        drag.moved = true;
        transport.pause();
      }
      const ppb = (height - keyboardH()) / live.current.beatsVisible;
      transport.seek(Math.max(0, drag.beat + dy / ppb));
    };
    const onUp = () => {
      if (drag && !drag.moved && performance.now() - drag.t < 400) live.current.onTogglePlay();
      drag = null;
    };
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onUp);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
    };
  }, [song, transport, range, maxDuration]);

  return <canvas ref={canvasRef} className="falling" aria-label="Falling notes and keyboard" />;
}
