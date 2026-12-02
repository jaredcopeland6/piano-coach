// Optional strip of real sheet music above the falling notes, drawn as one
// long line by OpenSheetMusicDisplay, with a cursor that follows the song
// (repeats included) and scrolls along. Only for MusicXML songs; the library
// is big, so it's loaded only when you turn the strip on.

import { useEffect, useRef, useState } from 'react';
import type { OpenSheetMusicDisplay } from 'opensheetmusicdisplay';
import { musicXmlText, parseMusicXml } from '../song/musicxml';
import { measureIndexAt, type MeasureInfo } from '../song/types';
import { getSongFile } from '../store/db';

type Osmd = OpenSheetMusicDisplay;

export function SheetStrip({ songId, getBeat }: { songId: string; getBeat: () => number }) {
  const host = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const getBeatRef = useRef(getBeat);
  getBeatRef.current = getBeat;
  const [state, setState] = useState<{ kind: 'loading' | 'ready' | 'error'; msg?: string }>({ kind: 'loading' });

  useEffect(() => {
    let cancelled = false;
    let osmd: Osmd | null = null;
    let timer: ReturnType<typeof setInterval> | undefined;
    (async () => {
      const bytes = await getSongFile(songId);
      if (!bytes?.byteLength) throw new Error("This song's original file isn't stored, so there's no sheet music to show.");
      const text = musicXmlText(new Uint8Array(bytes));
      // Our own reading of the file says which printed measure each beat is in
      // (the sheet-music library doesn't follow repeats the same way).
      const measures = parseMusicXml(text, 'score').measures;
      const { OpenSheetMusicDisplay } = await import('opensheetmusicdisplay');
      if (cancelled || !host.current) return;
      osmd = new OpenSheetMusicDisplay(host.current, {
        backend: 'svg',
        autoResize: false,
        drawTitle: false,
        drawSubtitle: false,
        drawComposer: false,
        drawLyricist: false,
        drawCredits: false,
        drawPartNames: false,
        drawPartAbbreviations: false,
        drawMeasureNumbers: true,
        renderSingleHorizontalStaffline: true,
        drawingParameters: 'compacttight',
        followCursor: false,
        cursorsOptions: [{ type: 0, color: '#e0661f', alpha: 0.45, follow: false }],
      });
      await osmd.load(text);
      if (cancelled) return;
      osmd.zoom = 0.6;
      osmd.render();
      // Scale so both staves fit the strip's height.
      const svg = host.current.querySelector('svg');
      const room = (scroller.current?.clientHeight ?? 110) - 6;
      const h = svg?.getBoundingClientRect().height ?? 0;
      if (h > 0 && Math.abs(h - room) > 8) {
        osmd.zoom = Math.max(0.3, Math.min(1, (0.6 * room) / h));
        osmd.render();
      }
      osmd.cursor.show();
      setState({ kind: 'ready' });
      let shown = -1;
      timer = setInterval(() => {
        const beat = getBeatRef.current();
        if (!osmd || Math.abs(beat - shown) < 1e-3) return;
        shown = beat;
        moveCursor(osmd, beat, measures);
        keepInView(osmd, scroller.current);
      }, 80);
    })().catch((e) => {
      if (!cancelled) setState({ kind: 'error', msg: e instanceof Error ? e.message : String(e) });
    });
    return () => {
      cancelled = true;
      clearInterval(timer);
      osmd?.clear();
    };
  }, [songId]);

  return (
    <div className="sheet-strip" ref={scroller}>
      {state.kind === 'loading' && <div className="sheet-msg">Drawing the sheet music…</div>}
      {state.kind === 'error' && <div className="sheet-msg">{state.msg}</div>}
      <div ref={host} className="sheet-host" />
    </div>
  );
}

type Iter = Osmd['cursor']['Iterator'];

/** Where an iterator is: [measure in file order, beats into the measure]. */
const posOf = (it: Iter): [number, number] => [it.CurrentMeasureIndex, it.CurrentRelativeInMeasureTimestamp.RealValue * 4];
const after = (a: [number, number], b: [number, number]) => a[0] > b[0] || (a[0] === b[0] && a[1] > b[1] + 1e-6);

/**
 * Put the cursor on the last note/chord at or before `beat` (our beats:
 * quarter notes, repeats unrolled), by finding the printed measure and how
 * far into it, and stepping the cursor there in file order.
 */
function moveCursor(osmd: Osmd, beat: number, measures: MeasureInfo[]) {
  const m = measures[measureIndexAt(measures, beat)];
  if (!m || m.source === undefined) return;
  const target: [number, number] = [m.source, beat - m.startBeat];
  const c = osmd.cursor;
  if (after(posOf(c.Iterator), target)) c.resetIterator(); // going backwards: start over
  for (let guard = 0; guard < 20000 && !c.Iterator.EndReached; guard++) {
    const peek = c.Iterator.clone();
    peek.moveToNext();
    if (peek.EndReached || after(posOf(peek), target) || posOf(peek)[0] < posOf(c.Iterator)[0]) break;
    c.Iterator.moveToNext();
  }
  c.update();
}

/** Scroll so the cursor stays about a third of the way across. */
function keepInView(osmd: Osmd, scroller: HTMLDivElement | null) {
  const el = osmd.cursor.cursorElement;
  if (!scroller || !el) return;
  const x = el.offsetLeft;
  const w = scroller.clientWidth;
  if (x < scroller.scrollLeft + w * 0.15 || x > scroller.scrollLeft + w * 0.6) {
    scroller.scrollTo({ left: Math.max(0, x - w * 0.3), behavior: 'smooth' });
  }
}
