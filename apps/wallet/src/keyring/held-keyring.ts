/* A person's saved keys, opened in this wallet from the sealed copy a page handed it, changed here and sealed again for
 * the page to keep; a copy older than one this device has opened or kept is refused, since it can be missing a seat. */
import type { Identity } from 'midnight-identity/keys/derivation';
import type { KeyringRequest } from 'midnight-identity/profile/request';
import type { KeyringHandedIn, SealedKeyring, UnreadName } from 'midnight-identity/profile/unlock';
import { canonical, type Hex, signingPublicKeyOf, toHex } from 'vaults-core/core/crypto.js';
import {
  counterOf,
  type Keyring,
  KeyringDidNotOpen,
  type KeyringMetadata,
  metadataOf,
  NOTHING_UNREAD,
  type OpenedKeyring,
  openKeyring,
  sealedDigestOf,
  sealKeyring,
  unreadNamesOf,
  withoutPendingSeats
} from 'vaults-web-shared/keyring-blob.js';

import type { KeyringMarks } from './keyring-marks.js';
import { watchFor, watchTheSavedKeys } from './nothing-secret-crosses.js';
import { keyringKeyBeforeTheSeal, keyringParentFor, keyringSealKeyFor } from './seal-key.js';
import { neverTaken, type SeatsLookedFor } from './seat-never-taken.js';

/** Why saved keys were refused: they did not open with this wallet's key for the person, or they are an older copy. */
export type SavedKeysRefusal = 'keys-did-not-open' | 'older-keys';

export class SavedKeysRefused extends Error {
  readonly why: SavedKeysRefusal;
  constructor(why: SavedKeysRefusal, says: string) {
    super(says);
    this.name = 'SavedKeysRefused';
    this.why = why;
  }
}

/** A change to saved keys that would drop or alter a seat already held. Nothing was sealed. */
export class SeatChangeRefused extends Error {
  constructor(says: string) {
    super(says);
    this.name = 'SeatChangeRefused';
  }
}

/** Saved keys sealed again, for the page to write over `ifVersion`. `kept` is called once the page says the service
 * took them, with the version it now holds: only then does this wallet count them as the newest copy. */
export interface SealedAgain {
  readonly sealed: SealedKeyring;
  readonly ifVersion: number;
  readonly counter: number;
  kept(version: number): void;
  /** The page did not say they were kept: they are not counted, and saved keys may be sealed again from what is held. */
  notKept(): void;
}

export interface HeldKeyring {
  /** A copy of the saved keys as opened, or as last kept: a step that keeps or changes it changes nothing held here. */
  read(): Keyring;
  /** The parts of them that open nothing, for a page to list. */
  metadata(): KeyringMetadata;
  /** Applies `change` to a copy of the saved keys held now and seals the result one write on, every entry kept unread
   * written back as it was. @throws SeatChangeRefused for a result dropping or altering a seat or pin held now */
  seal(change: (current: Keyring) => Keyring): SealedAgain;
  /** Drops the key and the saved keys from this object; nothing more can be read or sealed with it. */
  letGo(): void;
  /**
   * Settled once this device has noted the copy it opened, and refused when it could not: wait for it before anything is
   * handed to the page or sent. Nothing where the copy was opened to read only, or none was handed in.
   */
  readonly noted?: Promise<void> | null;
  /** Whether the copy handed in was sealed under the old key, so the next seal moves it to the new one. */
  readonly underTheOldKey?: boolean;
  /** Whether the copy handed in is older than one this wallet opened: then every seal is refused. */
  readonly readOnly?: boolean;
}

/** Saved keys opened here, with every entry that did not read named: kept as it was, and its seat made again later. */
export interface HeldHere extends HeldKeyring {
  unread(): readonly UnreadName[];
  /** Seals the saved keys without the seats `reads` shows were never taken and can no longer be, by the key each is kept
   * under: the one way a seat leaves them. @throws SeatChangeRefused when it shows that of none */
  letSeatsGo(reads: SeatsLookedFor): SealedAgain;
  /** Settled once the copy last kept is noted, or could not be; null where none was kept. */
  keptNoted(): Promise<void> | null;
}

export interface OpenedFrom {
  readonly identity: Identity;
  /** The page that asked, and the site's identifier for the person; the key is derived from these and the seed. */
  readonly ask: Pick<KeyringRequest, 'requester' | 'person'>;
  readonly handedIn: KeyringHandedIn;
  readonly marks: KeyringMarks;
}

const WAY_OUT =
  ' Nothing was opened or changed. Reloading the page reads your saved keys again, which is enough if the page read ' +
  'them before a newer copy was written. A copy handed over again after a reload is still not opened here, since an ' +
  'older copy can be missing a seat you hold.';
export const OLDER =
  'the saved keys the page handed this wallet are an older copy than ones it has already opened for you.' + WAY_OUT;
const OTHER_COPY =
  'the saved keys the page handed this wallet are not the copy it opened for you at the same point: another copy was ' +
  'written beside it, and it may be missing a seat you hold.' +
  WAY_OUT;
const MISSING =
  'the page handed this wallet no saved keys, and it has already opened saved keys of yours, so it does not start ' +
  'new ones over them.' +
  WAY_OUT;
const SEAT_DROPPED =
  "this action tried to drop or change a seat or a company's pinned account already in your saved keys, which an action " +
  'may never do: it would lose the only copy of that seat, or let a page move which account you act for. Nothing was sealed and your saved keys are as they were. The action has to be ' +
  'corrected before it can run; nothing you do here resolves it.';

/** A saved seat as it is compared: without its registry mark, the one part of a seat a change may write. */
const seatOnly = (seat: unknown): string => {
  const { registry: _mark, ...rest } = (seat ?? {}) as { readonly registry?: unknown };
  return canonical(rest);
};

/** Whether every seat in `before` is in `after`, unchanged but for its registry mark, and every pin with it. */
const seatsKept = (before: Keyring, after: Keyring): boolean => {
  const kept = (
    a: Readonly<Record<string, unknown>> | undefined,
    b: Readonly<Record<string, unknown>> | undefined
  ): boolean =>
    Object.entries(a ?? {}).every(
      ([id, entry]) =>
        b !== undefined && Object.prototype.hasOwnProperty.call(b, id) && canonical(b[id]) === canonical(entry)
    );
  /* A seat may leave `accounts` only to be set aside, whole, under its own signing key with the company it was for. */
  const setAside = (id: string, entry: Keyring['accounts'][string]): boolean => {
    const was = after.formerSeats?.[signingPublicKeyOf(entry.signingSecret).toLowerCase()];
    return (
      was !== undefined &&
      !Object.prototype.hasOwnProperty.call(after.accounts, id) &&
      canonical(was) === canonical({ ...entry, accountId: id })
    );
  };
  const accountsKept = Object.entries(before.accounts ?? {}).every(
    ([id, entry]) =>
      (Object.prototype.hasOwnProperty.call(after.accounts, id) && seatOnly(after.accounts[id]) === seatOnly(entry)) ||
      setAside(id, entry)
  );
  return (
    typeof after.accounts === 'object' &&
    after.accounts !== null &&
    accountsKept &&
    kept(before.pendingSeats, after.pendingSeats) &&
    kept(before.formerSeats, after.formerSeats) &&
    kept(before.pins, after.pins)
  );
};
const PINNED_UNDER_THE_OLD_KEY =
  'the saved keys the page handed this wallet are sealed the way they were before this wallet moved them to the key ' +
  "no page holds, yet they keep a company's account or a confirmed seat, which only copies sealed the new way ever " +
  'keep. Whoever kept the old key could have sealed them.' +
  WAY_OUT;

/** Whether saved keys keep any company's pinned account, or any pending seat the person confirmed. */
const pinsOrConfirmedIn = (k: Keyring): boolean =>
  Object.keys(k.pins ?? {}).length > 0 ||
  Object.values(k.pendingSeats ?? {}).some((p) => p.joining?.confirmed === true);
const DID_NOT_OPEN =
  'the saved keys the page handed this wallet did not open with this wallet’s key for you. They may be another ' +
  'wallet’s or another person’s. Nothing was changed.';
const LATER_UNDER_THE_OLD_KEY =
  'the saved keys the page handed this wallet are sealed the way they were before this wallet moved them to the key ' +
  'no page holds, and they are not the copy this device last opened that way. Only that copy is opened that way ' +
  'again: whoever kept the old key could have sealed this one.' +
  WAY_OUT;
const READ_ONLY =
  'the saved keys the page handed this wallet are not the copy this wallet last opened for you, so they were opened ' +
  'to read only and nothing is saved over them. Reload the page to hand this wallet the newest copy.';
const SEALED_BEFORE =
  'the saved keys the page handed this wallet are sealed the way they were before this device moved them to the key ' +
  'no page holds, so they are an older copy.' +
  WAY_OUT;

/** Opens the saved keys a page handed in, and keeps their count and copy as this device's mark.
 * @throws SavedKeysRefused for keys this wallet's key does not open, an older or other copy, or none once one was seen */
export function openHeldKeyring(from: OpenedFrom): HeldHere {
  /* The derived bytes are zeroed once the key is in hex; a JavaScript string cannot be wiped in place, so the hex and
   * the plaintext last until nothing refers to them. */
  const hexOf = (derived: Uint8Array): Hex => {
    try {
      watchFor(derived);
      return toHex(derived);
    } finally {
      derived.fill(0);
    }
  };
  let key: Hex | null = hexOf(keyringSealKeyFor(from.identity, from.ask));
  watchFor(keyringParentFor(from.identity));
  const person = from.ask.person;
  const mark = from.marks.markOf(person);
  let held: Keyring;
  let unread = NOTHING_UNREAD;
  let underTheOldKey = false;
  let readOnly = false;
  let noted: Promise<void> | null = null;
  let keptNoted: Promise<void> | null = null;
  if (from.handedIn.sealed === null) {
    if (mark !== null) throw new SavedKeysRefused('older-keys', MISSING);
    held = { accounts: {} };
  } else {
    const sealed = from.handedIn.sealed;
    const tried = (k: Hex): OpenedKeyring | null => {
      try {
        return openKeyring(sealed, k);
      } catch (e) {
        if (e instanceof KeyringDidNotOpen) return null;
        throw e;
      }
    };
    let opened = tried(key);
    if (opened === null) {
      /* A copy sealed before the key no page had: opened once, with the old key, only where this device has not yet
       * opened a copy under the new one. The old key is wiped at once and seals nothing. */
      const old = hexOf(keyringKeyBeforeTheSeal(from.identity, from.ask));
      const before = tried(old);
      if (before === null) throw new SavedKeysRefused('keys-did-not-open', DID_NOT_OPEN);
      if (mark?.under === 2) throw new SavedKeysRefused('older-keys', SEALED_BEFORE);
      /* Pins and confirmed joining seats were only ever kept under the new key, so an old-key copy holding either was
       * sealed by whoever kept the old key, to choose the account this wallet acts for. */
      if (pinsOrConfirmedIn(before.keyring)) throw new SavedKeysRefused('keys-did-not-open', PINNED_UNDER_THE_OLD_KEY);
      opened = before;
      underTheOldKey = true;
    }
    held = opened.keyring;
    unread = opened.unread;
    watchTheSavedKeys(held, unread);
    const counter = counterOf(held);
    const digest = sealedDigestOf(sealed);
    const older = mark !== null && counter < mark.counter;
    const other = mark !== null && counter === mark.counter && digest !== mark.digest;
    /* A copy under the old key could redirect pins, so only a copy this wallet sealed under the new key reads. */
    if (underTheOldKey && older) throw new SavedKeysRefused('older-keys', OLDER);
    if (underTheOldKey && other) throw new SavedKeysRefused('older-keys', OTHER_COPY);
    if (underTheOldKey && mark !== null && counter !== mark.counter)
      throw new SavedKeysRefused('older-keys', LATER_UNDER_THE_OLD_KEY);
    readOnly = older || other;
    if (!readOnly) {
      noted = Promise.resolve(
        from.marks.raise(person, { counter, digest, ...(underTheOldKey ? {} : { under: 2 as const }) })
      );
      noted.catch(() => {
        // Told where it is waited for.
      });
    }
  }
  let version = from.handedIn.version;
  let sealing = false;

  const open = (): Hex => {
    if (key === null)
      throw new Error('these saved keys have been let go, so nothing more is read or sealed with them.');
    return key;
  };

  const sealAgain = (change: (current: Keyring) => Keyring, allowed: (next: Keyring) => boolean): SealedAgain => {
    const k = open();
    if (readOnly) throw new SavedKeysRefused('older-keys', READ_ONLY);
    if (sealing)
      throw new Error(
        'saved keys already sealed again are waiting to be kept, so no second copy is sealed beside them.'
      );
    const next = change(structuredClone(held));
    watchTheSavedKeys(next);
    if (!allowed(next)) throw new SeatChangeRefused(SEAT_DROPPED);
    const { sealed, written, unread: left } = sealKeyring({ ...next, counter: counterOf(held) }, k, unread);
    const counter = counterOf(written);
    const digest = sealedDigestOf(sealed);
    sealing = true;
    let settled = false;
    return Object.freeze({
      sealed: Object.freeze({ iv: sealed.iv, tag: sealed.tag, body: sealed.body }),
      ifVersion: version,
      counter,
      kept: (now: number): void => {
        if (settled) return;
        settled = true;
        sealing = false;
        // The service keeps this copy already: a mark that fails here fails nothing.
        keptNoted = Promise.resolve(from.marks.raise(person, { counter, digest, under: 2 })).catch((cause: unknown) => {
          console.warn('The newest copy of your saved keys was not noted on this device.', cause);
        });
        held = written;
        unread = left;
        underTheOldKey = false;
        version = now;
      },
      notKept: (): void => {
        if (settled) return;
        settled = true;
        sealing = false;
      }
    });
  };

  return Object.freeze({
    read: (): Keyring => {
      open();
      return structuredClone(held);
    },
    metadata: (): KeyringMetadata => {
      open();
      return metadataOf(held);
    },
    unread: (): readonly UnreadName[] => {
      open();
      return unreadNamesOf(unread);
    },
    seal: (change: (current: Keyring) => Keyring): SealedAgain => sealAgain(change, (next) => seatsKept(held, next)),
    letSeatsGo: (reads: SeatsLookedFor): SealedAgain => {
      const over = [...reads].flatMap(([keptUnder, read]) => (neverTaken(held, keptUnder, read) ? [keptUnder] : []));
      return sealAgain(
        (k) => withoutPendingSeats(k, over),
        () => over.length > 0
      );
    },
    noted,
    keptNoted: () => keptNoted,
    letGo: (): void => {
      key = null;
      held = { accounts: {} };
      unread = NOTHING_UNREAD;
    },
    get underTheOldKey() {
      return underTheOldKey;
    },
    get readOnly() {
      return readOnly;
    }
  });
}
