// Piano sound for playback, using Tone.js with the free Salamander Grand
// Piano samples (CC-BY 3.0). Tone.js is loaded only when first needed so the
// app opens fast. If the samples can't load (offline on first run), a simple
// built-in synth is used instead so practice still works.

type ToneModule = typeof import('tone');
type Voice = {
  triggerAttackRelease(note: string, dur: number, time?: number, vel?: number): unknown;
  releaseAll(time?: number): unknown;
};

const SAMPLE_BASE = 'https://tonejs.github.io/audio/salamander/';

function sampleMap(): Record<string, string> {
  const urls: Record<string, string> = { A0: 'A0.mp3', C8: 'C8.mp3' };
  for (let o = 1; o <= 7; o++) {
    urls[`C${o}`] = `C${o}.mp3`;
    urls[`D#${o}`] = `Ds${o}.mp3`;
    urls[`F#${o}`] = `Fs${o}.mp3`;
    urls[`A${o}`] = `A${o}.mp3`;
  }
  return urls;
}

class PianoSynth {
  private tone: ToneModule | null = null;
  private voice: Voice | null = null;
  private starting: Promise<void> | null = null;
  status: 'off' | 'loading' | 'samples' | 'basic' = 'off';
  volume = 0.8;

  private loadingModule: Promise<ToneModule> | null = null;

  /**
   * Fetch the Tone.js code ahead of time (call when the practice screen
   * opens), so that when you tap Play the audio can start inside the tap
   * itself — iPhones refuse to start audio once the tap is "over".
   */
  preload(): Promise<ToneModule> {
    this.loadingModule ??= import('tone').then((t) => (this.tone = t));
    return this.loadingModule;
  }

  /** Must be called from a tap/click (browsers only allow audio after one). */
  start(): Promise<void> {
    // Resume inside the tap itself. Done on every Play, because iOS suspends
    // audio after a phone call or switching apps.
    if (this.tone) this.tone.start();
    this.starting ??= this.doStart();
    return this.starting;
  }

  private async doStart() {
    // iPhone: without this, the ring/silent switch mutes all web audio.
    const nav = navigator as Navigator & { audioSession?: { type: string } };
    if (nav.audioSession) nav.audioSession.type = 'playback';

    this.status = 'loading';
    const Tone = await this.preload();
    await Tone.start();
    Tone.getContext().lookAhead = 0; // we schedule ahead ourselves

    const fallback = () => {
      const poly = new Tone.PolySynth(Tone.Synth, {
        oscillator: { type: 'triangle' },
        envelope: { attack: 0.005, decay: 0.4, sustain: 0.25, release: 0.8 },
      }).toDestination();
      poly.volume.value = -10;
      this.voice = poly;
      this.status = 'basic';
    };

    try {
      const sampler = await new Promise<InstanceType<ToneModule['Sampler']>>((resolve, reject) => {
        const s = new Tone.Sampler({
          urls: sampleMap(),
          baseUrl: SAMPLE_BASE,
          release: 1,
          onload: () => resolve(s),
          onerror: reject,
        }).toDestination();
        setTimeout(() => reject(new Error('timeout')), 15000);
      });
      this.voice = sampler;
      this.status = 'samples';
    } catch {
      fallback();
    }
  }

  get ready() {
    return !!this.voice;
  }

  /** The audio clock, in seconds. */
  now(): number {
    return this.tone ? this.tone.getContext().rawContext.currentTime : performance.now() / 1000;
  }

  play(pitch: number, durationSec: number, time?: number, velocity = 0.7) {
    if (!this.voice || !this.tone) return;
    const name = this.tone.Frequency(pitch, 'midi').toNote();
    this.voice.triggerAttackRelease(name, Math.max(0.05, durationSec), time, velocity * this.volume);
  }

  stopAll() {
    this.voice?.releaseAll();
  }
}

export const synth = new PianoSynth();
export type { PianoSynth };
