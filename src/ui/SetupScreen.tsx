// Microphone setup: background noise, tuning, sensitivity per octave, and a
// live view of what the app hears, for tuning it to your piano and room.

import { useCallback, useEffect, useRef, useState } from 'react';
import { audioContext } from '../audio/context';
import { applyListenSettings, mic, midi } from '../audio/detectors';
import { midiSupported, type MidiDevice } from '../audio/midiDetector';
import { centsFromNearest, DEFAULT_CONFIG, LOW_PITCH, type FrameInfo } from '../audio/dsp/analyzer';
import type { DetectorEvent } from '../audio/NoteDetector';
import { encodeWav } from '../audio/wav';
import { fileNoteName } from '../song/noteNames';
import { pitchName } from '../song/types';
import { getListenSettings, saveListenSettings, type ListenSettings } from '../store/db';
import { keyAt, layoutKeys } from './keyboardLayout';
import { CHORD_WINDOWS, stepAssume } from './listenUtils';

const OCTAVES = ['A0–B0', 'C1–B1', 'C2–B2', 'C3–B3', 'C4–B4', 'C5–B5', 'C6–B6', 'C7–B7', 'C8'];

export function SetupScreen({ onBack }: { onBack: () => void }) {
  const [s, setS] = useState<ListenSettings | null>(null);
  const [on, setOn] = useState(mic.running);
  const [error, setError] = useState<string | null>(null);
  const [noiseBusy, setNoiseBusy] = useState(false);
  const [tuning, setTuning] = useState<{ readings: number[]; live: number | null } | null>(null);
  const [view, setView] = useState({ rmsDb: -120, note: '', cents: 0, clarity: 0, octaveMax: new Array(9).fill(0) });
  const [heard, setHeard] = useState<string[]>([]);
  const [testPitches, setTestPitches] = useState<number[]>([]);
  const [testResult, setTestResult] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const frameRef = useRef<FrameInfo | null>(null);
  const flashRef = useRef(new Map<number, number>());
  const sRef = useRef(s);
  sRef.current = s;
  const tuningRef = useRef(tuning);
  tuningRef.current = tuning;
  const testRef = useRef({ pitches: testPitches, id: 0, since: 0 });

  useEffect(() => {
    getListenSettings().then(setS);
  }, []);

  // Save (shortly after changes) and apply to the mic.
  useEffect(() => {
    if (!s) return;
    if (mic.running) applyListenSettings(s, audioContext().sampleRate);
    const id = setTimeout(() => saveListenSettings(s), 300);
    return () => clearTimeout(id);
  }, [s]);

  const update = useCallback((patch: Partial<ListenSettings>) => setS((x) => (x ? { ...x, ...patch } : x)), []);
  const updateConfig = (patch: Partial<ListenSettings['config']>) => s && update({ config: { ...s.config, ...patch } });

  // Listen to the mic.
  useEffect(() => {
    mic.setDebug(true);
    let lastUi = 0;
    const off = mic.on((e: DetectorEvent) => {
      if (e.type === 'state') setOn(e.running);
      if (e.type === 'frame') {
        frameRef.current = e.frame;
        const tn = tuningRef.current;
        if (tn && e.frame.clarity > 0.95 && e.frame.freq > 415 && e.frame.freq < 466) {
          const cents = 1200 * Math.log2(e.frame.freq / 440);
          setTuning({ readings: [...tn.readings, cents].slice(-200), live: cents });
        }
        const now = performance.now();
        if (now - lastUi > 120) {
          lastUi = now;
          const f = e.frame;
          const octaveMax = new Array(9).fill(0);
          f.strength.forEach((v, i) => {
            const o = Math.floor((i + LOW_PITCH) / 12) - 1;
            octaveMax[o] = Math.max(octaveMax[o], v);
          });
          const near = f.freq > 0 ? centsFromNearest(f.freq, sRef.current?.config.tuningCents ?? 0) : null;
          setView({
            rmsDb: f.rmsDb,
            note: near && f.clarity > 0.85 ? pitchName(near.pitch) : '',
            cents: near?.cents ?? 0,
            clarity: f.clarity,
            octaveMax,
          });
        }
      }
      if (e.type === 'strike') {
        flashRef.current.set(e.pitch, performance.now());
        setHeard((h) => [pitchName(e.pitch), ...h].slice(0, 8));
      }
      if (e.type === 'noise') {
        setNoiseBusy(false);
        update({ floor: e.floor, floorSampleRate: audioContext().sampleRate, roomNoiseDb: e.levelDb });
      }
      if (e.type === 'match' && e.id === testRef.current.id) {
        const ms = Math.round((e.time - e.firstStrike) * 1000);
        setTestResult(`✓ Heard ${testRef.current.pitches.map(pitchName).join(' + ')} (${ms} ms after its first sign)`);
        armTest(testRef.current.pitches);
      }
      if (e.type === 'recording') {
        setRecording(false);
        saveRecording(e.samples, e.sampleRate, testRef.current.pitches);
      }
    });
    return () => {
      off();
      mic.setDebug(false);
      mic.expect(null);
    };
  }, [update]);

  const start = async () => {
    setError(null);
    try {
      if (sRef.current) applyListenSettings(sRef.current, audioContext().sampleRate);
      await mic.start();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const armTest = (pitches: number[]) => {
    testRef.current = { pitches, id: testRef.current.id + 1, since: audioContext().currentTime };
    mic.expect(pitches.length ? { id: testRef.current.id, pitches, since: testRef.current.since } : null);
  };

  const toggleTest = (p: number) => {
    const next = testPitches.includes(p) ? testPitches.filter((x) => x !== p) : [...testPitches, p].sort((a, b) => a - b);
    setTestPitches(next);
    setTestResult(null);
    armTest(next);
  };

  if (!s) return <div className="setup loading" aria-busy="true" />;

  const tuningMedian = tuning && tuning.readings.length >= 20 ? median(tuning.readings) : null;
  const levelPct = Math.max(0, Math.min(100, ((view.rmsDb + 80) / 80) * 100));

  return (
    <div className="setup">
      <header className="setup-head">
        <button className="icon-btn" onClick={onBack} aria-label="Back">‹</button>
        <h1>Setup</h1>
        <button className={`btn ${on ? '' : 'primary'}`} onClick={on ? () => mic.stop() : start}>
          {on ? 'Stop listening' : 'Start listening'}
        </button>
      </header>
      {error && <p className="error" role="alert">{error}</p>}

      <InputChoice input={s.input} onChange={(input) => update({ input })} />

      <section className="card">
        <div className="card-head">
          <h2>Level</h2>
          <span className="dim">{on ? `${Math.round(view.rmsDb)} dB` : 'off'}</span>
        </div>
        <div className="meter"><div style={{ width: `${levelPct}%` }} /></div>
        <p className="note">Put the phone on the music stand, screen facing you. Play something: the bar should jump well past halfway.</p>
      </section>

      <LiveView frameRef={frameRef} flashRef={flashRef} config={s.config} testPitches={testPitches} onKey={toggleTest} />
      <section className="card">
        <div className="card-head">
          <h2>What it hears</h2>
          <span className="big-note">
            {view.note || '—'}
            {view.note && <small> {view.cents >= 0 ? '+' : ''}{Math.round(view.cents)}¢</small>}
          </span>
        </div>
        <p className="note">
          Recent key presses: <b>{heard.join('  ') || 'none yet'}</b>
        </p>
        <p className="note">
          <b>Test:</b> tap keys on the strip above to choose a note or chord, then play it on the piano.{' '}
          {testPitches.length ? `Listening for ${testPitches.map(pitchName).join(' + ')}.` : ''}
        </p>
        {testResult && <p className="ok">{testResult}</p>}
      </section>

      <section className="card">
        <div className="card-head">
          <h2>1. Room noise</h2>
          <span className="dim">{s.roomNoiseDb != null ? `${Math.round(s.roomNoiseDb)} dB ${quietWord(s.roomNoiseDb)}` : 'not measured'}</span>
        </div>
        <p className="note">Stay quiet for 3 seconds while it learns the background sound of the room.</p>
        <button
          className="btn"
          disabled={!on || noiseBusy}
          onClick={() => {
            setNoiseBusy(true);
            mic.measureNoise(3);
          }}
        >
          {noiseBusy ? 'Listening… stay quiet' : 'Measure room noise'}
        </button>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>2. Tuning</h2>
          <span className="dim">
            {s.config.tuningCents === 0 ? 'A = 440 Hz' : `${s.config.tuningCents > 0 ? '+' : ''}${s.config.tuningCents}¢ (${s.config.tuningCents > 0 ? 'sharp' : 'flat'})`}
          </span>
        </div>
        <p className="note">
          Pianos drift out of tune. Play the <b>A above middle C</b> a few times, letting each one ring for a second.
        </p>
        {!tuning ? (
          <button className="btn" disabled={!on} onClick={() => setTuning({ readings: [], live: null })}>
            Check tuning
          </button>
        ) : (
          <div className="row">
            <span className="tuning-read">
              {tuning.live == null ? 'Play A4…' : `${tuning.live >= 0 ? '+' : ''}${Math.round(tuning.live)}¢`}
              {tuningMedian != null && <> · steady: <b>{tuningMedian >= 0 ? '+' : ''}{Math.round(tuningMedian)}¢</b></>}
            </span>
            <button
              className="btn primary"
              disabled={tuningMedian == null}
              onClick={() => {
                updateConfig({ tuningCents: Math.round(tuningMedian!) });
                setTuning(null);
              }}
            >
              Use this
            </button>
            <button className="btn ghost" onClick={() => setTuning(null)}>Cancel</button>
          </div>
        )}
      </section>

      <section className="card">
        <div className="card-head">
          <h2>3. Sensitivity by octave</h2>
        </div>
        <p className="note">
          Play a few notes in each octave. If its bar doesn't reach the line, turn that octave up. Phone mics hear low notes
          weakly.
        </p>
        <div className="octaves">
          {OCTAVES.map((label, o) => {
            const g = s.config.octaveGainDb[o] ?? 0;
            const thr = s.config.presentDb;
            const v = view.octaveMax[o];
            return (
              <div className="octave" key={label}>
                <span className="lbl">{label}</span>
                <div className="omask">
                  <div className="obar" style={{ width: `${Math.min(100, (v / 40) * 100)}%` }} />
                  <div className="othr" style={{ left: `${Math.min(100, (thr / 40) * 100)}%` }} />
                </div>
                <div className="stepper small">
                  <button onClick={() => setGain(o, g - 3)} aria-label={`Less sensitive ${label}`}>−</button>
                  <span>{g > 0 ? `+${g}` : g}</span>
                  <button onClick={() => setGain(o, g + 3)} aria-label={`More sensitive ${label}`}>+</button>
                </div>
              </div>
            );
          })}
        </div>
        <div className="row">
          <span className="lbl wide">Don't listen for notes below</span>
          <div className="stepper">
            <button onClick={() => updateConfig({ assumeBelow: stepAssume(s.config.assumeBelow, -1) })} aria-label="Lower">−</button>
            <span>{s.config.assumeBelow ? pitchName(s.config.assumeBelow) : 'off'}</span>
            <button onClick={() => updateConfig({ assumeBelow: stepAssume(s.config.assumeBelow, 1) })} aria-label="Higher">+</button>
          </div>
        </div>
        <p className="note">
          Notes below this are taken as played without listening. Use it if very low left-hand notes keep getting missed.
        </p>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Fine-tuning</h2>
        </div>
        <div className="row">
          <span className="lbl wide">Loud enough to count</span>
          <div className="stepper">
            <button onClick={() => updateConfig({ presentDb: s.config.presentDb - 1 })}>−</button>
            <span>{s.config.presentDb} dB</span>
            <button onClick={() => updateConfig({ presentDb: s.config.presentDb + 1 })}>+</button>
          </div>
        </div>
        <p className="note">Lower it if notes are missed; raise it if notes you didn't play get counted.</p>
        <div className="row">
          <span className="lbl wide">Jump that counts as a press</span>
          <div className="stepper">
            <button onClick={() => updateConfig({ riseDb: Math.max(3, s.config.riseDb - 1) })}>−</button>
            <span>{s.config.riseDb} dB</span>
            <button onClick={() => updateConfig({ riseDb: s.config.riseDb + 1 })}>+</button>
          </div>
        </div>
        <p className="note">Lower it if repeated notes (or notes played over the pedal) are missed.</p>
        <div className="row">
          <span className="lbl wide">Chord notes may arrive</span>
          <div className="seg">
            {CHORD_WINDOWS.map((w) => (
              <button key={w.sec} className={s.config.chordWindowSec === w.sec ? 'on' : ''} onClick={() => updateConfig({ chordWindowSec: w.sec })}>
                {w.label}
              </button>
            ))}
          </div>
        </div>
        <p className="note">How far apart the notes of a chord (or both hands) can be played and still count together.</p>
        <div className="row">
          <button
            className="btn"
            disabled={!on || recording}
            onClick={() => {
              setRecording(true);
              mic.record(5);
            }}
          >
            {recording ? 'Recording 5 s…' : 'Record 5 s sample (WAV)'}
          </button>
          <button className="btn ghost" onClick={() => update({ config: DEFAULT_CONFIG, floor: null, roomNoiseDb: null })}>
            Reset all
          </button>
        </div>
        <p className="note">
          Samples help tune detection to your piano. Pick the notes on the strip above first (the file is named after them), press
          Record, stay quiet for half a second, then play them. Send the files over.
        </p>
      </section>
    </div>
  );

  function setGain(o: number, g: number) {
    const arr = [...s!.config.octaveGainDb];
    arr[o] = Math.max(-6, Math.min(18, g));
    updateConfig({ octaveGainDb: arr });
  }
}

/** What you play on: acoustic piano (mic), digital piano (MIDI), or on-screen keys. */
function InputChoice({ input, onChange }: { input: ListenSettings['input']; onChange: (i: ListenSettings['input']) => void }) {
  const [devices, setDevices] = useState<MidiDevice[]>(midi.devices);
  const [midiError, setMidiError] = useState<string | null>(null);
  useEffect(() => {
    const prev = midi.onDevices;
    midi.onDevices = (d) => {
      setDevices(d);
      prev?.(d);
    };
    return () => {
      midi.onDevices = prev;
    };
  }, []);
  const connectMidi = async () => {
    setMidiError(null);
    try {
      const d = await midi.connect();
      setDevices(d);
      onChange('midi');
      if (!d.length) setMidiError('No MIDI keyboard found yet. Plug it in (USB or Bluetooth MIDI); it will show up here.');
    } catch (e) {
      setMidiError(e instanceof Error ? e.message : String(e));
    }
  };
  const supported = midiSupported();
  return (
    <section className="card">
      <div className="card-head">
        <h2>What are you playing on?</h2>
      </div>
      <div className="input-choice">
        <button className={`mode-opt ${input === 'mic' ? 'on' : ''}`} onClick={() => onChange('mic')}>
          <b>Acoustic piano (microphone)</b>
          <span>The phone listens. Set it up below.{supported ? ' A connected MIDI keyboard takes over automatically.' : ''}</span>
        </button>
        <button className={`mode-opt ${input === 'midi' ? 'on' : ''}`} onClick={connectMidi} disabled={!supported}>
          <b>Digital piano (MIDI)</b>
          <span>
            {supported
              ? devices.length
                ? `Connected: ${devices.map((d) => d.name).join(', ')}`
                : 'Exact and instant. Connect by USB or Bluetooth MIDI.'
              : 'Not available on iPhone or iPad (Apple’s browsers have no MIDI). Works in Chrome on a computer or Android.'}
          </span>
        </button>
        <button className={`mode-opt ${input === 'tap' ? 'on' : ''}`} onClick={() => onChange('tap')}>
          <b>On-screen keys</b>
          <span>For trying the modes without a piano: tap the keyboard on screen.</span>
        </button>
      </div>
      {midiError && <p className="note">{midiError}</p>}
    </section>
  );
}

function median(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b);
  return s[s.length >> 1];
}

function quietWord(db: number) {
  return db < -65 ? '(quiet)' : db < -50 ? '(some noise)' : '(noisy)';
}

async function saveRecording(samples: Float32Array, sampleRate: number, pitches: number[]) {
  // Named after the notes picked on the strip, so it can become a test as is.
  const label = pitches.length ? pitches.map(fileNoteName).join('+') : 'unlabeled';
  const name = `${label}__${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.wav`;
  const file = new File([encodeWav(samples, sampleRate)], name, { type: 'audio/wav' });
  const nav = navigator as Navigator & { canShare?: (d: { files: File[] }) => boolean };
  if (nav.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: name });
      return;
    } catch {
      /* cancelled: fall back to download */
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

/** 88 bars of "how strongly each key is sounding", plus a key strip to pick test notes. */
function LiveView({
  frameRef,
  flashRef,
  config,
  testPitches,
  onKey,
}: {
  frameRef: React.RefObject<FrameInfo | null>;
  flashRef: React.RefObject<Map<number, number>>;
  config: ListenSettings['config'];
  testPitches: number[];
  onKey: (p: number) => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const live = useRef({ config, testPitches, onKey });
  live.current = { config, testPitches, onKey };

  useEffect(() => {
    const c = ref.current!;
    const ctx = c.getContext('2d')!;
    let w = 0;
    let h = 0;
    const css = getComputedStyle(document.documentElement);
    const col = (n: string) => css.getPropertyValue(n).trim();
    const resize = () => {
      const r = c.getBoundingClientRect();
      const dpr = Math.min(3, devicePixelRatio || 1);
      w = r.width;
      h = r.height;
      c.width = w * dpr;
      c.height = h * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    const ro = new ResizeObserver(resize);
    ro.observe(c);
    resize();
    let raf = 0;
    const draw = () => {
      const kb = 34;
      const top = h - kb;
      const layout = layoutKeys(21, 108, w);
      ctx.fillStyle = col('--fall-bg');
      ctx.fillRect(0, 0, w, h);
      const f = frameRef.current;
      const { config: cfg, testPitches: tp } = live.current;
      const now = performance.now();
      const scale = top / 45;
      for (const k of layout.keys) {
        const i = k.pitch - 21;
        const v = f ? f.strength[i] : 0;
        const flash = now - (flashRef.current?.get(k.pitch) ?? -1e9) < 250;
        const x = k.black ? k.x : k.x + 1;
        const bw = k.black ? k.w : k.w - 2;
        ctx.fillStyle = flash ? col('--accent') : k.pitch >= 60 ? col('--hand-r') : col('--hand-l');
        ctx.globalAlpha = flash ? 1 : 0.75;
        ctx.fillRect(x, top - Math.min(top, v * scale), bw, Math.min(top, v * scale));
        ctx.globalAlpha = 1;
      }
      // threshold line per octave
      ctx.strokeStyle = col('--text-dim');
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      const y = top - cfg.presentDb * scale;
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
      ctx.setLineDash([]);
      // key strip
      for (const k of layout.keys) {
        if (k.black) continue;
        ctx.fillStyle = tp.includes(k.pitch) ? col('--accent') : col('--key-white');
        ctx.fillRect(k.x, top, k.w - 1, kb);
      }
      for (const k of layout.keys) {
        if (!k.black) continue;
        ctx.fillStyle = tp.includes(k.pitch) ? col('--accent') : col('--key-black');
        ctx.fillRect(k.x, top, k.w, kb * 0.6);
      }
      ctx.fillStyle = col('--key-text');
      ctx.font = '600 9px system-ui';
      ctx.textAlign = 'center';
      for (const k of layout.keys) if (k.pitch % 12 === 0) ctx.fillText(`C${k.pitch / 12 - 1}`, k.x + k.w / 2, h - 3);
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    const onDown = (e: PointerEvent) => {
      const r = c.getBoundingClientRect();
      const y = e.clientY - r.top;
      if (y < h - 34) return;
      const p = keyAt(layoutKeys(21, 108, w), e.clientX - r.left, (y - (h - 34)) / 34);
      if (p != null) live.current.onKey(p);
    };
    c.addEventListener('pointerdown', onDown);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      c.removeEventListener('pointerdown', onDown);
    };
  }, [frameRef, flashRef]);

  return (
    <section className="card live">
      <canvas ref={ref} className="live-canvas" aria-label="Live view of what the microphone hears" />
    </section>
  );
}

