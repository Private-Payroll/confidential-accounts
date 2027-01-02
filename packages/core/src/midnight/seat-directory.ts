/** A company's seat directory: the entries and changes the service keeps and a device judges, loading no WebAssembly. */
import type { AccountAddress } from 'midnight-identity/profile/company-label';
import type { AccountSeats, DirectoryEntryStatement, RecordsKeyStatement } from 'midnight-identity/profile/records-key';

import { canonical, type Hex, type Sealed, sign, verify } from '../core/crypto.js';
import type { SignedSeatInvitation } from '../core/invitation.js';
import type { Role } from '../core/roles.js';
import { type LeafOf, openSeatProof, sealSeatProof, type SeatOpening, type SeatProof } from '../core/seat-opening.js';
import type { SeatRights } from '../core/vault-approvers.js';
import { exactly, HEX_OR_EMPTY, HEX64, HEX128 } from './directory-change-shape.js';
import type { CompanyRecordKind, WireRecord } from './sealed-record-wire.js';

export type { CompanyRecordKind };

export { FILING_REFUSAL, type FilingRefusal, filingRefusalOf, mayFileTheRecord } from './filing-refusal.js';

/* What each role may file is held once, with the roles themselves. */
export { type FiledKind, MAY_FILE, mayFile, mayInvite } from '../core/roles.js';

/* Whether the chain holds a seat now, and the service's readings of a seat, are kept apart from the replay. */
export {
  ACTING_REFUSAL,
  type ActingRefusal,
  actingSeatOf,
  filerSeatIn,
  filerSeatOf,
  notOnTheChainNow,
  type ServerSeatRefusal,
  signerSeatOf
} from './seat-held-now.js';

/** The key one record's versions are counted under, in a retirement record's boundary. */
export const vaultRecordKey = (vault: string, record: WireRecord): string => `vault:${vault}:${record}`;
export const companyRecordKey = (kind: CompanyRecordKind, id: string): string => `${kind}:${id}`;

/** A committee key, as the chain lists it. */
export interface CommitteeKey {
  readonly tag: string;
  readonly value: string;
}

/** What anyone may read of an entry: the account, the seat, its filing key and its records key. */
export type EntryStatement = Omit<DirectoryEntryStatement, 'signature'>;

/** One seat's entry: what anyone may read, its proof sealed under the roster key, and its filing key's signature. */
export interface DirectoryEntry {
  /**
   * The signed-in person who filed it. The server sets this and checks it against who is signed in; a device does not
   * rely on it.
   */
  readonly person: string;
  readonly statement: EntryStatement;
  /** The seat's proof, sealed under the company's roster key: only a member's device opens it. */
  readonly proof: Sealed;
  /** The ed25519 signature by the filing key the statement names over the entry (`entryFilingMessage`), 128 lower-case hex characters. */
  readonly signature: Hex;
}

const ENTRY_DOMAIN = 'confidential-accounts/seat-directory-entry/v1';

/** The exact text an entry's filing key signs: the company, the person, the statement and the sealed proof. */
export const entryFilingMessage = (
  company: string,
  entry: Pick<DirectoryEntry, 'person' | 'statement' | 'proof'>
): string =>
  canonical({ domain: ENTRY_DOMAIN, company, person: entry.person, statement: entry.statement, proof: entry.proof });

/** This seat's own entry, made on its device: its wallet's statement, its proof sealed, all signed by its filing key. */
export const directoryEntryMade = (input: {
  readonly company: string;
  readonly person: string;
  readonly committeeKey: CommitteeKey;
  /** The statement the seat's wallet signed. */
  readonly signed: DirectoryEntryStatement;
  readonly opening: SeatOpening;
  /** Who the seat is for, as the seat that invited signed it; absent only for the founding seat. */
  readonly invited?: SignedSeatInvitation;
  readonly signingSecret: Hex;
  readonly viewingKey: Hex;
}): DirectoryEntry => {
  const { signature, ...statement } = input.signed;
  const lower = {
    account: statement.account.toLowerCase(),
    signingKey: statement.signingKey.toLowerCase(),
    wrappingKey: statement.wrappingKey.toLowerCase(),
    seat: statement.seat.toLowerCase()
  };
  const proof = sealSeatProof(
    input.company,
    {
      committeeKey: input.committeeKey,
      signature,
      opening: input.opening,
      ...(input.invited === undefined ? {} : { invited: input.invited })
    },
    input.viewingKey
  );
  const unsigned = { person: input.person, statement: lower, proof };
  return { ...unsigned, signature: sign(entryFilingMessage(input.company, unsigned), input.signingSecret) };
};

/** The keys an entry may have, and a statement's: the service keeps nothing else, so nothing else can be carried in the open. */
const ENTRY_FIELDS = ['person', 'proof', 'signature', 'statement'];
const STATEMENT_FIELDS = ['account', 'seat', 'signingKey', 'wrappingKey'];
const PROOF_FIELDS = ['body', 'iv', 'tag'];

/**
 * Why an entry is not well formed, for this account, and signed by the filing key it names; or null. The service and a
 * member's device both apply this rule first. It opens no proof.
 */
export const entryFilingRefusal = (
  company: string,
  account: AccountAddress,
  entry: DirectoryEntry
): DirectoryRefusalCode | null => {
  const s = entry?.statement as Partial<EntryStatement> | undefined;
  const p = entry?.proof as Partial<Sealed> | undefined;
  if (
    typeof entry !== 'object' ||
    entry === null ||
    !exactly(entry, ENTRY_FIELDS) ||
    typeof entry.person !== 'string' ||
    entry.person.length === 0 ||
    typeof s !== 'object' ||
    s === null ||
    !exactly(s, STATEMENT_FIELDS) ||
    ![s.account, s.signingKey, s.wrappingKey, s.seat].every((k) => typeof k === 'string' && HEX64.test(k)) ||
    s.signingKey === s.wrappingKey ||
    typeof p !== 'object' ||
    p === null ||
    !exactly(p, PROOF_FIELDS) ||
    ![p.iv, p.tag, p.body].every((x) => typeof x === 'string' && HEX_OR_EMPTY.test(x)) ||
    typeof entry.signature !== 'string' ||
    !HEX128.test(entry.signature)
  )
    return 'not-a-change';
  /* Entered for this company's account and no other: an entry for another account decides nothing here. */
  if (s.account !== String(account).toLowerCase()) return 'entry-not-for-this-account';
  if (!verify(entryFilingMessage(company, entry), entry.signature, entry.statement.signingKey))
    return 'entry-not-filed-by-its-key';
  return null;
};

/** One staying seat's copy of a change's pay key: `sealPayKeyTo`'s bytes, the same the seat may keep on the chain. */
export interface PayKeyCopy {
  readonly seat: string;
  readonly sealed: Hex;
}

/** One seat's signature over a change, with the filing key it is checked against. */
export interface SeatSignature {
  readonly publicKey: Hex;
  readonly signature: Hex;
}

export type DirectoryChange =
  /** A seat's own entry, signed by its filing key and its proof by its wallet. */
  | { readonly kind: 'claim'; readonly entry: DirectoryEntry }
  /**
   * A seat retired, as the removal the chain carried out recorded it. `statement` is the leaving seat's records-key
   * statement; it keeps what the seat filed before its removal was raised readable.
   */
  | {
      readonly kind: 'retire';
      readonly seat: string;
      readonly statement?: RecordsKeyStatement;
      readonly threshold: number;
    }
  /**
   * The company's new pay key sealed to each staying seat, the old company key sealed under the new one, and the link
   * to the pay key it replaces. `replaces` is given when that key is not the newest one.
   */
  | {
      readonly kind: 'rotate';
      readonly epoch: number;
      readonly keyCheck: Hex;
      readonly after: number;
      readonly wraps: readonly PayKeyCopy[];
      readonly previous: Sealed;
      readonly previousPayKey: Hex;
      readonly waiting: readonly Hex[];
      readonly repairs?: number;
      readonly replaces?: number;
      readonly signatures: readonly [SeatSignature];
    };
/** A seat's retirement, believed only from the removal the chain carried. */
export type RetireChange = Extract<DirectoryChange, { kind: 'retire' }>;
/** A change of the company's key, signed by the one seat that filed it. */
export type RotateChange = Extract<DirectoryChange, { kind: 'rotate' }>;
/** A change to seats already entered: a retirement, or one seat's change of key. */
export type SeatChange = RetireChange | RotateChange;

/** One version of a company's directory, as it is filed and served. */
export interface DirectoryFiling {
  readonly company: string;
  readonly version: number;
  readonly change: DirectoryChange;
}

const QUORUM_DOMAIN = 'confidential-accounts/seat-directory-change/v1';

/** The exact text the seat filing a change of key signs: the change without its signature, for this version. */
export const directoryChangeMessage = (
  company: string,
  version: number,
  change: Omit<RotateChange, 'signatures'>
): string => canonical({ domain: QUORUM_DOMAIN, company, version, change });

/** A seat as the directory holds it once its filings are read. */
export interface DirectorySeat {
  readonly seat: string;
  readonly person: string;
  readonly signingKey: Hex;
  readonly wrappingKey: Hex;
  /** The seat's wallet key as its opening proves it, set only where a member's device believed the entry. */
  readonly committeeKey?: CommitteeKey;
  readonly opening?: SeatOpening;
  readonly role: Role | null;
  /** Who the seat may approve for, worked out on a member's device as the entry is believed; never filed or sent. */
  readonly rights?: SeatRights;
  /** Null while the seat is not retired; once it is, what it filed is read only up to its removal's raise. */
  readonly retired: true | null;
  /** Once retired: the records-key statement its own wallet signed, as its retirement carries it. */
  readonly retiredStatement?: RecordsKeyStatement;
  /** Once retired on a member's device: the directory version that retired it, which the next change of key follows. */
  readonly retiredAt?: number;
}

/** A change of the company's key a member's device believed, at the directory version that carried it. */
export interface DirectoryRotation {
  readonly version: number;
  readonly epoch: number;
  readonly keyCheck: Hex;
  readonly after: number;
  readonly repairs?: number;
  /** The older epoch whose key it replaces, when it is not the one just before. */
  readonly replaces?: number;
  /** The seat that filed it. */
  readonly by?: string;
}

export interface Directory {
  readonly company: string;
  readonly version: number;
  readonly seats: readonly DirectorySeat[];
  /** Every change of the company's key a member's device believed, oldest first; absent until one is. */
  readonly rotations?: readonly DirectoryRotation[];
  /**
   * The filing keys of the entries a member's device could not open while it lacks one of the company's keys. Nothing
   * is believed of them and nothing is held against them. Absent on a device that holds every key.
   */
  readonly unopened?: readonly Hex[];
}

export const emptyDirectory = (company: string): Directory => ({ company, version: 0, seats: [] });

/**
 * The seats a change of the company's key is wrapped to: every seat not retired that the account holds.
 * @param held the seats the account holds; when unknown, every seat not retired
 */
export const seatsGivenTheKey = (
  seats: readonly DirectorySeat[],
  held: readonly string[] | undefined
): DirectorySeat[] => seats.filter((x) => x.retired === null && (held === undefined || held.includes(x.seat)));

/** Why a filing or a read of the directory is refused. Each is a sentence a person can act on. */
export const DIRECTORY_REFUSAL = {
  'not-this-company': 'that filing is for another company, so it is not filed here.',
  'not-the-next-version':
    "that is not the next version of this company's directory. Read the directory again and file the change on what it holds now.",
  'not-your-entry':
    "that entry names another person. A seat's entry is filed by the person who holds the seat, from their own device.",
  'not-a-member': 'that person is not a member of this company, so they hold no seat to enter.',
  'no-account': 'this company has no account on the chain, so no seat can be entered. Create a new company.',
  'key-not-in-its-leaf':
    "that entry is not believed: its seat's opening does not show that the seat was made for the wallet key that signed it. Take the seat again on the device that holds it.",
  'entry-not-signed':
    'that entry is not signed by the wallet of the seat it names, for this company. Ask your wallet to sign your entry again.',
  'entry-not-for-this-account': "that entry names another account than this company's, so it is not entered here.",
  'entry-not-filed-by-its-key':
    'that entry is not signed by the filing key it names, so it is not entered. Enter the seat again from the device that took it.',
  'entry-not-opened':
    "that entry's wallet key and opening are not sealed under this company's key as this device holds it, so it is not believed. Enter the seat again from the device that took it.",
  'seat-not-seated': "the seat that entry names is not one the company's account holds now, so it has no entry.",
  'seat-taken': 'this device already believes an earlier entry for that seat, and believes one entry per seat.',
  'key-taken':
    "that filing, records or committee key is already an entry's this device believes, and a key belongs to one entry.",
  'person-has-a-seat': "this device already believes an entry by that person in this company's directory.",
  'not-invited':
    'that entry carries no invitation a seat of this company signed for it, so it is not believed. A seated signer invites the person again, and their device files its entry again.',
  'reader-not-seated':
    "the invitation that entry carries offers a reader role, which holds no seat on the company's account, so it is not believed. Read access is given on the Roles tab in Settings.",
  'rights-not-the-roles':
    "the seat that entry names was seated with other rights than its invitation's role gives on the vaults it names, so it is not believed. A seated signer invites the person again, at the rights of their role.",
  'role-not-known':
    'the invitation that entry carries names a role no seat of a company can hold, so it is not believed. A seated signer invites the person again at one of the roles a seat can hold.',
  'invited-someone-else':
    'the invitation that entry carries is for another person than the one the entry names, so it is not believed.',
  'inviter-not-seated':
    'the invitation that entry carries was not signed by a seat this directory holds and has not retired, so it is not believed. A seated signer invites the person again.',
  'not-the-invitation-it-replaces':
    'that entry carries a re-issued invitation that is not the one a seat of this company signed when that seat was proposed, for the same person, name, role and seat, so it is not believed. A seated signer re-issues it again from the proposal that seated it.',
  'inviter-may-not-invite':
    'the invitation that entry carries was signed by a seat whose role may not file a proposal, and only such a seat invites anybody, so it is not believed. A seated signer whose role may file one invites the person again.',
  'not-the-approved-invitation':
    'the invitation that entry carries does not name a proposal raised to seat it, or does not make the proposal it names, so it is not the invitation the approvers approved and may name another role, and it is not believed. A seated signer invites the person again.',
  'vaults-beyond-the-inviter':
    'the invitation that entry carries offers vaults beyond the ones the seat that signed it holds itself, so it is not believed. A seated signer whose rights reach those vaults, or every vault, invites the person again.',
  'invited-another-leaf':
    'the invitation that entry carries names no seat, or another seat than the one the entry names, so it is not believed. A seated signer invites the person again.',
  'no-such-seat': 'that change names a seat the directory has no entry for.',
  'seat-retired': 'that seat has been retired, so it cannot be changed or sign a change.',
  'statement-not-the-leavers':
    "that retirement does not carry the records-key statement the leaving seat's own wallet signed for that seat, so the records it filed could not be read once it leaves. Raise the retirement again with the statement its roster entry holds.",
  'not-signed': 'one of the signatures on that change does not verify. Have the change signed again.',
  'twice-by-one-seat': 'one seat signed that change twice, and a seat counts once.',
  'seat-still-held':
    "the company's account still holds the seat that retirement names, so it is not retired: a seat is retired only once the chain has taken it off.",
  'retirement-not-carried':
    "no removal the company's account carried names that retirement, so it is not believed: a seat is retired only as the chain recorded its removal.",
  'below-quorum':
    "not enough of the company's seats signed that change: it needs as many as a change of who is seated needs on the company's account, the higher of its threshold and the approvals a policy change needs.",
  'not-a-change': "that is not a change to a company's directory.",
  'filer-not-seated':
    "that change of the company's key is signed by a key that is no seat this directory holds on the company's account now, so it is not believed. A seat the account holds changes the key.",
  'filer-may-not-rotate':
    "that change of the company's key was filed by a seat whose role may not file a proposal, and only such a seat changes the key, so it is not believed. A seated signer whose role may file one changes the key again.",
  'not-the-next-epoch':
    "that change of the company's key does not move it on by exactly one from the key this directory holds now, so it is not believed. Read the directory again and change the key from the one it holds.",
  'no-retirement-since':
    "that change of the company's key does not follow the newest retirement filed since the key last changed, so it is not believed. The key changes after a seat is retired: read the directory again and change it after that retirement.",
  'wraps-not-the-seats':
    "that change of the company's key is not wrapped to exactly the seats this directory holds that are not retired and that the account held as it was anchored, so it is not believed. Read the directory again and change the key for the seats it holds now.",
  'not-a-repair':
    "that repair of the company's key does not name the newest key, so it is not believed. Read the directory again and repair the newest key.",
  'replaces-a-change-still-held':
    "that change of the company's key replaces an older key than the newest, and a newer change it passes over was filed by a seat not retired since, or still held by the company's account, so it is not believed. Change the key from the newest key, or wait until the seat that filed the newer change is removed."
} as const;
export type DirectoryRefusalCode = keyof typeof DIRECTORY_REFUSAL;

export class DirectoryRefused extends Error {
  constructor(readonly code: DirectoryRefusalCode) {
    super(DIRECTORY_REFUSAL[code]);
    this.name = 'DirectoryRefused';
  }
}

/** What the chain says about the company's account, as the checker read it. */
export interface ChainHolders {
  /** The committee the account lists, and every seat it holds now. */
  readonly seats: AccountSeats;
  /** The approvals the account requires. */
  readonly approvals: number;
  /** The approvals a change of who is seated needs on the account (`seatBarOf`). */
  readonly seatBar: number;
}

/** Who held the account as the signers' rules count it: read now from the wallet, or as an anchor call checked it. */
export interface AccountHeld {
  readonly approvals: number;
  readonly seats: readonly string[];
  /** The approvals a change of who is seated needed then (`seatBarOf`); a retirement is held to it, as a removal is. */
  readonly seatBar: number;
}

/** The digest the account recorded for a seat's retirement as it carried the seat's removal, or null where it holds none. */
export type RetiredOnChain = (seat: string) => string | null;

/**
 * Who judges an entry. The service holds no roster key, so it keeps every well-formed entry and opens no proof. A
 * member's device opens each proof and believes the entry only when the proof shows its wallet key belongs to the seat.
 */
export type EntryJudge =
  | { readonly by: 'the-server'; readonly retiredOnChain: RetiredOnChain }
  | {
      readonly by: 'a-member';
      readonly retiredOnChain: RetiredOnChain;
      readonly proofOf: (entry: DirectoryEntry) => SeatProof | null;
      readonly leafOf: LeafOf;
      /** The seat the account's deploy seated, as the person's own wallet read it: the one entry believed without an invitation. */
      readonly founding: string | null;
      /** The seat an invitation's proposal took, as the account's history shows it; absent where it cannot be read. */
      readonly invitedLeafOf?: (proposal: string) => string | null;
      /** The proposal an invitation's own salt makes, worked out on this device; absent where it cannot be. */
      readonly proposalMadeBy?: (invited: SignedSeatInvitation) => string | null;
      /** Whether this device lacks a key of the company as `dir` holds its key's changes; absent, it holds every one. */
      readonly lacksAKey?: (dir: Directory) => boolean;
    };

/** The service's judge, believing a retirement from its own read of the account. */
export const atTheServer = (retiredOnChain: RetiredOnChain): EntryJudge =>
  Object.freeze({ by: 'the-server', retiredOnChain });

/**
 * Each entry's proof, opened once by trying every roster key this device holds, because a seat seated after a change of
 * key seals under a later one. Null where no key opens it.
 */
export const proofsOpenedWith = (
  company: string,
  viewingKeys: readonly Parameters<typeof openSeatProof>[2][]
): ((entry: DirectoryEntry) => SeatProof | null) => {
  const opened = new WeakMap<object, SeatProof | null>();
  return (entry) => {
    const sealed = entry?.proof;
    if (typeof sealed !== 'object' || sealed === null) return null;
    if (!opened.has(sealed)) {
      let proof: SeatProof | null = null;
      for (const key of viewingKeys) {
        proof = openSeatProof(company, sealed, key);
        if (proof !== null) break;
      }
      opened.set(sealed, proof);
    }
    return opened.get(sealed) ?? null;
  };
};

/** A member's device's judge: each proof opened and checked against `leafOf`, every seat but `founding` held to its invitation. */
export const asAMember = (
  proofOf: (entry: DirectoryEntry) => SeatProof | null,
  leafOf: LeafOf,
  founding: string | null,
  retiredOnChain: RetiredOnChain,
  invitedLeafOf?: (proposal: string) => string | null,
  proposalMadeBy?: (invited: SignedSeatInvitation) => string | null,
  lacksAKey?: (dir: Directory) => boolean
): EntryJudge => ({
  by: 'a-member',
  retiredOnChain,
  proofOf,
  leafOf,
  founding: typeof founding === 'string' ? founding.toLowerCase() : null,
  ...(invitedLeafOf === undefined ? {} : { invitedLeafOf }),
  ...(proposalMadeBy === undefined ? {} : { proposalMadeBy }),
  ...(lacksAKey === undefined ? {} : { lacksAKey })
});
