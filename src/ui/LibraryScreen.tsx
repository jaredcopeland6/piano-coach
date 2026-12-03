import { useEffect, useRef, useState } from 'react';
import { parseSongFile } from '../song/load';
import type { Song } from '../song/types';
import { summarize, type SongProgress } from '../engine/progress';
import { deleteSong, getAllProgress, listSongs, requestPersistence, saveSong } from '../store/db';

const SAMPLE = 'samples/ode-to-joy.musicxml';

export function LibraryScreen({ onOpen, onSetup, onVideo }: { onOpen: (id: string) => void; onSetup: () => void; onVideo: () => void }) {
  const [songs, setSongs] = useState<Song[] | null>(null);
  const [progress, setProgress] = useState<Record<string, SongProgress>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const refresh = () => Promise.all([listSongs(), getAllProgress()]).then(([s, p]) => {
    setProgress(p);
    setSongs(s);
  });
  useEffect(() => {
    refresh();
  }, []);

  async function addFile(bytes: ArrayBuffer, name: string) {
    setError(null);
    setBusy(true);
    try {
      const parsed = parseSongFile(new Uint8Array(bytes), name);
      if (!parsed.notes.length) throw new Error('No notes found in this file.');
      const song: Song = { ...parsed, id: crypto.randomUUID(), addedAt: Date.now() };
      await saveSong(song, bytes);
      requestPersistence();
      await refresh();
      onOpen(song.id);
    } catch (e) {
      setError(`Couldn't open “${name}”: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  }

  async function onPick(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (f) await addFile(await f.arrayBuffer(), f.name);
  }

  async function addSample() {
    const res = await fetch(import.meta.env.BASE_URL + SAMPLE);
    await addFile(await res.arrayBuffer(), 'ode-to-joy.musicxml');
  }

  async function remove(s: Song) {
    if (!confirm(`Delete “${s.title}” from this device? Your progress on it goes too.`)) return;
    await deleteSong(s.id);
    refresh();
  }

  return (
    <div className="library">
      <header className="lib-head">
        <h1>Piano Coach</h1>
        <div className="actions">
          <button className="btn" onClick={onSetup}>
            Setup
          </button>
          <button className="btn" onClick={onVideo}>
            From a video
          </button>
          <button className="btn primary" onClick={() => fileRef.current?.click()} disabled={busy}>
            {busy ? 'Opening…' : 'Import a song'}
          </button>
          {/* No `accept` filter on purpose: iPhone's file picker greys out
              .mxl/.musicxml files it doesn't recognise. We check the contents instead. */}
          <input ref={fileRef} type="file" hidden onChange={onPick} />
        </div>
      </header>
      {error && <p className="error" role="alert">{error}</p>}

      {songs === null ? (
        <ul className="songs">
          {[0, 1].map((i) => (
            <li key={i} className="song placeholder" />
          ))}
        </ul>
      ) : songs.length === 0 ? (
        <div className="empty">
          <p>
            Import a <b>MusicXML</b> (.musicxml, .mxl) or <b>MIDI</b> (.mid) file. MusicXML is better: it knows which
            hand plays each note. MuseScore exports both. Or make one <b>from a video</b> of a falling-notes tutorial.
          </p>
          <button className="btn" onClick={addSample} disabled={busy}>Try the sample: Ode to Joy</button>
        </div>
      ) : (
        <ul className="songs">
          {songs.map((s) => (
            <li key={s.id} className="song">
              <button className="song-main" onClick={() => onOpen(s.id)}>
                <span className="song-title">{s.title}</span>
                <span className="song-meta">
                  {s.measures.length} measures · {s.source === 'musicxml' ? 'MusicXML' : s.source === 'video' ? 'from a video' : 'MIDI'} ·{' '}
                  {s.handSource === 'split' ? 'hands split by pitch' : s.handSource === 'color' ? 'hands from the colors' : 'hands from the file'}
                </span>
                <SongProgressBar song={s} progress={progress[s.id]} />
              </button>
              <button className="icon-btn danger" onClick={() => remove(s)} aria-label={`Delete ${s.title}`}>
                ✕
              </button>
            </li>
          ))}
          <li className="song add-sample">
            <button className="song-main" onClick={addSample} disabled={busy}>
              <span className="song-meta">+ Add the Ode to Joy sample</span>
            </button>
          </li>
        </ul>
      )}
      <p className="foot">
        Songs and progress stay on this device. Nothing is uploaded.
        <br />
        Version: {new Date(__BUILT_AT__).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
      </p>
    </div>
  );
}

function SongProgressBar({ song, progress }: { song: Song; progress: SongProgress | undefined }) {
  const p = summarize(song.measures, progress);
  if (p.new === p.total) return null;
  const pct = (n: number) => `${(n / p.total) * 100}%`;
  return (
    <>
      <span className="song-meta">
        {p.solid} of {p.total} measures solid{p.trouble ? ` · ${p.trouble} need work` : ''}
      </span>
      <span className="song-progress" aria-hidden="true">
        <span className="solid" style={{ width: pct(p.solid) }} />
        <span className="learning" style={{ width: pct(p.learning) }} />
        <span className="trouble" style={{ width: pct(p.trouble) }} />
      </span>
    </>
  );
}
