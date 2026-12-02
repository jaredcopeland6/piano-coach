// Note names in file names: "C4", "Cs4" (C sharp), "Bb3" (B flat), joined
// with "+" for chords, e.g. "C3+G3+E5". (No "#" — it's awkward in file names.)

const STEP: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const SHARP_FILE = ['C', 'Cs', 'D', 'Ds', 'E', 'F', 'Fs', 'G', 'Gs', 'A', 'As', 'B'];

export function fileNoteName(pitch: number): string {
  return SHARP_FILE[((pitch % 12) + 12) % 12] + (Math.floor(pitch / 12) - 1);
}

/** "C4" → 60, "Cs4"/"C#4" → 61, "Bb3" → 58. Returns null if not a note. */
export function parseNoteName(name: string): number | null {
  const m = name.trim().match(/^([A-Ga-g])(s|#|♯|b|♭)?(-?\d)$/);
  if (!m) return null;
  const acc = m[2] === 's' || m[2] === '#' || m[2] === '♯' ? 1 : m[2] === 'b' || m[2] === '♭' ? -1 : 0;
  return (Number(m[3]) + 1) * 12 + STEP[m[1].toUpperCase()] + acc;
}

/** "C3+G3+E5__chord.wav" → [48, 55, 76]; "none__room.wav" → []; else null. */
export function pitchesFromFileName(file: string): number[] | null {
  const label = file.split('/').pop()!.split('__')[0].replace(/\.wav$/i, '');
  if (label === 'none') return [];
  const ps = label.split('+').map(parseNoteName);
  return ps.every((p) => p !== null) ? (ps as number[]) : null;
}
