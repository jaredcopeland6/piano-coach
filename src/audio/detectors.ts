// The app's detectors (one of each), configured from the saved setup.

import { getListenSettings, type ListenSettings } from '../store/db';
import { audioNow } from './context';
import { MicDetector } from './mic/micDetector';
import { MidiDetector, midiSupported } from './midiDetector';
import type { NoteDetector } from './NoteDetector';
import { TapDetector } from './tapDetector';

export const mic = new MicDetector();
export const tap = new TapDetector(audioNow);
export const midi = new MidiDetector(audioNow);

/** Apply saved settings (the noise floor only if it was measured at this sample rate). */
export function applyListenSettings(s: ListenSettings, sampleRate: number) {
  mic.setConfig(s.config);
  mic.setFloor(s.floor && s.floorSampleRate === sampleRate ? s.floor : null);
  tap.chordWindow = s.config.chordWindowSec;
  midi.chordWindow = s.config.chordWindowSec;
}

/**
 * Which detector to use. With "Microphone" chosen, a MIDI keyboard that's
 * plugged in (and that the browser already has permission for) takes over:
 * it's exact, so there's no reason to listen through the mic.
 */
export function detectorFor(input: ListenSettings['input'], midiConnected: boolean): NoteDetector {
  if (input === 'tap') return tap;
  if (input === 'midi' || midiConnected) return midi;
  return mic;
}

/**
 * Connect to MIDI quietly if the browser has already been given permission
 * (never pops a permission prompt). Resolves true if a keyboard is plugged in.
 */
export async function midiAlreadyConnected(): Promise<boolean> {
  if (!midiSupported()) return false;
  try {
    const p = await navigator.permissions?.query({ name: 'midi' as PermissionName });
    if (p?.state !== 'granted') return false;
    return (await midi.connect()).length > 0;
  } catch {
    return false;
  }
}

export { getListenSettings };
