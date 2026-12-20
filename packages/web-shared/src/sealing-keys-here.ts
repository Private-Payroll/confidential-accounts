/** Reads, on this device, the sealing key each seat published on the company's account, at the chain's one block. */
import type { Hex } from '../../../src/core/crypto.js';
import { publishedSealingKeyFrom, type SecretReader } from '../../../src/midnight/on-chain-seal.js';
import { READER_REFUSAL } from '../../../src/midnight/secret-readers.js';
import { refusedBeforeSending } from './hand-over.js';
import type { BuiltOnHereDoors } from './vault-doors.js';
import { chainAtOneBlockHere } from './vault-read-here.js';
import { VaultStartOwed } from './vault-start-stops.js';
import type { VaultBuilderClient } from './vault-worker-client.js';

export type SealingKeysDoors = Pick<BuiltOnHereDoors, 'account' | 'indexer'> & {
  readonly builder: Pick<VaultBuilderClient, 'chainAtOneBlock' | 'eventsOf' | 'createdBy' | 'sealingKeys'>;
};

/** The sealing key each seat published on the account, in the order asked; null for a seat with none the seal can use. */
async function publishedKeysHere(
  doors: SealingKeysDoors,
  vault: Hex,
  seats: readonly string[]
): Promise<(Uint8Array | null)[]> {
  const chain = await chainAtOneBlockHere(doors, vault);
  const keys = await doors.builder.sealingKeys(chain.accountState, seats);
  return seats.map((_, i) => publishedSealingKeyFrom(keys[i]));
}

/**
 * `publishedKeysHere` for `seats` read once however many vaults ask, at the first vault asked, since the keys are the
 * account's; a read that fails is tried again at the next vault, as that vault may not be at one block yet.
 */
export function publishedKeysOnce(
  doors: SealingKeysDoors,
  seats: readonly string[]
): (vault: Hex, asked: readonly string[]) => Promise<(Uint8Array | null)[]> {
  const all = seats.map((s) => s.toLowerCase());
  let read: Promise<(Uint8Array | null)[]> | null = null;
  return async (vault, asked) => {
    read ??= publishedKeysHere(doors, vault, all).catch((e: unknown) => {
      read = null;
      throw e;
    });
    const keys = await read;
    return asked.map((s) => keys[all.indexOf(s.toLowerCase())] ?? null);
  };
}

/**
 * The seats among `seats` that published a sealing key the seal can use, each with its key, in the order asked.
 * @throws VaultStartOwed naming the first seat with none, when `missing` is 'refuse'.
 */
export async function sealingKeysHere(
  doors: SealingKeysDoors,
  vault: Hex,
  seats: readonly string[],
  missing: 'pass-over' | 'refuse'
): Promise<SecretReader[]> {
  const keys = await publishedKeysHere(doors, vault, seats);
  return seats.flatMap((s, i) => {
    const seat = String(s).toLowerCase() as Hex;
    const sealingKey = keys[i] ?? null;
    if (sealingKey !== null) return [{ seat, sealingKey }];
    if (missing === 'pass-over') return [];
    throw refusedBeforeSending(
      new VaultStartOwed(
        vault,
        `the seat ${seat} has published no sealing key the seal can use on the company's account, so no copy of the ` +
          "vault's secret can be sealed to it. Nothing was sent. The seat publishes its key from its own wallet first.",
        READER_REFUSAL.keysNotGiven
      )
    );
  });
}
