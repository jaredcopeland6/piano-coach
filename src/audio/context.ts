// One AudioContext for the whole app: piano sound, microphone and the
// playhead all read the same clock, so "when did you play" and "where is
// the song" are always comparable.

let ctx: AudioContext | null = null;

type AudioSessionType = 'auto' | 'playback' | 'play-and-record' | 'ambient' | 'transient' | 'transient-solo';

/** Create (or get) the context. Call first from inside a tap. */
export function audioContext(): AudioContext {
  ctx ??= new AudioContext({ latencyHint: 'interactive' });
  return ctx;
}

/** Resume audio; must be called inside a tap on iPhone. Safe to call often. */
export function resumeAudio(): Promise<void> {
  const c = audioContext();
  return c.state === 'running' ? Promise.resolve() : c.resume();
}

export function audioNow(): number {
  return ctx ? ctx.currentTime : performance.now() / 1000;
}

/**
 * iPhone audio mode. "playback" plays even with the silent switch on;
 * "play-and-record" is needed while the microphone is in use.
 */
export function setAudioSession(type: AudioSessionType) {
  const nav = navigator as Navigator & { audioSession?: { type: AudioSessionType } };
  if (nav.audioSession) nav.audioSession.type = type;
}
