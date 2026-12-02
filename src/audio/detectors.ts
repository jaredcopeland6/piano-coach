// The app's detectors (one of each), configured from the saved mic setup.

import { getListenSettings, type ListenSettings } from '../store/db';
import { audioNow } from './context';
import { MicDetector } from './mic/micDetector';
import type { NoteDetector } from './NoteDetector';
import { TapDetector } from './tapDetector';

export const mic = new MicDetector();
export const tap = new TapDetector(audioNow);

/** Apply saved settings to the mic (the noise floor only if it was measured at this sample rate). */
export function applyListenSettings(s: ListenSettings, sampleRate: number) {
  mic.setConfig(s.config);
  mic.setFloor(s.floor && s.floorSampleRate === sampleRate ? s.floor : null);
}

export async function detectorFor(input: ListenSettings['input']): Promise<NoteDetector> {
  return input === 'tap' ? tap : mic;
}

export { getListenSettings };
