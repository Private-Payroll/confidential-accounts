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
    const profile = change(here.of === 'profile' ? here.profile : emptyProfile(at));
    return { put: [{ ...row, value: profile }], answer: profile };
  });
