/** A transaction handed back to be submitted elsewhere: how long it may take to land, and how its fee booking is settled. */
import type { FeeSponsor } from 'vaults-core/midnight/ledger.js';

/** How long a handed-back transaction's booking waits, after its deadline, before the chain is asked again. */
const ASK_THE_CHAIN_AGAIN_MS = 30_000;

/** How far ahead a transaction handed back to be submitted elsewhere may land: whoever is handed it submits at once. */
export const HANDED_BACK_FOR_MS = 4 * 60_000;

// A handed-back booking is settled by the chain, never by the clock: released only when the fee payer's read says it can
// no longer land, dropped when it shows, so DUST a transaction may yet spend is never marked free.
export const settledByTheChain = (payer: FeeSponsor, finalised: unknown, deadline: Date): void => {
  const landed = payer.landed;
  if (landed === undefined) return;
  const ask = (wait: number): void => {
    const t = setTimeout(
      () => {
        void landed
          .call(payer, finalised, deadline)
          .catch(() => {
            /* a read that fails says nothing either way: asked again */
            return null;
          })
          .then(async (shown) => {
            if (shown === true) return;
            if (shown === false) {
              try {
                await payer.release(finalised);
                return;
              } catch {
                /* asked again below */
              }
            }
            ask(ASK_THE_CHAIN_AGAIN_MS);
          });
      },
      Math.max(0, wait)
    );
    t.unref?.();
  };
  ask(deadline.getTime() - Date.now());
};
