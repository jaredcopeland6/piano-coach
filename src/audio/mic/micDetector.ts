// Listening through the phone's microphone.

import { audioContext, resumeAudio, setAudioSession } from '../context';
import type { DetectorConfig } from '../dsp/analyzer';
import { Emitter, type DetectorEvent, type Expectation, type NoteDetector } from '../NoteDetector';
import { setMicActive } from '../synth';
import type { WorkletIn } from './detector.worklet';
import workletUrl from './detector.worklet.ts?worker&url';

export class MicDetector implements NoteDetector {
  readonly kind = 'mic' as const;
  private events = new Emitter<DetectorEvent>();
  private stream: MediaStream | null = null;
  private node: AudioWorkletNode | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private moduleLoaded: Promise<void> | null = null;
  private starting: Promise<void> | null = null;
  private config: Partial<DetectorConfig> = {};
  private floor: Float32Array | null = null;
  private debug = false;

  get running() {
    return !!this.node;
  }

  on(fn: (e: DetectorEvent) => void) {
    return this.events.on(fn);
  }

  /** Call from a tap. Asks for microphone permission the first time. */
  start(): Promise<void> {
    resumeAudio(); // inside the tap
    this.starting ??= this.doStart().finally(() => (this.starting = null));
    return this.starting;
  }

  private async doStart() {
    if (this.node) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('This browser has no microphone access. Open the app over https (the published link).');
    }
    const ctx = audioContext();
    setAudioSession('play-and-record');
    setMicActive(true);
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          // These three "voice call" features wreck music: they'd treat your
          // piano as noise or echo and turn it down. Off.
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: 1,
        },
      });
    } catch (err) {
      setMicActive(false);
      setAudioSession('playback');
      const name = (err as DOMException)?.name;
      throw new Error(
        name === 'NotAllowedError'
          ? 'Microphone permission was refused. On iPhone: Settings → Safari → Microphone (or the AA menu → Website Settings) and allow it.'
          : `Couldn't open the microphone (${name ?? err}).`,
      );
    }
    this.moduleLoaded ??= ctx.audioWorklet.addModule(workletUrl);
    await this.moduleLoaded;
    await resumeAudio();
    this.source = ctx.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(ctx, 'note-detector', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      channelCount: 1,
      channelCountMode: 'explicit',
      processorOptions: { config: this.config, floor: this.floor },
    });
    this.node.port.onmessage = (ev: MessageEvent<DetectorEvent>) => this.events.emit(ev.data);
    // Some browsers only run a node that leads somewhere; route it to a muted output.
    const mute = ctx.createGain();
    mute.gain.value = 0;
    this.source.connect(this.node);
    this.node.connect(mute).connect(ctx.destination);
    if (this.debug) this.send({ type: 'debug', on: true });
    this.events.emit({ type: 'state', running: true });
  }

  stop() {
    this.source?.disconnect();
    this.node?.disconnect();
    this.node?.port.close();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.node = null;
    this.source = null;
    this.stream = null;
    setMicActive(false);
    setAudioSession('playback');
    this.events.emit({ type: 'state', running: false });
  }

  private send(m: WorkletIn, transfer: Transferable[] = []) {
    this.node?.port.postMessage(m, transfer);
  }

  expect(e: Expectation | null) {
    this.send({ type: 'expect', e });
  }

  synthNote(pitch: number, time: number) {
    this.send({ type: 'synth', pitch, time });
  }

  setConfig(config: Partial<DetectorConfig>) {
    this.config = { ...this.config, ...config };
    this.send({ type: 'config', config });
  }

  setFloor(floor: Float32Array | null) {
    this.floor = floor;
    this.send({ type: 'floor', floor: floor ? floor.slice() : null });
  }

  /** Stream live analysis frames (for the setup screen). */
  setDebug(on: boolean) {
    this.debug = on;
    this.send({ type: 'debug', on });
  }

  measureNoise(seconds: number) {
    this.send({ type: 'noise', seconds });
  }

  record(seconds: number) {
    this.send({ type: 'record', seconds });
  }
}
