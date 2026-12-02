# Piano Coach

A personal piano practice web app: notes fall toward an on-screen keyboard,
and (from milestone 2) it listens to a real piano through the phone's
microphone and waits for you.

Live: https://jaredcopeland6.github.io/piano-coach/

## Status

- **M1 (done):** import MusicXML (.musicxml/.mxl) and MIDI (.mid), falling
  notes over a keyboard, piano playback, speed 25–100%, A–B measure loop,
  left/right/both hands, songs saved on the device.
- M2: microphone, calibration and debug view, WAIT mode (right hand).
- M3: chords and both hands. M4: FOLLOW mode. M5: MIDI keyboards, progress.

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
