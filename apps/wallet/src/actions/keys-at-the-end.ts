import type { Identity } from 'midnight-identity/keys/derivation';
import type { ActEnded, ActStop } from 'midnight-identity/profile/channel';
import {
  READER_KEYS_INTENT,
  type ReadKeysReleased,
  readReleasedReadKeys
} from 'midnight-identity/profile/read-keys-release';
import type { ActRequest } from 'midnight-identity/profile/request';

import type { Keyring } from '../../../../packages/web-shared/src/keyring-blob.js';
import { isPurpose } from '../../../../src/core/sealed-records.js';
import type { HeldHere } from '../keyring/held-keyring.js';
import { readFor } from '../keyring/read-for-the-page.js';

/**
 * What an action's end tells the page of the saved keys a step opened: their read as the action left them, with only the
 * action's own company's viewing key, so a page that acted with its keys closed opens that company with no other window.
 */
export const keysAtTheEnd = (
  opened: HeldHere | null,
  request: ActRequest,
  identity: Identity,
  ownOf: (k: Keyring) => string | null
): { keys?: NonNullable<ActEnded['keys']> } => {
  const h = opened;
  if (h === null || request.person === undefined) return {};
  try {
    const k = h.read();
    const own = ownOf(k);
    const served = own === null ? [] : (request.served ?? []).filter((s) => s.accountId === own);
    const read = readFor(identity, { requester: request.requester, person: request.person, served }, k, h);
    const viewing =
      own !== null && Object.prototype.hasOwnProperty.call(read.viewing, own) ? { [own]: read.viewing[own]! } : {};
    return { keys: Object.freeze({ ...read, viewing, resealed: null }) };
  } catch {
    /* Saved keys let go or unreadable at the end: the page is told nothing of them, and opens them with its wallet. */
    return {};
  }
};

/** The read keys an action's end hands the page: only a `reader-keys` action that ended done, in the one closed shape. */
export const readKeysAtTheEnd = (
  intent: string,
  why: ActStop | null,
  released: ReadKeysReleased | null
): { readKeys?: ReadKeysReleased } => {
  if (why !== null || released === null || intent !== READER_KEYS_INTENT) return {};
  const read = readReleasedReadKeys(released, isPurpose);
  return read === null ? {} : { readKeys: read };
};
