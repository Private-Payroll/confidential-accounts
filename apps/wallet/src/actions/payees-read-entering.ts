/** The company's people or vendors read by an act, each version whose entry was lost entered first as its filer signed it. */
import { recordEnteredHere } from 'vaults-web-shared/carried-entries-entered.js';

import type { CompanyReach } from './company-reach.js';
import { ActionStopped } from './run.js';

/**
 * `read`, and where it does not believe somebody, `read` once more after the entries their records carry are entered:
 * any seat may enter those, since each is its own filer's signature, and the second read judges them as any other.
 */
export async function readEnteringTheirs<T extends { readonly notBelieved: readonly string[] }>(
  r: Pick<CompanyReach, 'accountId' | 'stepView'>,
  kind: 'person' | 'vendor',
  read: () => Promise<T>
): Promise<T> {
  const first = await read();
  let entered = 0;
  for (const id of first.notBelieved) {
    try {
      entered += (await recordEnteredHere({ accountId: r.accountId, view: r.stepView.current() }, kind, id)).entered;
    } catch (e) {
      if (e instanceof ActionStopped) throw e;
      /* One whose versions could not be read stays not believed, as the first read says. */
    }
  }
  return entered === 0 ? first : read();
}
