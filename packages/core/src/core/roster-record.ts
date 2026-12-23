/** A company's signers as one of its own records, sealed under its roster key and signed on a seat's device, one version at a time; the page and the service both import it. */
import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';
import { directoryEntrySignedBy } from 'midnight-identity/profile/records-key';

import {
  companyRecordOr,
  type SealedCompanyRecord,
  signCompanyFiling,
  verifiedCompanyFiler
} from '../midnight/sealed-record-wire.js';
import type { Hex } from './crypto.js';
import { openRecord, type RecordsKey, sealRecord } from './sealed-records.js';
import type { Role, Signer } from './types.js';
import type { SeatRights } from './vault-approvers.js';
import { vaultKeysAreTheSigners } from './vault-keys.js';

/** The one id a company's roster is filed under. */
export const ROSTER_ID = 'signers';

/** What a roster holds: the company's name and its seated signers. Those waiting for a seat are in its inbox. */
export interface RosterSecrets {
  name: string;
  signers: Signer[];
}

/** Why a change to the roster is not filed from a seat that may not file it: every device would refuse that version. */
export const SEAT_MAY_NOT_FILE_THE_ROSTER =
  "This seat may not file the company's roster as this device reads the company's directory: its " +
  "role files no roster, or it is not a seat that may file one now. A seat whose role may file it, an admin's, makes this change.";

/** One version of a company's roster, sealed and not yet signed, carrying no role: a seat's role is the directory's alone. */
export const sealRoster = (
  company: string,
  roster: RosterSecrets,
  version: number,
  keyEpoch: number,
  viewingKey: Hex
): SealedCompanyRecord => ({
  company,
  kind: 'roster',
  id: ROSTER_ID,
  version,
  keyEpoch,
  sealed: sealRecord<RosterSecrets>(
    'roster',
    company,
    {
      name: roster.name,
      signers: roster.signers.filter((s) => s.status !== 'pending').map(({ role: _theDirectorysAlone, ...s }) => s)
    },
    viewingKey
  ),
  wrapped: []
});

/** A company's roster record, opened with the key its reader holds for the roster. */
export const openRoster = (
  rec: Pick<SealedCompanyRecord, 'company' | 'sealed'>,
  viewingKey: RecordsKey
): RosterSecrets => openRecord<RosterSecrets>('roster', rec.company, rec.sealed, viewingKey);

/** The key epoch a company's first roster is sealed at: the one it is founded at. */
const FOUNDING_ROSTER_EPOCH = 0;

/** A company's first roster as its founding signer's device files it: version 1 at the founding epoch, their entry only, signed by their seat. */
export const signedFoundingRoster = (
  company: string,
  roster: RosterSecrets,
  viewingKey: Hex,
  signingSecret: Hex
): SealedCompanyRecord =>
  signCompanyFiling(sealRoster(company, roster, 1, FOUNDING_ROSTER_EPOCH, viewingKey), signingSecret);

/** Why `rec` is not this company's first roster signed by the seat with `foundingSigningKey`, or null when it is. */
export const foundingRosterRefusal = (rec: unknown, company: string, foundingSigningKey: string): string | null => {
  const read = companyRecordOr(rec, { company, kind: 'roster', id: ROSTER_ID });
  if ('why' in read) return read.why;
  if (read.record.version !== 1) return "it is not the first version of the company's roster";
  if (read.record.keyEpoch !== FOUNDING_ROSTER_EPOCH) return 'it is not sealed at the epoch a company is founded at';
  const filer = verifiedCompanyFiler(read.record);
  if (filer === null) return 'it is not signed, or its signature does not cover it';
  if (filer.toLowerCase() !== String(foundingSigningKey).toLowerCase())
    return "it is signed by a seat other than the founding signer's";
  return null;
};

/** Why a device does not believe one entry of a roster it opened, each a sentence a person can act on: entries are held to their own signer's witnesses. */
export const ROSTER_ENTRY_REFUSAL = Object.freeze({
  'seat-not-on-the-chain': "the seat it names is not one the company's account holds on the chain now",
  'no-entry-of-their-own':
    "the company's directory holds no entry of their own for that seat yet, whose opening shows the " +
    'wallet the seat was made for. They are shown once they open the company on their own device',
  'not-their-signing-key': 'the signing key it gives is not the one their own wallet signed for that seat',
  'vault-keys-not-theirs':
    "its vault keys are not signed by that signer's own signing key, or name another wallet than " +
    'the one their seat was made for',
  'not-their-person':
    "the person it names as the seat's holder is not the person the company's directory holds that seat for",
  'seat-named-twice': 'another entry of this roster already stands for the seat it names, and a seat has one entry',
  'seat-retired':
    "the seat it names has been retired from the company, as the company's records anchor it, so it is no longer " +
    'one of its signers'
} as const);
export type RosterEntryRefusal = keyof typeof ROSTER_ENTRY_REFUSAL;

/** A seat's entry in the company's directory, as the device that reads the roster believes it. */
export interface DirectoryWitness {
  readonly seat: string;
  readonly signingKey: string;
  readonly committeeKey: { readonly tag: string; readonly value: string };
  /** Whether a quorum has retired the seat: a retired seat invites nobody. */
  readonly retired: boolean;
  /** The seat's role, read off the directory's own entry on this read, never off a roster entry; only a role that may file a proposal invites. */
  readonly role: Role | null;
  /** The sign-in the seat's own entry names: a person holds one seat not retired. */
  readonly person: string;
  /** The rights the directory believes the seat holds (`DirectorySeat.rights`): it offers only vaults within them. */
  readonly rights?: SeatRights;
}

/** What a device holds each roster entry to: the chain its own wallet read, the directory it believes, its own key. */
export interface RosterWitnesses {
  readonly accountId: string;
  readonly label: CompanyLabel;
  readonly account: AccountAddress;
  /** Every seat the company's account holds now, as the person's own wallet read it. */
  readonly seatsOnTheChain: readonly string[];
  /** The company's directory as this device believes it. */
  readonly directory: readonly DirectoryWitness[];
  /** This device's own entry and the signing key its own secret makes, the witness for its own entry before its wallet has signed one. */
  readonly own?: { readonly signerId?: string | null; readonly signingPublicKey: string } | null;
  /** The seats an anchored retirement retired, whether or not the chain still holds them: no entry stands for one, and no count includes one. */
  readonly retired?: readonly string[];
}

const low = (h: unknown): string => String(h ?? '').toLowerCase();
const walletOf = (k: { readonly tag: string; readonly value: string } | null | undefined): string =>
  k ? `${low(k.tag)}:${low(k.value)}` : '';

/**
 * Why this device does not believe one roster entry, or null when it does: its seat is held and not retired, and its person, signing key, wallet and vault keys match the believed directory entry for that seat.
 */
export function rosterEntryRefusal(s: Signer, w: RosterWitnesses): RosterEntryRefusal | null {
  const no = (why: RosterEntryRefusal) => why;
  const seat = typeof s.leafCommitment === 'string' ? s.leafCommitment.toLowerCase() : null;
  if (seat !== null && (w.retired ?? []).some((x) => low(x) === seat)) return no('seat-retired');
  if (seat === null || !w.seatsOnTheChain.some((x) => low(x) === seat)) return no('seat-not-on-the-chain');
  const key = low(s.signingPublicKey);
  const inDirectory = w.directory.find((d) => low(d.seat) === seat) ?? null;
  const kept = s.directoryEntry ?? null;
  let wallet: string | null = null;
  if (inDirectory !== null) {
    if (low(inDirectory.signingKey) !== key) return no('not-their-signing-key');
    if (typeof s.userId !== 'string' || s.userId !== inDirectory.person) return no('not-their-person');
    wallet = walletOf(inDirectory.committeeKey);
  }
  if (kept !== null) {
    const st = kept.statement;
    if (
      typeof st !== 'object' ||
      st === null ||
      low(st.seat) !== seat ||
      low(st.signingKey) !== key ||
      !directoryEntrySignedBy(w.label, w.account, kept.committeeKey, st)
    )
      return no('not-their-signing-key');
    if (wallet !== null && wallet !== walletOf(kept.committeeKey)) return no('not-their-signing-key');
  }
  if (wallet === null) {
    const isOwn =
      w.own !== undefined &&
      w.own !== null &&
      typeof w.own.signerId === 'string' &&
      w.own.signerId === s.id &&
      low(w.own.signingPublicKey) === key;
    if (!isOwn) return no('no-entry-of-their-own');
  }
  if (s.vaultKeys !== undefined && s.vaultKeys !== null) {
    if (!vaultKeysAreTheSigners(w.accountId, s)) return no('vault-keys-not-theirs');
    if (wallet !== null && walletOf(s.vaultKeys.committeeKey) !== wallet) return no('vault-keys-not-theirs');
  }
  return null;
}

/** One entry per seat, keeping the believed one (else the first) and the order of `signers`; unseated entries are kept as they are. */
export function oneEntryPerSeat(signers: readonly Signer[], w: RosterWitnesses): Signer[] {
  const rank = (s: Signer): number => (rosterEntryRefusal(s, w) === null ? 1 : 0);
  const standing = new Map<string, Signer>();
  for (const s of signers) {
    if (s.status !== 'active' || typeof s.leafCommitment !== 'string') continue;
    const seat = low(s.leafCommitment);
    const was = standing.get(seat);
    if (was === undefined || rank(s) > rank(was)) standing.set(seat, s);
  }
  const kept = new Set(standing.values());
  return signers.filter((s) => s.status !== 'active' || typeof s.leafCommitment !== 'string' || kept.has(s));
}

/**
 * Whether `signers` still holds an active entry for a seat an anchored retirement retired and the chain no longer holds, so the roster is filed again without it.
 */
export function retiredSeatStillNamed(signers: readonly Signer[], w: RosterWitnesses): boolean {
  return signers.some(
    (s) =>
      s.status === 'active' &&
      rosterEntryRefusal(s, w) === 'seat-retired' &&
      !w.seatsOnTheChain.some((x) => low(x) === low(s.leafCommitment))
  );
}

/** One roster entry a device did not believe: who it names, and why. */
export interface RefusedEntry {
  readonly signerId: string;
  readonly name: string;
  readonly why: RosterEntryRefusal;
}

/**
 * The roster as a device believes it: every entry passing `rosterEntryRefusal`, each refused one with why, and the entries whose records-key statements count for their seats.
 */
export function believedSigners(
  signers: readonly Signer[],
  w: RosterWitnesses
): { readonly believed: Signer[]; readonly refused: RefusedEntry[]; readonly attesting: Signer[] } {
  const believed: Signer[] = [];
  const refused: RefusedEntry[] = [];
  const otherPerson: Signer[] = [];
  const standing = new Set(oneEntryPerSeat(signers, w));
  for (const s of signers) {
    if (s.status !== 'active') {
      believed.push(s);
      continue;
    }
    const why = rosterEntryRefusal(s, w) ?? (standing.has(s) ? null : 'seat-named-twice');
    if (why === 'not-their-person') otherPerson.push(s);
    if (why !== null) {
      refused.push({ signerId: s.id, name: s.name, why });
      continue;
    }
    believed.push(s);
  }
  const stood = new Set(believed.filter((s) => s.status === 'active').map((s) => low(s.leafCommitment)));
  return {
    believed,
    refused,
    attesting: [...believed, ...otherPerson.filter((s) => !stood.has(low(s.leafCommitment)))]
  };
}

/** The seats the chain holds that stay: every one but those an anchored retirement retired, whose removal the chain may not have carried out yet. */
export const seatsStaying = (w: Pick<RosterWitnesses, 'seatsOnTheChain' | 'retired'>): string[] =>
  w.seatsOnTheChain.filter((x) => !(w.retired ?? []).some((r) => low(r) === low(x)));

/** The seats the chain holds that no believed roster entry names; a committee, reader list or approver count is built only when this is empty. */
export const seatsNotBelieved = (believed: readonly Signer[], seatsOnTheChain: readonly string[]): string[] =>
  [...new Set(seatsOnTheChain.map(low))].filter(
    (seat) => !believed.some((s) => s.status === 'active' && low(s.leafCommitment) === seat)
  );
