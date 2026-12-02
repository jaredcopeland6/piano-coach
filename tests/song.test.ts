import { Midi } from '@tonejs/midi';
import { zipSync, strToU8 } from 'fflate';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseSongFile } from '../src/song/load';
import { musicXmlText, parseMusicXml, playingOrder } from '../src/song/musicxml';
import { buildSteps } from '../src/song/steps';
import { measureLabel, splitHands, type Song } from '../src/song/types';

const sample = readFileSync(resolve(__dirname, '../public/samples/ode-to-joy.musicxml'));

/** Minimal two-staff score: `rh`/`lh` are inner <note> XML per measure. */
function score(measures: { rh: string; lh?: string; extra?: string }[], divisions = 1) {
  const body = measures
    .map(
      (m, i) => `<measure number="${i + 1}">
      ${i === 0 ? `<attributes><divisions>${divisions}</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves></attributes>` : ''}
      ${m.extra ?? ''}
      ${m.rh}
      ${m.lh ? `<backup><duration>${4 * divisions}</duration></backup>${m.lh}` : ''}
    </measure>`,
    )
    .join('');
  return `<?xml version="1.0"?><score-partwise><part-list><score-part id="P1"/></part-list><part id="P1">${body}</part></score-partwise>`;
}
const n = (step: string, oct: number, dur: number, staff = 1, more = '') =>
  `<note>${more.includes('<chord/>') ? '<chord/>' : ''}<pitch><step>${step}</step><octave>${oct}</octave></pitch><duration>${dur}</duration><staff>${staff}</staff>${more.replace('<chord/>', '')}</note>`;

describe('MusicXML', () => {
  const song = parseMusicXml(musicXmlText(sample), 'ode-to-joy.musicxml');

  it('reads the title and tempo', () => {
    expect(song.title).toBe('Ode to Joy (practice sample)');
    expect(song.tempos).toEqual([{ beat: 0, bpm: 100 }]);
  });

  it('unrolls the repeat with 1st and 2nd endings into 8 measures', () => {
    expect(song.measures.map((m) => m.number)).toEqual(['1', '2', '3', '4', '1', '2', '3', '5']);
    expect(song.measures.map(measureLabel)[4]).toBe('1 (2nd)');
    expect(song.totalBeats).toBe(32);
    expect(song.measures[7].startBeat).toBe(28);
  });

  it('puts staff 1 in the right hand and staff 2 in the left', () => {
    expect(song.handSource).toBe('staff');
    const rh = song.notes.filter((x) => x.hand === 'R');
    const lh = song.notes.filter((x) => x.hand === 'L');
    expect(rh).toHaveLength(30); // 4+4+4+3 per pass, two passes
    expect(lh.every((x) => x.pitch < 60)).toBe(true);
    expect(rh[0]).toMatchObject({ pitch: 64, name: 'E4', startBeat: 0, durationBeats: 1, measure: 0 });
  });

  it('handles dotted notes and chords', () => {
    const m4 = song.notes.filter((x) => x.measure === 3 && x.hand === 'R');
    expect(m4.map((x) => [x.name, x.startBeat, x.durationBeats])).toEqual([
      ['E4', 12, 1.5],
      ['D4', 13.5, 0.5],
      ['D4', 14, 2],
    ]);
    const lastChord = song.notes.filter((x) => x.measure === 7 && x.hand === 'L' && x.startBeat === 30);
    expect(lastChord.map((x) => x.name)).toEqual(['C3', 'E3', 'G3']);
  });

  it('merges tied notes into one', () => {
    const s = parseMusicXml(
      score([
        { rh: n('C', 5, 2) + n('G', 4, 2, 1, '<tie type="start"/>') },
        { rh: n('G', 4, 1, 1, '<tie type="stop"/>') + n('A', 4, 3) },
      ]),
      't.xml',
    );
    expect(s.notes.map((x) => [x.name, x.startBeat, x.durationBeats])).toEqual([
      ['C5', 0, 2],
      ['G4', 2, 3],
      ['A4', 5, 3],
    ]);
  });

  it('skips grace notes and spells sharps and flats', () => {
    const s = parseMusicXml(
      score([
        {
          rh:
            '<note><grace/><pitch><step>D</step><octave>5</octave></pitch><staff>1</staff></note>' +
            '<note><pitch><step>F</step><alter>1</alter><octave>4</octave></pitch><duration>2</duration><staff>1</staff></note>' +
            '<note><pitch><step>B</step><alter>-1</alter><octave>3</octave></pitch><duration>2</duration><staff>1</staff></note>',
        },
      ]),
      't.xml',
    );
    expect(s.notes.map((x) => [x.name, x.pitch])).toEqual([
      ['F♯4', 66],
      ['B♭3', 58],
    ]);
  });

  it('keeps a short pickup measure short', () => {
    const s = parseMusicXml(score([{ rh: n('G', 4, 1) }, { rh: n('C', 5, 4) }]), 't.xml');
    expect(s.measures.map((m) => [m.startBeat, m.beats])).toEqual([
      [0, 1],
      [1, 4],
    ]);
  });

  it('opens compressed .mxl files', () => {
    const mxl = zipSync({
      'META-INF/container.xml': strToU8('<container><rootfiles><rootfile full-path="score.xml"/></rootfiles></container>'),
      'score.xml': new Uint8Array(sample),
    });
    expect(parseSongFile(mxl, 'ode.mxl').notes.length).toBe(song.notes.length);
  });

  it('rejects files that are not MusicXML', () => {
    expect(() => parseSongFile(strToU8('hello'), 'x.musicxml')).toThrow();
  });
});

describe('playing order', () => {
  const plain = {
    repeatStart: false, repeatEnd: false, repeatTimes: 2, endings: null as number[] | null,
    segno: false, coda: false, fine: false, daCapo: false, dalSegno: false, toCoda: false,
  };
  const M = (o: Partial<typeof plain> = {}) => ({ ...plain, ...o });

  it('plays a plain repeat twice', () => {
    expect(playingOrder([M(), M({ repeatStart: true }), M({ repeatEnd: true }), M()])).toEqual([0, 1, 2, 1, 2, 3]);
  });

  it('honours times="3"', () => {
    expect(playingOrder([M({ repeatEnd: true, repeatTimes: 3 })])).toEqual([0, 0, 0]);
  });

  it('handles D.C. al Fine', () => {
    expect(playingOrder([M(), M({ fine: true }), M(), M({ daCapo: true })])).toEqual([0, 1, 2, 3, 0, 1]);
  });

  it('handles D.S. al Coda', () => {
    expect(
      playingOrder([M(), M({ segno: true }), M({ toCoda: true }), M({ dalSegno: true }), M({ coda: true })]),
    ).toEqual([0, 1, 2, 3, 1, 2, 4]);
  });
});

describe('MIDI', () => {
  function midiFile(tracks: { name: string; notes: [number, number, number][] }[], bpm = 90) {
    const m = new Midi();
    m.header.setTempo(bpm);
    m.header.timeSignatures.push({ ticks: 0, timeSignature: [3, 4] });
    for (const t of tracks) {
      const tr = m.addTrack();
      tr.name = t.name;
      for (const [midi, beat, beats] of t.notes) {
        tr.addNote({ midi, ticks: beat * m.header.ppq, durationTicks: beats * m.header.ppq });
      }
    }
    return m.toArray();
  }

  it('assigns hands by track name', () => {
    const s = parseSongFile(
      midiFile([
        { name: 'Left Hand', notes: [[48, 0, 3]] },
        { name: 'Right Hand', notes: [[72, 0, 1], [74, 1, 1]] },
      ]),
      'x.mid',
    );
    expect(s.handSource).toBe('track');
    expect(s.notes.map((x) => [x.pitch, x.hand])).toEqual([
      [48, 'L'],
      [72, 'R'],
      [74, 'R'],
    ]);
    expect(Math.round(s.tempos[0].bpm)).toBe(90);
    expect(s.measures[0].beats).toBe(3);
  });

  it('assigns the higher unnamed track to the right hand', () => {
    const s = parseSongFile(
      midiFile([
        { name: '', notes: [[76, 0, 1]] },
        { name: '', notes: [[40, 0, 1]] },
      ]),
      'x.mid',
    );
    expect(s.notes.find((x) => x.pitch === 76)?.hand).toBe('R');
    expect(s.notes.find((x) => x.pitch === 40)?.hand).toBe('L');
  });

  it('splits a single track at middle C, and the split point can move', () => {
    const s = parseSongFile(midiFile([{ name: 'Piano', notes: [[59, 0, 1], [60, 0, 1], [64, 3, 1]] }]), 'x.mid');
    expect(s.handSource).toBe('split');
    expect(s.notes.map((x) => x.hand)).toEqual(['L', 'R', 'R']);
    expect(s.measures.map((m) => m.number)).toEqual(['1', '2']);
    const moved = splitHands({ ...s, id: 'x', addedAt: 0 } as Song, 62);
    expect(moved.notes.map((x) => x.hand)).toEqual(['L', 'L', 'R']);
  });
});

describe('steps', () => {
  it('groups chords and filters by hand', () => {
    const song = parseMusicXml(musicXmlText(sample), 'o.musicxml');
    const both = buildSteps(song.notes, ['L', 'R']);
    expect(both[0].notes.map((x) => x.name)).toEqual(['C3', 'E4']);
    const rh = buildSteps(song.notes, ['R']);
    expect(rh).toHaveLength(30);
    const lh = buildSteps(song.notes, ['L']);
    expect(lh[1].notes.map((x) => x.name)).toEqual(['E3', 'G3']);
  });
});
