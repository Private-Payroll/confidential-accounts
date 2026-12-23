/** The company account's compiled contract with its witnesses, as Midnight.js deploys and calls take it. */
import { make, withWitnesses } from '@midnightntwrk/compact-js/effect/CompiledContract';

import table from '../contract-table.json' with { type: 'json' };
import { Contract } from '../managed/contract/index.js';
import { type AccountPrivateState, witnesses } from './witnesses.js';

export const compiledAccount = make<Contract<AccountPrivateState>>(table.account.name, Contract).pipe(
  withWitnesses(witnesses)
);
