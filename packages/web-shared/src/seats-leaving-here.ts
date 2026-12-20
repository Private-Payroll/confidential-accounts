/**
 * Which signers are on their way out, and what they may no longer raise; the strict reads refuse when who is leaving
 * cannot be read in full, rather than guess.
 */
import type { KeysHeld } from '../../../src/core/company-key.js';
import { type Hex, signingPublicKeyOf } from '../../../src/core/crypto.js';
import { boundaryKeyOfEntry, type ManifestEntryBody } from '../../../src/midnight/record-manifest.js';
import type { RecordName } from '../../../src/midnight/record-tree.js';
import type { RecordsAsked } from '../../../src/midnight/records-held.js';
import { blockingProposalSaid, passedOverAs } from './blocking-proposal-said.js';
import { type BoundariesAtTheRaise, boundaryAt } from './boundary-at-the-raise.js';
import type { GovernanceDoors, GovernedThroughTheRecords } from './company-change-on-device.js';
import type { ProposalsServed } from './governance-opened-here.js';
import type { OpenedRound, RoundOnChain } from './governed-call-builder.js';
import type { GovernedCallDoors } from './governed-call-on-device.js';
import { refusedBeforeSending } from './hand-over.js';
import { pastTheRaisedBoundary, RAISE_NOT_CHECKED } from './record-refused-here.js';
import { believedFilerHere, openTheRoundHere, type RecordsForTheRound } from './round-opened-here.js';
import { proposalsListedHere, standingOnChainHere } from './run-rebuilt-here.js';
import { kindAsked, listedHere, refusedForItsKey } from './vault-page-doors.js';

/**
 * What reading who is leaving needs: the service's proposals, the company's records and who the chain seats. Only the
 * records' directory and the chain's standing of each proposal are read.
 */
export type LeavingReads = Pick<GovernedCallDoors, 'accountId' | 'leaves'> & {
  readonly service: ProposalsServed;
  readonly records?: RecordsForTheRound;
};

/** Why who is leaving could not be read in full, so nothing that must exclude them goes ahead. */
export class LeavingNotRead extends Error {
  /** Set when a proposal that does not open holds the read up, so reading again does not clear it. */
  readonly blocking: boolean;
  constructor(why: string, blocking = false) {
    super(`who is under a removal could not be read in full: ${why}`);
    this.name = 'LeavingNotRead';
    this.blocking = blocking;
  }
}

/**
 * The company's open removals, or with `open` false every removal and its standing, each opened here; with `strict`, any
 * that cannot be read refuses (`LeavingNotRead`). One opened as another kind is passed over either way.
 */
export const removalsOpenHere = async (
  doors: LeavingReads,
  viewingKey: KeysHeld,
  open = true,
  strict = false
): Promise<{ id: string; leaf: string; opened: OpenedRound; status: string }[]> => {
  if (doors.records === undefined || !doors.service.sealedProposals) {
    if (strict) throw new LeavingNotRead('this page reads no proposals or records of the company');
    return [];
  }
  if (strict && doors.records.roundsOnChain === undefined)
    throw new LeavingNotRead("this page cannot read where the company's proposals stand on the chain");
  const served = await doors.service.sealedProposals(doors.accountId);
  const named = await doors.records.directory(kindAsked('proposal'));
  const listed = await standingOnChainHere(doors.records, listedHere(named, 'proposal', served, 'proposal'));
  const out: { id: string; leaf: string; opened: OpenedRound; status: string }[] = [];
  for (const p of listed) {
    if (p.accountId !== doors.accountId || (open && p.status !== 'open')) continue;
    try {
      const opened = await openTheRoundHere(
        doors.service,
        doors.accountId,
        p.id,
        viewingKey,
        false,
        doors.records,
        doors.leaves,
        false,
        'remove-signer'
      );
      if (opened.governance?.kind === 'remove-signer')
        out.push({ id: p.id, leaf: opened.governance.leaf.toLowerCase(), opened, status: p.status });
    } catch (e) {
      /*
       * One this device cannot open names no removal unless every removal must be known; one of another kind, or filed
       * past its leaving filer's retirement, is none either way (`passedOverAs`).
       */
      if (passedOverAs(e, 'remove-signer')) continue;
      if (strict) throw new LeavingNotRead(blockingProposalSaid(named, p.id, e), true);
    }
  }
  return out;
};

type RemovalOnChain = { id: string; leaf: string; opened: OpenedRound; round: RoundOnChain };

/**
 * The open removals the chain holds as raised, with where each stands at the wallet's indexer: one never raised sets no
 * boundary and holds nothing up. None where the standing cannot be read; with `strict`, `LeavingNotRead`.
 */
const removalsRaisedHere = async (
  doors: LeavingReads,
  viewingKey: KeysHeld,
  strict = false
): Promise<RemovalOnChain[]> => {
  const open = await removalsOpenHere(doors, viewingKey, true, strict);
  if (open.length === 0) return [];
  const read = await doors.records?.roundsOnChain?.(open.map((r) => r.opened.chainId.toLowerCase()));
  return open.flatMap((r) => {
    const round = read?.[r.opened.chainId.toLowerCase()];
    return round !== undefined && (round.held === 'open' || round.held === 'cleared') && round.raisedAt !== undefined
      ? [{ ...r, round }]
      : [];
  });
};

/**
 * The raised removals the chain holds as approved: not outrun, with the higher of today's seat bar and what the raise
 * recorded. An unread seat bar counts every raised one as approved, or with `strict` refuses.
 */
const removalsApprovedHere = async (
  doors: LeavingReads,
  viewingKey: KeysHeld,
  strict = false
): Promise<RemovalOnChain[]> => {
  const raised = await removalsRaisedHere(doors, viewingKey, strict);
  if (raised.length === 0) return raised;
  const bar = (await doors.records!.directory()).holders?.seatBar;
  if (!Number.isSafeInteger(bar) || (bar as number) < 1) {
    if (strict)
      throw new LeavingNotRead(
        "your wallet's read of the company's account did not say how many approvals a change of who is seated needs"
      );
    return raised;
  }
  return raised.filter(
    (r) => r.round.outrun !== true && r.round.approvals >= Math.max(bar as number, r.round.needed ?? 0)
  );
};

/**
 * Why a change raising the bar on changing who is seated waits, or null: a retired seat the chain still holds, or an
 * approved removal, whose approvals the raised bar would take back so it could never be carried out.
 */
const removalUnderWayHere = async (
  doors: GovernanceDoors,
  viewingKey: KeysHeld,
  own?: string
): Promise<string | null> => {
  const here = await doors.records!.directory();
  if (here.dir.seats.some((x) => x.retired !== null && x.seat !== own && here.holders.seats.includes(x.seat))) {
    return "a signer's seat is retired in the company's directory and the chain still holds it";
  }
  return (await removalsApprovedHere(doors, viewingKey)).some((r) => r.leaf !== own)
    ? 'a removal of a signer is approved and not yet carried out'
    : null;
};

/**
 * Refuses a change raising the seat bar while a removal is under way, a spending policy's highest band (or one not given)
 * counting as its bar; a removal's own seat and approval do not count against it.
 */
export async function refuseABarRaisedDuringARemoval(
  doors: GovernanceDoors,
  viewingKey: KeysHeld,
  change: GovernedThroughTheRecords,
  highestBand?: number
): Promise<void> {
  const asked =
    change.kind === 'threshold' || change.kind === 'vault-threshold'
      ? Number(change.threshold)
      : change.kind === 'policy-bar'
        ? Number(change.bar)
        : change.kind === 'spending-policy'
          ? (highestBand ?? Number.POSITIVE_INFINITY)
          : (change.kind === 'remove-signer' || change.kind === 'add-signer') && Number(change.threshold ?? '0') > 0
            ? Number(change.threshold)
            : null;
  if (asked === null || doors.records === undefined) return;
  if (asked <= (await doors.records.directory()).holders.seatBar) return;
  const why = await removalUnderWayHere(
    doors,
    viewingKey,
    change.kind === 'remove-signer' ? change.leaf.toLowerCase() : undefined
  );
  if (why !== null) {
    throw refusedBeforeSending(
      new Error(
        `This change would raise the approvals a change of who is seated needs while ${why}, which could leave that ` +
          'removal unable ever to be carried out. Nothing was sent. Carry out or withdraw the removal first, then make this change.'
      )
    );
  }
}

/**
 * Each seat an approved removal (with `raised`, one raised and not outrun) is about, and each retired seat still held, with
 * its boundary over the records `asked` at its raise's head, or in `unchecked` where this device cannot reach that head.
 */
export async function leavingBoundariesHere(
  doors: LeavingReads,
  viewingKey: KeysHeld,
  strict = false,
  raised = false,
  asked: RecordsAsked = {}
): Promise<BoundariesAtTheRaise> {
  const out = new Map<string, Readonly<Record<string, number>>>();
  const unchecked = new Set<string>();
  if (doors.records === undefined) {
    if (strict) throw new LeavingNotRead("this page cannot read the company's records");
    return { boundaries: out, unchecked };
  }
  const here = await doors.records.directory(asked);
  const named = raised
    ? (await removalsRaisedHere(doors, viewingKey, strict)).filter((r) => r.round.outrun !== true)
    : await removalsApprovedHere(doors, viewingKey, strict);
  for (const r of named) {
    const seat = here.dir.seats.find((x) => x.seat === r.leaf);
    if (seat === undefined) continue;
    const key = seat.signingKey.toLowerCase();
    const head = r.round.atRaise?.head;
    const seq = head === undefined ? null : ((await here.records.seqAtHead?.(head)) ?? null);
    if (seq === null) unchecked.add(key);
    out.set(key, boundaryAt(here.records.history, key, seq));
  }
  for (const x of here.dir.seats) {
    const key = x.signingKey.toLowerCase();
    if (x.retired === null || !here.holders.seats.includes(x.seat)) continue;
    if (here.records.leftUnchecked?.has(key) === true) unchecked.add(key);
    out.set(key, here.records.leaving?.get(key) ?? {});
  }
  return { boundaries: out, unchecked };
}

/** The filing keys of the seats an approved removal is about, and of retired seats still held (`leavingBoundariesHere`). */
export async function seatsLeavingHere(
  doors: LeavingReads,
  viewingKey: KeysHeld,
  strict = false
): Promise<ReadonlySet<string>> {
  return new Set((await leavingBoundariesHere(doors, viewingKey, strict)).boundaries.keys());
}

/**
 * The filing keys of the seats a removal not outrun is raised for, and of retired seats still held: whose policy changes
 * and later filings a staying device does not approve or carry out (`refuseWhatALeaverFiledHere`).
 */
export async function seatsUnderARaisedRemovalHere(
  doors: LeavingReads,
  viewingKey: KeysHeld,
  strict = false
): Promise<ReadonlySet<string>> {
  return new Set((await leavingBoundariesHere(doors, viewingKey, strict, true)).boundaries.keys());
}

/**
 * Whether a proposal goes ahead whoever filed it: every removal of a signer, so a seat that raises the removal of every
 * other signer first can still be removed by one of them.
 */
const exemptFromWhoFiled = (opened: Pick<OpenedRound, 'governance'>): boolean =>
  opened.governance?.kind === 'remove-signer';

/**
 * Refuses approving or carrying out what its believed filer filed past the boundary that filer's raised removal signed,
 * or when the filer or who is leaving cannot be read; a removal of a signer is exempt.
 */
export const refuseWhatALeaverFiledHere = async (
  doors: LeavingReads,
  viewingKey: KeysHeld,
  proposalId: string,
  opened: Pick<OpenedRound, 'filedBy' | 'governance'>
): Promise<void> => {
  const filer = typeof opened.filedBy === 'string' ? opened.filedBy.toLowerCase() : null;
  if (filer === null) {
    throw refusedBeforeSending(
      new Error(
        "This device holds no signed filing of this proposal in the company's records, so who raised it cannot be " +
          'said, and a proposal raised by a signer on their way out is not approved or carried out. Nothing was sent. Reload the ' +
          'page and open it again; if it happens again, whoever raised it raises it again from their own device.'
      )
    );
  }
  if (exemptFromWhoFiled(opened)) return;
  const proposal: RecordName = { store: 'proposal', kind: 'proposal', id: proposalId };
  let leaving: BoundariesAtTheRaise;
  try {
    leaving = await leavingBoundariesHere(doors, viewingKey, true, true, { records: [proposal] });
  } catch (e) {
    if (!(e instanceof LeavingNotRead)) throw e;
    throw refusedBeforeSending(
      new Error(
        `This is not approved or carried out while ${e.message}. Nothing was sent.${e.blocking ? '' : ' Read the chain again, then try again.'}`,
        { cause: e }
      )
    );
  }
  if (leaving.unchecked.has(filer))
    throw refusedBeforeSending(
      new Error(`This is not approved or carried out: ${RAISE_NOT_CHECKED}. Nothing was sent.`)
    );
  if (
    !pastTheRaisedBoundary(
      leaving.boundaries,
      filer,
      boundaryKeyOfEntry({ ...proposal, version: 1, digest: '' } as ManifestEntryBody),
      1
    )
  )
    return;
  throw refusedBeforeSending(
    new Error(
      'This was raised by a signer whose removal is raised, after it was raised, and what they file now is passed over ' +
        'once their removal is approved. Nothing was sent. Do not approve or carry it out; once the removal is carried out, a ' +
        'signer who stays raises it again, or once it is withdrawn, approve it then.'
    )
  );
};

/**
 * Refuses charging or paying a run its seat raised after its own removal was raised (`refuseWhatALeaverFiledHere`), the
 * filer read from the run's believed proposal; asked before anything is built or sent.
 */
export async function refuseARunALeaverRaisedHere(
  records: RecordsForTheRound,
  accountId: string,
  viewingKey: KeysHeld,
  proposalId: string
): Promise<void> {
  const proposals = records.proposals;
  if (proposals === undefined) {
    throw refusedBeforeSending(
      new Error(
        "This page cannot read the company's proposals, so it cannot say who raised this run, and a run raised by a " +
          'signer on their way out is not charged or paid. Nothing was sent. Reload the page to get the current version.'
      )
    );
  }
  const listed = await proposalsListedHere({ ...records, proposals });
  const rec = listed.find((p) => p.id === proposalId && p.accountId === accountId);
  if (rec === undefined) {
    refusedForItsKey(listed, proposalId, 'proposal');
    throw refusedBeforeSending(
      new Error(
        "The company's records hold no proposal by that name, so who raised this run cannot be said, and it is not " +
          'charged or paid. Nothing was sent. Reload the page to see where it stands.'
      )
    );
  }
  const filedBy = await believedFilerHere(records, accountId, rec);
  /* Only the company's proposals are read through this service: which removals are raised. */
  const service: ProposalsServed = { sealedProposals: async () => [...(await proposals())] };
  const opened = filedBy === null ? {} : { filedBy };
  await refuseWhatALeaverFiledHere({ service, accountId, records }, viewingKey, proposalId, opened);
}

/**
 * Why this device's own seat files nothing more, or null: a removal of its seat is approved, so what it files now falls
 * past its retirement's boundary. While the removal is only raised, this seat files as before.
 */
export async function ownRemovalApprovedHere(doors: GovernanceDoors, viewingKey: KeysHeld): Promise<string | null> {
  const mine = signingPublicKeyOf(doors.material.signingSecret as Hex);
  return (await seatsLeavingHere(doors, viewingKey)).has(mine)
    ? "a removal of this signer's seat is approved, so this device files nothing more for the company: a signer who stays files it instead"
    : null;
}
