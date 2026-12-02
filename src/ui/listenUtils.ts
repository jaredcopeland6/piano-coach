// Shared by the setup screen and the practice screen's settings.

/** "Don't listen below": off → C2 → … in white-key steps, up to middle C. */
export function stepAssume(cur: number, dir: 1 | -1): number {
  if (!cur) return dir > 0 ? 36 : 0;
  let p = cur + dir;
  while ([1, 3, 6, 8, 10].includes(((p % 12) + 12) % 12)) p += dir;
  return p < 24 ? 0 : Math.min(p, 60);
}

export const CHORD_WINDOWS = [
  { sec: 0.3, label: 'Together' },
  { sec: 0.6, label: '½ s' },
  { sec: 1.2, label: '1 s' },
  { sec: 3, label: 'Any time' },
];
