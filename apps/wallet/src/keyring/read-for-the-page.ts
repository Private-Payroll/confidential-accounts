/* What a page is given of the person's saved keys: nothing secret of the keys, only public halves, believed viewing
 * keys, vaults' secrets and pay keys opened from copies asked, the parts that open nothing, a public name and what did not read. */
import type { Identity } from 'midnight-identity/keys/derivation';
import type { KeyringRequest } from 'midnight-identity/profile/request';
import { keyringHolderFor, type KeysRead, MOST_UNREAD_NAMED, unreadNameFor } from 'midnight-identity/profile/unlock';
import type { Hex } from 'vaults-core/core/crypto.js';
import {
  type Keyring,
  metadataOf,
  sealedDigestOf,
  seatsOf,
  type ServedKeys,
  servedKeysOpenedFrom,
  tidiedWith
} from 'vaults-web-shared/keyring-blob.js';

import { type HeldHere, openHeldKeyring } from './held-keyring.js';
import type { KeyringMarks } from './keyring-marks.js';
import { ownCopiesOpenedFrom, ownPayKeysOpenedFrom } from './own-copy-opener.js';

/** The read of `k` for the page, naming every entry `held` kept unread and whether it is held to read only. */
export function readFor(
  identity: Identity,
  request: Pick<KeyringRequest, 'requester' | 'person' | 'served' | 'copies' | 'payKeyCopies'> &
    Partial<Pick<KeyringRequest, 'company' | 'account'>>,
  k: Keyring,
  held: Pick<HeldHere, 'unread' | 'readOnly'>,
  extra: readonly ServedKeys[] = []
): Omit<KeysRead, 'resealed'> {
  return Object.freeze({
    seats: seatsOf(k),
    viewing: servedKeysOpenedFrom(k, [...(request.served ?? []), ...extra]),
    metadata: { ...metadataOf(k) },
    holder: keyringHolderFor(identity, request),
    unread: Object.freeze(
      held
        .unread()
        .slice(0, MOST_UNREAD_NAMED)
        .map((n) => unreadNameFor(n.part, n.name))
    ),
    readOnly: held.readOnly === true,
    ...(request.copies === undefined || request.company === undefined || request.company === null
      ? {}
      : { copies: Object.freeze(ownCopiesOpenedFrom(identity, request.company, k, request.copies)) }),
    ...payKeysFor(identity, request, k)
  });
}

/* The pay keys the seat opens from the copies asked, only for a named company on the chain; nothing when none were asked. */
function payKeysFor(
  identity: Identity,
  request: Pick<KeyringRequest, 'payKeyCopies'> & Partial<Pick<KeyringRequest, 'company' | 'account'>>,
  k: Keyring
): Pick<KeysRead, 'payKeys'> {
  const { payKeyCopies, company, account } = request;
  if (
    payKeyCopies === undefined ||
    company === undefined ||
    company === null ||
    account === undefined ||
    account === null
  )
    return {};
  const at = { label: company, account: account.toLowerCase() as Hex };
  return { payKeys: Object.freeze(ownPayKeysOpenedFrom(identity, at, k, payKeyCopies)) };
}

/** The read for the page, and what to do once the answer carrying it has gone. */
export interface KeysReadHere {
  readonly read: KeysRead;
  /** Settled once this device has noted the copy it opened: wait for it before the answer goes. */
  readonly noted: Promise<void> | null;
  /** Call once the answer with `read` in it has been handed to the page. */
  handedOver(): void;
}

/**
 * The read for a keyring ask that handed the saved keys in, or null when it handed none. The tidy asked for is made, and
 * a copy under the old key moved to the new one, only on keys this wallet may save over; a read-only copy is read as it is.
 */
export function keysReadForThePage(input: {
  readonly identity: Identity;
  readonly request: KeyringRequest;
  readonly marks: KeyringMarks;
}): KeysReadHere | null {
  const { identity, request } = input;
  if (request.keyring === undefined) return null;
  const held = openHeldKeyring({
    identity,
    ask: { requester: request.requester, person: request.person },
    handedIn: request.keyring,
    marks: input.marks
  });
  try {
    const before = held.read();
    const tidy = held.readOnly === true ? [] : (request.tidy ?? []);
    const after = tidiedWith(before, tidy);
    /* A copy under the old key is sealed under the new one even when nothing else changed, so the old key opens it no more. */
    const fromTheOldKey = held.underTheOldKey === true;
    const again = after === before && !fromTheOldKey ? null : held.seal((current) => tidiedWith(current, tidy));
    const resealed = again === null ? null : Object.freeze({ sealed: again.sealed, ifVersion: again.ifVersion });
    /* Raised only once the answer has gone, so this device opens no copy under the old key again. */
    const mark =
      again === null || !fromTheOldKey
        ? null
        : Object.freeze({ counter: again.counter, digest: sealedDigestOf(again.sealed), under: 2 as const });
    let handed = false;
    return Object.freeze({
      noted: held.noted ?? null,
      read: Object.freeze({ ...readFor(identity, request, after, held), resealed }),
      handedOver: (): void => {
        if (handed || mark === null) return;
        handed = true;
        // The page has the copy: a mark that fails now is told to nobody but the console.
        Promise.resolve(input.marks.raise(request.person, mark)).catch((cause: unknown) => {
          console.warn('The newest copy of your saved keys was not noted on this device.', cause);
        });
      }
    });
  } finally {
    held.letGo();
  }
}
