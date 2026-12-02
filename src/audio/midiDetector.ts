// A digital piano / MIDI keyboard, through the Web MIDI API. Exact and
// instant, so no tuning or thresholds. Works in Chrome and Edge on a Mac, PC
// or Android; NOT in any iPhone or iPad browser (Apple doesn't offer Web MIDI).

import { KeyPressDetector } from './keyPressDetector';

export interface MidiDevice {
  id: string;
  name: string;
}

export function midiSupported(): boolean {
  return typeof navigator !== 'undefined' && 'requestMIDIAccess' in navigator;
}

export class MidiDetector extends KeyPressDetector {
  private access: MIDIAccess | null = null;
  devices: MidiDevice[] = [];
  /** Called when keyboards are plugged in or out. */
  onDevices: ((d: MidiDevice[]) => void) | null = null;

  constructor(now: () => number) {
    super('midi', now);
  }

  /** Ask for MIDI access (the browser may ask permission) and list keyboards. */
  async connect(): Promise<MidiDevice[]> {
    if (!midiSupported()) {
      throw new Error("This browser can't use MIDI keyboards (no iPhone or iPad browser can). Try Chrome on a computer or Android.");
    }
    if (!this.access) {
      try {
        this.access = await navigator.requestMIDIAccess();
      } catch {
        throw new Error('MIDI access was refused. Allow it in the browser’s site settings and try again.');
      }
      this.access.onstatechange = () => this.attach();
    }
    this.attach();
    return this.devices;
  }

  override async start() {
    await this.connect();
    if (!this.devices.length) throw new Error('No MIDI keyboard found. Plug it in (USB or Bluetooth MIDI) and try again.');
    await super.start();
  }

  private attach() {
    if (!this.access) return;
    this.devices = [];
    this.access.inputs.forEach((input) => {
      if (input.state === 'disconnected') return;
      this.devices.push({ id: input.id, name: input.name || 'MIDI keyboard' });
      input.onmidimessage = (m) => this.onMessage(m);
    });
    this.onDevices?.(this.devices);
  }

  private onMessage(m: MIDIMessageEvent) {
    const d = m.data;
    if (!d || d.length < 3) return;
    const kind = d[0] & 0xf0;
    if (kind !== 0x90 || d[2] === 0) return; // only key-down (note-on with velocity)
    // The event's own timestamp is more exact than "now".
    const ageSec = Math.max(0, (performance.now() - m.timeStamp) / 1000);
    this.press(d[1], this.now() - ageSec);
  }
}
