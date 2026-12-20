/** Whether the secret a vault takes deposits under must change: what the chain alone says (a removal since it was set,
 * a seat with a sealing key and no copy of it), and what the device's opened record adds. */
import { type Hex, HEX64 } from '../../../src/core/crypto.js';
import { type OpenedNonceSecrets, secretBehindTheChain } from '../../../src/midnight/company-nonce-secret.js';
import type { VaultBuilderClient } from './vault-worker-client.js';

const lower = (x: string): Hex => String(x).toLowerCase() as Hex;

/** Why the chain alone says the vault's secret must change: a removal since it was set, or a seat with a sealing key
 * that holds no copy of it on the chain. */
export const OWED_ON_THE_CHAIN = { removed: 'removed-since-it-was-set', uncopied: 'a-seat-holds-no-copy' } as const;

/** One of the reasons the chain alone gives. */
export type OwedOnTheChain = (typeof OWED_ON_THE_CHAIN)[keyof typeof OWED_ON_THE_CHAIN];

/** Why the vault's secret may not be used as it is: a reason the chain gives, or its record behind the chain's count. */
type SecretMustChange = { readonly why: OwedOnTheChain } | { readonly why: 'behind-the-chain' };

interface ChainRead {
  readonly chainRemovals: number;
  readonly set: () => Promise<number>;
  readonly uncopied: () => Promise<readonly string[]>;
}

const owedGiven = async (
  removed: boolean,
  uncopied: ChainRead['uncopied']
): Promise<{ readonly why: OwedOnTheChain } | null> => {
  if (removed) return { why: OWED_ON_THE_CHAIN.removed };
  return (await uncopied()).length > 0 ? { why: OWED_ON_THE_CHAIN.uncopied } : null;
};

/** Why the chain alone says the vault's secret must change, or null; a reader who opens no record judges by this. */
export async function secretOwedOnTheChain(input: ChainRead): Promise<{ readonly why: OwedOnTheChain } | null> {
  return owedGiven(await removedSinceSet(input.chainRemovals, input.set), input.uncopied);
}

/** Why the vault's secret must change before it is used again, or null: after a removal, behind the chain's count, or
 * for a seat with a sealing key and no copy on the chain (`uncopied`, read last). */
export async function secretMustChange(
  input: ChainRead & { readonly opened: Pick<OpenedNonceSecrets, 'removals'> }
): Promise<SecretMustChange | null> {
  const removed = await removedSinceSet(input.chainRemovals, input.set);
  if (!removed && secretBehindTheChain(input.opened, input.chainRemovals)) return { why: 'behind-the-chain' };
  return owedGiven(removed, input.uncopied);
}

/**
 * The readers the chain holds no copy of the vault's current secret for, in their order.
 * @param copyOf the vault worker's read of one reader's copy at `state`
 */
export async function seatsWithNoCopyOnTheChain(
  copyOf: NonNullable<VaultBuilderClient['ownChainCopy']>,
  vault: Hex,
  state: string,
  readers: readonly Hex[]
): Promise<readonly Hex[]> {
  const copies = await Promise.all(readers.map((reader) => copyOf({ vault, state, reader, of: 'copies-written' })));
  return readers.filter((_, i) => copies[i]!.parts === null);
}

/** Whether the chain has counted a removal since the vault's secret was set, so a signer who left may hold it; `set`
 * is read only once the chain has counted any, since it asks the chain's history. */
export async function removedSinceSet(chainRemovals: number, set: () => Promise<number>): Promise<boolean> {
  return chainRemovals > 0 && chainRemovals > (await set());
}

/** The account's removal count before each vault's secret was set, by indexer, vault and commitment: it never changes. */
const setPoints = new Map<string, number>();

/** The account's removal count before the chain set the vault's secret `commitment`, read by this device's worker at
 * the wallet's indexer once per secret; a refusal is never kept. */
export async function whenTheSecretWasSetHere(
  doors: {
    readonly builder: Pick<VaultBuilderClient, 'secretSetAt'>;
    readonly account: string;
    readonly indexer: () => Promise<{ readonly indexerUri: string; readonly indexerWsUri: string } | null>;
  },
  vault: Hex,
  commitment: Hex
): Promise<number> {
  if (doors.builder.secretSetAt === undefined)
    throw new Error(
      "this page cannot read when the vault's secret was set on the chain. Reload it to get the current version."
    );
  if (!HEX64.test(lower(commitment)) || /^0+$/u.test(commitment))
    throw new Error("the chain names no secret for this vault, so nothing was done. Start the vault's secret first.");
  const indexer = await doors.indexer();
  if (indexer === null)
    throw new Error("your wallet names no indexer, so when the vault's secret was set was not read. Nothing was done.");
  const key = `${indexer.indexerUri}|${lower(vault)}|${lower(commitment)}`;
  const known = setPoints.get(key);
  if (known !== undefined) return known;
  const set = await doors.builder.secretSetAt({
    vault,
    account: lower(doors.account),
    commitment: lower(commitment),
    indexer: { indexerUri: indexer.indexerUri, indexerWsUri: indexer.indexerWsUri }
  });
  setPoints.set(key, set);
  return set;
}
