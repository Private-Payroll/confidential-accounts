/**
 * What this device keeps of a vault's money on its way, in the wallet's store: each record is sealed under the person's own
 * key for the company, and changed only in the transaction that read it.
 */
import { hkdf } from '@noble/hashes/hkdf.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import {
  aDayPast,
  type FoundRow,
  type Kind,
  openRow,
  type RecordsOfOne,
  sealRow,
  StorageError,
  type StorageFailure
} from 'midnight-identity/store';
import { fromHex, type Hex, randomBytes, toHex, utf8 } from 'vaults-core/core/crypto.js';
import { recordsKeypairFrom } from 'vaults-core/midnight/company-nonce-secret.js';

import { type InFlightKind, VaultMoneyKinds } from './kinds-in-the-wallets-store.js';
import { timeShown } from './vault-step-reads.js';

/** Whose records they are: the person's own secret for the company, the same at every seat they are given there. */
export interface InFlightOpener {
  readonly wrappingSecret: Hex;
}

/** The person as their own key for the company, released by their wallet, makes them. */
export const openerFrom = (companyKey: Hex): InFlightOpener => ({
  wrappingSecret: recordsKeypairFrom(fromHex(companyKey)).secret
});

/** One record as its row holds it. Only the claim is outside the seal, and it is random. */
interface SealedInFlight {
  readonly claim: Hex;
  readonly sealed: unknown;
}

/** A record this device keeps, with the claim it was kept under. */
export type Kept<T> = T & { readonly claim: string };

/** One kind of record, one for each vault: a second is refused while the first is kept, and only its own claim changes it. */
export interface KeptOnThisDevice<T> {
  /** @throws RecordNotReadHere when one is kept that cannot be read, which is never the same as none. */
  get(vault: Hex): Promise<Kept<T> | null>;
  /** Keeps this record when none is kept for the vault, and answers its claim; `null` when another is kept. */
  claim(vault: Hex, record: T): Promise<string | null>;
  /**
   * Replaces the record kept under `claim` with this one and returns its new claim; `null` when nothing is kept under
   * `claim`.
   */
  reclaim(vault: Hex, claim: string, record: T): Promise<string | null>;
  /** Replaces the record kept under `claim`, and nothing else. */
  update(vault: Hex, claim: string, record: T): Promise<void>;
  /** Forgets the record kept under `claim`, and nothing else. */
  forget(vault: Hex, claim: string): Promise<void>;
  /**
   * Reads and changes what is kept in one step, whoever kept it. `decide` is given `null` when nothing is kept, and
   * anything it throws stops the change.
   */
  change(vault: Hex, decide: (there: T | null) => T | null): Promise<void>;
}

/** Raised when the signer's secret is not open here: nothing can be kept or read until it is. */
export class InFlightKeysNotOpen extends Error {
  readonly nothingWasSent = true as const;
  constructor() {
    super(
      'your keys for this company are not open on this device, so nothing about a deposit or a payment on its way ' +
        'can be kept or read here. Open the company with your wallet and try again. Nothing was sent.'
    );
    this.name = 'InFlightKeysNotOpen';
  }
}

const CALLED: Readonly<Record<InFlightKind, string>> = {
  deposit: 'a deposit',
  'public-deposit': 'a public deposit',
  payment: 'a payment',
  charge: "a run's charge",
  coins: 'coins',
  'one-off': 'a one-off payment',
  'vault-made': 'a new vault'
};

/** A record is kept here and does not open, so whether something is on its way is not known. */
export class RecordNotReadHere extends Error {
  readonly nothingWasSent = true as const;
  constructor(
    readonly kind: InFlightKind,
    /** When it is over whatever it says, epoch ms; null where it carries no day. */
    readonly until: number | null
  ) {
    super(
      `this browser holds a record of ${CALLED[kind]} on its way that it cannot read, so nothing was sent and no money ` +
        `moved. What it records may still happen${until === null ? '' : `, until ${timeShown(until)} at the latest`}. ` +
        `${until === null ? 'Try again' : 'Try again after that'}, or use another browser.`
    );
    this.name = 'RecordNotReadHere';
  }
}

const STOPPED: Partial<Record<StorageFailure, string>> = {
  full: 'This browser is out of space. Free some space, then try again.',
  'held-up':
    'Another tab has stopped and is holding its records. Close it, or quit and reopen your browser, then try again.',
  newer: 'A newer version of this page wrote it. Reload the page.'
};

/** Runs one step over the store, and says a refusal of the browser's in words for the person. */
export async function overTheStore<T>(act: () => Promise<T>): Promise<T> {
  try {
    return await act();
  } catch (cause) {
    if (!(cause instanceof StorageError)) throw cause;
    const next =
      STOPPED[cause.code] ??
      'Check that this browser lets this site store data (a private window may not), then try again.';
    throw new Error(
      'this browser could not read or keep its record of a deposit, a payment, a charge or a vault on its way, so ' +
        `nothing was sent and no money moved. ${next}`,
      { cause }
    );
  }
}

/* Changing a label, or the salt, leaves every record kept under it unopenable. */
const SALT = utf8('vault operation in flight on this device');

const keyOf = (me: InFlightOpener, label: 'seal' | 'slot'): Uint8Array => {
  let secret: Uint8Array;
  try {
    secret = fromHex(me.wrappingSecret);
  } catch {
    throw new InFlightKeysNotOpen();
  }
  if (secret.length !== 32) throw new InFlightKeysNotOpen();
  return hkdf(sha256, secret, SALT, utf8(label), 32);
};

/** The name a record is filed under: it says nothing of the vault, or of whatever `parts` name, without the person's key. */
export const slotFor = (me: InFlightOpener, kind: Kind, ...parts: readonly string[]): string =>
  toHex(hmac(sha256, keyOf(me, 'slot'), utf8(JSON.stringify([kind.name, ...parts]))));

/** Seals one record, which opens only as this kind and for what `parts` name. */
export const sealInFlight = (me: InFlightOpener, kind: Kind, parts: readonly string[], value: unknown): unknown =>
  sealRow(keyOf(me, 'seal'), JSON.stringify([kind.name, ...parts]), value);

/** Opens one record. @throws StorageError when the person's key does not open it as this kind, for what `parts` name */
export const openInFlight = (me: InFlightOpener, kind: Kind, parts: readonly string[], sealed: unknown): unknown =>
  openRow(keyOf(me, 'seal'), JSON.stringify([kind.name, ...parts]), sealed);

/** A vault, or whatever else a record is kept for, in the one spelling. */
export const vaultKey = (vault: Hex): string => vault.toLowerCase().replace(/^0x/u, '');

const isSealed = (x: unknown): x is SealedInFlight =>
  typeof x === 'object' && x !== null && 'claim' in x && typeof x.claim === 'string' && 'sealed' in x;

/** What a change leaves in the row: another record under its claim, or none. */
type Left<T> = { readonly record: T; readonly claim: Hex } | null;

/**
 * One kind of record of a vault's money, kept in `records`.
 *
 * @param landsBy when what a record says can no longer happen, epoch ms; a kind that is kept until its day has one
 */
export function sealedOnThisDevice<T extends object>(
  records: RecordsOfOne,
  me: InFlightOpener,
  of: InFlightKind,
  landsBy?: (record: T) => number
): KeptOnThisDevice<T> {
  const kind = VaultMoneyKinds[of];
  const nameOf = (vault: Hex) => ({ kind, sub: [slotFor(me, kind, vaultKey(vault))] });

  const readable = (vault: Hex, row: FoundRow): Kept<T> | null => {
    if (!row.whole || !isSealed(row.value)) return null;
    const { claim, sealed } = row.value;
    try {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the seal binds the kind and the vault, so only a record this person kept as T opens
      return { ...(openInFlight(me, kind, [vaultKey(vault), claim], sealed) as T), claim };
    } catch (e) {
      if (e instanceof StorageError) return null;
      throw e;
    }
  };
  /** The record in a row. One that does not open holds its place until what it records can no longer happen. */
  const inRow = (vault: Hex, row: FoundRow | undefined): Kept<T> | null => {
    if (row === undefined) return null;
    if (!row.whole && row.why.code === 'newer') throw row.why;
    const kept = readable(vault, row);
    if (kept !== null) return kept;
    if (row.until !== null && Date.now() > row.until) return null;
    throw new RecordNotReadHere(of, row.until);
  };
  const changed = <A>(
    vault: Hex,
    decide: (row: FoundRow | undefined) => { readonly left?: Left<T>; readonly answer: A }
  ): Promise<A> => {
    const name = nameOf(vault);
    return overTheStore(() =>
      records.change([name], ([found]) => {
        const { left, answer } = decide(found?.[0]);
        if (left === undefined) return { answer };
        if (left === null) return { drop: [name], answer };
        const { record, claim } = left;
        const value = { claim, sealed: sealInFlight(me, kind, [vaultKey(vault), claim], record) };
        return {
          put: [{ ...name, value, ...(landsBy === undefined ? {} : { until: aDayPast(landsBy(record)) }) }],
          answer
        };
      })
    );
  };
  const newClaim = (): Hex => toHex(randomBytes(16));

  return {
    get: async (vault) => {
      const [found] = await overTheStore(() => records.read([nameOf(vault)]));
      return inRow(vault, found?.[0]);
    },
    claim: (vault, record) =>
      changed<string | null>(vault, (row) => {
        // A kind that goes at a forget costs nothing when it is lost, so one that does not open gives way.
        const givesWay = kind.atForget === 'goes' && row !== undefined && readable(vault, row) === null;
        if (!givesWay && inRow(vault, row) !== null) return { answer: null };
        const claim = newClaim();
        return { left: { record, claim }, answer: claim };
      }),
    reclaim: (vault, earlier, record) =>
      changed<string | null>(vault, (row) => {
        if (inRow(vault, row)?.claim !== earlier) return { answer: null };
        const claim = newClaim();
        return { left: { record, claim }, answer: claim };
      }),
    update: (vault, claim, record) =>
      changed<void>(vault, (row) =>
        inRow(vault, row)?.claim === claim ? { left: { record, claim }, answer: undefined } : { answer: undefined }
      ),
    forget: (vault, claim) =>
      changed<void>(vault, (row) =>
        inRow(vault, row)?.claim === claim ? { left: null, answer: undefined } : { answer: undefined }
      ),
    change: (vault, decide) =>
      changed<void>(vault, (row) => {
        const there = inRow(vault, row);
        const record = decide(there);
        return { left: record === null ? null : { record, claim: newClaim() }, answer: undefined };
      })
  };
}
