/** Opens a vault's pool and settles which nonce secret is in force. */
import type { Hex } from 'vaults-core/core/crypto.js';
import {
  keepsEveryEpochOf,
  type NonceSecretOpener,
  type NonceSecretReader,
  openNonceSecrets,
  refileNonceSecret
} from 'vaults-core/midnight/company-nonce-secret.js';
import { SealedNotePool, type SealedPool } from 'vaults-core/midnight/vault-pool.js';

import { fileTheChainsSecretAsTheNewest, startVaultNonceSecretOnThisDevice } from './deposit-on-device.js';
import { nonceSecretOpenerOf } from './own-copy-opened.js';
import type { PoolDoors, VaultChainView } from './vault-doors.js';
import { theVaultReadForItsStart } from './vault-read-here.js';
import { VaultStartOwed } from './vault-start-stops.js';
import type { VaultBuilderClient } from './vault-worker-client.js';

/** Makes the records' newest nonce secret the one the vault's commitment names; a vault no filed version names is refused later. */
export async function theChainWins(
  doors: PoolDoors & { readonly builder: Pick<VaultBuilderClient, 'secretIsTheVaults'> },
  vault: Hex,
  state: string
): Promise<'the-newest' | 'filed-again' | 'none-names-it'> {
  return fileTheChainsSecretAsTheNewest({
    vault,
    me: doors.me,
    records: doors.records,
    secretIsTheVaults: (secret) => doors.builder.secretIsTheVaults({ vault, state, secret })
  });
}

/** The secret a run sets, its readers, the commitment it replaces (absent for a first secret) and the earlier secrets held. */
export interface RunSecret {
  readonly secret: Hex;
  readonly readers: readonly Hex[];
  readonly previous?: Hex;
  readonly earlier?: readonly Hex[];
}

/** The vault's nonce secret as this device holds it: made in this press, or read back from the company's records. */
export interface SecretReadBack {
  /** The secret deposits are made under now. */
  readonly secret: Hex;
  /** Every records key the version is wrapped to. */
  readonly readers: readonly Hex[];
  readonly epoch: number;
  /** The version filed, as this device made it or read it. */
  readonly filed: SealedPool;
  /** Made on this device in this press, so nothing but this device vouches for it; false when read back. */
  readonly madeHere: boolean;
}

export const openedHere = (
  doors: Pick<PoolDoors, 'me'>,
  vault: Hex,
  filed: SealedPool,
  madeHere: boolean
): SecretReadBack => {
  const opened = openNonceSecrets(filed, vault, nonceSecretOpenerOf(doors.me));
  return {
    secret: opened.secrets[opened.secrets.length - 1]! as Hex,
    readers: [...opened.readers] as Hex[],
    epoch: opened.epoch,
    filed,
    madeHere
  };
};

/** The newest secret a sealed record of this vault's secret opens to here, or none when it does not open. */
export const newestSecretIn = (doors: Pick<PoolDoors, 'me'>, vault: Hex, rec: SealedPool | null): Hex | null => {
  if (rec === null) return null;
  const opener = nonceSecretOpenerOf(doors.me);
  try {
    const opened = openNonceSecrets(rec, vault, opener);
    return opened.secrets[opened.secrets.length - 1]! as Hex;
  } catch {
    /* A record that does not open here names no secret: it is then neither filed again nor compared. */
    return null;
  }
};

/** Reads the nonce secret back from the records and opens it with this signer's key; use it only once the chain vouches for it. */
export async function readTheSecretBack(
  doors: Pick<PoolDoors, 'me' | 'records' | 'secretKeptHere'>,
  vault: Hex
): Promise<SecretReadBack> {
  const back = await doors.records('nonce-secret').get(vault);
  if (back === null) {
    throw new Error(
      "the company's records hold no nonce secret for this vault, so nothing is built from one. File it " +
        'first: creating the vault again does.'
    );
  }
  const read = openedHere(doors, vault, back, false);
  const { records: kept = [] } = (await doors.secretKeptHere?.held(vault)) ?? {};
  return kept.some((rec) => newestSecretIn(doors, vault, rec)?.toLowerCase() === read.secret.toLowerCase())
    ? { ...read, madeHere: true }
    : read;
}

/** A nonzero nonce commitment means a fresh secret could never be the vault's; a read without one says nothing. */
const theChainHoldsASecret = (view: VaultChainView): boolean =>
  typeof view.nonceCommitment === 'string' && /[1-9a-f]/iu.test(view.nonceCommitment);

const CHAIN_HOLDS_ANOTHER_SECRET =
  "the chain already holds a secret for this vault, and neither the company's records " +
  "nor this wallet hold one the chain shows, so no fresh secret was made: it could never be the vault's. Nothing was " +
  'filed.';
const FINISH_WHERE_IT_WAS_MADE = 'Finish setting it up on the device whose wallet made it, where that secret is kept.';
const ONE_CANNOT_BE_READ =
  'This wallet keeps a secret for this vault that it cannot read, and it may be that one. Another device whose ' +
  'wallet keeps it, or holds a copy of it on the chain, can finish setting the vault up.';

/** Whether the chain shows this secret; a secret that does not open, or a read that fails, is not the chain's. */
const theChainsOrNot = async (
  shows: (secret: Hex, state: string) => Promise<boolean>,
  secret: Hex | null,
  state: string
): Promise<boolean> =>
  secret !== null &&
  (await shows(secret, state).catch(() => {
    /* a read that fails is not the chain's: no secret is taken from it */ return false;
  }));

/** The kept record whose newest secret the chain shows, or none. */
const keptThatTheChainShows = async (
  doors: Pick<PoolDoors, 'me'>,
  vault: Hex,
  kept: readonly SealedPool[],
  shows: (secret: Hex, state: string) => Promise<boolean>,
  state: string
): Promise<SealedPool | null> => {
  for (const rec of kept) if (await theChainsOrNot(shows, newestSecretIn(doors, vault, rec), state)) return rec;
  return null;
};

/** Whether filing the kept record would drop a secret change the records hold: only the newest secret may differ. */
const behindTheFiled = (doors: Pick<PoolDoors, 'me'>, vault: Hex, kept: SealedPool, filed: SealedPool): boolean => {
  const opener = nonceSecretOpenerOf(doors.me);
  const k = openNonceSecrets(kept, vault, opener);
  let f: ReturnType<typeof openNonceSecrets>;
  try {
    f = openNonceSecrets(filed, vault, opener);
  } catch {
    /* A filed record this device cannot open names no secret change to keep: the chain's, kept here, is filed. */
    return false;
  }
  return !keepsEveryEpochOf(k, f);
};

/** Whether every reader of a kept record is still a seat the account holds now: never filed again to one who left. */
const everyReaderStays = async (
  readers: readonly Hex[],
  readersNow: () => Promise<readonly NonceSecretReader[]>
): Promise<boolean> => {
  const now = (await readersNow()).map((r) => r.seat.toLowerCase());
  return readers.every((k) => now.includes(k.toLowerCase()));
};

/**
 * A kept record as it is filed after the newest the records list: as it is when it was made as that next version (the
 * wallet's record of a vault's next secret), otherwise sealed again as the version after the newer of the two.
 */
const keptAsNext = async (
  store: ReturnType<PoolDoors['records']>,
  vault: Hex,
  rec: SealedPool,
  by: NonceSecretOpener
): Promise<SealedPool> => {
  const all = await store.versions(vault);
  const next = (all.length === 0 ? 0 : all[all.length - 1]!.version) + 1;
  const own = openNonceSecrets(rec, vault, by).version;
  return own === next ? rec : refileNonceSecret(rec, vault, by, Math.max(next, own + 1));
};

/**
 * Files the vault's note pool and nonce secret, each only if not already filed; `beforeFiling` may stop it by throwing.
 * A new secret is sealed to the seats `readersNow` reads from the wallet, and carries the account's `removals` count.
 */
export async function openCompanyVaultPool(
  doors: PoolDoors,
  vault: Hex,
  beforeFiling: (readers: readonly Hex[]) => Promise<void>,
  readersNow: () => Promise<readonly NonceSecretReader[]>,
  chainsSecret?: (secret: Hex, state: string) => Promise<boolean>,
  removals?: () => Promise<number>
): Promise<SecretReadBack> {
  doors.progress?.('opening the pool');
  const { view, refusal } = await theVaultReadForItsStart(doors, vault);

  if (!view.onChain || refusal !== null) {
    throw new Error(refusal ?? view.why ?? 'the chain does not show this vault yet, so its pool is not opened.');
  }
  const everCreated = new Set(view.everCreated ?? []);
  const pool = new SealedNotePool(
    doors.records('pool'),
    { signerId: doors.me.signerId, wrappingSecret: doors.me.wrappingSecret },
    doors.signers
  );

  const store = doors.records('nonce-secret');
  const filedNow = await store.get(vault);
  const secretOwed = filedNow === null;
  const { records: kept = [], unread = 0 } = (await doors.secretKeptHere?.held(vault)) ?? {};
  const chainHolds = theChainHoldsASecret(view);
  const theChains =
    chainHolds && chainsSecret !== undefined && view.state !== undefined
      ? await keptThatTheChainShows(doors, vault, kept, chainsSecret, view.state)
      : null;
  const keptIsTheChains = theChains !== null;
  if (chainHolds && !keptIsTheChains && secretOwed) {
    throw new VaultStartOwed(
      vault,
      `${CHAIN_HOLDS_ANOTHER_SECRET} ${unread > 0 ? ONE_CANNOT_BE_READ : FINISH_WHERE_IT_WAS_MADE}`
    );
  }
  const keptHere = theChains ?? (secretOwed && !chainHolds ? (kept[0] ?? null) : null);
  const counted = secretOwed && keptHere === null && removals !== undefined ? await removals() : 0;
  const readers = secretOwed && keptHere === null ? await readersNow() : [];
  if (secretOwed && keptHere === null) await beforeFiling(readers.map((r) => r.seat));
  if ((await doors.records('pool').get(vault)) === null) {
    if ((view.notes ?? []).length > 0 || everCreated.size > 0) {
      throw new Error(
        'the chain has already put money in this vault and it has no pool, so a new empty pool ' +
          "would record nothing of it. Nothing is filed; rebuild the pool from the company's records instead."
      );
    }
    await pool.create(vault, { notes: [] });
  }
  if (keptHere !== null) {
    const opened = openedHere(doors, vault, keptHere, true);
    if (filedNow === null) {
      await store.put(vault, keptHere);
    } else if (
      newestSecretIn(doors, vault, filedNow)?.toLowerCase() !== opened.secret.toLowerCase() &&
      !behindTheFiled(doors, vault, keptHere, filedNow) &&
      (await everyReaderStays(opened.readers, readersNow))
    ) {
      await store.put(vault, await keptAsNext(store, vault, keptHere, nonceSecretOpenerOf(doors.me)));
    }
    return opened;
  }
  if (secretOwed) {
    const made = await startVaultNonceSecretOnThisDevice(vault, readers, doors.records, everCreated, counted);
    return openedHere(doors, vault, made, true);
  }
  doors.progress?.('reading the secret back');
  return readTheSecretBack(doors, vault);
}
