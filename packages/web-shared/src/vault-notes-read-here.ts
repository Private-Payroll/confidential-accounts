/** The reads a vault's notes rebuild starts from: the nonce secrets, the coins kept here, the pool and the payment journal. */
import type { Hex } from 'vaults-core/core/crypto.js';
import { openNonceSecrets } from 'vaults-core/midnight/company-nonce-secret.js';
import { attemptsFromJournalVersions } from 'vaults-core/midnight/vault-journal.js';
import type { FiledPoolVersion, PassedOverVersion, SealedNotePool } from 'vaults-core/midnight/vault-pool.js';

import { nonceSecretOpenerOf } from './own-copy-opened.js';
import type { CoinKept } from './vault-coins-kept-here.js';
import type { RebuildDoors } from './vault-notes-here.js';
import { failedSaying } from './vault-records-filed-again-here.js';

export const coinWire = (c: { readonly nonce: string; readonly token: string; readonly value: bigint | string }) => ({
  nonce: String(c.nonce).toLowerCase(),
  token: c.token,
  value: String(c.value)
});

/** The vault's nonce secrets opened from the company's records, with the version read (0 for none); none, and said, when they cannot be. */
export async function nonceSecretsHere(
  doors: RebuildDoors,
  vault: Hex,
  said: string[]
): Promise<{ readonly secrets: string[]; readonly version: number }> {
  try {
    const filed = await doors.records('nonce-secret').get(vault);
    if (filed !== null)
      return {
        secrets: [...openNonceSecrets(filed, vault, nonceSecretOpenerOf(doors.me)).secrets],
        version: filed.version
      };
    said.push("the company's records hold no nonce secret for this vault");
  } catch (e) {
    said.push(`the vault's nonce secret was not read from the company's records: ${failedSaying(e)}`);
  }
  return { secrets: [], version: 0 };
}

/** The coins this device keeps for the vault; none, and said, when they cannot be read. */
export async function coinsKeptFor(doors: RebuildDoors, vault: Hex, said: string[]): Promise<readonly CoinKept[]> {
  let kept: readonly CoinKept[] = [];
  try {
    const here = await doors.kept?.coins(vault);
    kept = here?.coins ?? [];
    if (here !== undefined && here.unread > 0)
      said.push(`${here.unread} of the coins this device keeps for this vault could not be read`);
  } catch (e) {
    said.push(`the coins this device keeps for this vault were not read: ${failedSaying(e)}`);
  }
  return kept;
}

/** The vault's record of its notes as filed, or null, and said, when it cannot be read. */
export async function poolRecordHere(
  pool: SealedNotePool,
  vault: Hex,
  said: string[]
): Promise<Awaited<ReturnType<SealedNotePool['load']>> | null> {
  let loaded: Awaited<ReturnType<SealedNotePool['load']>> | null = null;
  try {
    loaded = await pool.load(vault);
  } catch (e) {
    said.push(`this vault's record of its notes was not read: ${failedSaying(e)}`);
  }
  return loaded;
}

/** The newest version of the vault's payment journal as the company's records hold it; none, and said, when it cannot be read. */
export async function newestPaymentJournalOf(
  doors: RebuildDoors,
  vault: Hex,
  said: string[]
): Promise<FiledPoolVersion[]> {
  try {
    const rec = await doors.records('payment-journal').get(vault);
    return rec === null ? [] : [{ version: rec.version, sealed: rec }];
  } catch (e) {
    said.push(`this vault's payment journal was not read: ${failedSaying(e)}`);
    return [];
  }
}

/** The attempts the vault's payment journal holds, read from the versions given; a version this signer cannot open is said. */
export function paymentsRead(
  doors: RebuildDoors,
  payments: readonly (FiledPoolVersion | PassedOverVersion)[],
  said: string[]
): ReturnType<typeof attemptsFromJournalVersions> {
  const read = attemptsFromJournalVersions({
    payments,
    opener: { id: doors.me.signerId, wrappingSecret: doors.me.wrappingSecret }
  });
  for (const u of read.unread) said.push(`version ${u.version} of this vault's payment journal: ${u.why}`);
  return read;
}
