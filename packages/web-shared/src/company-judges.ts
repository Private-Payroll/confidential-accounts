import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';
import { readAccountAddress, readCompanyLabel } from 'midnight-identity/profile/company-label';
import type { AccountHoldersRead } from 'midnight-identity/profile/records-key';
import type { CompanyKeys, KeysHeld } from 'vaults-core/core/company-key.js';
import { SERVED, servedOr, servedProposalsOf } from 'vaults-core/core/company-records-served.js';
import { type Hex, signingPublicKeyOf } from 'vaults-core/core/crypto.js';
import type { ProposalIdentityOf } from 'vaults-core/core/invitation.js';
import type { RefusedEntry } from 'vaults-core/core/roster-record.js';
import type { Account, SealedAccount } from 'vaults-core/core/types.js';
import type { SealedCompanyRecord } from 'vaults-core/midnight/sealed-record-wire.js';
import type { PayKeyCopy } from 'vaults-core/midnight/seat-directory.js';

import { builderAnswersOf, type OpeningAsked } from './builder-answers-kept.js';
import {
  type CompanyKeyHere,
  companyKeyHere,
  type CompanyKeyHereOptions,
  CompanyKeyNotOpened,
  type PayKeyCircuitsAsked
} from './company-key-here.js';
import { keysInTheFilings } from './company-keys-in-the-filings.js';
import type { HeldReader } from './company-view.js';
import {
  type HeldDoorsHere,
  heldReaderOver,
  heldThrough,
  inOrder,
  type JudgeReads,
  judgeReadsOf,
  type JudgeView,
  type OpenedInOrder
} from './company-view-judges.js';
import type { AccountKeys } from './keyring-blob.js';
import { payKeyCopiesIn } from './pay-key-copies-asked.js';
import { vouchedRunsHere } from './payroll-rounds-here.js';
import { revokedAtHere } from './purpose-wraps.js';
import type { AnchorDoors } from './records-anchored-here.js';
import { AnchorNotMade, RecordsNotReadYet } from './records-as-anchored.js';
import {
  type BelievedAccount,
  ROSTER_CHECK,
  rosterBelievedHere,
  RosterNotBelieved,
  type RosterReads,
  seatsAdmittedHere
} from './roster-here.js';
import type { FreshJudge } from './sealed-store-reach.js';
import { type InvitedSeatsRead, NoIndexerToReadTheChain, seatsAskedTogether } from './seat-not-read-on-the-chain.js';
import { tagSeatsHere } from './seat-openings-here.js';
import { type TreeKept, treeKeptInMemory } from './tree-kept-here.js';
import {
  attestedIn,
  directoryHere,
  type DirectoryHereDeps,
  directoryJudge,
  type DirectoryRead,
  directoryWithItsRecordsHere
} from './vault-page-doors.js';
import type { VaultBuilderClient } from './vault-worker-client.js';

/*
 * Who a device believes filed a company's records: its seat directory, who holds the account by its own chain read, and
 * the roster's records-key statements; every served record is a claim judged here, each read through the company's view.
 */

/**
 * A company as a device believes it: its roster opened, each entry held to its signer's witnesses and refused on its own;
 * `waited` holds the chain's seats the roster waits to see admitted on an invitation (absent where a page does not read them).
 */
export type OpenedAccount = BelievedAccount & {
  readonly refused: readonly RefusedEntry[];
  readonly waited?: readonly string[];
};

type Holders = (company: CompanyLabel, account: AccountAddress) => Promise<AccountHoldersRead>;
type Anchored = (accountId: string, company: CompanyLabel, account: AccountAddress) => DirectoryHereDeps['anchored'];
type Leaves = (company: CompanyLabel, account: AccountAddress) => DirectoryHereDeps['leaves'];
/** The seat each invitation's proposal took, as this device's own chain read says: what a seat taken by address is waited for and admitted by. */
type InvitedSeats = (company: CompanyLabel, account: AccountAddress) => NonNullable<RosterReads['invitedSeats']>;
type SealedWithRoster = SealedAccount & { readonly roster?: SealedCompanyRecord | null };

/** The seat the company's keys are opened for: what it opens them with, and its signing key's public half. */
interface SeatOpening {
  readonly material: { readonly signingSecret: string } | { readonly signingPublicKey: string };
  readonly signingPublicKey: string;
}

/** A seat as a judge sees it: its signer id and signing public key, nothing that signs or opens. */
interface SeatShownToAJudge {
  readonly signerId: string;
  readonly signingPublicKey: string;
}

/**
 * Who holds the company, as the view read it, when it is the account a judge was asked about: the view reads the
 * account its company's records name, so a judge asked about another account is refused, never answered with this one.
 */
const theAccountAsked = <T extends { readonly account: AccountAddress }>(held: T, account: AccountAddress): T => {
  if (String(held.account).toLowerCase() !== String(account).toLowerCase()) {
    throw new Error(
      `the company's view reads account ${held.account}, and a judge asked about account ${account}, so nothing is judged.`
    );
  }
  return held;
};

/** Where a device reads what a judgement needs: the service, the chain, its own builder and its own keys. */
interface CompanyJudgeDoors {
  /** The company's view for the step or screen reading it: every read of the company goes through it. */
  readonly view: (companyId: string) => JudgeView;
  /** The indexer this device reads the chain through, or null when it has none. */
  readonly indexer: (
    company: CompanyLabel,
    account: AccountAddress
  ) => Promise<{ readonly indexerUri: string; readonly indexerWsUri: string } | null>;
  readonly builder: () => Promise<VaultBuilderClient>;
  /** The account's pay-key circuits: the page asks its worker, the wallet runs them itself. */
  readonly payKeyCircuits: PayKeyCircuitsAsked;
  /**
   * This device's seat on a company, by its public halves only, or null: its signer id and signing public key. A judge
   * reads with these and never with a seat's secret, on the page and in the wallet alike.
   */
  readonly keysFor: (companyId: string) => SeatShownToAJudge | null;
  /** The company's key as the service's sealed account wraps it to this seat; throws when it cannot be opened here. */
  readonly servedKeyFor: (sealed: Pick<SealedAccount, 'id' | 'wrappedKeys'>) => Hex;
  /** The company key the person's wallet released for this company, if it did. */
  readonly released: (companyId: string) => Hex | null;
  /** Asks for the released company key when none is held yet; null when it cannot be had. */
  readonly askReleased: (companyId: string) => Promise<Hex | null>;
  /**
   * This seat's pay key opened from its copy, by the wallet, asked only when `ask`; absent where no seat is held.
   * @throws CompanyKeyNotOpened when the wallet released none and was not asked
   */
  readonly payKeyOpened?: (companyId: string, copy: PayKeyCopy, ask: boolean) => Promise<Hex | null>;
  /** Every chain epoch's pay key this seat opens from its own wrap (`CompanyKeyDoors.chainPayKeys`); absent where no seat is held. */
  readonly chainPayKeys?: (companyId: string) => Promise<readonly Hex[]>;
  /** This device's own copy of the records' tree as it anchored them. */
  readonly treeKept: () => TreeKept;
  /** Opens the company's roster as this device believes it (`openAccountWith`, or the page's own). */
  readonly openAccount: (
    rec: SealedWithRoster,
    holders: Holders,
    anchored: Anchored,
    leaves: Leaves,
    companyKeys?: (rec: SealedAccount) => Promise<KeysHeld>,
    invitedSeats?: InvitedSeats,
    identity?: ProposalIdentityOf
  ) => Promise<OpenedAccount | null>;
  /** The seats the company's roster admitted, read with the same doors (`seatsAdmittedWith`, or the page's own). */
  readonly seatsAdmittedFor: (
    rec: SealedWithRoster,
    holders: Holders,
    anchored: Anchored,
    leaves: Leaves,
    companyKeys?: (rec: SealedAccount) => Promise<KeysHeld>,
    invitedSeats?: InvitedSeats,
    identity?: ProposalIdentityOf
  ) => Promise<ReadonlySet<string>>;
  /** Throws what this device throws for a company that has no account on the chain yet. */
  readonly noAccount: () => never;
}

/* A device that holds no seat opens no copy of a pay key. */
const payKeyOpenedFor =
  (d: Pick<CompanyJudgeDoors, 'payKeyOpened'>, companyId: string, ask: boolean) =>
  async (copy: PayKeyCopy): Promise<Hex | null> =>
    d.payKeyOpened === undefined ? null : d.payKeyOpened(companyId, copy, ask);

/** What a roster is opened with: the company's view, and this device's seat and served key. */
type RosterDoors = Pick<CompanyJudgeDoors, 'view' | 'keysFor' | 'servedKeyFor'>;

/** Why no run vouched for a header: the account or the proposals the service served are not what they claim to be. */
export const VOUCHING_NOT_READ =
  "the service's answer for the company's account or its proposals is not one, so no run's approval was read to " +
  "check its records from. Reload the page; if it happens again, the service is not serving the company's records";

const NO_ACCOUNT_TO_READ_SIGNERS_BY =
  'This company has no account on the chain that names who holds its seats, so this ' +
  'device does not read its signers.';

/* A served answer a run's vouching cannot read is the anchor's refusal, zod's error kept as its cause. */
const vouchingNotRead = (cause: unknown): AnchorNotMade => new AnchorNotMade(VOUCHING_NOT_READ, { cause });

/** Whether an error, or any error it was thrown from, is the refusal for a copy of the company's key the wallet has not released. */
const notOpenedIn = (e: unknown): boolean => {
  for (let at: unknown = e, depth = 0; at instanceof Error && depth < 8; at = at.cause, depth += 1)
    if (at instanceof CompanyKeyNotOpened) return true;
  return false;
};

/** This seat's served copy of the company's key, or null where the wallet gave none. */
const servedHere = (d: RosterDoors, rec: SealedWithRoster): Hex | null => {
  let served: Hex | null = null;
  try {
    served = d.servedKeyFor(rec);
  } catch {
    /* No served copy is an answer here: a seat's own copies in the changes of the key may still open the company. */
  }
  return served;
};

/**
 * Whether the company's keys open with no served copy, from this seat's own copies in the changes of the key; a key only the
 * wallet can open yet, or that nobody gave it, is told as that and not as a device with no keys for the company.
 */
const openedWithNoServedCopy = async (
  rec: SealedAccount,
  companyKeys: ((rec: SealedAccount) => Promise<KeysHeld>) | undefined
): Promise<boolean> => {
  if (companyKeys === undefined) return false;
  try {
    await companyKeys(rec);
    return true;
  } catch (e) {
    if (notOpenedIn(e) || e instanceof RecordsNotReadYet) throw e;
    return false;
  }
};

/**
 * The arguments a roster is read with here: without `invitedSeats` a seat taken on an invitation by address is left out
 * until Finish adding admits it; without `identity` no such directory entry is believed, nor such a seat admitted.
 */
async function rosterReadWith(
  d: RosterDoors,
  rec: SealedWithRoster,
  holders: Holders,
  anchored: Anchored,
  leaves: Leaves,
  companyKeys?: (rec: SealedAccount) => Promise<KeysHeld>,
  invitedSeats?: InvitedSeats,
  identity?: ProposalIdentityOf
): Promise<Parameters<typeof rosterBelievedHere> | null> {
  const keys = d.keysFor(rec.id);
  if (keys === null) return null;
  const served = servedHere(d, rec);
  if (served === null && !(await openedWithNoServedCopy(rec, companyKeys))) return null;
  const label = readCompanyLabel(rec.companyLabel ?? null);
  const account = readAccountAddress(rec.contractAddress ?? null);
  if (label === null || account === null)
    throw new RosterNotBelieved(NO_ACCOUNT_TO_READ_SIGNERS_BY, null, null, { check: ROSTER_CHECK.noAccount });
  const viewingKey = companyKeys === undefined ? served! : await companyKeys(rec);
  return [
    rec,
    viewingKey,
    {
      accountId: rec.id,
      label,
      account,
      reads: {
        filings: () => judgeReadsOf(d, rec.id).filings(),
        holders: () => holders(label, account),
        anchored: anchored(rec.id, label, account),
        leaves: leaves(label, account),
        retiredOnChain: (seats) => judgeReadsOf(d, rec.id).retiredOnChain(seats),
        ...(invitedSeats === undefined ? {} : { invitedSeats: invitedSeats(label, account) }),
        ...(identity === undefined ? {} : { proposalIdentity: identity })
      },
      own: { signerId: keys.signerId, signingPublicKey: keys.signingPublicKey.toLowerCase() as Hex },
      proposals: async () => servedProposalsOf(await judgeReadsOf(d, rec.id).list('proposals'))
    }
  ];
}

/**
 * The company as this device believes it from its roster record (`rosterBelievedHere`), held to the chain and each entry's
 * witnesses; throws `RosterNotBelieved`, hands back refused entries and `waited`; null when this device holds no keys for it.
 */
export async function openAccountWith(
  d: RosterDoors,
  rec: SealedWithRoster,
  holders: Holders,
  anchored: Anchored,
  leaves: Leaves,
  companyKeys?: (rec: SealedAccount) => Promise<KeysHeld>,
  invitedSeats?: InvitedSeats,
  identity?: ProposalIdentityOf
): Promise<OpenedAccount | null> {
  const read = await rosterReadWith(d, rec, holders, anchored, leaves, companyKeys, invitedSeats, identity);
  if (read === null) return null;
  const believed = await rosterBelievedHere(...read);
  return { ...believed.account, refused: believed.refused, waited: [...believed.held.waited] };
}

/** The seats the company's roster admitted, read as `openAccountWith` reads them; throws when this device holds no keys for it. */
export async function seatsAdmittedWith(
  d: RosterDoors,
  rec: SealedWithRoster,
  holders: Holders,
  anchored: Anchored,
  leaves: Leaves,
  companyKeys?: (rec: SealedAccount) => Promise<KeysHeld>,
  invitedSeats?: InvitedSeats,
  identity?: ProposalIdentityOf
): Promise<ReadonlySet<string>> {
  const read = await rosterReadWith(d, rec, holders, anchored, leaves, companyKeys, invitedSeats, identity);
  if (read === null)
    throw new Error('this device holds no keys for the company, so it cannot read who its roster admitted.');
  return seatsAdmittedHere(...read);
}

/** The company's label and account on the chain, or null when its account names none yet. */
const whereOf = (
  sealed: SealedAccount
): { readonly company: CompanyLabel; readonly account: AccountAddress } | null => {
  const company = sealed.companyLabel as CompanyLabel | undefined | null;
  const account = readAccountAddress(sealed.contractAddress ?? null);
  return company === undefined || company === null || account === null ? null : { company, account };
};

/** The judges' reads of a company and of the chain, every one built from `d`: what each judge below reads through. */
function chainReadsOf(d: CompanyJudgeDoors) {
  /**
   * The judges' reads of one company, through its view, so every judge of the step or screen shares one read of each
   * thing; with `where`, its held reads are proven against the chain's anchors of that account.
   */
  const readsFor = (
    companyId: string,
    where?: { readonly company: CompanyLabel; readonly account: AccountAddress }
  ): JudgeReads => {
    const reads = judgeReadsOf(d, companyId, where === undefined ? undefined : heldDoorsFor(companyId, where.account));
    return where === undefined
      ? reads
      : { ...reads, holders: async () => theAccountAsked(await reads.holders(), where.account) };
  };

  /** The company's key of each epoch, found in its directory's filings and each one checked there before it is used. */
  const keysFoundFor = async (companyId: string, sealed: SealedAccount, ask = false): Promise<CompanyKeys> =>
    keysInTheFilings(companyId, await readsFor(companyId).filings(), {
      served: async () => d.servedKeyFor(sealed),
      payKeyOpened: payKeyOpenedFor(d, companyId, ask)
    });

  /** How the anchor vouches for a run: its approved proposal, opened under the company's keys, and its identity worked out by the builder. */
  const vouchingFor = (companyId: string): NonNullable<AnchorDoors['vouching']> => ({
    runs: async (chainIds) => {
      const reads = readsFor(companyId);
      const sealed = servedOr(SERVED.account, await reads.account(), vouchingNotRead);
      const proposals = servedOr(SERVED.proposals, await reads.list('proposals'), vouchingNotRead);
      return vouchedRunsHere(proposals, companyId, await keysFoundFor(companyId, sealed), chainIds);
    },
    identity: async (run) => (await d.builder()).vouchedRunIdentity(run)
  });

  /** Each seat of the directory told apart from its published opening, against the seats the chain holds. */
  const tagSeatsFor =
    (account: AccountAddress): NonNullable<AnchorDoors['tagSeats']> =>
    async (here) => {
      const answers = builderAnswersOf(await d.builder());
      const builder = {
        seatOpenings: async (ask: { account: string; openings: readonly OpeningAsked[] }) => ({
          openings: await answers.openings(ask.account, ask.openings)
        })
      };
      return tagSeatsHere({ account, builder }, here.dir.seats, here.holders.seats);
    };

  /** What a seat's read of the anchored records needs besides the company's reads: the device's kept heads, its builder, the runs that vouch and the seats' tags. */
  function heldDoorsFor(companyId: string, account: AccountAddress): HeldDoorsHere {
    return {
      kept: () => d.treeKept(),
      builder: d.builder,
      vouching: vouchingFor(companyId),
      tagSeats: tagSeatsFor(account)
    };
  }

  /** How a view of the company opened for these judges reads which records its anchor holds (`companyViewFor`'s held reader). */
  const heldReaderFor = (companyId: string, account: AccountAddress): HeldReader =>
    heldReaderOver(heldDoorsFor(companyId, account));

  /** Which records the company's anchor holds, read from the tree and the manifest the service keeps and checked against the chain's heads. */
  const anchoredHere =
    (companyId: string, company: CompanyLabel, account: AccountAddress): DirectoryHereDeps['anchored'] =>
    (directory, asked) =>
      readsFor(companyId, { company, account }).anchored(directory, asked);

  /*
   * As a reader's wallet holds the records: no seat or company key, so no vouched run and no tagged seat; an unreachable
   * anchor is refused. It keeps no checkpoint: the heads it checks hold for this one read only, never for the company's.
   */
  const anchoredForAReader =
    (companyId: string, company: CompanyLabel, account: AccountAddress): DirectoryHereDeps['anchored'] =>
    async (directory, asked) =>
      heldThrough(
        readsFor(companyId, { company, account }),
        { kept: treeKeptInMemory, builder: d.builder },
        directory,
        asked
      );

  /**
   * The leaf of each published opening, worked out by the builder, so a directory entry is matched to the seat the chain
   * holds. An opening is asked of the builder once on this device, its answer kept with the builder (`builderAnswersOf`).
   */
  const leavesFor =
    (account: AccountAddress): DirectoryHereDeps['leaves'] =>
    async (openings) =>
      (await builderAnswersOf(await d.builder()).openings(account, openings)).map((o) => o.leaf);

  /** What the account recorded for each seat's retirement, read through the company's view (`JudgeReads.retiredOnChain`). */
  const retiredOnChainFor =
    (companyId: string, company: CompanyLabel, account: AccountAddress): DirectoryHereDeps['retiredOnChain'] =>
    (seats) =>
      readsFor(companyId, { company, account }).retiredOnChain(seats);

  /** A proposal's identity from its change and salt, worked out by the builder with the account's own functions, asked once on this device. */
  const identityHere: ProposalIdentityOf = async (change, salt) =>
    builderAnswersOf(await d.builder()).proposalIdentity(change, salt);

  /**
   * The seat each invitation's proposal took, read only through the indexer this device's chain read names (`seatsTakenAsked`);
   * with the record id, asked together and kept in the company's view (`seatsAskedTogether`), so the chain is asked once a read.
   */
  const invitedSeatsFor = (company: CompanyLabel, account: AccountAddress, companyId?: string): InvitedSeatsRead => {
    const read: InvitedSeatsRead = async (proposals) => {
      const indexer = await d.indexer(company, account);
      /* No indexer named by the person's own wallet is a read not made, never an answer that no proposal took a seat, and pressing again cannot make it. */
      if (indexer === null) throw new NoIndexerToReadTheChain();
      return (await d.builder()).invitedSeats({ account, indexer, proposals });
    };
    if (companyId === undefined) return read;
    return async (proposals) =>
      (
        await readsFor(companyId).layer(`chain-read:invited-seats:${String(account).toLowerCase()}`, async () =>
          seatsAskedTogether(read)
        )
      )(proposals);
  };

  return {
    readsFor,
    keysFoundFor,
    vouchingFor,
    tagSeatsFor,
    heldReaderFor,
    anchoredHere,
    anchoredForAReader,
    leavesFor,
    retiredOnChainFor,
    identityHere,
    invitedSeatsFor
  };
}

type ChainReads = ReturnType<typeof chainReadsOf>;

/** The seats invitations took, read for one company and kept in its view (`invitedSeatsFor` given the record id). */
const invitedSeatsIn =
  (c: ChainReads, companyId: string): InvitedSeats =>
  (company, account) =>
    c.invitedSeatsFor(company, account, companyId);

/** What a roster and a directory are read with, built on the chain's reads `c`. */
function directoryDepsOf(d: CompanyJudgeDoors, c: ChainReads) {
  /** What a roster is read with: the directory's filings, the chain's holders, what is anchored, each opening's leaf, and each invitation's seat. */
  const rosterReadsFor = (companyId: string, company: CompanyLabel, account: AccountAddress): RosterReads => ({
    filings: () => c.readsFor(companyId).filings(),
    holders: () => c.readsFor(companyId, { company, account }).holders(),
    anchored: c.anchoredHere(companyId, company, account),
    leaves: c.leavesFor(account),
    retiredOnChain: c.retiredOnChainFor(companyId, company, account),
    invitedSeats: c.invitedSeatsFor(company, account, companyId),
    proposalIdentity: c.identityHere
  });

  /**
   * The company's key for each epoch held here: the released key when the wallet released one, asked for once and kept for
   * the read; never more than one ask in one read.
   */
  const releasedOnceHere = (companyId: string): (() => Promise<Hex | null>) => {
    let asked: Promise<Hex | null> | null = null;
    return async () => {
      const held = d.released(companyId);
      if (held !== null) return held;
      asked ??= d.askReleased(companyId).catch(() => null);
      return asked;
    };
  };

  const directoryDeps = (
    companyId: string,
    company: CompanyLabel,
    account: AccountAddress,
    viewingKey: CompanyKeys,
    roster: () => Promise<Pick<Account, 'signers'>>
  ): DirectoryHereDeps => ({
    accountId: companyId,
    label: company,
    viewingKey,
    ...rosterReadsFor(companyId, company, account),
    attested: async () => attestedIn(await roster())
  });

  return { rosterReadsFor, releasedOnceHere, directoryDeps };
}

type DirectoryDeps = ReturnType<typeof directoryDepsOf>;

/** The company opened with the doors every read here shares, its keys read as `keysOf` reads them, and who holds it. */
function openedWithOf(d: CompanyJudgeDoors, c: ChainReads) {
  /** Who holds the company, read through the company's reads. */
  const holdersOf =
    (companyId: string): Holders =>
    (company, account) =>
      c.readsFor(companyId, { company, account }).holders();
  const openedWith = (
    sealed: SealedAccount,
    keysOf: (rec: SealedAccount) => Promise<CompanyKeyHere>
  ): Promise<OpenedAccount | null> =>
    d.openAccount(
      sealed,
      holdersOf(sealed.id),
      c.anchoredHere,
      (_company, account) => c.leavesFor(account),
      keysOf,
      invitedSeatsIn(c, sealed.id),
      c.identityHere
    );
  return { holdersOf, openedWith };
}

/**
 * The company's records as `anchored` reads them, a stop for want of a key told as that: while a copy of a newer key was not
 * asked of the wallet (`notAsked`) the person is offered to open the company; once every one was, the wallet had none.
 */
const readableHere =
  (anchored: DirectoryHereDeps['anchored'], notAsked: () => Promise<boolean>): DirectoryHereDeps['anchored'] =>
  async (directory, asked) => {
    const records = await anchored(directory, asked);
    if (records.stopped?.stop !== 'unreadable') return records;
    throw (await notAsked()) ? new CompanyKeyNotOpened() : new RecordsNotReadYet(records.stopped);
  };

/** Whether the wallet was not asked yet on this visit for a copy of a newer key of the company this seat may hold. */
const copyNotAskedIn = async (
  d: Pick<CompanyJudgeDoors, 'payKeyOpened'>,
  companyId: string,
  filings: Parameters<typeof payKeyCopiesIn>[0],
  signingPublicKey: string
): Promise<boolean> => {
  for (const copy of payKeyCopiesIn(filings, signingPublicKey)) {
    try {
      await payKeyOpenedFor(d, companyId, false)({ seat: copy.seat, sealed: copy.sealed as Hex });
    } catch (e) {
      if (e instanceof CompanyKeyNotOpened) return true;
      throw e;
    }
  }
  return false;
};

/**
 * What this seat builds on the company's directory in the one order (`inOrder`): directory, keys found and believed, roster,
 * directory with roster. The seat is found by its key or that key's public half; a quiet read never asks the wallet.
 */
const openingOfFor =
  (d: CompanyJudgeDoors, c: ChainReads, dd: DirectoryDeps, openedWith: ReturnType<typeof openedWithOf>['openedWith']) =>
  (
    companyId: string,
    sealed: SealedAccount,
    where: { readonly company: CompanyLabel; readonly account: AccountAddress },
    seat: SeatOpening,
    unreleased?: CompanyKeyHereOptions['unreleased']
  ): OpenedInOrder<OpenedAccount | null> => {
    const quietly = unreleased === 'not-opened';
    const released = quietly ? async (): Promise<Hex | null> => d.released(companyId) : dd.releasedOnceHere(companyId);
    const { material, signingPublicKey } = seat;
    const notAsked = async (): Promise<boolean> =>
      quietly && copyNotAskedIn(d, companyId, await c.readsFor(companyId).filings(), signingPublicKey);
    const deps = (viewingKey: CompanyKeys, roster: () => Promise<Pick<Account, 'signers'>>): DirectoryHereDeps => {
      const read = dd.directoryDeps(companyId, where.company, where.account, viewingKey, roster);
      return { ...read, anchored: readableHere(read.anchored, notAsked) };
    };
    return inOrder<OpenedAccount | null>(
      c.readsFor(companyId, where),
      `${unreleased ?? 'asked'}:${'signingPublicKey' in material ? 'shown' : 'signs'}:${signingPublicKey}`,
      {
        directoryForKeys: async () =>
          deps(await c.keysFoundFor(companyId, sealed, !quietly), async () => ({ signers: [] })),
        companyKeys: (directory) =>
          companyKeyHere(
            {
              accountId: companyId,
              material,
              records: { directory },
              filings: () => c.readsFor(companyId).filings(),
              served: async () => d.servedKeyFor(sealed),
              ...(d.chainPayKeys === undefined ? {} : { chainPayKeys: () => d.chainPayKeys!(companyId) }),
              payKeyOpened: (copy, ask) => payKeyOpenedFor(d, companyId, ask)(copy),
              payKeyCircuits: d.payKeyCircuits,
              /* A press asks the wallet for the key the grants open with; a quiet read uses the one released, and pauses without it. */
              revoked: () =>
                revokedAtHere({
                  accountId: companyId,
                  versions: () => c.readsFor(companyId).grants(),
                  directory,
                  released,
                  signingPublicKey
                })
            },
            unreleased === undefined ? {} : { unreleased }
          ),
        roster: (companyKeys) => openedWith(sealed, () => companyKeys()),
        directory: (companyKeys, roster) =>
          deps(companyKeys, async () => {
            const opened = await roster();
            if (opened === null)
              throw new Error('this device holds no keys for the company, so it cannot read its roster.');
            return opened;
          })
      }
    );
  };

/** The judges that open the company for this device's seat: its keys, its roster and what is built on its directory in order. */
function seatJudgesOf(d: CompanyJudgeDoors, c: ChainReads, dd: DirectoryDeps) {
  const { holdersOf, openedWith } = openedWithOf(d, c);
  const openingOf = openingOfFor(d, c, dd, openedWith);

  /** The company's key of each epoch this device can use, every one found in the directory's filings and believed there. */
  const companyKeysFor = async (
    companyId: string,
    sealed: SealedAccount,
    keys: Pick<AccountKeys, 'signingSecret'> | { readonly signingPublicKey: Hex },
    unreleased?: CompanyKeyHereOptions['unreleased']
  ): Promise<CompanyKeyHere> => {
    const where = whereOf(sealed);
    if (where === null) return d.noAccount();
    const material =
      'signingPublicKey' in keys ? { signingPublicKey: keys.signingPublicKey } : { signingSecret: keys.signingSecret };
    const signingPublicKey =
      'signingPublicKey' in keys ? keys.signingPublicKey : signingPublicKeyOf(keys.signingSecret as Hex);
    return openingOf(companyId, sealed, where, { material, signingPublicKey }, unreleased).companyKeys();
  };

  /** The seat's public half this device holds for the company, or null. */
  const shownFor = (companyId: string): { readonly signingPublicKey: Hex } | null => {
    const keys = d.keysFor(companyId);
    return keys === null ? null : { signingPublicKey: keys.signingPublicKey.toLowerCase() as Hex };
  };

  const companyKeysOf = (
    rec: SealedAccount,
    unreleased?: CompanyKeyHereOptions['unreleased']
  ): Promise<CompanyKeyHere> => {
    const shown = shownFor(rec.id);
    if (shown === null) throw new Error('this device holds no keys for the company, so it cannot open its key.');
    return companyKeysFor(rec.id, rec, shown, unreleased);
  };

  /**
   * The roster opened in the one order when this device holds a seat on a company with an account; otherwise opened as
   * the roster's own read refuses or gives nothing for it.
   */
  const rosterOf = (
    sealed: SealedAccount,
    unreleased?: CompanyKeyHereOptions['unreleased']
  ): Promise<OpenedAccount | null> => {
    const shown = shownFor(sealed.id);
    const where = whereOf(sealed);
    if (shown === null || where === null) return openedWith(sealed, (rec) => companyKeysOf(rec, unreleased));
    return openingOf(
      sealed.id,
      sealed,
      where,
      { material: shown, signingPublicKey: shown.signingPublicKey },
      unreleased
    ).roster();
  };

  const openedHere = (sealed: SealedAccount): Promise<OpenedAccount | null> => rosterOf(sealed);

  /**
   * The company opened as a page load reads it, never asking the wallet: when an unreleased key is why it cannot be read
   * (`CompanyKeyNotOpened`, or a cause of it) it is told as that; any other error is told as itself.
   */
  const openedQuietlyHere = async (sealed: SealedAccount): Promise<OpenedAccount | null> => {
    try {
      return await rosterOf(sealed, 'not-opened');
    } catch (e) {
      if (notOpenedIn(e)) throw e instanceof CompanyKeyNotOpened ? e : new CompanyKeyNotOpened();
      throw e;
    }
  };

  /**
   * What this seat builds on the company's directory in the one order, through the company's view: directory, keys, roster,
   * then directory with roster and judge. Null when this device holds no seat; `d.noAccount` when the company has no account.
   */
  const openedInOrder = (
    sealed: SealedAccount,
    unreleased?: CompanyKeyHereOptions['unreleased']
  ): OpenedInOrder<OpenedAccount | null> | null => {
    const where = whereOf(sealed);
    if (where === null) return d.noAccount();
    const shown = shownFor(sealed.id);
    return shown === null
      ? null
      : openingOf(sealed.id, sealed, where, { material: shown, signingPublicKey: shown.signingPublicKey }, unreleased);
  };

  /** The seats the company's roster admitted, read with the same doors as `openedHere`. */
  const seatsAdmittedOn = (sealed: SealedAccount): Promise<ReadonlySet<string>> =>
    d.seatsAdmittedFor(
      sealed,
      holdersOf(sealed.id),
      c.anchoredHere,
      (_company, account) => c.leavesFor(account),
      companyKeysOf,
      invitedSeatsIn(c, sealed.id),
      c.identityHere
    );

  return { companyKeysFor, openedHere, openedQuietlyHere, openedInOrder, seatsAdmittedOn };
}

/** The judges of a company's directory, worked out at each call from the company's reads. */
function directoryJudgesOf(dd: DirectoryDeps) {
  /** Whether a filing's signer is one the company's directory believes, worked out for each filing judged from the company's reads. */
  const filingJudgeFor = (
    companyId: string,
    company: CompanyLabel,
    account: AccountAddress,
    viewingKey: CompanyKeys,
    roster: () => Promise<Pick<Account, 'signers'>>
  ): FreshJudge => directoryJudge(dd.directoryDeps(companyId, company, account, viewingKey, roster));

  /** The company's directory as this device believes it, worked out at each call from the company's reads. */
  function directoryHereFor(
    companyId: string,
    company: CompanyLabel,
    account: AccountAddress,
    viewingKey: CompanyKeys,
    roster: () => Promise<Pick<Account, 'signers'>>
  ): DirectoryRead {
    return (asked) => directoryHere(dd.directoryDeps(companyId, company, account, viewingKey, roster), asked);
  }

  /** The directory with every record it names read beside it, for a device that anchors them. */
  const directoryWithItsRecordsFor =
    (
      companyId: string,
      company: CompanyLabel,
      account: AccountAddress,
      viewingKey: CompanyKeys,
      roster: () => Promise<Pick<Account, 'signers'>>
    ): DirectoryRead =>
    (asked) =>
      directoryWithItsRecordsHere(dd.directoryDeps(companyId, company, account, viewingKey, roster), asked);

  return { filingJudgeFor, directoryHereFor, directoryWithItsRecordsFor };
}

/** The judges a device reads a company with, every one built from `d`. */
export function companyJudges(d: CompanyJudgeDoors) {
  const c = chainReadsOf(d);
  const dd = directoryDepsOf(d, c);
  const { readsFor: _reads, ...chain } = c;
  return Object.freeze({
    ...chain,
    rosterReadsFor: dd.rosterReadsFor,
    releasedOnceHere: dd.releasedOnceHere,
    ...seatJudgesOf(d, c, dd),
    ...directoryJudgesOf(dd)
  });
}
