// "Play" by tapping the on-screen keyboard: for trying the practice modes
// without a piano, and for the automated tests.

import { KeyPressDetector } from './keyPressDetector';

export class TapDetector extends KeyPressDetector {
  constructor(now: () => number) {
    super('tap', now);
  }
}
