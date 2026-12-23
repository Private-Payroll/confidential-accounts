import type { SealedAccount } from 'vaults-core/core/types.js';

import type { OwedDirectoryEntry, PendingSeat } from './keyring-blob.js';
import { seatToPromote } from './seat-repair.js';

/** This tab writes no saved keys: they are sealed under a key only the person's wallet holds, and only the wallet
 * changes them. Each function below refuses at once, reading and writing nothing. */
const THIS_TAB_WRITES_NO_SAVED_KEYS =
  'this page no longer writes your saved keys: only your wallet changes them, in an ' +
  'action it runs. Nothing was written.';
export const writesNoSavedKeys = async (): Promise<never> => {
  throw new Error(THIS_TAB_WRITES_NO_SAVED_KEYS);
};

/** Kept a signed directory entry owed in the saved keys. Refuses: see `writesNoSavedKeys`. */
export async function oweDirectoryEntry(
  _accountId: string,
  _owed: Omit<OwedDirectoryEntry, 'opening' | 'invited'>
): Promise<void> {
  await writesNoSavedKeys();
}

/** The seats sealed and not promoted, for one account: none, since a seat's secrets are not on this page. */
export const pendingSeatsFor = (_accountId: string): PendingSeat[] => [];

/** Finished a seat published and not finished: there is none on this page, so it finishes nothing. */
export async function finishPendingSeat(accountId: string, sealed: SealedAccount): Promise<boolean> {
  return Boolean(seatToPromote(pendingSeatsFor(accountId), sealed));
}
