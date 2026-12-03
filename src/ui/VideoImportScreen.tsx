// Make a song from a "falling notes" tutorial video (for example a screen
// recording of one). Everything happens on this device; the video isn't
// stored or uploaded, only the notes read from it.
//
// Steps: pick a video → line the box up with the on-screen keyboard (found
// automatically; drag its edges to fix) and trim the start and end → the app
// plays the video quickly, muted, reading which keys light up → check the
// hands and tempo → save.

import { useEffect, useRef, useState } from 'react';
import { MIDDLE_C, pitchName, type Hand, type Song } from '../song/types';
import { requestPersistence, saveSong } from '../store/db';
import { rgbCss } from '../video/image';
import { buildLayout, detectKeyboard, defaultBarY, type KeyboardBox, type KeyLayout } from '../video/keyboard';
import { extractNotes, type VideoNote } from '../video/notes';
import { frameCanvas, readVideo, seekTo } from '../video/reader';
import { estimateTempo, guessHands, snapChords, videoSong, type HandGuess } from '../video/videoSong';
import { useWakeLock } from './useWakeLock';

type Phase = 'pick' | 'opening' | 'frame' | 'reading' | 'review';

interface Found {
  notes: VideoNote[];
  guess: HandGuess;
  readFrom: 'keys' | 'bars';
}

/** In a tall phone recording, show just the band around the keyboard (about a video's height) instead of the whole screen. */
function viewFor(b: KeyboardBox, img: { width: number; height: number }) {
  if (img.height <= img.width * 1.1) return { y0: 0, y1: 1 };
  const h = Math.min(1, (img.width * 0.6) / img.height);
  const y1 = Math.min(1, b.yBottom + 0.01);
  const y0 = Math.max(0, y1 - h);
  return { y0, y1: Math.min(1, y0 + h) };
}

const fmt = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;

export function VideoImportScreen({ onBack, onSaved }: { onBack: () => void; onSaved: (id: string) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [phase, setPhase] = useState<Phase>('pick');
  const [file, setFile] = useState<{ url: string; name: string } | null>(null);
  const [duration, setDuration] = useState(0);
  const [at, setAt] = useState(0);
  const [frame, setFrame] = useState<ImageData | null>(null);
  const [box, setBox] = useState<KeyboardBox | null>(null);
  const [octave, setOctave] = useState(0);
  /** Which part of the frame is shown (top and bottom, as fractions): zoomed to the keyboard in tall phone recordings. */
  const [view, setView] = useState({ y0: 0, y1: 1 });
  const [auto, setAuto] = useState(false);
  const [layout, setLayout] = useState<KeyLayout | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [opening, setOpening] = useState('');
  const [pickerGaveUp, setPickerGaveUp] = useState(false);

  // Safari tells us when the picker closes without a file.
  useEffect(() => {
    const input = fileRef.current;
    if (!input) return;
    const onCancel = () => setPickerGaveUp(true);
    input.addEventListener('cancel', onCancel);
    return () => input.removeEventListener('cancel', onCancel);
  }, []);
  const [trim, setTrim] = useState({ start: 0, end: 0 });
  const [progress, setProgress] = useState(0);
  const [stalled, setStalled] = useState(false);
  const [found, setFound] = useState<Found | null>(null);
  const [swap, setSwap] = useState(false);
  const [byPitch, setByPitch] = useState(false);
  const [bpm, setBpm] = useState(100);
  const [title, setTitle] = useState('');
  const abortRef = useRef<AbortController | null>(null);
  useWakeLock(phase === 'reading');

  useEffect(() => () => {
    abortRef.current?.abort();
    if (file) URL.revokeObjectURL(file.url);
  }, [file]);

  // ── Picking ──
  function onPick(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) {
      setPickerGaveUp(true);
      return;
    }
    setPickerGaveUp(false);
    if (file) URL.revokeObjectURL(file.url);
    setFile({ url: URL.createObjectURL(f), name: f.name });
    setTitle(f.name.replace(/\.[a-z0-9]+$/i, '').replace(/[_-]+/g, ' ').trim());
    setBox(null);
    setLayout(null);
    setFound(null);
    setProblem(null);
    setOctave(0);
    setOpening(`Opening “${f.name}” (${(f.size / 1e6).toFixed(0)} MB)…`);
    setPhase('opening');
  }

  // Once a video is picked: load it, wake it up, then look for the keyboard.
  useEffect(() => {
    const v = videoRef.current;
    if (!file || !v) return;
    let cancelled = false;
    openVideo(v, (msg) => !cancelled && setOpening(msg))
      .then((ok) => {
        if (!cancelled && ok) return onLoaded();
      })
      .catch((e) => {
        if (cancelled) return;
        setProblem(e instanceof Error ? e.message : String(e));
        setPhase('pick');
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file]);

  async function onLoaded() {
    const v = videoRef.current!;
    let d = v.duration;
    if (d === Infinity) {
      // Some recordings don't store their length: jumping far past the end makes the browser work it out.
      await new Promise<void>((resolve) => {
        const done = () => {
          if (!Number.isFinite(v.duration)) return;
          v.removeEventListener('durationchange', done);
          resolve();
        };
        v.addEventListener('durationchange', done);
        v.currentTime = 1e7;
        setTimeout(resolve, 4000);
      });
      d = v.duration;
      await seekTo(v, 0.01);
    }
    if (!Number.isFinite(d) || d <= 0) {
      setProblem("This video can't be read here. Try a screen recording saved to Photos (MP4 or MOV).");
      setPhase('pick');
      return;
    }
    setDuration(d);
    setTrim({ start: 0, end: d });
    setPhase('frame');
    // Look at a few moments (intros often have a title card, and hands or lit
    // keys can hide part of the keyboard) and keep the clearest view of it.
    let best: { t: number; img: ImageData; box: KeyboardBox; clarity: number } | null = null;
    for (const f of [0.25, 0.5, 0.1, 0.75, 0.05, 0.4, 0.9]) {
      const img = await showFrame(d * f);
      const b = img && detectKeyboard(img);
      if (!img || !b) continue;
      const l = buildLayout(img, b, 0);
      const clarity = 'error' in l ? 0 : l.clarity;
      if (!best || clarity > best.clarity) best = { t: d * f, img, box: b, clarity };
      if (clarity >= 0.98) break;
    }
    if (best) {
      await showFrame(best.t);
      setView(viewFor(best.box, best.img));
      setAuto(true);
      applyBox(best.box, 0, best.img);
      return;
    }
    setAuto(false);
    setView({ y0: 0, y1: 1 });
    setProblem("Couldn't find a keyboard automatically. Move to a frame where the keyboard shows and tap “Find the keyboard”, or drag the box's edges onto it.");
    setBox({ x0: 0.02, x1: 0.98, yTop: 0.75, yBottom: 0.95, barY: defaultBarY(0.75, 0.95) });
  }

  async function showFrame(t: number): Promise<ImageData | null> {
    const v = videoRef.current;
    if (!v) return null;
    await seekTo(v, Math.max(0, Math.min(t, (v.duration || 0) - 0.05)));
    const img = frameCanvas(v).grab();
    setAt(v.currentTime);
    setFrame(img);
    return img;
  }

  function applyBox(b: KeyboardBox, oct: number, img = frame) {
    setBox(b);
    setOctave(oct);
    if (!img) return;
    const l = buildLayout(img, b, oct);
    if ('error' in l) {
      setLayout(null);
      setProblem(l.error);
    } else {
      setLayout(l);
      setProblem(null);
    }
  }

  function findAgain() {
    if (!frame) return;
    const b = detectKeyboard(frame);
    if (b) {
      setView(viewFor(b, frame));
      setAuto(true);
      applyBox(b, octave);
    }
    else setProblem("No keyboard on this frame. Move to one where the keys show clearly, with few keys lit.");
  }

  // ── Drawing the frame with the box and keys over it ──
  useEffect(() => {
    const c = canvasRef.current;
    if (!c || !frame || phase !== 'frame') return;
    // As big as fits: the full width, but no taller than about 60% of the screen.
    const room = c.parentElement?.clientWidth ?? frame.width;
    const shownH = frame.height * (view.y1 - view.y0);
    const scale = Math.min(room / frame.width, (window.innerHeight * 0.6) / shownH);
    const cssW = frame.width * scale;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.round(cssW * dpr);
    c.height = Math.round(shownH * scale * dpr);
    c.style.width = `${cssW}px`;
    c.style.height = `${shownH * scale}px`;
    const ctx = c.getContext('2d')!;
    const tmp = document.createElement('canvas');
    tmp.width = frame.width;
    tmp.height = frame.height;
    tmp.getContext('2d')!.putImageData(frame, 0, 0);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(tmp, 0, view.y0 * frame.height, frame.width, shownH, 0, 0, c.width, c.height);
    if (!box) return;
    const W = c.width;
    // Positions are fractions of the whole frame; Y() turns one into a spot on the zoomed picture.
    const Y = (f: number) => ((f - view.y0) / (view.y1 - view.y0)) * c.height;
    ctx.lineWidth = 2 * dpr;
    ctx.strokeStyle = '#f5b84b';
    ctx.strokeRect(box.x0 * W, Y(box.yTop), (box.x1 - box.x0) * W, Y(box.yBottom) - Y(box.yTop));
    ctx.setLineDash([6 * dpr, 4 * dpr]);
    ctx.beginPath();
    ctx.moveTo(box.x0 * W, Y(box.barY));
    ctx.lineTo(box.x1 * W, Y(box.barY));
    ctx.stroke();
    ctx.setLineDash([]);
    // Edge handles.
    ctx.fillStyle = '#f5b84b';
    const hs = 7 * dpr;
    for (const [x, y] of [
      [box.x0, (box.yTop + box.yBottom) / 2],
      [box.x1, (box.yTop + box.yBottom) / 2],
      [(box.x0 + box.x1) / 2, box.yTop],
      [(box.x0 + box.x1) / 2, box.yBottom],
      [(box.x0 + box.x1) / 2, box.barY],
    ])
      ctx.fillRect(x * W - hs / 2, Y(y) - hs / 2, hs, hs);
    if (!layout) return;
    for (const k of layout.keys) {
      const y = Y(k.low ? layout.whiteY : layout.blackY);
      ctx.fillStyle = k.pitch === MIDDLE_C ? '#ff5a5a' : k.black ? '#4cb8e8' : '#f5b84b';
      ctx.beginPath();
      ctx.arc(k.keyX * W, y, (k.pitch === MIDDLE_C ? 3.5 : 2) * dpr, 0, Math.PI * 2);
      ctx.fill();
      if (k.pitch % 12 === 0) {
        ctx.font = `${10 * dpr}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.fillStyle = k.pitch === MIDDLE_C ? '#ff5a5a' : '#f5b84b';
        ctx.fillText(pitchName(k.pitch), k.x * W, Y(box.yTop) - 4 * dpr);
      }
    }
  }, [frame, box, layout, phase, view]);

  // Dragging an edge of the box (or the dashed bar line).
  const drag = useRef<keyof KeyboardBox | null>(null);
  function edgeAt(e: React.PointerEvent<HTMLCanvasElement>): keyof KeyboardBox | null {
    if (!box) return null;
    const r = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    const y = view.y0 + ((e.clientY - r.top) / r.height) * (view.y1 - view.y0);
    const tolX = 24 / r.width;
    const tolY = (24 / r.height) * (view.y1 - view.y0);
    const inX = x > box.x0 - tolX && x < box.x1 + tolX;
    const inY = y > box.barY - tolY && y < box.yBottom + tolY;
    const options: [keyof KeyboardBox, number][] = [];
    if (inX) {
      options.push(['barY', Math.abs(y - box.barY) / tolY], ['yTop', Math.abs(y - box.yTop) / tolY], ['yBottom', Math.abs(y - box.yBottom) / tolY]);
    }
    if (inY) options.push(['x0', Math.abs(x - box.x0) / tolX], ['x1', Math.abs(x - box.x1) / tolX]);
    const best = options.filter(([, d]) => d < 1).sort((a, b) => a[1] - b[1])[0];
    return best ? best[0] : null;
  }
  function onPointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    drag.current = edgeAt(e);
    if (drag.current) e.currentTarget.setPointerCapture(e.pointerId);
  }
  function onPointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    const k = drag.current;
    if (!k || !box) return;
    const r = e.currentTarget.getBoundingClientRect();
    const v = k === 'x0' || k === 'x1' ? (e.clientX - r.left) / r.width : view.y0 + ((e.clientY - r.top) / r.height) * (view.y1 - view.y0);
    const next = { ...box, [k]: Math.max(0, Math.min(1, v)) };
    if (next.x1 - next.x0 < 0.1 || next.yBottom - next.yTop < 0.03 || next.barY >= next.yTop) return;
    setBox(next);
  }
  function onPointerUp() {
    if (drag.current && box) {
      setAuto(false);
      applyBox(box, octave);
    }
    drag.current = null;
  }

  // ── Reading ──
  async function read() {
    const v = videoRef.current;
    if (!v || !layout) return;
    setPhase('reading');
    setProgress(0);
    setStalled(false);
    const ac = new AbortController();
    abortRef.current = ac;
    try {
      const { samples, times } = await readVideo(v, layout, trim.start, trim.end, {
        onProgress: setProgress,
        onStall: setStalled,
        signal: ac.signal,
      });
      if (ac.signal.aborted) {
        setPhase('frame');
        return;
      }
      const r = extractNotes(samples, times, layout.keys);
      const notes = snapChords(r.notes);
      if (!notes.length) {
        setProblem('No notes found. Check that the box sits on the keyboard and the dashed line is just above it, where the bars fall.');
        setPhase('frame');
        return;
      }
      setFound({ notes, guess: guessHands(notes), readFrom: r.readFrom });
      setSwap(false);
      setByPitch(false);
      setBpm(estimateTempo(notes.map((n) => n.start)));
      setPhase('review');
    } catch (e) {
      setProblem(`Reading stopped: ${e instanceof Error ? e.message : String(e)}`);
      setPhase('frame');
    } finally {
      v.pause();
      v.playbackRate = 1;
    }
  }

  function handsNow(): Hand[] {
    if (!found) return [];
    if (byPitch || found.guess.source === 'split') return found.notes.map((n) => (n.pitch >= MIDDLE_C ? 'R' : 'L'));
    return swap ? found.guess.hands.map((h) => (h === 'L' ? 'R' : 'L')) : found.guess.hands;
  }

  async function save() {
    if (!found || !file) return;
    const split = byPitch || found.guess.source === 'split';
    const parsed = videoSong(found.notes, handsNow(), {
      title: title.trim() || 'Video song',
      fileName: file.name,
      bpm,
      handSource: split ? 'split' : 'color',
    });
    const song: Song = { ...parsed, id: crypto.randomUUID(), addedAt: Date.now() };
    await saveSong(song);
    requestPersistence();
    onSaved(song.id);
  }

  const counts = (() => {
    const h = handsNow();
    return { L: h.filter((x) => x === 'L').length, R: h.filter((x) => x === 'R').length };
  })();
  const colors = found?.guess.colors;
  const leftColor = colors && (swap ? colors.R : colors.L);
  const rightColor = colors && (swap ? colors.L : colors.R);
  const range = layout ? `${pitchName(layout.keys[0].pitch)}–${pitchName(layout.keys[layout.keys.length - 1].pitch)} (${layout.keys.length} keys)` : null;

  return (
    <div className="setup video-import">
      <header className="setup-head">
        <button className="icon-btn" onClick={onBack} aria-label="Back">‹</button>
        <h1>Song from a video</h1>
        {phase !== 'pick' && phase !== 'reading' && phase !== 'opening' && (
          <button className="btn" onClick={() => fileRef.current?.click()}>Another video</button>
        )}
      </header>
      <input ref={fileRef} type="file" accept="video/*" hidden onChange={onPick} />
      {problem && <p className="error" role="alert">{problem}</p>}

      {phase === 'pick' && (
        <section className="card">
          <h2>Read the notes from a tutorial video</h2>
          <p className="note">
            Works with <b>“falling notes”</b> piano tutorials: a keyboard along the bottom, with notes falling onto it and keys lighting up.
            Most color each hand differently, which tells the app which hand plays what.
          </p>
          <p className="note">
            <b>To get a video from YouTube:</b> record the tutorial playing with the iPhone's Screen Recording (Control Center). Holding
            the phone upright works; full screen with the phone sideways gives the sharpest picture. The app finds the keyboard and
            middle C by itself. Trim the start and end in the next step. Keep these recordings for your own practice.
          </p>
          <p className="note">
            <b>Skip the wait:</b> after you tap the video in the picker, tap <b>Options</b> (bottom left), choose{' '}
            <b>Current</b> under Format, then the blue check. Otherwise the iPhone converts the whole video first, which can take
            minutes for a long recording and sometimes stops partway.
          </p>
          <p className="note">The video stays on this phone and isn't kept after reading: only the notes are saved.</p>
          <div className="row">
            <button className="btn primary" onClick={() => fileRef.current?.click()}>Choose a video</button>
          </div>
          {pickerGaveUp && (
            <p className="note warn">
              The photo picker closed without a video. Try again, and in the picker tap <b>Options</b>, then <b>Current</b> under
              Format, so the iPhone doesn't convert it. Keep the screen on until it's done. Trimming the recording in Photos first
              also helps.
            </p>
          )}
        </section>
      )}

      {phase === 'opening' && (
        <section className="card">
          <h2>Opening the video…</h2>
          <p className="note">{opening}</p>
        </section>
      )}

      {/* The video itself. iPhone won't load or play a video it can't see, so it's shown while
          opening and reading (muted), and only tucked away while you line up the keyboard. */}
      {file && (
        <video
          ref={videoRef}
          src={file.url}
          className={`video-src ${phase === 'reading' || phase === 'opening' ? 'shown' : ''}`}
          muted
          playsInline
          preload="auto"
          onError={() => {
            setProblem("This video can't be played here. Try a screen recording saved to Photos (MP4 or MOV).");
            setPhase('pick');
          }}
        />
      )}

      {phase === 'frame' && (
        <>
          <section className="card live">
            <canvas
              ref={canvasRef}
              className="frame-canvas"
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
            />
            <div className="row scrub">
              <span className="dim">{fmt(at)}</span>
              <input
                type="range"
                min={0}
                max={duration}
                step={0.1}
                value={at}
                onChange={(e) => showFrame(Number(e.target.value))}
                aria-label="Move through the video"
              />
              <span className="dim">{fmt(duration)}</span>
            </div>
          </section>
          <section className="card">
            <div className="card-head">
              <h2>{auto && layout ? '1. Keyboard found' : '1. Line up the keyboard'}</h2>
              <span className="dim">{range ?? 'not found yet'}</span>
            </div>
            {auto && layout ? (
              <p className="note">
                Found the keyboard for you: <b>{range}</b>. The <b style={{ color: '#ff5a5a' }}>red dot</b> is middle C. Nothing to do
                here unless the C labels don't match the video; then tap Octave − or +.
              </p>
            ) : (
              <p className="note">
                The <b>box</b> should sit exactly on the keys, and the <b>dashed line</b> just above them, where the bars land. Drag an
                edge to move it. Dots mark the spots read on each key; <b style={{ color: '#ff5a5a' }}>red</b> is middle C. Check the C
                labels against the video and shift the octave if they're off.
              </p>
            )}
            <div className="row">
              <button className="btn" onClick={findAgain}>Find the keyboard</button>
              <div className="stepper">
                <button onClick={() => box && applyBox(box, octave - 1)} disabled={!layout || layout.keys[0].pitch - 12 < 21} aria-label="Octave down">−</button>
                <span>Octave</span>
                <button onClick={() => box && applyBox(box, octave + 1)} disabled={!layout || layout.keys[layout.keys.length - 1].pitch + 12 > 108} aria-label="Octave up">+</button>
              </div>
            </div>
          </section>
          <section className="card">
            <div className="card-head">
              <h2>2. Start and end</h2>
              <span className="dim">{fmt(trim.start)} – {fmt(trim.end)}</span>
            </div>
            <p className="note">Skip any intro, ads or the end screen: move the slider to where the notes start, and tap “Start here”.</p>
            <div className="row">
              <button className="btn" onClick={() => setTrim((t) => ({ ...t, start: Math.min(at, t.end - 1) }))}>Start here</button>
              <button className="btn" onClick={() => setTrim((t) => ({ ...t, end: Math.max(at, t.start + 1) }))}>End here</button>
              <button className="btn ghost" onClick={() => setTrim({ start: 0, end: duration })}>Whole video</button>
            </div>
          </section>
          <div className="row">
            <button className="btn primary wide" disabled={!layout} onClick={read}>
              Read the notes (takes about {fmt((trim.end - trim.start) / 2)})
            </button>
          </div>
        </>
      )}

      {phase === 'reading' && (
        <section className="card">
          <div className="card-head">
            <h2>Reading the notes…</h2>
            <span className="dim">{Math.round(progress * 100)}%</span>
          </div>
          <div className="meter"><div style={{ width: `${progress * 100}%` }} /></div>
          {stalled ? (
            <div className="row">
              <p className="note">Paused. Keep the app open while it reads.</p>
              <button className="btn primary" onClick={() => videoRef.current?.play()}>Continue</button>
            </div>
          ) : (
            <p className="note">The video plays at double speed, muted. Keep the app open and the screen on.</p>
          )}
          <div className="row">
            <button className="btn ghost" onClick={() => abortRef.current?.abort()}>Cancel</button>
          </div>
        </section>
      )}

      {phase === 'review' && found && (
        <>
          <section className="card">
            <div className="card-head">
              <h2>Found {found.notes.length} notes</h2>
              <span className="dim">{found.readFrom === 'keys' ? 'from the lit keys' : 'from the falling bars'}</span>
            </div>
            <div className="row">
              <span className="lbl">Name</span>
              <input className="text-input" value={title} onChange={(e) => setTitle(e.target.value)} aria-label="Song name" />
            </div>
          </section>
          <section className="card">
            <h2>Hands</h2>
            {found.guess.source === 'color' && !byPitch ? (
              <>
                <div className="row hands-row">
                  <span className="hand-chip"><i style={{ background: leftColor && rgbCss(leftColor) }} /> Left hand · {counts.L} notes</span>
                  <span className="hand-chip"><i style={{ background: rightColor && rgbCss(rightColor) }} /> Right hand · {counts.R} notes</span>
                </div>
                <p className="note">Told apart by the two note colors in the video. If they're the wrong way round, swap them.</p>
                <div className="row">
                  <button className="btn" onClick={() => setSwap((s) => !s)}>Swap hands</button>
                  <button className="btn ghost" onClick={() => setByPitch(true)}>Split by pitch instead</button>
                </div>
              </>
            ) : (
              <>
                <p className="note">
                  {found.guess.source === 'split'
                    ? "The video uses one color for both hands, so notes from middle C up go to the right hand."
                    : 'Notes from middle C up go to the right hand.'}{' '}
                  You can move the split point later in the song's ⚙ settings. ({counts.L} left, {counts.R} right)
                </p>
                {found.guess.source === 'color' && (
                  <div className="row">
                    <button className="btn ghost" onClick={() => setByPitch(false)}>Use the video's colors</button>
                  </div>
                )}
              </>
            )}
          </section>
          <section className="card">
            <div className="card-head">
              <h2>Tempo</h2>
              <span className="dim">{bpm} beats a minute</span>
            </div>
            <p className="note">
              Only decides where the measure lines go (every 4 beats from the first note), for loops and progress. It doesn't change the
              speed: 100% is the video's speed. This is a guess; if you know the real tempo, put it in.
            </p>
            <div className="row">
              <button className="btn small" onClick={() => setBpm((b) => Math.max(20, Math.round(b / 2)))}>÷2</button>
              <input
                className="text-input num"
                type="number"
                inputMode="numeric"
                min={20}
                max={300}
                value={bpm}
                onChange={(e) => setBpm(Math.max(20, Math.min(300, Number(e.target.value) || 100)))}
                aria-label="Beats a minute"
              />
              <button className="btn small" onClick={() => setBpm((b) => Math.min(300, b * 2))}>×2</button>
            </div>
          </section>
          <div className="row">
            <button className="btn" onClick={() => setPhase('frame')}>Back to the keyboard</button>
            <button className="btn primary" onClick={save}>Save to my songs</button>
          </div>
        </>
      )}
    </div>
  );
}

/** Wait for a media event, or give up after `ms`. */
function waitFor(v: HTMLVideoElement, ready: () => boolean, events: string[], ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    if (ready()) return resolve(true);
    const done = (ok: boolean) => {
      clearTimeout(timer);
      events.forEach((e) => v.removeEventListener(e, check));
      resolve(ok);
    };
    const check = () => ready() && done(true);
    const timer = setTimeout(() => done(ready()), ms);
    events.forEach((e) => v.addEventListener(e, check));
  });
}

/**
 * Get a picked video ready to draw frames from. iPhone Safari loads a video
 * lazily and only paints its frames after it has played, so: load, play a
 * moment (muted, which needs no tap), pause. Every wait has a time limit, so
 * a video that won't open says so instead of hanging.
 */
async function openVideo(v: HTMLVideoElement, say: (msg: string) => void): Promise<boolean> {
  say('Reading the video’s details…');
  v.load();
  if (!(await waitFor(v, () => v.readyState >= 1, ['loadedmetadata'], 20000))) {
    throw new Error("The video didn't open. Try a screen recording saved to Photos (MP4 or MOV), or a shorter one.");
  }
  say('Getting the first picture…');
  const played = v.play();
  await Promise.race([played.catch(() => {}), new Promise((r) => setTimeout(r, 2500))]);
  v.pause();
  if (!(await waitFor(v, () => v.readyState >= 2, ['loadeddata', 'canplay', 'seeked'], 10000))) {
    throw new Error("The video opened but won't show its picture. Try again, or try a different recording.");
  }
  return true;
}
