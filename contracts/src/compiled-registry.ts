/** The private registry's compiled contract, which asks for no witness, as Midnight.js deploys and calls take it. */
import { make, withVacantWitnesses } from '@midnightntwrk/compact-js/effect/CompiledContract';

import table from '../contract-table.json' with { type: 'json' };
import { Contract } from '../managed-registry/contract/index.js';

export const compiledRegistry = make<Contract>(table.registry.name, Contract).pipe(withVacantWitnesses);
