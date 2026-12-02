// Runs on the audio thread (AudioWorklet), never on the screen's thread, so
// drawing can't make it miss notes. It feeds the microphone into the
// Analyzer and posts what it hears back to the app.

import { Analyzer, type DetectorConfig, type Expectation } from '../dsp/analyzer';

declare const sampleRate: number;
declare const currentTime: number;
declare function registerProcessor(name: string, ctor: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

export type WorkletIn =
  | { type: 'config'; config: Partial<DetectorConfig> }
  | { type: 'floor'; floor: Float32Array | null }
  | { type: 'expect'; e: Expectation | null }
  | { type: 'synth'; pitch: number; time: number }
  | { type: 'noise'; seconds: number }
  | { type: 'debug'; on: boolean }
  | { type: 'record'; seconds: number };

const DEBUG_EVERY = 6; // blocks of 128 samples between live-view frames (~60 per second)

class DetectorProcessor extends AudioWorkletProcessor {
  private a: Analyzer;
  private debug = false;
  private blocks = 0;
  private rec: { chunks: Float32Array[]; left: number } | null = null;

  constructor(options: { processorOptions?: { config?: Partial<DetectorConfig>; floor?: Float32Array | null } }) {
    super();
    this.a = new Analyzer(sampleRate, options.processorOptions?.config);
    if (options.processorOptions?.floor) this.a.setFloor(options.processorOptions.floor);
    this.port.onmessage = (ev: MessageEvent<WorkletIn>) => this.onMessage(ev.data);
  }

  private onMessage(m: WorkletIn) {
    switch (m.type) {
      case 'config':
        this.a.setConfig(m.config);
        break;
      case 'floor':
        this.a.setFloor(m.floor);
        break;
      case 'expect':
        this.a.expect(m.e);
        break;
      case 'synth':
        this.a.synthNote(m.pitch, m.time);
        break;
      case 'noise':
        this.a.measureNoise(m.seconds);
        break;
      case 'debug':
        this.debug = m.on;
        break;
      case 'record':
        this.rec = { chunks: [], left: Math.round(m.seconds * sampleRate) };
        break;
    }
  }

  process(inputs: Float32Array[][]): boolean {
    const ch = inputs[0]?.[0];
    if (!ch) return true;
    // currentTime is the time of this block's first sample.
    const end = currentTime + (ch.length - 1) / sampleRate;
    for (const e of this.a.push(ch, end)) {
      if (e.type === 'noise') this.port.postMessage(e, [e.floor.buffer]);
      else this.port.postMessage(e);
    }
    if (this.debug && ++this.blocks % DEBUG_EVERY === 0) {
      const f = this.a.last;
      this.port.postMessage({
        type: 'frame',
        frame: { time: f.time, rmsDb: f.rmsDb, freq: f.freq, clarity: f.clarity, strength: f.strength.slice() },
      });
    }
    if (this.rec) {
      this.rec.chunks.push(ch.slice());
      this.rec.left -= ch.length;
      if (this.rec.left <= 0) {
        const total = this.rec.chunks.reduce((n, c) => n + c.length, 0);
        const samples = new Float32Array(total);
        let o = 0;
        for (const c of this.rec.chunks) {
          samples.set(c, o);
          o += c.length;
        }
        this.port.postMessage({ type: 'recording', samples, sampleRate }, [samples.buffer]);
        this.rec = null;
      }
    }
    return true;
  }
}

registerProcessor('note-detector', DetectorProcessor);
