/** What a page may list of a person's saved keys: the parts that open nothing. */
import type { SeatShown } from 'midnight-identity/profile/unlock';
import { z } from 'zod';

import { counterOf, type Keyring, type SeatPublicHalves } from './keyring-blob.js';
import { type SavedCreation, savedCreation } from './keyring-creations.js';
import { companyLabel, signedInvitation, statement, taggedKey, termsShown } from './keyring-entry-readers.js';

// Without the seat's opening of its leaf, which only the seat's own wallet holds.
const owedShown = z.object({
  person: z.string(),
  company: companyLabel,
  signed: z.object({ committeeKey: taggedKey, entry: statement }),
  invited: z.object({ terms: termsShown, signedBy: z.string(), signature: z.string() }).optional()
});

const pendingShown = z.object({ accountId: z.string(), signingPublicKey: z.string() });

/** The parts of saved keys that open nothing, which a page lists without a window; built from what may be shown, so a
 * field added to the keyring later stays out until it is added here. */
export interface KeyringMetadata {
  readonly counter: number;
  readonly creations: Readonly<Record<string, SavedCreation>>;
  readonly paidBy: readonly string[];
  readonly directoryEntriesOwed: Readonly<Record<string, z.infer<typeof owedShown>>>;
  readonly pendingSeats: readonly z.infer<typeof pendingShown>[];
}

// Read whole first, so an entry whose invitation would not read as kept is not shown in part.
const owedRead = owedShown
  .extend({ invited: signedInvitation.optional() })
  .transform((whole) => owedShown.parse(whole));

const eachRead = <T>(entries: unknown, entry: z.ZodType<T>, keep: (name: string, one: T) => boolean = () => true) => {
  const out: Record<string, T> = {};
  const all = z.record(z.string(), z.unknown()).safeParse(entries);
  for (const [name, one] of Object.entries(all.success ? all.data : {})) {
    const read = entry.safeParse(one);
    if (read.success && keep(name, read.data)) out[name] = read.data;
  }
  return out;
};

const listOf = <T>(list: unknown, entry: z.ZodType<T>): T[] => {
  const all = z.array(z.unknown()).safeParse(list);
  return (all.success ? all.data : []).flatMap((one) => {
    const read = entry.safeParse(one);
    return read.success ? [read.data] : [];
  });
};

/** What a page may list of these saved keys. */
export function metadataOf(k: Keyring): KeyringMetadata {
  return {
    counter: counterOf(k),
    creations: eachRead(k.creations, savedCreation),
    paidBy: [...(k.paidBy ?? [])],
    directoryEntriesOwed: eachRead(k.directoryEntriesOwed, owedRead),
    pendingSeats: listOf(Object.values(k.pendingSeats ?? {}), pendingShown)
  };
}

/** What a wallet said a page may list, read again through the page's own allow-list: a part that does not read is left out. */
export function metadataFrom(value: unknown): KeyringMetadata {
  const v = z.record(z.string(), z.unknown()).safeParse(value);
  const said = v.success ? v.data : {};
  const counter = z.number().int().nonnegative().safeParse(said.counter);
  return {
    counter: counter.success ? counter.data : 0,
    creations: eachRead(said.creations, savedCreation, (id, c) => c.accountId === id),
    paidBy: listOf(said.paidBy, z.string()),
    directoryEntriesOwed: eachRead(said.directoryEntriesOwed, owedRead),
    pendingSeats: listOf(said.pendingSeats, pendingShown)
  };
}

/** A seat's public halves as the wallet read them. */
export const seatShown = (s: SeatShown): SeatPublicHalves =>
  Object.freeze({
    signerId: s.signerId,
    signingPublicKey: s.signingPublicKey,
    wrappingPublicKey: s.wrappingPublicKey,
    scope: s.scope
  });

/** The saved keys' parts that open nothing, read through the page's own allow-list, as a keyring holding no seat. */
export const keyringFromMetadata = (said: unknown): Keyring => {
  const metadata = metadataFrom(said);
  return {
    accounts: {},
    creations: { ...metadata.creations },
    directoryEntriesOwed: { ...metadata.directoryEntriesOwed },
    paidBy: [...metadata.paidBy]
  };
};
