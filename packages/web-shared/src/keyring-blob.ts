/** The format of a person's saved keys, sealed and opened, read by the page and the wallet alike: the sealed text
 * carries its own `counter`, so a reader can tell an older copy the service handed back from the newest. */
import { x25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { type CompanyLabel, isCompanyLabel } from 'midnight-identity/profile/company-label';
import type { UnreadName } from 'midnight-identity/profile/unlock';
import { keyCheckOf } from 'vaults-core/core/company-key.js';
import {
  canonical,
  fromHex,
  type Hex,
  HEX64,
  seal,
  type Sealed,
  signingPublicKeyOf,
  toHex,
  unseal,
  unwrapKey,
  utf8
} from 'vaults-core/core/crypto.js';
import type { Inviter, SignedSeatInvitation } from 'vaults-core/core/invitation.js';
import { inboxPublicKey } from 'vaults-core/core/sealed-records.js';
import { z } from 'zod';

import { asSetAside, creationsInOneRecord, savedCreation, withoutCreation } from './keyring-creations.js';
import {
  type AccountKeys,
  type FormerSeat,
  formerSeat,
  keptSeatInvitation,
  type OwedDirectoryEntry,
  owedDirectoryEntry,
  type PayeeJoinKept,
  payeeJoinKept,
  type PendingSeat,
  pendingSeat,
  type RegistryMark,
  savedAccountKeys
} from './keyring-entry-readers.js';
import { keptPin } from './keyring-pins.js';
import { roleChangeKept } from './keyring-role-changes.js';

const entriesOf = <T extends z.ZodType>(entry: T) => z.record(z.string(), entry);

const keyring = z.object({
  accounts: entriesOf(savedAccountKeys),
  pendingSeats: entriesOf(pendingSeat).optional(),
  formerSeats: entriesOf(formerSeat).optional(),
  creations: entriesOf(savedCreation).optional(),
  creationsSetAside: entriesOf(savedCreation).optional(),
  directoryEntriesOwed: entriesOf(owedDirectoryEntry).optional(),
  seatInvitationsKept: entriesOf(keptSeatInvitation).optional(),
  roleChangesKept: entriesOf(roleChangeKept).optional(),
  payeeJoinsKept: entriesOf(payeeJoinKept).optional(),
  pins: entriesOf(keptPin).optional(),
  paidBy: z.array(z.string()).optional(),
  counter: z.number().optional()
});

/** A person's saved keys as read: every entry of every part read through its own schema. */
export type Keyring = z.infer<typeof keyring>;

const PARTS: ReadonlyMap<string, z.ZodType> = new Map(Object.entries(keyring.shape));

// Read by nothing: a part under this name is dropped at the next write.
const RETIRED = new Set(['rostersBelieved']);

const fields = z.record(z.string(), z.unknown());

/**
 * The parts of saved keys that could not be read, kept exactly as they were so every later write carries them
 * unchanged: single entries by part and name, and whole parts with the wrong shape.
 */
export interface UnreadParts {
  readonly entries: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly fields: Readonly<Record<string, unknown>>;
}

export const NOTHING_UNREAD: UnreadParts = Object.freeze({ entries: {}, fields: {} });

/** Every unread part and entry, named. */
export const unreadNamesOf = (unread: UnreadParts): readonly UnreadName[] => [
  ...Object.entries(unread.entries).flatMap(([part, entries]) => Object.keys(entries).map((name) => ({ part, name }))),
  ...Object.keys(unread.fields).map((part) => ({ part, name: null }))
];

/** Saved keys as they opened, and what of them did not read. */
export interface OpenedKeyring {
  readonly keyring: Keyring;
  readonly unread: UnreadParts;
}

/** Saved keys that could not be read at all: not opened by the key given, not a keyring, or a counter that is not a count. */
export class KeyringDidNotOpen extends Error {
  constructor(says: string) {
    super(says);
    this.name = 'KeyringDidNotOpen';
  }
}

/** Saved keys not sealed, since an entry named would not read back when they next open or would write over one kept unread. */
export class KeyringNotSealed extends Error {
  readonly refused: readonly UnreadName[];
  constructor(refused: readonly UnreadName[]) {
    const named = refused.map((r) => (r.name === null ? r.part : `${r.part} ${r.name}`)).join(', ');
    super(`these saved keys were not sealed, since ${named} would not open as written. Nothing was written.`);
    this.name = 'KeyringNotSealed';
    this.refused = refused;
  }
}

/** How many times these saved keys were written, as their sealed text says; absent reads as 0, and anything else that
 * is not a whole number is refused, since a guessed count lets an older copy pass for newer. */
export function counterOf(k: { readonly counter?: unknown }): number {
  const counter = k.counter;
  if (counter === undefined) return 0;
  if (typeof counter !== 'number' || !Number.isSafeInteger(counter) || counter < 0) {
    throw new KeyringDidNotOpen(
      'these saved keys say how many times they were written in a way that is not a count, so they are not read.'
    );
  }
  return counter;
}

const entrySchemaOf = (field: z.ZodType): z.core.$ZodType | null => {
  const inner = field instanceof z.ZodOptional ? field.unwrap() : field;
  return inner instanceof z.ZodRecord ? inner.valueType : null;
};

/** Saved keys' text split into what reads, entry by entry, and what does not. */
function byReading(text: Readonly<Record<string, unknown>>): { read: Record<string, unknown>; unread: UnreadParts } {
  const read: Record<string, unknown> = {};
  const entries: Record<string, Record<string, unknown>> = {};
  const whole: Record<string, unknown> = {};
  for (const [part, value] of Object.entries(text)) {
    const field = PARTS.get(part);
    if (RETIRED.has(part)) continue;
    const entry = field === undefined ? null : entrySchemaOf(field);
    const all = fields.safeParse(value);
    if (
      field === undefined ||
      (entry === null && !field.safeParse(value).success) ||
      (entry !== null && !all.success)
    ) {
      whole[part] = value;
      continue;
    }
    if (entry === null || !all.success) {
      read[part] = value;
      continue;
    }
    const reads: Record<string, unknown> = {};
    const not: Record<string, unknown> = {};
    for (const [name, one] of Object.entries(all.data)) (z.safeParse(entry, one).success ? reads : not)[name] = one;
    read[part] = reads;
    if (Object.keys(not).length > 0) entries[part] = not;
  }
  return { read, unread: { entries, fields: whole } };
}

/** Opens saved keys with the key they were sealed under: every entry that reads opens, and one that does not is kept
 * unread, never dropped. @throws KeyringDidNotOpen for a key that does not open them, text that is not a keyring or a bad counter */
export function openKeyring(sealed: Sealed, key: Hex): OpenedKeyring {
  let parsed: unknown;
  try {
    parsed = JSON.parse(unseal(sealed, key));
  } catch {
    throw new KeyringDidNotOpen('these saved keys did not open with this key.');
  }
  const text = fields.safeParse(parsed);
  if (!text.success || !fields.safeParse(text.data.accounts).success) {
    throw new KeyringDidNotOpen('these saved keys opened to something that is not a keyring.');
  }
  counterOf(text.data);
  const { read, unread } = byReading(text.data);
  return { keyring: creationsInOneRecord(keyring.parse(read), Object.keys(unread.entries.creations ?? {})), unread };
}

// A pin is a pointer the chain can restore, not a key: one pinned again takes the place of a pin that did not read.
const REPLACED_WHEN_WRITTEN = new Set(['pins']);

const stillUnread = (read: Readonly<Record<string, unknown>>, unread: UnreadParts): UnreadParts => {
  const entries: Record<string, Readonly<Record<string, unknown>>> = {};
  for (const [part, kept] of Object.entries(unread.entries)) {
    const written = fields.safeParse(read[part]);
    const over = REPLACED_WHEN_WRITTEN.has(part) && written.success ? written.data : {};
    const left = Object.entries(kept).filter(([name]) => !(name in over));
    if (left.length > 0) entries[part] = Object.fromEntries(left);
  }
  const whole = Object.entries(unread.fields).filter(([part]) => !(REPLACED_WHEN_WRITTEN.has(part) && part in read));
  return { entries, fields: Object.fromEntries(whole) };
};

const overWritten = (read: Readonly<Record<string, unknown>>, unread: UnreadParts): readonly UnreadName[] => [
  ...Object.entries(unread.entries).flatMap(([part, entries]) => {
    const written = fields.safeParse(read[part]);
    return written.success
      ? Object.keys(entries)
          .filter((name) => name in written.data)
          .map((name) => ({ part, name }))
      : [];
  }),
  ...Object.keys(unread.fields)
    .filter((part) => part in read)
    .map((part) => ({ part, name: null }))
];

/** Seals the next write of a keyring, its counter one more than before, with every part `unread` kept as it was but a
 * pin pinned again. @returns the sealed text for the service, the keyring as written and what is still unread
 * @throws KeyringNotSealed when an entry would not read back through the open, or would write over one kept unread */
export function sealKeyring(
  next: Keyring,
  key: Hex,
  unread: UnreadParts = NOTHING_UNREAD
): { readonly sealed: Sealed; readonly written: Keyring; readonly unread: UnreadParts } {
  const text = fields.parse(JSON.parse(JSON.stringify({ ...next, counter: counterOf(next) + 1 })));
  const { read, unread: wouldNotRead } = byReading(text);
  const left = stillUnread(read, unread);
  const refused = [...unreadNamesOf(wouldNotRead), ...overWritten(read, left)];
  if (refused.length > 0) throw new KeyringNotSealed(refused);
  const sealedText: Record<string, unknown> = { ...read, ...left.fields };
  for (const [part, entries] of Object.entries(left.entries)) {
    const written = fields.safeParse(read[part]);
    sealedText[part] = { ...entries, ...(written.success ? written.data : {}) };
  }
  return { sealed: seal(JSON.stringify(sealedText), key), written: keyring.parse(read), unread: left };
}

/** Which sealed copy this is: a hash of the sealed text as kept, so two copies sealed at one count can be told apart. */
export function sealedDigestOf(sealed: Sealed): Hex {
  return toHex(sha256(utf8(`${sealed.iv}:${sealed.tag}:${sealed.body}`)));
}

/** The keyring holding a seat on a company it held none on; refused where it holds one, since writing over it would
 * lose the only copy of that seat's secrets. */
export function withNewSeat(k: Keyring, accountId: string, keys: AccountKeys): Keyring {
  if (Object.prototype.hasOwnProperty.call(k.accounts, accountId)) {
    throw new Error(
      'these saved keys already hold a seat on this company, so a new one is not written over it. Nothing was changed.'
    );
  }
  return { ...k, accounts: { ...k.accounts, [accountId]: keys } };
}

/** The keyring with its seat on `accountId` set aside in `formerSeats`, so a new seat there can be kept; refused when
 * another seat is already set aside under the same key, since it may be the only copy. */
export function withSeatSetAside(k: Keyring, accountId: string): Keyring {
  const was = k.accounts[accountId];
  if (was === undefined) return k;
  const key = signingPublicKeyOf(was.signingSecret).toLowerCase();
  const kept: FormerSeat = { ...was, accountId };
  const already = k.formerSeats?.[key];
  if (already !== undefined && canonical(already) !== canonical(kept)) {
    throw new Error(
      'these saved keys already set aside another seat under this key, so it is not written over. Nothing was changed.'
    );
  }
  const { [accountId]: _setAside, ...accounts } = k.accounts;
  return { ...k, accounts, formerSeats: { ...(k.formerSeats ?? {}), [key]: kept } };
}

/** The keyring holding a seat kept before its leaf is published; another seat under the same key is refused, since
 * the first may be the only copy of a published leaf. */
export function withPendingSeat(k: Keyring, seat: PendingSeat): Keyring {
  const key = seat.signingPublicKey.toLowerCase();
  const was = k.pendingSeats?.[key];
  if (was !== undefined) {
    if (
      was.accountId === seat.accountId &&
      was.signingSecret === seat.signingSecret &&
      was.blinding === seat.blinding &&
      was.scope === seat.scope
    )
      return k;
    throw new Error(
      'these saved keys already keep another seat under this key, so it is not written over. Nothing was changed.'
    );
  }
  return { ...k, pendingSeats: { ...(k.pendingSeats ?? {}), [key]: seat } };
}

/** The keyring without the seats kept under `keys`; only for ones that were never taken and can no longer be. */
export function withoutPendingSeats(k: Keyring, keys: readonly string[]): Keyring {
  const left = Object.entries(k.pendingSeats ?? {}).filter(([key]) => !keys.includes(key));
  return { ...k, pendingSeats: Object.fromEntries(left) };
}

/** The keyring keeping a payee join under its invitation's id; another under the same id is refused, since the
 * first may be the only record of a code already handed over. */
export function withPayeeJoinKept(k: Keyring, invitation: string, kept: PayeeJoinKept): Keyring {
  const was = k.payeeJoinsKept?.[invitation];
  if (was !== undefined) {
    if (was.company === kept.company && was.address === kept.address) return k;
    throw new Error(
      'these saved keys already keep another join under this invitation, so it is not written over. Nothing was changed.'
    );
  }
  return {
    ...k,
    payeeJoinsKept: { ...(k.payeeJoinsKept ?? {}), [invitation]: { company: kept.company, address: kept.address } }
  };
}

/** The keyring listing this company among those that pay this person, after the others; a value that is not a
 * company's label is refused. */
export function withPaidBy(k: Keyring, company: CompanyLabel): Keyring {
  if (!isCompanyLabel(company))
    throw new Error(
      "that is not a company's label, so it is not listed as a company that pays you. Nothing was changed."
    );
  const listed = k.paidBy ?? [];
  if (listed.includes(company)) return k;
  return { ...k, paidBy: [...listed, company] };
}

/** The keyring keeping a re-issued invitation for its seat on `accountId`, as its inviter and in any entry still
 * owed, so nothing names an inviter who left; refused where it holds no seat there. */
export function withReissuedInvitationKept(
  k: Keyring,
  accountId: string,
  reissued: { readonly inviter: Inviter; readonly invited: SignedSeatInvitation }
): Keyring {
  const seat = k.accounts[accountId];
  if (seat === undefined) {
    throw new Error(
      'these saved keys hold no seat on this company, so a re-issued invitation for one is not kept. Nothing was changed.'
    );
  }
  const owed = k.directoryEntriesOwed?.[accountId];
  return {
    ...k,
    accounts: { ...k.accounts, [accountId]: { ...seat, invitedBy: reissued.inviter, invited: reissued.invited } },
    ...(owed === undefined
      ? {}
      : { directoryEntriesOwed: { ...k.directoryEntriesOwed, [accountId]: { ...owed, invited: reissued.invited } } })
  };
}

/** The keyring with this company's seat carrying `mark`, or none when null; one holding no seat there is unchanged. */
export function withRegistryMark(k: Keyring, accountId: string, mark: RegistryMark | null): Keyring {
  const seat = k.accounts[accountId];
  if (seat === undefined) return k;
  const { registry: _before, ...rest } = seat;
  return { ...k, accounts: { ...k.accounts, [accountId]: mark === null ? rest : { ...rest, registry: mark } } };
}

/** The keyring owing this company's directory the entry given: it replaces one owed before, which a newer signing supersedes. */
export function withOwedEntry(k: Keyring, accountId: string, owed: OwedDirectoryEntry): Keyring {
  return { ...k, directoryEntriesOwed: { ...(k.directoryEntriesOwed ?? {}), [accountId]: owed } };
}

/** The keyring owing this company's directory nothing more, once its entry is filed or found there. */
export function withoutOwedEntry(k: Keyring, accountId: string): Keyring {
  const { [accountId]: _filed, ...rest } = k.directoryEntriesOwed ?? {};
  return { ...k, directoryEntriesOwed: rest };
}
/** A seat's public halves and scope, by company id: what a page may know of each seat the saved keys hold. */
export interface SeatPublicHalves {
  readonly signerId: string;
  readonly signingPublicKey: Hex;
  readonly wrappingPublicKey: Hex;
  readonly scope: Hex;
}

/** Every held seat's public halves and scope. A seat saved before scopes were kept is left out: it acts on nothing here. */
export function seatsOf(k: Keyring): Record<string, SeatPublicHalves> {
  const out: Record<string, SeatPublicHalves> = {};
  for (const [id, seat] of Object.entries(k.accounts)) {
    const scope = typeof seat.scope === 'string' ? seat.scope.toLowerCase() : '';
    if (!HEX64.test(scope) || typeof seat.signerId !== 'string') continue;
    out[id] = Object.freeze({
      signerId: seat.signerId,
      signingPublicKey: signingPublicKeyOf(seat.signingSecret).toLowerCase(),
      wrappingPublicKey: toHex(x25519.getPublicKey(fromHex(seat.wrappingSecret))).toLowerCase(),
      scope
    });
  }
  return out;
}

/** One company's viewing key wrapped to its seats as the service holds it, with the company's inbox public key. */
export interface ServedKeys {
  readonly accountId: string;
  readonly inboxPublicKey: string;
  readonly wrappedKeys: readonly {
    readonly signerId: string;
    readonly iv: string;
    readonly tag: string;
    readonly body: string;
    readonly ephemeral: string;
  }[];
  /** The checks of the keys the company changed to since (`keyCheckOf`), each published by the change that made its key. */
  readonly keyChecks?: readonly { readonly epoch: number; readonly check: string }[];
}

/** Whether `key` is one the company published: it makes its inbox public key, or the check of a change of its key. */
const publishedOf = (s: ServedKeys, key: Hex): boolean =>
  inboxPublicKey(key, s.accountId).toLowerCase() === s.inboxPublicKey.toLowerCase() ||
  (s.keyChecks ?? []).some((c) => keyCheckOf(s.accountId, c.epoch, key) === c.check.toLowerCase());

/**
 * Each company's viewing key, opened with the seat's wrapping secret. It is given only when it is a key that company
 * published (`publishedOf`), so a page cannot have the wallet open anything else.
 */
export function servedKeysOpenedFrom(k: Keyring, served: readonly ServedKeys[]): Record<string, Hex> {
  const out: Record<string, Hex> = {};
  for (const s of served) {
    const seat = Object.prototype.hasOwnProperty.call(k.accounts, s.accountId) ? k.accounts[s.accountId] : undefined;
    if (seat === undefined) continue;
    const wrapped = s.wrappedKeys.find((w) => w.signerId === seat.signerId);
    if (wrapped === undefined) continue;
    let key: Hex;
    try {
      key = unwrapKey(wrapped, seat.wrappingSecret).toLowerCase() as Hex;
    } catch {
      continue;
    }
    if (!HEX64.test(key)) continue;
    if (!publishedOf(s, key)) continue;
    out[s.accountId] = key;
  }
  return out;
}

/** A change to one creation the page asks for. */
interface CreationTidy {
  readonly record: string;
  readonly what: 'aside' | 'forget';
}

/**
 * Makes the page's asked changes to creations, only where the saved keys agree. One set aside keeps its keys and
 * account; one is dropped only when nothing was signed or recorded for it. Returns `k` itself when nothing changed.
 */
export function tidiedWith(k: Keyring, tidy: readonly CreationTidy[]): Keyring {
  let next = k;
  for (const t of tidy) {
    const c = next.creations?.[t.record];
    if (c === undefined) continue;
    if (t.what === 'aside' && c.setAside !== true) {
      next = { ...next, creations: { ...(next.creations ?? {}), [t.record]: asSetAside(c) } };
    } else if (
      t.what === 'forget' &&
      c.signed === null &&
      !c.recorded &&
      c.setAside !== true &&
      c.account === undefined
    ) {
      next = withoutCreation(next, t.record);
    }
  }
  return next;
}

export {
  accountOfCreation,
  creationIn,
  creationsInOneRecord,
  type SavedCreation,
  withCreation,
  withoutCreation
} from './keyring-creations.js';
export {
  type AccountKeys,
  type OwedDirectoryEntry,
  type PayeeJoinKept,
  type PendingSeat,
  type RegistryMark,
  type SavedAccountKeys
} from './keyring-entry-readers.js';
export { type KeyringMetadata, metadataFrom, metadataOf } from './keyring-metadata.js';
export { type KeptPin, type PinFrom, pinIn, withPin } from './keyring-pins.js';
export {
  type RoleChangeKept,
  roleChangeKeyOf,
  withRoleChangeDone,
  withRoleChangeKept
} from './keyring-role-changes.js';
