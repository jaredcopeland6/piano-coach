// Everything is stored on the device, in IndexedDB. Nothing is uploaded.

import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { Hand, Song } from '../song/types';

export interface LoopPref {
  /** Measure indexes (playing order), inclusive. */
  from: number;
  to: number;
  on: boolean;
}

export interface SongPrefs {
  speed: number;
  practice: 'L' | 'R' | 'both';
  hear: Record<Hand, boolean>;
  loop: LoopPref | null;
  /** Beats visible above the keyboard: higher = notes packed closer. */
  beatsVisible: number;
  fullKeyboard: boolean;
  position: number;
}

export const DEFAULT_PREFS: SongPrefs = {
  speed: 0.6,
  practice: 'both',
  hear: { L: true, R: true },
  loop: null,
  beatsVisible: 6,
  fullKeyboard: false,
  position: 0,
};

interface StoredSong {
  song: Song;
  /** The original file, kept for the sheet-music view later. */
  file: ArrayBuffer;
}

interface Schema extends DBSchema {
  songs: { key: string; value: StoredSong };
  prefs: { key: string; value: SongPrefs };
}

let dbp: Promise<IDBPDatabase<Schema>> | null = null;
const db = () =>
  (dbp ??= openDB<Schema>('piano-coach', 1, {
    upgrade(d) {
      d.createObjectStore('songs');
      d.createObjectStore('prefs');
    },
  }));

export async function listSongs(): Promise<Song[]> {
  const all = await (await db()).getAll('songs');
  return all.map((s) => s.song).sort((a, b) => b.addedAt - a.addedAt);
}

export async function getSong(id: string): Promise<Song | undefined> {
  return (await (await db()).get('songs', id))?.song;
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
