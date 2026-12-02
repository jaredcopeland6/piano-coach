import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { audioContext } from '../audio/context';
import { applyListenSettings, detectorFor, midi, midiAlreadyConnected, mic, tap } from '../audio/detectors';
import type { NoteDetector } from '../audio/NoteDetector';
import { synth } from '../audio/synth';
import { Player } from '../engine/player';
import { FollowController } from '../engine/followMode';
import { HESITATION_SEC, ProgressTracker, statusOf, troubleLoop, type SongProgress } from '../engine/progress';
import { autoSpeed, TempoController } from '../engine/tempoMode';
import { WaitController } from '../engine/waitMode';
import { TempoMap } from '../engine/tempoMap';
import { Transport } from '../engine/transport';
import { buildSteps } from '../song/steps';
import { measureIndexAt, measureLabel, noteLabel, pitchName, splitHands, type Hand, type Song } from '../song/types';
import {
  DEFAULT_PREFS,
  getListenSettings,
  getPrefs,
  getProgress,
  getSong,
  savePrefs,
  saveListenSettings,
  saveProgress,
  saveSong,
  type ListenSettings,
  type SongPrefs,
} from '../store/db';
import { FallingNotes } from './FallingNotes';
import { SheetStrip } from './SheetStrip';
import { CHORD_WINDOWS, stepAssume } from './listenUtils';
import { useWakeLock } from './useWakeLock';

const HANDS: Record<SongPrefs['practice'], Hand[]> = { L: ['L'], R: ['R'], both: ['L', 'R'] };

const MODES: { id: SongPrefs['mode']; name: string; desc: string }[] = [
  { id: 'listen', name: 'Listen', desc: 'Plays the song for you. Not listening to you.' },
  { id: 'wait', name: 'Wait', desc: 'Stops at each note until you play it. No time pressure.' },
  { id: 'follow', name: 'Follow', desc: 'Keeps moving at your tempo: speeds up and slows down with you, never runs ahead.' },
  { id: 'tempo', name: 'Tempo', desc: "Steady tempo with a metronome. Scores each note; doesn't wait." },
];

export function PracticeScreen({ songId, onBack, onSetup }: { songId: string; onBack: () => void; onSetup: () => void }) {
  const [song, setSong] = useState<Song | null>(null);
  const [prefs, setPrefs] = useState<SongPrefs | null>(null);
  const [progress, setProgress] = useState<SongProgress | null>(null);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    synth.preload();
    let alive = true;
    Promise.all([getSong(songId), getPrefs(songId), getProgress(songId)]).then(([s, p, pr]) => {
      setProgress(pr);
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
  if (!song || !prefs || !progress) return <div className="practice loading" aria-busy="true" />;
  return (
    <Practice
      key={song.id + song.splitPoint}
      song={song}
      initial={prefs}
      initialProgress={progress}
      onBack={onBack}
      onSetup={onSetup}
      onSongChange={setSong}
    />
  );
}

function Practice({
  song,
  initial,
  initialProgress,
  onBack,
  onSetup,
  onSongChange,
}: {
  song: Song;
  initial: SongPrefs;
  initialProgress: SongProgress;
  onBack: () => void;
  onSetup: () => void;
  onSongChange: (s: Song) => void;
}) {
  const [prefs, setPrefsState] = useState(initial);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const [panel, setPanel] = useState<'none' | 'loop' | 'settings' | 'mode'>('none');
  const [hud, setHud] = useState({ measure: 0, playing: false, loopCount: 0, next: '', waiting: '', speed: 0, score: '' });
  const [toast, setToast] = useState<string | null>(null);
  const [countIn, setCountIn] = useState<number | null>(null);
  const countInTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const followRef = useRef<FollowController | null>(null);
  const tempoRef = useRef<TempoController | null>(null);
  const flashesRef = useRef(new Map<number, { hit: boolean; at: number }>());
  const cleanStreak = useRef(0);
  const [listen, setListen] = useState<ListenSettings | null>(null);
  const listenRef = useRef(listen);
  listenRef.current = listen;
  if (listen) {
    tap.chordWindow = listen.config.chordWindowSec;
    midi.chordWindow = listen.config.chordWindowSec;
  }
  const [micError, setMicError] = useState<string | null>(null);
  const waitRef = useRef<WaitController | null>(null);
  const heardRef = useRef(new Map<number, number>());
  useEffect(() => {
    getListenSettings().then(setListen);
  }, []);
  const [soundStatus, setSoundStatus] = useState(synth.status);

  // Progress per measure, saved shortly after it changes.
  const tracker = useMemo(() => new ProgressTracker(song.measures, { ...initialProgress }), [song, initialProgress]);
  const [progressVersion, setProgressVersion] = useState(0);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const progressChanged = useCallback(() => {
    setProgressVersion((v) => v + 1);
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => saveProgress(song.id, tracker.data), 800);
  }, [song.id, tracker]);

  const { transport, player } = useMemo(() => {
    const t = new Transport(new TempoMap(song.tempos), { now: () => synth.now() }, song.totalBeats);
    const p = new Player(song.notes, t, synth, () => synth.now());
    return { transport: t, player: p };
  }, [song]);
  useEffect(() => () => player.dispose(), [player]);

  // The speed slider: in FOLLOW mode it's where the tempo estimate starts;
  // otherwise it's the speed.
  useEffect(() => {
    if (followRef.current) followRef.current.userSpeed = prefs.speed;
    else transport.setSpeed(prefs.speed);
    cleanStreak.current = 0;
  }, [prefs.speed, prefs.mode, transport]);

  // Apply preferences to the engine, and save them (shortly after changes stop).
  useEffect(() => {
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

  // WAIT/FOLLOW/TEMPO: which "ears" to use (microphone, or on-screen keys for testing).
  const listening = prefs.mode !== 'listen';
  const [midiConnected, setMidiConnected] = useState(midi.devices.length > 0);
  useEffect(() => {
    midiAlreadyConnected().then(setMidiConnected);
    midi.onDevices = (d) => setMidiConnected(d.length > 0);
    return () => {
      midi.onDevices = null;
    };
  }, []);
  const detector: NoteDetector | null = listening && listen ? detectorFor(listen.input, midiConnected) : null;
  const detectorRef = useRef(detector);
  detectorRef.current = detector;

  useEffect(() => {
    if (!detector) return;
    const practiceSteps = buildSteps(song.notes, HANDS[prefs.practice]);
    const now = () => synth.now();
    let dispose: () => void;
    if (prefs.mode === 'tempo') {
      const c = new TempoController(transport, detector, practiceSteps, now);
      tempoRef.current = c;
      transport.setSpeed(prefsRef.current.speed);
      c.onJudge = (j) => {
        for (const n of j.step.notes) flashesRef.current.set(n.pitch, { hit: j.hit, at: performance.now() });
        tracker.record(j.step.measure, j.hit);
      };
      c.onPass = (pass) => {
        const total = pass.hits + pass.misses;
        const pct = Math.round((pass.hits / total) * 100);
        const timing =
          pass.hits < 3 || Math.abs(pass.avgOffset) < 0.04 ? '' : pass.avgOffset < 0 ? ' · a little early' : ' · a little late';
        let msg = `Pass: ${pass.hits}/${total} (${pct}%)${timing}`;
        if (transport.loop && prefsRef.current.autoSpeed) {
          const r = autoSpeed(pass, transport.speed, prefsRef.current.speed, cleanStreak.current);
          cleanStreak.current = r.cleanStreak;
          if (r.speed !== transport.speed) transport.setSpeed(r.speed);
          if (r.note) msg += ` — ${r.note}`;
        }
        setToast(msg);
      };
      dispose = () => {
        c.dispose();
        tempoRef.current = null;
      };
    } else if (prefs.mode === 'follow') {
      const f = new FollowController(transport, detector, practiceSteps, now, { startSpeed: prefsRef.current.speed });
      f.onPlayed = (st, waited) => tracker.record(st.measure, waited < HESITATION_SEC);
      followRef.current = f;
      waitRef.current = f.wait;
      dispose = () => {
        f.dispose();
        followRef.current = null;
        waitRef.current = null;
        transport.setSpeed(prefsRef.current.speed);
      };
    } else {
      const w = new WaitController(transport, detector, practiceSteps, now);
      w.onStep = (st, _at, waited) => tracker.record(st.measure, waited < HESITATION_SEC);
      waitRef.current = w;
      dispose = () => {
        w.dispose();
        waitRef.current = null;
      };
    }
    // Tell the listener what the app's own speaker plays, so it isn't mistaken for you.
    player.onSchedule = (p, t) => detector.synthNote(p, t);
    const off = detector.on((e) => {
      if (e.type === 'strike') heardRef.current.set(e.pitch, performance.now());
    });
    return () => {
      off();
      dispose();
      player.onSchedule = null;
    };
  }, [detector, prefs.mode, prefs.practice, song, transport, player, tracker]);

  // Leaving the screen mid count-in: stop its timers.
  useEffect(() => () => countInTimers.current.forEach(clearTimeout), []);

  // A jump forgets unfinished measures; the end of a loop pass or the song finishes them.
  useEffect(
    () =>
      transport.on((e) => {
        if (e === 'seek') tracker.discard();
        if ((e === 'wrap' || e === 'end') && tracker.finishAll(transport.speed)) progressChanged();
      }),
    [transport, tracker, progressChanged],
  );

  // Pass scores fade after a few seconds.
  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(id);
  }, [toast]);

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
          // Next note; when looping, past the loop's end means back to its start.
          const loop = transport.loop;
          let s = steps[h].find((x) => x.beat >= beat - 1e-3);
          if (loop && (!s || s.beat >= loop.end - 1e-6)) s = steps[h].find((x) => x.beat >= loop.start - 1e-6);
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
      if (transport.isPlaying && tracker.passed(beat, transport.speed)) progressChanged();
      const speed = Math.round(transport.speed * 100);
      const c = tempoRef.current;
      const score = c ? `✓ ${c.stats.hits}  ✗ ${c.stats.misses}` : '';
      setHud((h) =>
        h.measure === measure &&
        h.playing === transport.isPlaying &&
        h.loopCount === transport.loopCount &&
        h.next === next &&
        h.waiting === waiting &&
        h.speed === speed &&
        h.score === score
          ? h
          : { measure, playing: transport.isPlaying, loopCount: transport.loopCount, next, waiting, speed, score },
      );
      setSoundStatus(synth.status);
    }, 100);
    return () => clearInterval(id);
  }, [song, transport, steps, tracker, progressChanged]);

  // Pause if you switch away from the app.
  useEffect(() => {
    const onHide = () => document.visibilityState === 'hidden' && transport.pause();
    document.addEventListener('visibilitychange', onHide);
    return () => document.removeEventListener('visibilitychange', onHide);
  }, [transport]);

  useWakeLock(true);

  // Keyboard shortcuts (for a computer, e.g. with a MIDI keyboard):
  // Space play/pause · ← → previous/next measure · L / B / R hands · Esc close panel.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === ' ') {
        e.preventDefault();
        togglePlayRef.current();
      } else if (k === 'arrowleft' || k === 'arrowright') {
        e.preventDefault();
        const i = measureIndexAt(song.measures, transport.beat());
        const m = song.measures[Math.max(0, Math.min(song.measures.length - 1, i + (k === 'arrowright' ? 1 : -1)))];
        if (m) transport.seek(m.startBeat);
      } else if (k === 'l' || k === 'r' || k === 'b') {
        setPracticeRef.current(k === 'b' ? 'both' : (k.toUpperCase() as 'L' | 'R'));
      } else if (k === 'escape') {
        setPanel('none');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [song, transport]);

  const cancelCountIn = () => {
    countInTimers.current.forEach(clearTimeout);
    countInTimers.current = [];
    setCountIn(null);
  };

  /** One measure of clicks (and a big countdown) before TEMPO mode starts. */
  const runCountIn = (then: () => void) => {
    const beat = transport.beat();
    const m = song.measures[measureIndexAt(song.measures, beat)];
    const count = Math.max(2, Math.min(6, Math.round(m?.beats ?? 4)));
    const secPerBeat = 60 / (transport.map.bpmAt(beat) * transport.speed);
    const t0 = synth.now() + 0.1;
    for (let i = 0; i < count; i++) {
      synth.play(i === 0 ? 96 : 89, 0.08, t0 + i * secPerBeat, 0.9);
      countInTimers.current.push(setTimeout(() => setCountIn(count - i), 100 + i * secPerBeat * 1000));
    }
    countInTimers.current.push(
      setTimeout(() => {
        setCountIn(null);
        countInTimers.current = [];
        then();
      }, 100 + count * secPerBeat * 1000),
    );
  };

  const togglePlay = useCallback(() => {
    if (countInTimers.current.length) {
      cancelCountIn();
      return;
    }
    if (transport.isPlaying) {
      transport.pause();
      savePrefs(song.id, { ...prefsRef.current, position: transport.beat() });
      return;
    }
    setMicError(null);
    const starts: Promise<void>[] = [synth.start()];
    const d = detectorRef.current;
    if (d && !d.running) {
      if (listen) applyListenSettings(listen, audioContext().sampleRate);
      starts.push(d.start());
    }
    Promise.all(starts)
      .then(() => {
        setSoundStatus(synth.status);
        if (prefsRef.current.mode === 'tempo' && prefsRef.current.countIn) runCountIn(() => transport.play());
        else transport.play();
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

  const setMode = (mode: SongPrefs['mode']) => {
    transport.pause();
    cancelCountIn();
    const p = prefs.practice;
    // While it listens to you, the app plays only the hand you're not
    // practicing (both hands: silent). In Listen mode it plays everything.
    const hear =
      mode === 'listen'
        ? p === 'both'
          ? { L: true, R: true }
          : prefs.hear
        : p === 'both'
          ? { L: false, R: false }
          : { L: p === 'R', R: p === 'L' };
    update({ mode, hear });
  };

  const getWaiting = useCallback(() => {
    const c = tempoRef.current;
    if (c) return c.current ? c.current.notes.map((n) => n.pitch).filter((p) => !c.heard.has(p)) : [];
    const w = waitRef.current;
    if (!transport.isWaiting || !w?.current) return [];
    const below = listenRef.current?.config.assumeBelow ?? 0;
    return w.current.notes.map((n) => n.pitch).filter((p) => !w.heard.has(p) && !(below && p < below));
  }, [transport]);
  const getFlashes = useCallback(() => {
    const now = performance.now();
    const out = new Map<number, { hit: boolean; fresh: number }>();
    for (const [p, f] of flashesRef.current) {
      const fresh = 1 - (now - f.at) / 450;
      if (fresh > 0) out.set(p, { hit: f.hit, fresh });
      else flashesRef.current.delete(p);
    }
    return out;
  }, []);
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
          ? { L: prefs.mode === 'listen', R: prefs.mode === 'listen' }
          : { L: practice === 'R', R: practice === 'L' },
    });

  const togglePlayRef = useRef(togglePlay);
  togglePlayRef.current = togglePlay;
  const setPracticeRef = useRef(setPractice);
  setPracticeRef.current = setPractice;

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
          className={`icon-btn text mode-btn ${prefs.mode !== 'listen' ? 'wait-on' : ''}`}
          onClick={() => setPanel(panel === 'mode' ? 'none' : 'mode')}
          aria-label={`Practice mode: ${MODES.find((x) => x.id === prefs.mode)?.name}`}
        >
          {MODES.find((x) => x.id === prefs.mode)?.name} ▾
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
          <span title={prefs.mode === 'follow' ? 'Starting tempo; it then follows you' : undefined}>
            {Math.round(prefs.speed * 100)}%
          </span>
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
        {prefs.showSheet && song.source === 'musicxml' && <SheetStrip songId={song.id} getBeat={() => transport.beat()} />}
        <div className="stage-main">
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
          getFlashes={getFlashes}
          metronome={prefs.mode === 'tempo' || prefs.mode === 'follow'}
        />
        <div className="next-notes" aria-live="off">
          {hud.waiting ? (
            <span className="waiting">
              {detector?.running && detector.kind === 'mic' && <i className="mic-dot" />}
              {detector?.running && detector.kind === 'midi' && <i className="midi-icon">🎹</i>}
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
          {!hud.waiting && prefs.mode === 'follow' && hud.playing && (
            <span className="follow-pill">Following you · {hud.speed}%</span>
          )}
          {prefs.mode === 'tempo' && hud.score && (
            <span className="score-pill">
              {hud.score}
              {hud.speed !== Math.round(prefs.speed * 100) && <small> · now {hud.speed}%</small>}
            </span>
          )}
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
        {toast && <div className="toast pass-toast">{toast}</div>}
        {countIn !== null && <div className="count-in">{countIn}</div>}
        {panel === 'mode' && (
          <div className="panel">
            <h3>Practice mode</h3>
            {MODES.map((x) => (
              <button
                key={x.id}
                className={`mode-opt ${prefs.mode === x.id ? 'on' : ''}`}
                onClick={() => {
                  setMode(x.id);
                  setPanel('none');
                }}
              >
                <b>{x.name}</b>
                <span>{x.desc}</span>
              </button>
            ))}
            {prefs.mode === 'tempo' && (
              <>
                <h3>Tempo options</h3>
                <button className={`btn toggle ${prefs.countIn ? 'on' : ''}`} onClick={() => update({ countIn: !prefs.countIn })}>
                  Count-in: {prefs.countIn ? 'on' : 'off'}
                </button>
                <button className={`btn toggle ${prefs.autoSpeed ? 'on' : ''}`} onClick={() => update({ autoSpeed: !prefs.autoSpeed })}>
                  Auto speed in loops: {prefs.autoSpeed ? 'on' : 'off'}
                </button>
                <p className="note">
                  When looping: a rough pass (under 70%) slows down by 10%; two clean passes in a row speed back up, never past your
                  slider speed.
                </p>
              </>
            )}
          </div>
        )}
        {micError && (
          <div className="toast error-toast" role="alert" onClick={() => setMicError(null)}>
            {micError}
          </div>
        )}
        {panel === 'loop' && (
          <LoopPanel
            song={song}
            prefs={prefs}
            current={hud.measure}
            update={update}
            tracker={tracker}
            version={progressVersion}
            onReset={() => {
              tracker.data = {};
              progressChanged();
            }}
          />
        )}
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
  tracker,
  onReset,
}: {
  song: Song;
  prefs: SongPrefs;
  current: number;
  update: (p: Partial<SongPrefs>) => void;
  tracker: ProgressTracker;
  /** Changes whenever progress does, so this re-renders. */
  version: number;
  onReset: () => void;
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

      <h3>Your measures</h3>
      <p className="note">
        From your last three times through each measure in Wait, Follow or Tempo. Tap a measure to loop it.
      </p>
      <div className="measure-grid">
        {song.measures.map((m, i) => {
          const st = statusOf(tracker.data[m.number]);
          const best = tracker.data[m.number]?.bestCleanSpeed;
          return (
            <button
              key={i}
              className={`mcell ${st} ${loop.on && i >= loop.from && i <= loop.to ? 'in-loop' : ''} ${i === current ? 'here' : ''}`}
              title={`Measure ${measureLabel(m)}: ${st === 'new' ? 'not practiced yet' : st}${best ? `, clean at ${Math.round(best * 100)}%` : ''}`}
              onClick={() => update({ loop: { from: i, to: i, on: true } })}
            >
              {m.number}
              {m.pass > 1 && <sup>′</sup>}
            </button>
          );
        })}
      </div>
      <div className="legend">
        <span className="mcell solid" /> solid <span className="mcell learning" /> learning <span className="mcell trouble" /> trouble{' '}
        <span className="mcell new" /> not yet
      </div>
      {(() => {
        const t = troubleLoop(song.measures, tracker.data);
        return t ? (
          <button className="btn wide" onClick={() => update({ loop: { ...t, on: true } })}>
            Loop the trouble spot (m. {measureLabel(song.measures[t.from])}
            {t.to > t.from ? `–${measureLabel(song.measures[t.to])}` : ''})
          </button>
        ) : null;
      })()}
      <button
        className="btn small ghost"
        onClick={() => {
          if (confirm('Clear your progress on every measure of this song?')) onReset();
        }}
      >
        Reset progress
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
        <button
          className={`btn toggle ${prefs.showSheet ? 'on' : ''}`}
          disabled={song.source !== 'musicxml'}
          title={song.source !== 'musicxml' ? 'Sheet music needs a MusicXML file' : undefined}
          onClick={() => update({ showSheet: !prefs.showSheet })}
        >
          Sheet music strip: {song.source !== 'musicxml' ? 'needs MusicXML' : prefs.showSheet ? 'on' : 'off'}
        </button>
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
      <button className="btn" onClick={onSetup}>Setup (microphone / MIDI)…</button>
      <button className="btn small ghost" onClick={() => update({ ...DEFAULT_PREFS, position: 0 })}>Reset settings for this song</button>
    </div>
  );
}
