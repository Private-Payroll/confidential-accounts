/** The open wallet's own details, changed as they are in the store, for a screen that shows them. */
import type { Profile } from 'midnight-identity/profile/model';
import { changeProfile } from 'midnight-identity/profile/store';
import { StorageError } from 'midnight-identity/store';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

/** The details after a change, and why they could not be saved, or null when they were. */
export interface ProfileKept {
  readonly profile: Profile;
  readonly failed: StorageError | null;
}

/**
 * Changes the details of a wallet. Where they cannot be saved the change is answered all the same, made on what the screen
 * shows, so the person can go on and is told.
 *
 * @throws what `change` threw.
 */
export async function profileChanged(
  walletId: string,
  shown: Profile,
  change: (now: Profile) => Profile
): Promise<ProfileKept> {
  try {
    return { profile: await changeProfile(walletStore().of(walletId), change), failed: null };
  } catch (failed) {
    if (failed instanceof StorageError) return { profile: change(shown), failed };
    throw failed;
  }
}
