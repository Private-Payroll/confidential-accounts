import type { Identity } from 'midnight-identity';
import { createContext } from 'react';

import { savedMoney, startBalance, startDustBalance, startUnshieldedBalance } from './balance-engines.js';
import type { BalanceEngine, Side } from './balance-state.js';
import { turnNightIntoDust } from './night-into-dust.js';

/** What reads each of a wallet's three balances: on a person's press, and by itself for a wallet just brought back. */
export interface BalanceEngines {
  readonly shielded: BalanceEngine;
  readonly unshielded: BalanceEngine;
  readonly dust: BalanceEngine;
}

export const BalanceEnginesContext = createContext<BalanceEngines>({
  shielded: startBalance,
  unshielded: startUnshieldedBalance,
  dust: startDustBalance
});

/** What reads the figures an account's money was saved with, of both kinds. */
export const SavedFigureContext =
  createContext<
    (
      identity: Identity,
      account: number
    ) => Promise<{ readonly shielded: Side | null; readonly unshielded: Side | null } | null>
  >(savedMoney);

/** What turns a wallet's NIGHT into a source of DUST, on the person's press. */
export const NightIntoDustContext = createContext(turnNightIntoDust);
