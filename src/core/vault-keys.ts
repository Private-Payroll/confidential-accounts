/**
 * Which vault keys belong to which signer, said by the sealed roster alone: each signer's two public vault keys in their own entry, signed with their roster signing key; pure, for the page and the service.
 * Warning: whoever holds the company's viewing key can rewrite a roster entry whole, signing key included, and nothing here can tell.
 */
import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';
import {
  directoryEntrySignedBy,
  type DirectoryEntryStatement,
  recordsKeySignedBy
} from 'midnight-identity/profile/records-key';

import { type Hex, type Sealed, sign, verify } from './crypto.js';
import { openRecord, type RecordsKey, sealRecord } from './sealed-records.js';
import type { Account, Signer } from './types.js';

export type VaultKey = { readonly tag: string; readonly value: string };

/** One signer's vault keys as the roster keeps them: the two public keys, their signature over them, and their wallet's statement over the records key and seat. */
export interface SignedVaultKeys {
  readonly committeeKey: VaultKey;
  readonly recordsKey: Hex;
  readonly signature: Hex;
  readonly recordsKeyStatement?: Hex | null;
  /** The seat on the company's account the statement is signed for. */
  readonly recordsKeySeat?: Hex | null;
}

/** What the service keeps about a company's vault keys, with nobody's name on any of it and no wallet key in it. */
export interface CompanyVaultKeyIndex {
  readonly accountId: string;
  /** How many seated signers the index was made from. */
  readonly signerCount: number;
  readonly readers: readonly Hex[];
  readonly filers: readonly Hex[];
}

const fold = (h: string): string => h.trim().toLowerCase();

/** The statement a signer signs: this company, this seat, these two keys. */
export const vaultKeysMessage = (
  accountId: string,
  signerId: string,
  keys: { committeeKey: VaultKey; recordsKey: Hex }
): string =>
  `midnight-accounts:vault-keys:v1:${accountId}:${signerId}:${fold(keys.committeeKey.tag)}:${fold(keys.committeeKey.value)}:${fold(keys.recordsKey)}`;

/** Signs one's own vault keys with one's roster signing secret. */
export const signVaultKeys = (
  accountId: string,
  signerId: string,
  keys: { committeeKey: VaultKey; recordsKey: Hex; recordsKeyStatement?: Hex | null; recordsKeySeat?: Hex | null },
  signingSecret: Hex
): SignedVaultKeys => ({
  committeeKey: { tag: fold(keys.committeeKey.tag), value: fold(keys.committeeKey.value) },
  recordsKey: fold(keys.recordsKey) as Hex,
  signature: sign(vaultKeysMessage(accountId, signerId, keys), signingSecret),
  ...(keys.recordsKeyStatement && keys.recordsKeySeat
    ? { recordsKeyStatement: fold(keys.recordsKeyStatement) as Hex, recordsKeySeat: fold(keys.recordsKeySeat) as Hex }
    : {})
});

/** Whether a roster entry's vault keys are signed by that entry's own signing key. */
export const vaultKeysAreTheSigners = (
  accountId: string,
  signer: Pick<Signer, 'id' | 'signingPublicKey' | 'vaultKeys'>
): boolean =>
  signer.vaultKeys !== undefined &&
  signer.vaultKeys !== null &&
  verify(vaultKeysMessage(accountId, signer.id, signer.vaultKeys), signer.vaultKeys.signature, signer.signingPublicKey);

/** One seated signer's vault keys, read from the roster: null where they gave none or what is there is not theirs. */
export interface RosterVaultKeys {
  readonly signerId: string;
  readonly userId: string | null;
  readonly name: string;
  readonly filingKey: Hex;
  readonly keys: {
    readonly committeeKey: VaultKey;
    readonly recordsKey: Hex;
    /** The wallet's signature by the committee key over the records key and seat, or null where the entry carries none. */
    readonly recordsKeyStatement: Hex | null;
    /** The seat that statement is signed for, or null where the entry carries none. */
    readonly recordsKeySeat: Hex | null;
  } | null;
}

export function rosterVaultKeys(account: Pick<Account, 'id' | 'signers'>): RosterVaultKeys[] {
  return account.signers
    .filter((s) => s.status === 'active')
    .map((s) => ({
      signerId: s.id,
      userId: s.userId,
      name: s.name,
      filingKey: fold(s.signingPublicKey) as Hex,
      keys: vaultKeysAreTheSigners(account.id, s)
        ? {
            committeeKey: { tag: fold(s.vaultKeys!.committeeKey.tag), value: fold(s.vaultKeys!.committeeKey.value) },
            recordsKey: fold(s.vaultKeys!.recordsKey) as Hex,
            recordsKeyStatement:
              s.vaultKeys!.recordsKeyStatement && s.vaultKeys!.recordsKeySeat
                ? (fold(s.vaultKeys!.recordsKeyStatement) as Hex)
                : null,
            recordsKeySeat:
              s.vaultKeys!.recordsKeyStatement && s.vaultKeys!.recordsKeySeat
                ? (fold(s.vaultKeys!.recordsKeySeat) as Hex)
                : null
          }
        : null
    }));
}

const byValue = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The index the service keeps, made from the roster: sorted, and with no names. */
export function vaultKeyIndexOf(account: Pick<Account, 'id' | 'signers'>): CompanyVaultKeyIndex {
  const roster = rosterVaultKeys(account);
  const given = roster.flatMap((r) => (r.keys === null ? [] : [r.keys]));
  return {
    accountId: account.id,
    signerCount: roster.length,
    readers: given.map((k) => k.recordsKey).sort(byValue),
    filers: roster.map((r) => r.filingKey).sort(byValue)
  };
}

/** Why the records keys the service reports are not exactly the roster's, or null: none it does not name, and unless `complete` is false none left out. */
export function whyNotTheRostersReaders(
  readers: readonly Hex[],
  roster: readonly RosterVaultKeys[],
  opts: { complete: boolean } = { complete: true }
): string | null {
  const named = new Set(roster.flatMap((r) => (r.keys === null ? [] : [fold(r.keys.recordsKey)])));
  const stranger = readers.filter((k) => !named.has(fold(k))).length;
  if (stranger > 0) {
    return (
      `this service reports ${stranger} records key(s) the company's own roster does not name, so the vault's secret ` +
      'is not wrapped to them. Reload the page, and if it happens again, contact support.'
    );
  }
  if (!opts.complete) return null;
  const reported = new Set(readers.map(fold));
  const missing = [...named].filter((k) => !reported.has(k)).length;
  return missing === 0
    ? null
    : `this service left ${missing} records ${missing === 1 ? 'key' : 'keys'} the company's own roster names out of the ` +
        `vault, so ${missing === 1 ? 'that signer' : 'those signers'} could not read the vault's records. The vault is ` +
        'not set up from here. Reload the page, and if it happens again, contact support.';
}

export class VaultKeysNotYours extends Error {
  constructor() {
    super(
      'these vault keys were not set up from your own seat on this company, so they are not kept. Open the ' +
        'company on this device again and set them up from Vaults.'
    );
    this.name = 'VaultKeysNotYours';
  }
}

/** A signer giving their records key again with a statement that does not verify for their committee key or seat; the earlier statement is kept. */
export class RecordsKeyNotSignedForYourSeat extends VaultKeysNotYours {
  constructor() {
    super();
    this.message =
      'your records key was not signed by your own wallet for the seat you hold on this company, so it is ' +
      'not kept; any records key given before stays as it was. Open the company with your own wallet on this device and set up its ' +
      'vaults again.';
    this.name = 'RecordsKeyNotSignedForYourSeat';
  }
}

/** A signer giving different vault keys from the ones their roster entry already carries. */
export class VaultKeysAlreadyGiven extends Error {
  constructor() {
    super(
      'you already set up different vault keys for this company, from a different wallet. The first ones are ' +
        "kept and these are not. Open the company with that wallet, or ask the company's signers to remove you and " +
        'invite you again.'
    );
    this.name = 'VaultKeysAlreadyGiven';
  }
}

/** Somebody with no seat on the company giving vault keys for it. */
class NoSeatToGiveKeysFor extends Error {
  constructor() {
    super('only a signer with access to this company sets up vault keys for it. Ask a signer to grant you access.');
    this.name = 'NoSeatToGiveKeysFor';
  }
}

/** Whether a wallet's statement over a records key is for this signer's seat: signed by their committee key over their records key, on the company's account and label. */
export const recordsKeyIsForTheSeat = (
  label: CompanyLabel,
  account: AccountAddress,
  seat: Pick<Signer, 'leafCommitment'>,
  keys: { readonly committeeKey: VaultKey; readonly recordsKey: Hex },
  statement: Hex,
  signedSeat: Hex
): boolean => {
  const ownSeat = typeof seat.leafCommitment === 'string' ? seat.leafCommitment.toLowerCase() : null;
  return (
    ownSeat !== null &&
    signedSeat.toLowerCase() === ownSeat &&
    recordsKeySignedBy(
      label,
      account,
      { tag: keys.committeeKey.tag, value: keys.committeeKey.value.toLowerCase() },
      { recordsKey: keys.recordsKey.toLowerCase(), seat: signedSeat.toLowerCase(), signature: statement.toLowerCase() }
    )
  );
};

/**
 * One signer's vault keys written into their own roster entry, `'already-given'`, or a refusal: signed with that entry's own key, given once, a new statement kept only when it verifies.
 */
export function rosterWithVaultKeys<R extends { readonly signers: readonly Signer[] }>(
  roster: R,
  accountId: string,
  label: CompanyLabel,
  account: AccountAddress,
  signerId: string,
  given: SignedVaultKeys
): R | 'already-given' {
  const seat = roster.signers.find((s) => s.id === signerId && s.status === 'active');
  if (seat === undefined) throw new NoSeatToGiveKeysFor();
  if (!vaultKeysAreTheSigners(accountId, { ...seat, vaultKeys: given })) throw new VaultKeysNotYours();
  const statement = given.recordsKeyStatement ?? null;
  const signedSeat = given.recordsKeySeat ?? null;
  let kept: NonNullable<Signer['vaultKeys']>;
  if (seat.vaultKeys) {
    const same =
      seat.vaultKeys.committeeKey.value.toLowerCase() === given.committeeKey.value.toLowerCase() &&
      seat.vaultKeys.recordsKey.toLowerCase() === given.recordsKey.toLowerCase();
    if (!same) throw new VaultKeysAlreadyGiven();
    if (
      statement === null ||
      signedSeat === null ||
      (statement === (seat.vaultKeys.recordsKeyStatement ?? null) &&
        signedSeat === (seat.vaultKeys.recordsKeySeat ?? null))
    ) {
      return 'already-given';
    }
    if (!recordsKeyIsForTheSeat(label, account, seat, seat.vaultKeys, statement, signedSeat))
      throw new RecordsKeyNotSignedForYourSeat();
    kept = { ...seat.vaultKeys, recordsKeyStatement: statement, recordsKeySeat: signedSeat };
  } else {
    if (
      statement !== null &&
      signedSeat !== null &&
      !recordsKeyIsForTheSeat(label, account, seat, given, statement, signedSeat)
    ) {
      throw new RecordsKeyNotSignedForYourSeat();
    }
    kept = {
      committeeKey: { ...given.committeeKey },
      recordsKey: given.recordsKey,
      signature: given.signature,
      ...(statement !== null && signedSeat !== null
        ? { recordsKeyStatement: statement, recordsKeySeat: signedSeat }
        : {})
    };
  }
  return { ...roster, signers: roster.signers.map((s) => (s.id === signerId ? { ...s, vaultKeys: kept } : s)) };
}

/** A new signer's vault keys offered before they can file the roster: public keys and signatures, a waiting slot a believed seat folds into the roster after checking. */
export interface OpenedVaultKeysOffer {
  /** The roster entry the keys are signed for. */
  readonly signerId: string;
  readonly entry: { readonly committeeKey: VaultKey; readonly statement: DirectoryEntryStatement };
  readonly keys: SignedVaultKeys;
}

/** An offer as the service keeps it: seat, filing key and records key beside it, everything the wallet signed (and its key) sealed under the roster key. */
export interface VaultKeysOffer {
  /** The signed-in person who offered it. The service's attribution, checked against who is signed in. */
  readonly person: string;
  readonly seat: Hex;
  readonly signingKey: Hex;
  readonly recordsKey: Hex;
  readonly sealed: Sealed;
}

const HEX64 = /^[0-9a-f]{64}$/u;
const HEX = /^[0-9a-f]{0,65536}$/u;

/** An offer's own content sealed for the service to keep: the plain fields read off it, the rest sealed under the roster key. */
export const sealVaultKeysOffer = (
  company: string,
  offer: OpenedVaultKeysOffer,
  viewingKey: Hex
): Omit<VaultKeysOffer, 'person'> => ({
  seat: fold(String(offer.entry.statement.seat)) as Hex,
  signingKey: fold(String(offer.entry.statement.signingKey)) as Hex,
  recordsKey: fold(offer.keys.recordsKey) as Hex,
  sealed: sealRecord<OpenedVaultKeysOffer>(
    'roster',
    company,
    {
      signerId: offer.signerId,
      entry: {
        committeeKey: { tag: offer.entry.committeeKey.tag, value: offer.entry.committeeKey.value },
        statement: offer.entry.statement
      },
      keys: offer.keys
    },
    viewingKey
  )
});

/** An offer as the company keeps it, only the kept fields, or null when it is not one in its shape; nothing in it is believed. */
export const offerAsKept = (o: unknown, person: string): VaultKeysOffer | null => {
  if (typeof o !== 'object' || o === null) return null;
  const x = o as Partial<VaultKeysOffer>;
  const sealed = x.sealed as Partial<Sealed> | undefined;
  const hex64 = (v: unknown): v is string => typeof v === 'string' && HEX64.test(v.toLowerCase());
  if (
    !hex64(x.seat) ||
    !hex64(x.signingKey) ||
    !hex64(x.recordsKey) ||
    typeof sealed !== 'object' ||
    sealed === null ||
    typeof sealed.iv !== 'string' ||
    typeof sealed.tag !== 'string' ||
    typeof sealed.body !== 'string' ||
    !HEX.test(sealed.iv) ||
    !HEX.test(sealed.tag) ||
    !HEX.test(sealed.body)
  )
    return null;
  return {
    person,
    seat: fold(x.seat) as Hex,
    signingKey: fold(x.signingKey) as Hex,
    recordsKey: fold(x.recordsKey) as Hex,
    sealed: { iv: sealed.iv as Hex, tag: sealed.tag as Hex, body: sealed.body as Hex }
  };
};

/** An offer served that does not read as one the company keeps. */
class ServedOfferNotKept extends Error {
  constructor() {
    super('it is not an offer of vault keys as the company keeps them');
    this.name = 'ServedOfferNotKept';
  }
}

/** One open offer of vault keys as served, read as the company keeps it. @throws ServedOfferNotKept when it is not one. */
export const servedOfferOf = (body: unknown): VaultKeysOffer => {
  const person = typeof body === 'object' && body !== null && 'person' in body ? body.person : undefined;
  const offer = typeof person === 'string' ? offerAsKept(body, person) : null;
  if (offer === null) throw new ServedOfferNotKept();
  return offer;
};

const isAnObject = (v: unknown): v is object => typeof v === 'object' && v !== null;

/** Why an offer's shape is not one of vault keys a wallet signed, or null: the fields every later check reads. */
function offerShapeRefusal(offer: unknown): string | null {
  if (!isAnObject(offer)) return 'it is not an offer of vault keys';
  const signerId = 'signerId' in offer ? offer.signerId : undefined;
  if (typeof signerId !== 'string' || signerId.length === 0 || signerId.length > 64) return 'it names no signer';
  const e = 'entry' in offer ? offer.entry : undefined;
  if (
    !isAnObject(e) ||
    !('statement' in e) ||
    !isAnObject(e.statement) ||
    !('committeeKey' in e) ||
    !isAnObject(e.committeeKey)
  ) {
    return "it carries no directory entry signed by the signer's wallet";
  }
  const k = 'keys' in offer ? offer.keys : undefined;
  if (
    !isAnObject(k) ||
    !('committeeKey' in k) ||
    !isAnObject(k.committeeKey) ||
    !('recordsKey' in k) ||
    typeof k.recordsKey !== 'string' ||
    !('signature' in k) ||
    typeof k.signature !== 'string'
  )
    return 'it carries no signed vault keys';
  return null;
}

/** Whether an offer has the shape of vault keys a wallet signed, as `offerShapeRefusal` reads it. */
const isOpenedVaultKeysOffer = (offer: unknown): offer is OpenedVaultKeysOffer => offerShapeRefusal(offer) === null;

/** A kept offer opened on a member's device, or why not: it does not open, or the plain fields kept beside it differ from those sealed inside. */
export const openVaultKeysOffer = (
  company: string,
  kept: VaultKeysOffer,
  viewingKey: RecordsKey
): OpenedVaultKeysOffer | string => {
  let o: unknown;
  try {
    o = openRecord<unknown>('roster', company, kept.sealed, viewingKey);
  } catch {
    return "it does not open under the company's roster key";
  }
  /* The guard is offerShapeRefusal(o) === null, so where it fails the refusal names why. */
  if (!isOpenedVaultKeysOffer(o)) return offerShapeRefusal(o)!;
  if (
    fold(String(o.entry.statement.seat)) !== fold(kept.seat) ||
    fold(String(o.entry.statement.signingKey)) !== fold(kept.signingKey) ||
    fold(o.keys.recordsKey) !== fold(kept.recordsKey)
  ) {
    return 'the seat or keys kept beside it are not the ones sealed in it';
  }
  return o;
};

/** Why `offer` is not one this company keeps, or null: its wallet's directory entry, records key and roster-entry signature must all verify; the seat itself is the chain's question. */
export const vaultKeysOfferRefusal = (
  label: CompanyLabel,
  account: AccountAddress,
  accountId: string,
  offer: unknown
): string | null => {
  if (!isOpenedVaultKeysOffer(offer)) return offerShapeRefusal(offer);
  const { entry: e, keys: k } = offer;
  if (!directoryEntrySignedBy(label, account, e.committeeKey, e.statement)) {
    return "its directory entry is not signed by the signer's wallet for this company";
  }
  if (
    fold(e.committeeKey.tag) !== fold(k.committeeKey.tag) ||
    fold(e.committeeKey.value) !== fold(k.committeeKey.value)
  ) {
    return 'its vault keys name another committee key than the wallet that signed its entry';
  }
  if (fold(String(e.statement.wrappingKey)) !== fold(k.recordsKey))
    return 'its records key is not the one its entry names';
  let ok: boolean;
  try {
    ok = verify(vaultKeysMessage(accountId, offer.signerId, k), k.signature, String(e.statement.signingKey));
  } catch {
    ok = false;
  }
  return ok ? null : 'its vault keys are not signed by the signing key its own directory entry names';
};
