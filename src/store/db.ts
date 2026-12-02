// Everything is stored on the device, in IndexedDB. Nothing is uploaded.

import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { DEFAULT_CONFIG, type DetectorConfig } from '../audio/dsp/analyzer';
import type { SongProgress } from '../engine/progress';
import type { Hand, Song } from '../song/types';

export interface LoopPref {
  /** Measure indexes (playing order), inclusive. */
  from: number;
  to: number;
  on: boolean;
}

export interface SongPrefs {
  /**
   * listen = plays by itself · wait = stops at each note until you play it ·
   * follow = moves at your tempo · tempo = fixed tempo, scored, doesn't wait.
   */
  mode: 'listen' | 'wait' | 'follow' | 'tempo';
  /** TEMPO mode: one measure of clicks before starting. */
  countIn: boolean;
  /** TEMPO mode loops: slow down after a rough pass, back up after clean ones. */
  autoSpeed: boolean;
  speed: number;
  practice: 'L' | 'R' | 'both';
  hear: Record<Hand, boolean>;
  loop: LoopPref | null;
  /** Beats visible above the keyboard: higher = notes packed closer. */
  beatsVisible: number;
  fullKeyboard: boolean;
  /** Show the sheet-music strip above the falling notes (MusicXML songs). */
  showSheet: boolean;
  position: number;
}

export const DEFAULT_PREFS: SongPrefs = {
  mode: 'listen',
  countIn: true,
  autoSpeed: true,
  speed: 0.6,
  practice: 'both',
  hear: { L: true, R: true },
  loop: null,
  beatsVisible: 6,
  fullKeyboard: false,
  showSheet: false,
  position: 0,
};

interface StoredSong {
  song: Song;
  /** The original file, kept for the sheet-music view later. */
  file: ArrayBuffer;
}

/** Microphone setup, shared by all songs. */
export interface ListenSettings {
  config: DetectorConfig;
  /** Background noise per frequency, from the quiet-room measurement. */
  floor: Float32Array | null;
  floorSampleRate: number;
  roomNoiseDb: number | null;
  /**
   * mic = listen to an acoustic piano (a MIDI keyboard takes over if one is
   * plugged in) · midi = digital piano / MIDI keyboard · tap = on-screen keys.
   */
  input: 'mic' | 'midi' | 'tap';
}

export const DEFAULT_LISTEN: ListenSettings = {
  config: DEFAULT_CONFIG,
  floor: null,
  floorSampleRate: 0,
  roomNoiseDb: null,
  input: 'mic',
};

interface Schema extends DBSchema {
  songs: { key: string; value: StoredSong };
  prefs: { key: string; value: SongPrefs };
  settings: { key: string; value: ListenSettings };
  progress: { key: string; value: SongProgress };
}

let dbp: Promise<IDBPDatabase<Schema>> | null = null;
const db = () =>
  (dbp ??= openDB<Schema>('piano-coach', 3, {
    upgrade(d, oldVersion) {
      if (oldVersion < 1) {
        d.createObjectStore('songs');
        d.createObjectStore('prefs');
      }
      if (oldVersion < 2) d.createObjectStore('settings');
      if (oldVersion < 3) d.createObjectStore('progress');
    },
  }));

export async function getListenSettings(): Promise<ListenSettings> {
  const s = await (await db()).get('settings', 'listen');
  const config = { ...DEFAULT_CONFIG, ...s?.config };
  // M2 saved 0.25 s as its default chord spread; M3's default (for two hands) is 0.6 s.
  if (config.chordWindowSec === 0.25) config.chordWindowSec = DEFAULT_CONFIG.chordWindowSec;
  return { ...DEFAULT_LISTEN, ...s, config };
}

export async function saveListenSettings(s: ListenSettings): Promise<void> {
  await (await db()).put('settings', s, 'listen');
}

export async function listSongs(): Promise<Song[]> {
  const all = await (await db()).getAll('songs');
  return all.map((s) => s.song).sort((a, b) => b.addedAt - a.addedAt);
}

export async function getSong(id: string): Promise<Song | undefined> {
  return (await (await db()).get('songs', id))?.song;
}

/** The original imported file (for the sheet-music strip). */
export async function getSongFile(id: string): Promise<ArrayBuffer | undefined> {
  return (await (await db()).get('songs', id))?.file;
}

export async function saveSong(song: Song, file?: ArrayBuffer): Promise<void> {
  const d = await db();
  const existing = file ? undefined : await d.get('songs', song.id);
  await d.put('songs', { song, file: file ?? existing?.file ?? new ArrayBuffer(0) }, song.id);
}

export async function deleteSong(id: string): Promise<void> {
  const d = await db();
  await d.delete('songs', id);
  await d.delete('prefs', id);
  await d.delete('progress', id);
}

export async function getProgress(id: string): Promise<SongProgress> {
  return (await (await db()).get('progress', id)) ?? {};
}

export async function getAllProgress(): Promise<Record<string, SongProgress>> {
  const d = await db();
  const keys = await d.getAllKeys('progress');
  const vals = await d.getAll('progress');
  return Object.fromEntries(keys.map((k, i) => [k, vals[i]]));
}

export async function saveProgress(id: string, p: SongProgress): Promise<void> {
  await (await db()).put('progress', p, id);
}

export async function getPrefs(id: string): Promise<SongPrefs> {
  const p = await (await db()).get('prefs', id);
  return { ...DEFAULT_PREFS, ...p, hear: { ...DEFAULT_PREFS.hear, ...p?.hear } };
}

export async function savePrefs(id: string, prefs: SongPrefs): Promise<void> {
  await (await db()).put('prefs', prefs, id);
}

/** Ask the browser not to clear our data when space runs low. */
export function requestPersistence() {
  navigator.storage?.persist?.().catch(() => {});
}
