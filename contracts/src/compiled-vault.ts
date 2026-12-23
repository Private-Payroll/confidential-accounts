/** The vault's compiled contract, as Midnight.js deploys and calls take it. */
import { make, withWitnesses } from '@midnightntwrk/compact-js/effect/CompiledContract';

import table from '../contract-table.json' with { type: 'json' };
import { Contract, type Witnesses } from '../managed-vault/contract/index.js';

/**
 * The compiled vault with the witnesses a payment out answers with.
 *
 * @param witnesses answers for the notes and the nonce secret that one payment spends
 */
export const compiledVaultWith = (witnesses: Witnesses<unknown>) =>
  make<Contract<unknown>>(table.vault.name, Contract).pipe(withWitnesses(witnesses));

const neverAsked = (what: string) => (): never => {
  throw new Error(`a vault transaction that pays nobody out ${what}.`);
};

/** The compiled vault for every transaction but a payment out: one that asks for a note or a nonce secret is refused. */
export const compiledVault = compiledVaultWith({
  noteToSpend: neverAsked('spends no note'),
  nonceSecret: neverAsked('reads no nonce secret')
});
