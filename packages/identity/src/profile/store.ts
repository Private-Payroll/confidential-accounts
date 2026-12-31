/** A wallet's profile in its own records: read whole, and changed on what is there now. */
import { StorageError } from '../store/database.js';
import { WalletKinds } from '../store/kinds.js';
import type { RecordsOfOne } from '../store/wallet-store.js';
import { emptyProfile, type Profile } from './model.js';
import { type Opened, openedFrom } from './seal.js';

const row = { kind: WalletKinds.profile };

/** Reads the profile; a store that refuses is an answer too, and never the same as none. */
export async function loadProfile(records: RecordsOfOne): Promise<Opened> {
  try {
    const [found = []] = await records.read([row]);
    return openedFrom(found[0]);
  } catch (cause) {
    if (cause instanceof StorageError) return { of: 'unopenable', code: cause.code };
    throw cause;
  }
}

/**
 * Removes a profile that cannot be read, so the next change begins an empty one. One that reads after all is left as it is.
 *
 * @throws StorageError with nothing removed, also `newer` for one that a later version wrote.
 */
export const startProfileAfresh = (records: RecordsOfOne): Promise<void> =>
  records.change([row], ([found = []]) => ({
    drop: openedFrom(found[0]).of === 'unopenable' ? [row] : [],
    answer: undefined
  }));

/**
 * Changes the profile as it is in the store, so two tabs that change it both keep their change, and answers it.
 *
 * @param change may be asked twice, and answers from what it is given alone.
 * @throws StorageError with nothing written, also over a profile that cannot be read; or what `change` threw.
 */
export const changeProfile = (
  records: RecordsOfOne,
  change: (now: Profile) => Profile,
  at: number = Date.now()
): Promise<Profile> =>
  records.change([row], ([found = []]) => {
    const here = openedFrom(found[0]);
    if (here.of === 'unopenable')
      throw new StorageError(here.code, 'The details kept cannot be read. Nothing was changed.');
    const now = here.of === 'profile' ? here.profile : emptyProfile(at);
    const profile = change(now);
    // Nothing new is no write, so a full disk is no reason to say that something was not kept.
    return { put: profile === now ? [] : [{ ...row, value: profile }], answer: profile };
  });
