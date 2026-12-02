import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { audioContext } from '../audio/context';
import { applyListenSettings, mic, tap } from '../audio/detectors';
import type { NoteDetector } from '../audio/NoteDetector';
import { synth } from '../audio/synth';
import { Player } from '../engine/player';
import { WaitController } from '../engine/waitMode';
import { TempoMap } from '../engine/tempoMap';
import { Transport } from '../engine/transport';
import { buildSteps } from '../song/steps';
import { measureIndexAt, measureLabel, noteLabel, pitchName, splitHands, type Hand, type Song } from '../song/types';
import {
  DEFAULT_PREFS,
  getListenSettings,
  getPrefs,
  getSong,
  savePrefs,
  saveListenSettings,
  saveSong,
  type ListenSettings,
  type SongPrefs,
} from '../store/db';
import { FallingNotes } from './FallingNotes';
import { CHORD_WINDOWS, stepAssume } from './listenUtils';
import { useWakeLock } from './useWakeLock';

const HANDS: Record<SongPrefs['practice'], Hand[]> = { L: ['L'], R: ['R'], both: ['L', 'R'] };

export function PracticeScreen({ songId, onBack, onSetup }: { songId: string; onBack: () => void; onSetup: () => void }) {
  const [song, setSong] = useState<Song | null>(null);
  const [prefs, setPrefs] = useState<SongPrefs | null>(null);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    synth.preload();
    let alive = true;
    Promise.all([getSong(songId), getPrefs(songId)]).then(([s, p]) => {
      if (!alive) return;
      if (!s) setMissing(true);
      setSong(s ?? null);
      setPrefs(p);
    });
    return () => {
      alive = false;
    };
  }, [songId]);

  if (missing) {
    return (
      <div className="center-msg">
        <p>That song isn't on this device any more.</p>
        <button className="btn" onClick={onBack}>Back to songs</button>
      </div>
    );
  }
  if (!song || !prefs) return <div className="practice loading" aria-busy="true" />;
  return (
    <Practice key={song.id + song.splitPoint} song={song} initial={prefs} onBack={onBack} onSetup={onSetup} onSongChange={setSong} />
  );
}

function Practice({
  song,
  initial,
  onBack,
  onSetup,
  onSongChange,
}: {
  song: Song;
  initial: SongPrefs;
  onBack: () => void;
  onSetup: () => void;
  onSongChange: (s: Song) => void;
}) {
  const [prefs, setPrefsState] = useState(initial);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const [panel, setPanel] = useState<'none' | 'loop' | 'settings'>('none');
  const [hud, setHud] = useState({ measure: 0, playing: false, loopCount: 0, next: '', waiting: '' });
  const [listen, setListen] = useState<ListenSettings | null>(null);
  const listenRef = useRef(listen);
  listenRef.current = listen;
  if (listen) tap.chordWindow = listen.config.chordWindowSec;
  const [micError, setMicError] = useState<string | null>(null);
  const waitRef = useRef<WaitController | null>(null);
  const heardRef = useRef(new Map<number, number>());
  useEffect(() => {
    getListenSettings().then(setListen);
  }, []);
  const [soundStatus, setSoundStatus] = useState(synth.status);

  const { transport, player } = useMemo(() => {
    const t = new Transport(new TempoMap(song.tempos), { now: () => synth.now() }, song.totalBeats);
    const p = new Player(song.notes, t, synth, () => synth.now());
    return { transport: t, player: p };
  }, [song]);
  useEffect(() => () => player.dispose(), [player]);

  // Apply preferences to the engine, and save them (shortly after changes stop).
  useEffect(() => {
    transport.setSpeed(prefs.speed);
    player.hear = prefs.hear;
    const id = setTimeout(() => savePrefs(song.id, { ...prefs, position: transport.beat() }), 400);
    return () => clearTimeout(id);
  }, [prefs, transport, player, song.id]);

  const loopBeats = useMemo(() => {
    const l = prefs.loop;
    if (!l?.on) return null;
    const a = song.measures[Math.min(l.from, l.to)];
    const b = song.measures[Math.max(l.from, l.to)];
    return a && b ? { start: a.startBeat, end: b.startBeat + b.beats } : null;
  }, [prefs.loop, song.measures]);
  useEffect(() => transport.setLoop(loopBeats), [transport, loopBeats]);

  // Start where you left off.
  useEffect(() => {
    if (!transport.loop) transport.seek(Math.min(initial.position, song.totalBeats));
  }, [transport, initial.position, song.totalBeats]);

  const update = useCallback((patch: Partial<SongPrefs>) => setPrefsState((p) => ({ ...p, ...patch })), []);

  /** Change a listening setting (shared with Mic setup) and apply it right away. */
  const updateListenConfig = useCallback((patch: Partial<ListenSettings['config']>) => {
    setListen((l) => {
      if (!l) return l;
      const next = { ...l, config: { ...l.config, ...patch } };
      saveListenSettings(next);
      mic.setConfig(next.config);
      return next;
    });
  }, []);

  const steps = useMemo(() => ({ L: buildSteps(song.notes, ['L']), R: buildSteps(song.notes, ['R']) }), [song]);

  // WAIT mode: which "ears" to use (microphone, or on-screen keys for testing).
  const detector: NoteDetector | null = prefs.mode === 'wait' && listen ? (listen.input === 'tap' ? tap : mic) : null;
  const detectorRef = useRef(detector);
  detectorRef.current = detector;

  useEffect(() => {
    if (!detector) return;
    const w = new WaitController(transport, detector, buildSteps(song.notes, HANDS[prefs.practice]), () => synth.now());
    waitRef.current = w;
    // Tell the listener what the app's own speaker plays, so it isn't mistaken for you.
    player.onSchedule = (p, t) => detector.synthNote(p, t);
    const off = detector.on((e) => {
      if (e.type === 'strike') heardRef.current.set(e.pitch, performance.now());
    });
    return () => {
      off();
      w.dispose();
      waitRef.current = null;
      player.onSchedule = null;
    };
  }, [detector, prefs.practice, song, transport, player]);

  // Turn the microphone off when leaving WAIT mode or this screen.
  useEffect(
    () => () => {
      if (detector?.running) detector.stop();
    },
    [detector],
  );

  // HUD refresh (measure number, next notes, play state) ~10× a second.
  useEffect(() => {
    const id = setInterval(() => {
      const beat = transport.beat();
      const measure = measureIndexAt(song.measures, beat);
      const next = (['R', 'L'] as const)
        .map((h) => {
          const s = steps[h].find((x) => x.beat >= beat - 1e-3);
          return `${h}:${s ? s.notes.map(noteLabel).join(' ') : '—'}`;
        })
        .join('|');
      const w = waitRef.current;
      const below = listenRef.current?.config.assumeBelow ?? 0;
      // "R:E4:got|L:C3:need|L:C2:assumed" — what to play, and what's been heard.
      const waiting =
        transport.isWaiting && w?.current
          ? w.current.notes
              .map((n) => `${n.hand}:${noteLabel(n)}:${below && n.pitch < below ? 'assumed' : w.heard.has(n.pitch) ? 'got' : 'need'}`)
              .join('|')
          : '';
      setHud((h) =>
        h.measure === measure &&
        h.playing === transport.isPlaying &&
        h.loopCount === transport.loopCount &&
        h.next === next &&
        h.waiting === waiting
          ? h
          : { measure, playing: transport.isPlaying, loopCount: transport.loopCount, next, waiting },
      );
      setSoundStatus(synth.status);
    }, 100);
    return () => clearInterval(id);
  }, [song, transport, steps]);

  // Pause if you switch away from the app.
  useEffect(() => {
    const onHide = () => document.visibilityState === 'hidden' && transport.pause();
    document.addEventListener('visibilitychange', onHide);
    return () => document.removeEventListener('visibilitychange', onHide);
  }, [transport]);

  useWakeLock(true);

  const togglePlay = useCallback(() => {
    if (transport.isPlaying) {
      transport.pause();
      savePrefs(song.id, { ...prefsRef.current, position: transport.beat() });
      return;
    }
    setMicError(null);
    const starts: Promise<void>[] = [synth.start()];
    const d = detectorRef.current;
    if (d && !d.running) {
      if (d === mic && listen) applyListenSettings(listen, audioContext().sampleRate);
      starts.push(d.start());
    }
    Promise.all(starts)
      .then(() => {
        setSoundStatus(synth.status);
        transport.play();
      })
      .catch((err) => setMicError(err instanceof Error ? err.message : String(err)));
  }, [transport, song.id, listen]);

  const restart = () => {
    transport.seek(transport.loop?.start ?? 0);
  };

  const keyTap = useCallback((pitch: number) => {
    if (detectorRef.current === tap) tap.press(pitch);
    synth.start().then(() => synth.play(pitch, 0.8, synth.now()));
  }, []);

  const toggleMode = () => {
    transport.pause();
    if (prefs.mode === 'wait') {
      update({ mode: 'listen', hear: prefs.practice === 'both' ? { L: true, R: true } : prefs.hear });
      return;
    }
    // In WAIT mode the app plays only the hand you're not practicing.
    const p = prefs.practice;
    update({ mode: 'wait', hear: p === 'both' ? { L: false, R: false } : { L: p === 'R', R: p === 'L' } });
  };

  const getWaiting = useCallback(() => {
    const w = waitRef.current;
    if (!transport.isWaiting || !w?.current) return [];
    const below = listenRef.current?.config.assumeBelow ?? 0;
    return w.current.notes.map((n) => n.pitch).filter((p) => !w.heard.has(p) && !(below && p < below));
  }, [transport]);
  const getHeard = useCallback(() => {
    const now = performance.now();
    const out = new Map<number, number>();
    for (const [p, t] of heardRef.current) {
      const fresh = 1 - (now - t) / 700;
      if (fresh > 0) out.set(p, fresh);
      else heardRef.current.delete(p);
    }
    return out;
  }, []);

  const setPractice = (practice: SongPrefs['practice']) =>
    update({
      practice,
      // Hear the hand you're NOT playing. Both hands: in WAIT mode you play
      // everything, so the app is silent; otherwise it plays everything.
      hear:
        practice === 'both'
          ? { L: prefs.mode !== 'wait', R: prefs.mode !== 'wait' }
          : { L: practice === 'R', R: practice === 'L' },
    });

  const practiceHands = HANDS[prefs.practice];
  const m = song.measures[hud.measure];

  return (
    <div className="practice">
      <header className="bar">
        <button className="icon-btn" onClick={onBack} aria-label="Back to songs">‹</button>
        <div className="where">
          <div className="title">{song.title}</div>
          <div className="measure">
            m. {m ? measureLabel(m) : '–'} <span className="dim">/ {song.measures.length}</span>
            {loopBeats && <span className="loop-count"> · loop {hud.loopCount + 1}</span>}
          </div>
        </div>
        <button className="icon-btn" onClick={restart} aria-label="Back to start">⏮</button>
        <button
          className={`icon-btn text ${prefs.mode === 'wait' ? 'wait-on' : ''}`}
          onClick={toggleMode}
          aria-pressed={prefs.mode === 'wait'}
          title="WAIT mode: stops at each note until you play it"
        >
          Wait
        </button>
        <button className="play-btn" onClick={togglePlay} aria-label={hud.playing ? 'Pause' : 'Play'}>
          {hud.playing ? '❚❚' : '▶'}
        </button>
        <div className="seg" role="group" aria-label="Hands">
          {(['L', 'both', 'R'] as const).map((h) => (
            <button key={h} className={prefs.practice === h ? 'on' : ''} onClick={() => setPractice(h)}>
              {h === 'both' ? 'Both' : h}
            </button>
          ))}
        </div>
        <label className="speed">
          <input
            type="range"
            min={25}
            max={100}
            step={5}
            value={Math.round(prefs.speed * 100)}
            onChange={(e) => update({ speed: Number(e.target.value) / 100 })}
            aria-label="Speed"
          />
          <span>{Math.round(prefs.speed * 100)}%</span>
        </label>
        <button
          className={`icon-btn text ${prefs.loop?.on ? 'active' : ''}`}
          onClick={() => setPanel(panel === 'loop' ? 'none' : 'loop')}
        >
          A–B
        </button>
        <button className="icon-btn" onClick={() => setPanel(panel === 'settings' ? 'none' : 'settings')} aria-label="Settings">
          ⚙
        </button>
      </header>

      <div className="stage">
        <FallingNotes
          song={song}
          transport={transport}
          practiceHands={practiceHands}
          beatsVisible={prefs.beatsVisible}
          fullKeyboard={prefs.fullKeyboard}
          onTogglePlay={togglePlay}
          onKeyTap={keyTap}
          getWaiting={getWaiting}
          getHeard={getHeard}
        />
        <div className="next-notes" aria-live="off">
          {hud.waiting ? (
            <span className="waiting">
              {detector?.running && detector.kind === 'mic' && <i className="mic-dot" />}
              Play
              {(['L', 'R'] as const).map((h) => {
                const notes = hud.waiting
                  .split('|')
                  .map((x) => x.split(':'))
                  .filter(([hand]) => hand === h);
                if (!notes.length) return null;
                return (
                  <span key={h} className={`wait-hand hand-${h}`}>
                    <b>{h}</b>
                    {notes.map(([, name, state], i) => (
                      <span key={i} className={`wait-note ${state}`} title={state === 'assumed' ? 'Not listened for (too low)' : undefined}>
                        {state === 'got' ? '✓' : ''}
                        {name}
                      </span>
                    ))}
                  </span>
                );
              })}
            </span>
          ) : null}
          {!hud.waiting && hud.next
            .split('|')
            .filter((x) => practiceHands.includes(x[0] as Hand))
            .map((x) => (
              <span key={x[0]} className={`hand-${x[0]}`}>
                <b>{x[0]}</b> {x.slice(2)}
              </span>
            ))}
        </div>
        {soundStatus === 'loading' && <div className="toast">Loading piano sounds…</div>}
        {micError && (
          <div className="toast error-toast" role="alert" onClick={() => setMicError(null)}>
            {micError}
          </div>
        )}
        {panel === 'loop' && <LoopPanel song={song} prefs={prefs} current={hud.measure} update={update} />}
        {panel === 'settings' && (
          <SettingsPanel
            song={song}
            prefs={prefs}
            update={update}
            onSongChange={onSongChange}
            onSetup={onSetup}
            listen={listen}
            onListenConfig={updateListenConfig}
          />
        )}
        <div className="portrait-hint">Turn your phone sideways for the full keyboard.</div>
      </div>
    </div>
  );
}

function Stepper({ value, label, onChange, min, max }: { value: number; label: string; onChange: (v: number) => void; min: number; max: number }) {
  return (
    <div className="stepper">
      <button onClick={() => onChange(Math.max(min, value - 1))} disabled={value <= min} aria-label="Earlier">−</button>
      <span>{label}</span>
      <button onClick={() => onChange(Math.min(max, value + 1))} disabled={value >= max} aria-label="Later">+</button>
    </div>
  );
}

function LoopPanel({
  song,
  prefs,
  current,
  update,
}: {
  song: Song;
  prefs: SongPrefs;
  current: number;
  update: (p: Partial<SongPrefs>) => void;
}) {
  const last = song.measures.length - 1;
  const loop = prefs.loop ?? { from: current, to: Math.min(last, current + 1), on: false };
  const set = (patch: Partial<typeof loop>) => update({ loop: { ...loop, ...patch } });
  const label = (i: number) => measureLabel(song.measures[i]);
  return (
    <div className="panel">
      <h3>Loop measures</h3>
      <div className="row">
        <span className="lbl">From</span>
        <Stepper value={loop.from} label={label(loop.from)} min={0} max={last} onChange={(v) => set({ from: v, to: Math.max(v, loop.to) })} />
        <button className="btn small" onClick={() => set({ from: current, to: Math.max(current, loop.to) })}>here</button>
      </div>
      <div className="row">
        <span className="lbl">To</span>
        <Stepper value={loop.to} label={label(loop.to)} min={loop.from} max={last} onChange={(v) => set({ to: v })} />
        <button className="btn small" onClick={() => set({ to: Math.max(current, loop.from) })}>here</button>
      </div>
      <button className={`btn wide ${loop.on ? 'on' : ''}`} onClick={() => set({ on: !loop.on })}>
        {loop.on ? 'Looping — tap to stop' : 'Start looping'}
      </button>
    </div>
  );
}

function SettingsPanel({
  song,
  prefs,
  update,
  onSongChange,
  onSetup,
  listen,
  onListenConfig,
}: {
  song: Song;
  prefs: SongPrefs;
  update: (p: Partial<SongPrefs>) => void;
  onSongChange: (s: Song) => void;
  onSetup: () => void;
  listen: ListenSettings | null;
  onListenConfig: (p: Partial<ListenSettings['config']>) => void;
}) {
  const resplit = async (p: number) => {
    const s = splitHands(song, p);
    await saveSong(s);
    onSongChange(s);
  };
  return (
    <div className="panel">
      <h3>Sound</h3>
      <div className="row">
        {(['L', 'R'] as const).map((h) => (
          <button
            key={h}
            className={`btn toggle hand-${h} ${prefs.hear[h] ? 'on' : ''}`}
            onClick={() => update({ hear: { ...prefs.hear, [h]: !prefs.hear[h] } })}
          >
            {h === 'L' ? 'Left hand' : 'Right hand'}: {prefs.hear[h] ? 'on' : 'muted'}
          </button>
        ))}
      </div>
      <h3>View</h3>
      <div className="row">
        <span className="lbl">Note spacing</span>
        <Stepper
          value={prefs.beatsVisible}
          label={prefs.beatsVisible <= 4 ? 'wide' : prefs.beatsVisible >= 10 ? 'tight' : String(prefs.beatsVisible)}
          min={2}
          max={16}
          onChange={(v) => update({ beatsVisible: v })}
        />
      </div>
      <div className="row">
        <button className={`btn toggle ${prefs.fullKeyboard ? 'on' : ''}`} onClick={() => update({ fullKeyboard: !prefs.fullKeyboard })}>
          {prefs.fullKeyboard ? 'All 88 keys' : 'Only the keys this song uses'}
        </button>
      </div>
      {song.handSource === 'split' && (
        <>
          <h3>Hand split</h3>
          <p className="note">This file doesn't say which hand plays what, so notes at or above the split go to the right hand.</p>
          <div className="row">
            <span className="lbl">Split at</span>
            <Stepper value={song.splitPoint} label={pitchName(song.splitPoint)} min={36} max={84} onChange={resplit} />
          </div>
        </>
      )}
      <h3>Listening (WAIT mode)</h3>
      {listen && (
        <>
          <div className="row">
            <span className="lbl">Skip below</span>
            <Stepper
              value={listen.config.assumeBelow}
              label={listen.config.assumeBelow ? pitchName(listen.config.assumeBelow) : 'off'}
              min={0}
              max={60}
              onChange={(v) => onListenConfig({ assumeBelow: stepAssume(listen.config.assumeBelow, v > listen.config.assumeBelow ? 1 : -1) })}
            />
          </div>
          <p className="note">Notes below this aren't listened for, just taken as played. Handy if low left-hand notes get missed.</p>
          <div className="row">
            <span className="lbl">Chords</span>
            <div className="seg">
              {CHORD_WINDOWS.map((w) => (
                <button
                  key={w.sec}
                  className={listen.config.chordWindowSec === w.sec ? 'on' : ''}
                  onClick={() => onListenConfig({ chordWindowSec: w.sec })}
                >
                  {w.label}
                </button>
              ))}
            </div>
          </div>
          <p className="note">How far apart a chord's notes (or your two hands) may be played and still count together.</p>
        </>
      )}
      <button className="btn" onClick={onSetup}>Microphone setup…</button>
      <button className="btn small ghost" onClick={() => update({ ...DEFAULT_PREFS, position: 0 })}>Reset settings for this song</button>
    </div>
  );
}
