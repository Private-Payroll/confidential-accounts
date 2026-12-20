/** The suite's global setup that runs the ledger guard; `root` lets a test call this very function over a fixture tree. */
import { fileURLToPath } from 'node:url';

import { assertLedgerLimit } from './ledger-limit.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

export default function setup(_project?: unknown, root: string = ROOT): void {
  assertLedgerLimit(root);
}
