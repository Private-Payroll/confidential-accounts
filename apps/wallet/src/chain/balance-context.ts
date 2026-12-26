import { createContext } from 'react';

import type { BalanceEngine } from './balance.js';
import { startBalance } from './balance.js';
import { startDustBalance } from './dust.js';
import { turnNightIntoDust } from './dust-registered.js';
import { startUnshieldedBalance } from './unshielded.js';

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

/** What turns a wallet's NIGHT into a source of DUST, on the person's press. */
export const NightIntoDustContext = createContext(turnNightIntoDust);
