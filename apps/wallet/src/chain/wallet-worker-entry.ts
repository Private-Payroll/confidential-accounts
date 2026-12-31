/** The wallet's worker. The library reaches for Node's Buffer, which a worker lacks, so it is given one first. */
import { ensureBuffer } from 'midnight-identity/browser';

import { makeBrowserProvingService } from './proving.js';
import { startWalletWorker } from './wallet-worker.js';

ensureBuffer();
startWalletWorker(
  {
    postMessage: (word) => self.postMessage(word),
    addEventListener: (type, listener) => self.addEventListener(type, listener)
  },
  { proving: makeBrowserProvingService() }
);
