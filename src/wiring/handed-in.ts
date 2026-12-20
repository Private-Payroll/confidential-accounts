/**
 * Lets a test hand the server's entry point a boundary it built itself; a test refuses any shipped module that names
 * the setter, so a shipped build always resolves its own deployment.
 */
import type { DirectoryChainRead } from '../server/seat-directory-route.js';
import type { Wiring } from './selection.js';

/**
 * A boundary handed in by a test, with the server's read of a company's account on the chain when the test stands in
 * for the chain too: a simulated ledger has no account to read, so without it the server believes no seat.
 */
export interface HandedInWiring extends Wiring {
  readonly directoryChain?: DirectoryChainRead;
}

let handed: HandedInWiring | null = null;

/**
 * Hands a whole boundary to the entry point, for a test. Call it before the entry point is imported: the server builds
 * its store and services as it loads, so a later call arrives after everything that would use it.
 */
export function handInWiring(w: HandedInWiring): void {
  handed = w;
}

/** What was handed over, or `null` - which is every shipped build. */
export function handedInWiring(): HandedInWiring | null {
  return handed;
}

// There is no reset: the test runner isolates each file's modules, so nothing handed in reaches another file. Turning
// that isolation off would hand one file's boundary to the next file that loads the entry point.
