/** A worker that ended before it answered, told as what it means for the money asked about. */
import { MayStillLand } from 'vaults-web-shared/hand-over.js';

import { BalanceRefused } from './balance-refused.js';
import { FeeRefused, said } from './fee-refused.js';
import { WalletWorkerGone } from './wallet-worker-client.js';

/** Of a transaction to be sent: gone before the yes, this wallet sent nothing; after it, it may have left. */
export const toldAsAFee = (cause: unknown): never => {
  if (!(cause instanceof WalletWorkerGone)) throw cause;
  const why = said(cause);
  throw cause.yesGiven
    ? new MayStillLand(why, { cause })
    : new FeeRefused(`${why}, so this wallet paid nothing and sent nothing`, why);
};

/** Of a deposit whose finished bytes never came: nobody holds them. */
export const toldAsADeposit = (cause: unknown): never => {
  if (!(cause instanceof WalletWorkerGone)) throw cause;
  throw new BalanceRefused(`${said(cause)}. Nothing has been paid.`);
};
