/** The vault's record of notes opened and filed with the device signer's key, for the wallet's own steps: the page loads
 * none of this. */
import { openPool, SealedNotePool } from 'vaults-core/midnight/vault-pool.js';

import type { VaultRecordOpened } from './private-deposit-judged.js';
import type { PoolDoors } from './vault-doors.js';

/**
 * The vault's sealed pool as this signer's device opens and files it.
 * @param doors where the vault's records are kept, this device's signer and who the pool is sealed to
 * @returns the pool, opened with the device signer's key, which is made from the company's key
 */
export const poolOf = (doors: Pick<PoolDoors, 'records' | 'me' | 'signers'>): SealedNotePool =>
  new SealedNotePool(
    doors.records('pool'),
    { signerId: doors.me.signerId, wrappingSecret: doors.me.wrappingSecret },
    doors.signers
  );

/** The vault's record as a deposit is judged against it: its pool, and the coins any one version names. */
export const vaultRecordOpened = (doors: Pick<PoolDoors, 'records' | 'me' | 'signers'>): VaultRecordOpened => ({
  pool: poolOf(doors),
  namedIn: (sealed) => openPool(sealed, doors.me.signerId, doors.me.wrappingSecret, { record: 'pool' }).notes
});
