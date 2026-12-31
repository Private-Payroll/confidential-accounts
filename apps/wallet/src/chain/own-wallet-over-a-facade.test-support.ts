/** The person's own wallet over one facade, paying and sending as the worker does, with nothing between the two sides. */
import { fromBase64 } from 'vaults-core/core/base64-bytes.js';
import { poolRefusalOf } from 'vaults-core/midnight/node-refusal.js';

import { heldAlone } from './coins-in-hand.js';
import { type BalanceDoors, payForTheDeposit } from './deposit-paid-here.js';
import { type LedgerForBalancing, readTheDeposit } from './deposit-read.js';
import { ownFeePaidAndSent, type OwnFeeWallet } from './own-fee-paid.js';
import type { OwnWalletDoors } from './own-wallet.js';
import type { DepositPayer } from './own-wallet-here.js';
import { submittedAndSeen } from './submitted-and-seen.js';

/** What a wallet that has read the chain, and whose coins nobody else holds, is not asked in a test. */
type LeftToTheTest = Pick<OwnFeeWallet, 'inHand' | 'untilRead'>;
const ITSELF: LeftToTheTest = { inHand: heldAlone, untilRead: async () => undefined };

/** What a test's own wallet is made of. */
export interface WalletInATest
  extends Omit<OwnFeeWallet, keyof LeftToTheTest>, Partial<LeftToTheTest>, Pick<OwnWalletDoors, 'ledger'> {
  /** The node alone; the facade sends where a test names none. */
  readonly node?: () => Promise<(paid: string) => Promise<unknown>>;
}

const theFacadeSends = async (o: WalletInATest) => {
  const facade = await o.facade();
  return (paid: string) => facade.submitTransaction(facade.adoptTransaction(fromBase64(paid), 'Finalized'));
};

export const ownWalletOverAFacade = (o: WalletInATest): OwnWalletDoors => ({
  ledger: o.ledger,
  ...(o.chain !== undefined && { chain: o.chain }),
  ...(o.pace !== undefined && { pace: o.pace }),
  fee: (finished, mine, { handedOver, notHandedOver, ...asks }) =>
    ownFeePaidAndSent({ ...ITSELF, ...o }, finished, mine, {
      ...asks,
      leave: async () => handedOver(),
      notLeft: async () => notHandedOver?.()
    }),
  node: async (mine, paid) => {
    const send = await (o.node === undefined ? theFacadeSends(o) : o.node());
    const bytes = await paid();
    return submittedAndSeen(o, mine, () => send(bytes), poolRefusalOf);
  }
});

/** What pays a deposit over that facade; `ended` hears whether its bytes were used. */
export const depositPayerOverAFacade = (
  o: Omit<BalanceDoors, keyof LeftToTheTest> & { readonly ledger: () => Promise<LedgerForBalancing> },
  ended: (used: boolean) => void = () => undefined
): DepositPayer => ({
  ledger: o.ledger,
  pay: async ({ transaction, vault, company }) => {
    const { tx, takes } = readTheDeposit(await o.ledger(), transaction, { vault, account: company });
    const { finished } = await payForTheDeposit({ ...ITSELF, ...o }, tx, takes);
    return { finished, end: ended };
  }
});
