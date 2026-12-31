import { createContext } from 'react';

import { savedPrivateFigure, startBalance, startDustBalance, startUnshieldedBalance } from './balance-engines.js';
import type { BalanceEngine } from './balance-state.js';
import { turnNightIntoDust } from './night-into-dust.js';

/** What reads each of a wallet's three balances. Nothing runs until a person presses "Check the balance". */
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

/** What reads the figure an account's private balance was saved with. */
export const SavedFigureContext = createContext(savedPrivateFigure);

/** What turns a wallet's NIGHT into a source of DUST, on the person's press. */
export const NightIntoDustContext = createContext(turnNightIntoDust);
