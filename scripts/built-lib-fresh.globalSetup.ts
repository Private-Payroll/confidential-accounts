/** Refuses a test run on a stale built package, for each package the tests load built; the others they load from source. */
import { fileURLToPath } from 'node:url';

import { builtPackages, staleLibRefusal } from './built-lib-fresh.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

export default function setup(_project?: unknown, root: string = ROOT): void {
  const refusal = staleLibRefusal(
    root,
    builtPackages(root).filter((p) => !p.sourceNamed)
  );
  if (refusal !== null) throw new Error(refusal);
}
