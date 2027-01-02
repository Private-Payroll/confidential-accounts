/** Says what it means for the money when the worker ended before it answered. */
import { MayStillLand } from 'vaults-web-shared/hand-over.js';

import { BalanceRefused } from './balance-refused.js';
import { FeeRefused, said } from './fee-refused.js';
import { WalletWorkerGone } from './wallet-worker-client.js';

/**
 * For a transaction to be sent: if the worker ended before the person's yes, this wallet sent nothing. If it ended
 * after the yes, the transaction may have left.
 */
export const toldAsAFee = (cause: unknown): never => {
  if (!(cause instanceof WalletWorkerGone)) throw cause;
  const why = said(cause);
  throw cause.yesGiven
    ? new MayStillLand(why, { cause })
    : new FeeRefused(`${why}, so this wallet paid nothing and sent nothing`, why);
};

/** For a deposit whose finished bytes never came back: nobody holds them, so nothing was paid. */
export const toldAsADeposit = (cause: unknown): never => {
  if (!(cause instanceof WalletWorkerGone)) throw cause;
  throw new BalanceRefused(`${said(cause)}. Nothing has been paid.`);
};
