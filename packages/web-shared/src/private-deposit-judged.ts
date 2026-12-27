/** Where a private deposit's coin stands, judged from the chain and the vault's record as its caller opens it: no key is
 * read here, so the page's check and the wallet's settling share this one judge. */
import { bare, type Hex } from 'vaults-core/core/crypto.js';
import type { openPool, SealedNotePool } from 'vaults-core/midnight/vault-pool.js';

import type { DepositSettlingDoors } from './private-deposit-settled.js';
import type { VaultChainView } from './vault-doors.js';

/** The vault's record of notes, opened by whoever asks with the key they hold. */
export interface VaultRecordOpened {
  readonly pool: Pick<SealedNotePool, 'load'>;
  /** The coins one sealed version names; throws for a version this signer cannot open. */
  readonly namedIn: (sealed: Parameters<typeof openPool>[0]) => readonly { readonly nonce: string }[];
}

/** The coins one version of the vault's record names; none for a version this signer cannot open. */
const noncesIn = (record: VaultRecordOpened, sealed: Parameters<VaultRecordOpened['namedIn']>[0]): string[] => {
  try {
    return record.namedIn(sealed).map((n) => n.nonce.toLowerCase());
  } catch {
    /* A version sealed before this signer joined, or after it left, names nothing it can read. */
    return [];
  }
};

/**
 * Where a deposit's coin stands as the chain and the vault's record show it: recorded, held, spent, made but never
 * named, or unseen. The one judge of whether a private deposit landed; it files nothing.
 */
export async function depositAsTheChainShows(
  doors: Pick<DepositSettlingDoors, 'builder' | 'records'>,
  vault: Hex,
  coin: { readonly nonce: string; readonly token: string; readonly value: string },
  view: VaultChainView,
  record: VaultRecordOpened
): Promise<{ readonly is: 'recorded' | 'held' | 'spent' | 'made-unnamed' | 'unseen'; readonly output: string }> {
  const { output, held } = await doors.builder.commitments({
    vault,
    coin: coin as { nonce: Hex; token: Hex; value: string }
  });
  const made = (view.everCreated ?? []).some((c) => bare(c) === bare(output));
  const nonce = coin.nonce.toLowerCase();
  if (made && (await record.pool.load(vault)).notes.some((n) => n.nonce.toLowerCase() === nonce))
    return { is: 'recorded', output };
  if ((view.notes ?? []).some((n) => n.toLowerCase() === held.toLowerCase())) return { is: 'held', output };
  if (!made) return { is: 'unseen', output };
  for (const v of await doors.records('pool').versions(vault)) {
    if (v.neverEntered !== true && noncesIn(record, v.sealed).includes(nonce)) return { is: 'spent', output };
  }
  return { is: 'made-unnamed', output };
}
