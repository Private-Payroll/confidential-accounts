/** The network fee of a finished transaction paid from the person's own DUST, and the transaction sent. */
import { toBase64 } from 'vaults-core/core/base64-bytes.js';
import { dustCoinsSpentBy } from 'vaults-core/midnight/fee-ceiling.js';
import { poolRefusalOf } from 'vaults-core/midnight/node-refusal.js';
import { type PoolRefusal, proofNotValid } from 'vaults-core/midnight/pool-refusal.js';
import { MayStillLand } from 'vaults-web-shared/hand-over.js';

import { carriedBy } from './carried.js';
import { said } from './fee-refused.js';
import type { AskedAbout, Ended, FeeAsks } from './own-wallet.js';
import { type OwnFeeDoors, type OwnFeeWay, paidFromOwnDust } from './paid-from-own-dust.js';
import { type ReadBesideASend, submittedAndSeen } from './submitted-and-seen.js';

/** What paying a fee asks of the wallet that runs. */
export interface OwnFeeWallet extends OwnFeeDoors, ReadBesideASend {
  readonly now?: () => number;
  /** Told of the node's refusal, with the DUST the fee spent. */
  readonly refused?: (refusal: PoolRefusal, dust: readonly bigint[]) => void;
}

/** @throws OwnFeeNotPaid when nothing was paid and nothing was sent, MayStillLand when nobody has said how it ended. */
export const ownFeePaidAndSent = (
  o: OwnFeeWallet,
  finished: string,
  mine: AskedAbout,
  { submit, ...asks }: Pick<FeeAsks, 'confirm' | 'stillWanted' | 'submit'> & Omit<OwnFeeWay<Ended>, 'now' | 'send'>
): Promise<Ended> =>
  paidFromOwnDust(o, finished, {
    ...asks,
    now: o.now ?? Date.now,
    send: async (facade, paid) => {
      const ended = await submittedAndSeen(
        o,
        mine,
        async () => {
          if (submit === undefined) return facade.submitTransaction(paid);
          const taken = await submit(toBase64(paid.serialize()));
          if (taken === 'taken') return undefined;
          return facade.submitTransaction(paid).catch((e: unknown) => {
            /*
             * Another copy may already be on its way, and it carries the same proof. Only a refusal of that proof
             * therefore rules out the other copy too.
             */
            const refusal = poolRefusalOf(e);
            throw taken.mayBeHeld && (refusal === null || !proofNotValid(refusal))
              ? new MayStillLand(said(e), { cause: e })
              : e;
          });
        },
        poolRefusalOf
      );
      if ('refusal' in ended) o.refused?.(ended.refusal, dustCoinsSpentBy(carriedBy(paid)));
      return ended;
    }
  });
