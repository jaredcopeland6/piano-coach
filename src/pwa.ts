// The app works offline (a "service worker" keeps a copy). When a new
// version is published it downloads in the background; this lets the app
// say so and switch over when you tap "Update now", instead of only on
// the next full restart.

import { registerSW } from 'virtual:pwa-register';

let apply: ((reload?: boolean) => Promise<void>) | null = null;
let ready = false;
const listeners = new Set<() => void>();

export function startPwa() {
  apply = registerSW({
    onNeedRefresh() {
      ready = true;
      listeners.forEach((f) => f());
    },
    onRegisteredSW(_url, reg) {
      // Check for a new version every 30 minutes while the app is open.
      if (reg) setInterval(() => reg.update().catch(() => {}), 30 * 60 * 1000);
    },
  });
}

export const updateReady = () => ready;

export function onUpdateReady(f: () => void): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}

export function applyUpdate() {
  apply?.(true);
}
