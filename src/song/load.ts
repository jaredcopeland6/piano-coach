import { parseMidi } from './midi';
import { musicXmlText, parseMusicXml } from './musicxml';
import type { ParsedSong } from './types';

export const ACCEPTED_FILES = '.mid,.midi,.musicxml,.xml,.mxl';

/** Pick the right reader by file contents (falling back to the extension). */
export function parseSongFile(bytes: Uint8Array, fileName: string, splitPoint?: number): ParsedSong {
  const isMidi =
    (bytes[0] === 0x4d && bytes[1] === 0x54 && bytes[2] === 0x68 && bytes[3] === 0x64) || // "MThd"
    /\.midi?$/i.test(fileName);
  if (isMidi) return parseMidi(bytes, fileName, splitPoint);
  return parseMusicXml(musicXmlText(bytes), fileName, splitPoint);
}
