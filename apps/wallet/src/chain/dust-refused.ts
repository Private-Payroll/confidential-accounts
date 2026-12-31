/** What the node's refusals say of the DUST a wallet holds: whether no reading on will mend it, and it must be read again. */
import { DUST_DOUBLE_SPEND, DUST_SPEND_PROOF_REFUSED, type PoolRefusal } from 'vaults-core/midnight/pool-refusal.js';

/** A coin called spent, looked for again in this many passes and called spent once more, is one no pass will find. */
const PASSES_THAT_SHOULD_FIND_IT = 2;

/** One account's refusals, kept from one running wallet to the next, since each may last no longer than one press. */
export interface DustRefusals {
  /** One pass over the wallet's DUST ended. */
  passed(): void;
  /** Whether this refusal of a send that spent these coins, each by its nullifier, means the DUST must be read again. */
  refused(refusal: Pick<PoolRefusal, 'custom'>, dust: readonly bigint[]): boolean;
}

export function dustRefusals(): DustRefusals {
  let passes = 0;
  let proofRefused = false;
  const calledSpentAt = new Map<bigint, number>();
  return {
    passed: () => {
      passes += 1;
    },
    refused: ({ custom }, dust) => {
      if (custom === DUST_SPEND_PROOF_REFUSED) {
        /* A proof is refused for other causes too, so this sign counts once. */
        const first = !proofRefused;
        proofRefused = true;
        return first;
      }
      if (custom !== DUST_DOUBLE_SPEND) return false;
      const lost = dust.some((coin) => passes - (calledSpentAt.get(coin) ?? passes) >= PASSES_THAT_SHOULD_FIND_IT);
      if (lost) calledSpentAt.clear();
      else for (const coin of dust) if (!calledSpentAt.has(coin)) calledSpentAt.set(coin, passes);
      return lost;
    }
  };
}
