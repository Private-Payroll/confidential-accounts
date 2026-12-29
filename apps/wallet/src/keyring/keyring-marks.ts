/** The newest copy of each person's saved keys that this wallet has seen, so an older one is not taken for it. */
import type { Secret } from 'midnight-identity/keys/derivation';
import { type FoundRow, walletIdOf, WalletKinds } from 'midnight-identity/store';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import { isFields } from '../accounts/record-checks.js';
import { OLDER, SavedKeysRefused } from './held-keyring.js';

/** The highest count seen for a person and the hash of the sealed copy seen at it. */
export interface KeyringMark {
  readonly counter: number;
  readonly digest: string;
  /** Said of a copy sealed under the key no page has. It is never taken back. */
  readonly under?: 2;
}

/** Where the mark for each person is kept: this wallet's own store, or a stand-in a test hands in. */
export interface KeyringMarks {
  markOf(person: string): KeyringMark | null;
  /**
   * Keeps a mark that is higher than the one kept, and settles once it is kept.
   *
   * @throws SavedKeysRefused where a newer copy was seen meanwhile, or StorageError; nothing is kept then.
   */
  raise(person: string, mark: KeyringMark): Promise<void> | void;
}

/** The words for a mark that could not be read. They are said once, however an act ends: the mark is then kept anew. */
export const MARK_UNREAD = 'act.saved-keys.mark-unread';

const { marks } = WalletKinds;
const DIGEST = /^[0-9a-f]{64}$/u;
const isMark = (value: unknown): value is KeyringMark =>
  isFields(value) &&
  typeof value['counter'] === 'number' &&
  Number.isSafeInteger(value['counter']) &&
  value['counter'] >= 0 &&
  typeof value['digest'] === 'string' &&
  DIGEST.test(value['digest']) &&
  (value['under'] === undefined || value['under'] === 2);

const markIn = (row: FoundRow | undefined): KeyringMark | null =>
  row?.whole === true && isMark(row.value) ? row.value : null;
/** A row's own name is not readable, so it says inside its seal whose it is. */
const isOf = (person: string) => (row: FoundRow) => row.whole && isFields(row.value) && row.value['person'] === person;

/**
 * The marks kept for the wallet this secret opens.
 *
 * @param onUnread told when a mark was there and could not be read, so an older copy may have been taken for the newest.
 */
export function keyringMarksFor(secret: Secret, onUnread: () => void = () => undefined): KeyringMarks {
  const records = walletStore().of(walletIdOf(secret));
  return {
    markOf: (person) => {
      const rows = records.drawn(marks);
      if (rows === null) throw new Error('This wallet has not read which saved keys it opened last. Reload the page.');
      return markIn(rows.find(isOf(person)));
    },
    raise: async (person, mark) => {
      if (!isMark(mark))
        throw new Error('A mark of saved keys is a count from 0 and the hash of one sealed copy. Nothing was kept.');
      const { counter, digest, under } = mark;
      const row = { kind: marks, sub: [person] };
      const coming = { person, counter, digest, ...(under === undefined ? {} : { under }) };
      const unread = await records.change([row], ([found]) => {
        const here = markIn(found?.[0]);
        if (here !== null && (here.counter > counter || (here.counter === counter && here.digest !== digest)))
          throw new SavedKeysRefused('older-keys', OLDER);
        const value = here === null ? coming : marks.meet(here, coming);
        // Nothing is written that says nothing new, so a full browser still opens what it opened before.
        return { put: value === here ? [] : [{ ...row, value }], answer: here === null && found?.[0] !== undefined };
      });
      if (unread) onUnread();
    }
  };
}
