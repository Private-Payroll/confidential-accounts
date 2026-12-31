/** The open wallet's own details, changed as they are in the store, for a screen that shows them. */
import { emptyProfile, type Profile } from 'midnight-identity/profile/model';
import type { Opened } from 'midnight-identity/profile/seal';
import { changeProfile, loadProfile, startProfileAfresh } from 'midnight-identity/profile/store';
import { StorageError } from 'midnight-identity/store';
import { useCallback, useEffect, useState } from 'react';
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

/** The details of the open wallet as a screen shows them, empty where they cannot be read; `opened` says which it is. */
export function useProfileHere(walletId: string, now: () => number) {
  const [opened, setOpened] = useState<Opened | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [startedAfresh, setStartedAfresh] = useState(false);
  const show = useCallback(
    (found: Opened): void => {
      setOpened(found);
      setProfile(found.of === 'profile' ? found.profile : emptyProfile(now()));
    },
    [now]
  );
  useEffect(() => {
    let alive = true;
    void loadProfile(walletStore().of(walletId)).then((found) => {
      if (alive) show(found);
    });
    return () => {
      alive = false;
    };
  }, [walletId, show]);
  /** Deletes details that cannot be read, on the person's yes. @throws StorageError with nothing deleted */
  const startAfresh = useCallback(async (): Promise<void> => {
    const records = walletStore().of(walletId);
    await startProfileAfresh(records);
    const found = await loadProfile(records);
    setStartedAfresh(true);
    show(found);
  }, [walletId, show]);
  return { opened, profile, setProfile, startedAfresh, startAfresh };
}
