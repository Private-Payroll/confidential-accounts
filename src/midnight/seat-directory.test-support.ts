import { createHash } from 'node:crypto';

import { identityFromSecret } from 'midnight-identity';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';
import {
  type AccountHoldersRead,
  type DirectoryEntryStatement,
  type RecordsKeyStatement,
  signDirectoryEntry,
  signRecordsKey
} from 'midnight-identity/profile/records-key';
import { type Hex, newSigningKeypair, sign, toHex } from 'vaults-core/core/crypto.js';
import {
  type SeatInvitationTerms,
  type SignedSeatInvitation,
  signSeatInvitation
} from 'vaults-core/core/invitation.js';
import type { LeafOf, SeatOpening } from 'vaults-core/core/seat-opening.js';
import { applyFiling as applyWith } from 'vaults-core/midnight/directory-filing-applied.js';
import {
  believedDirectory as believedWith,
  directoryReplayed as replayedWith
} from 'vaults-core/midnight/directory-replayed.js';
import { sealingKeyPairOf, sealPayKeyTo } from 'vaults-core/midnight/on-chain-seal.js';
import { retirementDigestOf } from 'vaults-core/midnight/retirement-digest.js';
import {
  type AccountHeld,
  asAMember,
  atTheServer as atTheServerJudging,
  type ChainHolders,
  type Directory,
  type DirectoryChange,
  directoryChangeMessage,
  type DirectoryEntry,
  directoryEntryMade,
  type DirectoryFiling,
  DirectoryRefused,
  emptyDirectory,
  type PayKeyCopy,
  proofsOpenedWith,
  type RetireChange,
  type RetiredOnChain,
  type RotateChange
} from 'vaults-core/midnight/seat-directory.js';
import { accountAddressFrom, companyLabelFrom } from 'vaults-core/testing/branded-ids.js';
import { leafOfTheContract, seatOpenedFor } from 'vaults-web-shared/testing/directory-seats.js';
import {
  invitedAsRaised,
  invitedLeafOfTheTestChain,
  proposalMadeByHere
} from 'vaults-web-shared/testing/invitation-approved.js';

export const sha = (text: string): Hex => createHash('sha256').update(text).digest('hex') as Hex;

export const CO = 'acc_dir';
/** Each retirement whose removal the chain carried, as its filing holds it. */
const CARRIED = new WeakSet<RetireChange>();
/** The newest retirement digest the chain recorded for each seat, whichever filings a case replays. */
const NEWEST = new Map<string, string>();
const digestOf = ({ seat, statement, threshold }: RetireChange): string =>
  retirementDigestOf(CO, seat, { statement, threshold });
/** The chain carries the removal of `change`'s seat, recording its retirement's digest. */
export const carriedOnChain = (change: RetireChange): void => {
  CARRIED.add(change);
  NEWEST.set(change.seat, digestOf(change));
};
export const onTheChain: RetiredOnChain = (seat) => NEWEST.get(seat.toLowerCase()) ?? null;
/** What the chain recorded for each seat as `filings` were carried: the newest carried retirement of it among them. */
export const carriedIn =
  (filings: readonly DirectoryFiling[]): RetiredOnChain =>
  (seat) => {
    const last = [...filings]
      .reverse()
      .find((f) => f?.change?.kind === 'retire' && f.change.seat === seat && CARRIED.has(f.change));
    return last?.change.kind === 'retire' ? digestOf(last.change) : null;
  };

/* Every entry here is signed by a real wallet's committee key, sealed under the company's roster key and signed by its
   seat's filing key; every quorum's change by real seat keys. */
export const LABEL = companyLabelFrom(`co_${'c1'.repeat(32)}`);
/** The company's account, as every wallet here reads it and signs for it. */
export const ACCOUNT = accountAddressFrom('ac'.repeat(32));
/** The company's viewing key, which a member's device holds and the server never does. */
export const VIEWING = '5e'.repeat(32) as Hex;
/** The founding seat's filing key, which invites every other seat here: drawn once so every invitation is the same seat's. */
export const FOUNDER = newSigningKeypair();
/**
 * The invitation the founding seat (or `by`) signs for `person`. One naming a leaf is signed as the seat raising its
 * proposal signs it, carrying the address it invites and that proposal (`invitedAsRaised`); one naming none is a link's.
 */
export const invitationFor = (
  person: string,
  over: Partial<SeatInvitationTerms> = {},
  by: Hex = FOUNDER.secret
): SignedSeatInvitation => {
  const terms: SeatInvitationTerms = {
    company: CO,
    invitation: sha(`an invitation for ${person}`),
    person,
    name: person,
    role: 'admin',
    ...over
  };
  return terms.leaf === undefined ? signSeatInvitation(terms, by) : invitedAsRaised(terms, by);
};
/**
 * An entry as a seat's own device makes it, sealed under `viewingKey` and signed by the filing key `signingSecret`,
 * carrying the invitation the founding seat signed for its person unless a case gives another, or none (`null`).
 */
export const entryFor = (o: {
  person: string;
  committeeKey: { tag: string; value: string };
  statement: DirectoryEntryStatement;
  opening: SeatOpening;
  signingSecret: Hex;
  viewingKey?: Hex;
  invited?: SignedSeatInvitation | null;
}): DirectoryEntry => {
  const invited = o.invited === undefined ? invitationFor(o.person, { leaf: o.statement.seat as Hex }) : o.invited;
  return directoryEntryMade({
    company: CO,
    person: o.person,
    committeeKey: o.committeeKey,
    signed: o.statement,
    opening: o.opening,
    signingSecret: o.signingSecret,
    viewingKey: o.viewingKey ?? VIEWING,
    ...(invited === null ? {} : { invited })
  });
};

export interface Seat {
  person: string;
  seat: string;
  signing: { secret: Hex; publicKey: Hex };
  entry: DirectoryEntry;
  committeeKey: { tag: string; value: string };
  opening: SeatOpening;
  statement: DirectoryEntryStatement;
  /** The records-key statement the seat's own wallet signs for the records key its entry wraps to, as its roster entry carries it. */
  records: RecordsKeyStatement;
}
/** Every seat's own records-key statement, by seat: what a retirement of it carries unless a case says otherwise. */
const RECORDS = new Map<string, RecordsKeyStatement>();
/** `person`'s seat, held by the wallet made from `n`, at the leaf made from `leaf`: another leaf for the same wallet is that wallet seated again. */
export const seatOf = (person: string, n: number, label: CompanyLabel = LABEL, leaf = n, scope?: Hex): Seat => {
  const identity = identityFromSecret(new Uint8Array(32).fill(n));
  /* The founding seat files with the key every invitation here is signed by; every other seat is invited by it. */
  const signing = person === 'ada' && n === 1 ? FOUNDER : newSigningKeypair();
  const committeeKey = committeeKeyFor(identity, label) as { tag: string; value: string };
  /* The seat as a seating device makes it: its leaf commits to this wallet key, and its opening shows that. */
  const { seat, opening } = seatOpenedFor(committeeKey, leaf, scope);
  const statement = signDirectoryEntry(
    identity,
    label,
    ACCOUNT,
    new Uint8Array(32).fill(n + 100),
    signing.publicKey,
    seat
  );
  const records = signRecordsKey(identity, label, ACCOUNT, new Uint8Array(32).fill(n + 100), seat);
  if (label === LABEL) RECORDS.set(seat, records);
  /* The founding seat is invited by nobody. */
  return {
    person,
    seat,
    signing,
    committeeKey,
    opening,
    statement,
    records,
    entry: entryFor({
      person,
      committeeKey,
      statement,
      opening,
      signingSecret: signing.secret,
      ...(signing === FOUNDER ? { invited: null } : {})
    })
  };
};
export const ADA = seatOf('ada', 1);
/** The seat the account's deploy seated, as a member's device's wallet reads it: Ada's, the only entry believed uninvited. */
export const FOUNDING: string = ADA.seat;
/**
 * A member's device: every entry's proof opened with the viewing key, its opening checked against the account's own compiled
 * `signerLeaf`, and every invitation held to the proposal its own salt makes (`proposalMadeByHere`) and the seat the test chain shows it took.
 */
export const asMember = (leafOf: LeafOf = leafOfTheContract, carried: RetiredOnChain = onTheChain) =>
  asAMember(proofsOpenedWith(CO, [VIEWING]), leafOf, FOUNDING, carried, invitedLeafOfTheTestChain, proposalMadeByHere);

/* Every filing here is applied, and every replay made, as a member's device judges it, unless a case says the server does. */
export const applyFiling = (
  dir: Directory,
  filing: DirectoryFiling,
  ctx: Omit<Parameters<typeof applyWith>[2], 'judge'> & { judge?: Parameters<typeof applyWith>[2]['judge'] }
): Directory => applyWith(dir, filing, { judge: asMember(leafOfTheContract, carriedIn([filing])), ...ctx });
export const atTheServer = (
  dir: Directory,
  filing: DirectoryFiling,
  ctx: Omit<Parameters<typeof applyWith>[2], 'judge'>
): Directory => applyWith(dir, filing, { ...ctx, judge: atTheServerJudging(carriedIn([filing])) });
export const believedDirectory = (
  company: string,
  filings: readonly DirectoryFiling[],
  label: CompanyLabel,
  account: AccountAddress,
  now?: AccountHeld,
  asAnchored?: (version: number) => AccountHeld | null | undefined
): Directory =>
  believedWith(company, filings, label, account, asMember(leafOfTheContract, carriedIn(filings)), now, asAnchored);
export const directoryReplayed = (
  company: string,
  filings: readonly DirectoryFiling[],
  label: CompanyLabel,
  account: AccountAddress,
  now?: AccountHeld,
  asAnchored?: (version: number) => AccountHeld | null | undefined
) => replayedWith(company, filings, label, account, asMember(leafOfTheContract, carriedIn(filings)), now, asAnchored);
export const BO = seatOf('bo', 2);
/** A seat the chain holds that no entry names: a case counts it as staying, so its retirement leaves enough seated signers. */
export const ONLY_ON_CHAIN = 'dd'.repeat(32);
export const CY = seatOf('cy', 3);
/** Who holds the account as a wallet reads it: every seat here at one approval, founded by `founding` unless it is null. */
export const holdersRead = (founding: string | null): AccountHoldersRead => {
  const read: Omit<AccountHoldersRead, 'founding'> = {
    account: ACCOUNT,
    seats: [ADA.seat, BO.seat, CY.seat],
    committee: [ADA.committeeKey, BO.committeeKey, CY.committeeKey],
    threshold: 3,
    approvals: 1,
    vaultThresholds: [],
    policyBar: null,
    seatBar: 1,
    adoptedVaults: [],
    foundingCommittee: [ADA.committeeKey]
  };
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a read naming no founding seat is what a case serves to be refused.
  return founding === null ? (read as AccountHoldersRead) : { ...read, founding };
};
/** Mal's wallet signs an entry for `seat` with her own filing key, carrying `opening`. */
export const malFor = (mal: Seat, seat: string, opening: SeatOpening): DirectoryEntry =>
  entryFor({
    person: 'mal',
    committeeKey: mal.committeeKey,
    opening,
    signingSecret: mal.signing.secret,
    statement: signDirectoryEntry(
      identityFromSecret(new Uint8Array(32).fill(7)),
      LABEL,
      ACCOUNT,
      new Uint8Array(32).fill(107),
      mal.signing.publicKey,
      seat
    )
  });
export const chainOf = (
  seats: readonly Seat[],
  approvals = 1,
  extra: readonly Seat[] = [],
  seatBar = approvals
): ChainHolders => ({
  seats: {
    committee: [...seats, ...extra].map((s) => s.committeeKey),
    threshold: seats.length,
    seats: seats.map((s) => s.seat)
  },
  approvals,
  seatBar
});
export const claim = (s: Seat, version: number): DirectoryFiling => ({
  company: CO,
  version,
  change: { kind: 'claim', entry: s.entry }
});
export const claimOf = (entry: DirectoryEntry, version: number): DirectoryFiling => ({
  company: CO,
  version,
  change: { kind: 'claim', entry }
});
export const who = (person: string, members = ['ada', 'bo', 'cy']) => ({ person, members });
export const refusal = (f: () => unknown): string => {
  try {
    f();
  } catch (e) {
    if (e instanceof DirectoryRefused) return e.code;
    throw e;
  }
  return 'applied';
};
export const withAll = (seats: readonly Seat[], approvals = 1): Directory =>
  seats.reduce(
    (d, s, i) =>
      applyFiling(d, claim(s, i + 1), {
        label: LABEL,
        account: ACCOUNT,
        chain: chainOf(seats, approvals),
        who: who(s.person)
      }),
    emptyDirectory(CO)
  );
/** A change as `signers` sign it, exactly as given: a change of key, or a change no directory takes. */
export const signedAsIs = (
  dir: Directory,
  change: object,
  signers: readonly Seat[],
  version = dir.version + 1
): DirectoryFiling => {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a change outside the type is signed as given: the refusal under test.
  const unsigned = { ...change, signatures: undefined } as unknown as Omit<RotateChange, 'signatures'>;
  const message = directoryChangeMessage(CO, version, unsigned);
  const signatures = signers.map((s) => ({
    publicKey: s.signing.publicKey,
    signature: sign(message, s.signing.secret)
  }));
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a change outside the type is filed as given: the refusal under test.
  return { company: CO, version, change: { ...change, signatures } as unknown as DirectoryChange };
};
const SEALING = sealingKeyPairOf(new Uint8Array(32).fill(7)).publicKey;
/** Each seat's copy of `key` as a staying seat's device seals it: its shape is all a directory checks. */
export const copiesOf = (key: Hex, seats: readonly { readonly seat: string }[]): PayKeyCopy[] =>
  seats.map((x) => ({
    seat: x.seat,
    sealed: toHex(sealPayKeyTo({ account: 'ac'.repeat(32) as Hex, seat: x.seat as Hex, key, sealingKey: SEALING }))
  }));
/** The change of key `filing` carries. @throws when it carries another change */
export const rotationOf = (filing: DirectoryFiling): RotateChange => {
  if (filing.change.kind !== 'rotate') throw new Error('the filing carries no change of key');
  return filing.change;
};
export type Retirement = Omit<RetireChange, 'statement'> & { statement?: RecordsKeyStatement };
/**
 * A seat's retirement filed at `version`. Given no statement it carries its leaving seat's own, or for a seat no case made
 * one in its shape that Ada's wallet signed; unless `carried` is false, the chain carried its removal (`carriedOnChain`).
 */
export const retireFiling = (
  dir: Directory,
  change: Retirement,
  version = dir.version + 1,
  carried = true
): DirectoryFiling & { change: RetireChange } => {
  const statement =
    change.statement ??
    RECORDS.get(change.seat) ??
    signRecordsKey(
      identityFromSecret(new Uint8Array(32).fill(1)),
      LABEL,
      ACCOUNT,
      new Uint8Array(32).fill(101),
      change.seat
    );
  const full: RetireChange = { ...change, statement };
  if (carried) carriedOnChain(full);
  return { company: CO, version, change: full };
};
