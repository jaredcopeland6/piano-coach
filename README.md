# Piano Coach

A personal piano practice web app: notes fall toward an on-screen keyboard,
and (from milestone 2) it listens to a real piano through the phone's
microphone and waits for you.

Live: https://jaredcopeland6.github.io/piano-coach/

## Status

- **M1 (done):** import MusicXML (.musicxml/.mxl) and MIDI (.mid), falling
  notes over a keyboard, piano playback, speed 25–100%, A–B measure loop,
  left/right/both hands, songs saved on the device.
- **M2 (done):** listens through the microphone (on the audio thread),
  microphone setup screen (room noise, tuning offset, sensitivity per octave,
  live view, test notes, WAV recording), WAIT mode (stops at each note until
  you play it; catches up if you play ahead; left hand plays along).
- **M3 (done):** chords and both hands in WAIT mode. A chord's notes can
  arrive in any order within a chosen spread (left hand then right is fine),
  and each note gets a tick as it's heard. Low notes can be "assumed".
  Recordings named after their notes (`C3+G3+E5__x.wav`) in
  `tests/fixtures/recorded/` become tests automatically.
- **M4 (done):** a mode picker with four modes. **Follow**: the song keeps
  moving at your tempo, learned from your playing, speeding up and slowing
  down with you and never running ahead. **Tempo**: fixed speed, count-in,
  visual metronome, each note scored hit/miss with timing, a score per loop
  pass, and automatic slowdown after a rough pass (back up after clean ones).
- **M5 (done):** digital pianos over MIDI (Chrome/Edge on a computer or
  Android; not iPhone), taking over from the mic automatically once allowed;
  progress per measure (solid / learning / trouble, tap to loop, "loop the
  trouble spot", summary in the song list); an "update available" banner;
  keyboard shortcuts (Space, ← →, L/B/R, Esc); and the optional sheet-music
  strip (OpenSheetMusicDisplay) with a cursor that follows repeats.
- **Song from a video (done, replaces the Basic Pitch stretch goal):** reads
  a "falling notes" tutorial video (e.g. an iPhone screen recording) on the
  device: finds the on-screen keyboard and names its keys from the black-key
  pattern, plays the video muted at double speed watching which keys light up
  (or, with no lit keys, which bars fall onto them), splits repeated notes at
  gaps between bars, tells the hands apart by note colour, guesses a tempo for
  the measure lines, and saves the notes as a song. The video isn't kept.
  Code in `src/video/`; tests draw a fake tutorial (`fakeTutorial.ts`).

Known limits: when two notes share almost all their overtones (an octave, or
a note and the 12th above), playing only the lower one can count both. A song
from a video has no sheet music, and its measures depend on the tempo guess.
In videos with only falling bars (no lit keys), a black key played at the same
moment as a white neighbour by the same hand can be missed.

## How listening works

`src/audio/dsp/analyzer.ts`. It doesn't try to transcribe everything; it
checks whether the notes it's waiting for were just played. For each key it
measures that key's overtones against the room's background noise, counts a
"strike" when they jump suddenly (so pedal-held notes don't count again),
and rejects the classic mistakes: the octave below, a neighbouring key, and
notes that are just overtones of other notes. Tests use synthetic piano
notes; recordings from the setup screen can be added as more tests.

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | Runs the app on this Mac, reachable from your phone on the same Wi-Fi |
| `npm test` | Runs the automated checks |
| `npm run build` | Builds the version that gets published |
| `npm run deploy` | Publishes: runs the checks, builds, and updates the live site (live about a minute later) |
| `git push` | Backs up the code to GitHub (doesn't change the live site) |

## Where things are

- `src/song/`: file readers (MusicXML, MIDI) → one note list
- `src/engine/`: the playhead (speed, loop) and the sound scheduler
- `src/audio/`: piano sound now; note detection from M2
- `src/ui/`: screens and the falling-notes drawing
- `tests/`: automated checks

Your songs live only in the browser's storage on the device you imported
them on. Never commit copyrighted score files to this public repo
(`my-songs/` is ignored by git if you want a local folder for them).

Piano sounds: Salamander Grand Piano samples by Alexander Holm (CC-BY 3.0),
via Tone.js.
