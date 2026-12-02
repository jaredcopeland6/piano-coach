// Writes public/samples/ode-to-joy.musicxml: Beethoven's melody (public
// domain) with a simple left hand. Written as 5 measures with a repeat and
// 1st/2nd endings, so it also exercises the repeat-unrolling code
// (it plays as 8 measures).
//
// Run: node scripts/make-sample.mjs

import { writeFileSync } from 'node:fs';

const DIV = 2; // divisions per quarter: eighth = 1
const DUR = { q: 2, 'q.': 3, e: 1, h: 4, w: 8 };
const TYPE = { q: 'quarter', 'q.': 'quarter', e: 'eighth', h: 'half', w: 'whole' };

function note(spec, staff, chord = false) {
  const [p, len] = spec.split(':');
  const m = p.match(/^([A-G])(#|b)?(\d)$/);
  const alter = m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0;
  return `      <note>${chord ? '<chord/>' : ''}
        <pitch><step>${m[1]}</step>${alter ? `<alter>${alter}</alter>` : ''}<octave>${m[3]}</octave></pitch>
        <duration>${DUR[len]}</duration><voice>${staff === 1 ? 1 : 5}</voice><type>${TYPE[len]}</type>${len.endsWith('.') ? '<dot/>' : ''}
        <staff>${staff}</staff>
      </note>`;
}

function voice(items, staff) {
  // items: "E4:q" or chord "C3+E3+G3:h"
  return items
    .map((it) => {
      const [ps, len] = it.split(':');
      return ps
        .split('+')
        .map((p, i) => note(`${p}:${len}`, staff, i > 0))
        .join('\n');
    })
    .join('\n');
}

const measures = [
  { rh: ['E4:q', 'E4:q', 'F4:q', 'G4:q'], lh: ['C3:h', 'E3+G3:h'] },
  { rh: ['G4:q', 'F4:q', 'E4:q', 'D4:q'], lh: ['G2:h', 'B2+F3:h'] },
  { rh: ['C4:q', 'C4:q', 'D4:q', 'E4:q'], lh: ['C3:h', 'E3+G3:h'] },
  { rh: ['E4:q.', 'D4:e', 'D4:h'], lh: ['G2:h', 'B2+D3:h'], ending: 1, repeatEnd: true },
  { rh: ['D4:q.', 'C4:e', 'C4:h'], lh: ['G2:h', 'C3+E3+G3:h'], ending: 2, final: true },
];

const body = measures
  .map((m, i) => {
    const parts = [`    <measure number="${i + 1}">`];
    if (i === 0) {
      parts.push(`      <attributes>
        <divisions>${DIV}</divisions>
        <key><fifths>0</fifths></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <staves>2</staves>
        <clef number="1"><sign>G</sign><line>2</line></clef>
        <clef number="2"><sign>F</sign><line>4</line></clef>
      </attributes>
      <direction placement="above">
        <direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>100</per-minute></metronome></direction-type>
        <sound tempo="100"/>
      </direction>`);
      parts.push(`      <barline location="left"><repeat direction="forward"/></barline>`);
    }
    if (m.ending) {
      parts.push(`      <barline location="left"><ending number="${m.ending}" type="start"/></barline>`);
    }
    parts.push(voice(m.rh, 1));
    parts.push(`      <backup><duration>8</duration></backup>`);
    parts.push(voice(m.lh, 2));
    if (m.repeatEnd) {
      parts.push(`      <barline location="right"><bar-style>light-heavy</bar-style><ending number="${m.ending}" type="stop"/><repeat direction="backward"/></barline>`);
    } else if (m.ending) {
      parts.push(`      <barline location="right"><bar-style>light-heavy</bar-style><ending number="${m.ending}" type="discontinue"/></barline>`);
    }
    parts.push('    </measure>');
    return parts.join('\n');
  })
  .join('\n');

const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">
<score-partwise version="4.0">
  <work><work-title>Ode to Joy (practice sample)</work-title></work>
  <identification><creator type="composer">Ludwig van Beethoven</creator></identification>
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1">
${body}
  </part>
</score-partwise>
`;

writeFileSync(new URL('../public/samples/ode-to-joy.musicxml', import.meta.url), xml);
console.log('wrote public/samples/ode-to-joy.musicxml');
