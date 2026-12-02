import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DetectorEvent } from '../src/audio/NoteDetector';
import { MidiDetector } from '../src/audio/midiDetector';

/** A pretend MIDI keyboard plugged into a pretend browser. */
function fakeKeyboard() {
  const input = {
    id: 'kbd1',
    name: 'Digital Piano',
    state: 'connected',
    onmidimessage: null as null | ((m: { data: Uint8Array; timeStamp: number }) => void),
  };
  const access = { inputs: new Map([['kbd1', input]]), onstatechange: null };
  vi.stubGlobal('navigator', { ...navigator, requestMIDIAccess: () => Promise.resolve(access) });
  const send = (...bytes: number[]) => input.onmidimessage?.({ data: new Uint8Array(bytes), timeStamp: performance.now() });
  return { send, access, input };
}

afterEach(() => vi.unstubAllGlobals());

function setup() {
  const kb = fakeKeyboard();
  let clock = 100;
  const d = new MidiDetector(() => clock);
  const events: DetectorEvent[] = [];
  d.on((e) => events.push(e));
  return { kb, d, events, tick: (s: number) => (clock += s), matches: () => events.filter((e) => e.type === 'match') };
}

describe('MIDI keyboard input', () => {
  it('finds the keyboard and hears a key press', async () => {
    const { kb, d, matches } = setup();
    await d.start();
    expect(d.devices.map((x) => x.name)).toEqual(['Digital Piano']);
    d.expect({ id: 1, pitches: [60], since: 100 });
    kb.send(0x90, 60, 80); // note on, middle C
    expect(matches()).toHaveLength(1);
  });

  it('ignores key releases (note-off, and note-on with zero velocity)', async () => {
    const { kb, d, matches } = setup();
    await d.start();
    d.expect({ id: 1, pitches: [60], since: 100 });
    kb.send(0x80, 60, 0);
    kb.send(0x90, 60, 0);
    expect(matches()).toHaveLength(0);
  });

  it('works on any MIDI channel', async () => {
    const { kb, d, matches } = setup();
    await d.start();
    d.expect({ id: 1, pitches: [64], since: 100 });
    kb.send(0x93, 64, 70); // channel 4
    expect(matches()).toHaveLength(1);
  });

  it('a chord counts once all its keys are down, in any order', async () => {
    const { kb, d, matches, events, tick } = setup();
    await d.start();
    d.expect({ id: 1, pitches: [48, 64, 67], since: 100 });
    kb.send(0x90, 67, 80);
    tick(0.1);
    kb.send(0x90, 48, 80);
    expect(matches()).toHaveLength(0);
    expect(events.filter((e) => e.type === 'progress').at(-1)).toMatchObject({ got: expect.arrayContaining([48, 67]) });
    tick(0.1);
    kb.send(0x90, 64, 80);
    expect(matches()).toHaveLength(1);
  });

  it('a key pressed a moment before listening starts still counts, but only once', async () => {
    const { kb, d, matches, tick } = setup();
    await d.start();
    kb.send(0x90, 60, 80);
    tick(0.1);
    d.expect({ id: 1, pitches: [60], since: 100.1 });
    expect(matches()).toHaveLength(1);
    d.expect({ id: 2, pitches: [60], since: 100.1 }); // same note again: needs a new press
    expect(matches()).toHaveLength(1);
    kb.send(0x90, 60, 80);
    expect(matches()).toHaveLength(2);
  });

  it('says clearly when no keyboard is plugged in', async () => {
    vi.stubGlobal('navigator', { ...navigator, requestMIDIAccess: () => Promise.resolve({ inputs: new Map(), onstatechange: null }) });
    const d = new MidiDetector(() => 0);
    await expect(d.start()).rejects.toThrow(/No MIDI keyboard/);
  });

  it('says clearly when the browser has no MIDI (iPhone)', async () => {
    const nav = { ...navigator } as Record<string, unknown>;
    delete nav.requestMIDIAccess;
    vi.stubGlobal('navigator', nav);
    const d = new MidiDetector(() => 0);
    await expect(d.connect()).rejects.toThrow(/iPhone/);
  });
});
