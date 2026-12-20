/** Who is leaving the company as the wallet's own acts read it: a removal approved at the seat bar, or a retirement. */
import type { BoundariesAtTheRaise } from '../../../../packages/web-shared/src/boundary-at-the-raise.js';
import { governedCallServiceThrough } from '../../../../packages/web-shared/src/governed-call-through-the-view.js';
import { FiledNotEntered } from '../../../../packages/web-shared/src/record-entered-here.js';
import { RosterNotBelieved } from '../../../../packages/web-shared/src/roster-here.js';
import {
  leavingBoundariesHere,
  LeavingNotRead,
  type LeavingReads
} from '../../../../packages/web-shared/src/seats-leaving-here.js';
import { signingPublicKeyOf } from '../../../../src/core/crypto.js';
import { messageOf } from '../../../../src/core/what-was-thrown.js';
import type { CompanyReach } from './company-reach.js';
import { ActionStopped } from './run.js';

type KeysHeld = Parameters<typeof leavingBoundariesHere>[1];

/* Who is leaving comes from the seats and the chain, not the roster: a roster filed and not yet entered must not stop
   its own entry by stopping this read. */
const rosterOrNoneFor =
  (r: CompanyReach) =>
  async (): Promise<{ readonly signers: Awaited<ReturnType<CompanyReach['roster']>>['signers'] }> => {
    try {
      return await r.roster();
    } catch (e) {
      if (e instanceof RosterNotBelieved) return { signers: [] };
      throw e;
    }
  };

/**
 * The reads who is leaving is worked out from: proposals, directory and the chain's rounds. No records key is attested
 * here, as this read wraps nothing, so a roster this device does not believe never hides an approved removal.
 */
export const leavingReadsOf = (r: CompanyReach): LeavingReads => {
  const directory = r.judges.directoryHereFor(r.accountId, r.label, r.account, r.companyKeys, rosterOrNoneFor(r));
  return {
    service: governedCallServiceThrough(r.stepView),
    accountId: r.accountId,
    records: {
      directory: async (asked) => ({ ...(await directory(asked)), another: new Set<string>() }),
      roundsOnChain: async (chainIds: readonly string[]) =>
        r.builder.roundsOnChain({
          account: r.account,
          indexer: r.chain.indexer,
          chainIds,
          seat: r.seat.signingSecret
        })
    },
    leaves: r.judges.leavesFor(r.account)
  };
};

/** Who is leaving as read, and why a proposal was passed over in reading it, or null when none was. */
export interface LeavingRead extends BoundariesAtTheRaise {
  readonly passedOver: string | null;
}

/**
 * Each leaving seat's boundary, read strictly: what cannot be read throws `LeavingNotRead`, never nobody leaving. A
 * proposal this wallet cannot open is passed over once the seat bar is read, and `passedOver` says which and why.
 */
export async function leavingBoundariesRead(reads: LeavingReads, companyKeys: KeysHeld): Promise<LeavingRead> {
  try {
    return { ...(await leavingBoundariesHere(reads, companyKeys, true)), passedOver: null };
  } catch (e) {
    if (!(e instanceof LeavingNotRead) || !e.blocking) throw e;
    const bar = reads.records === undefined ? undefined : (await reads.records.directory()).holders?.seatBar;
    if (bar === undefined || !Number.isSafeInteger(bar) || bar < 1)
      throw new LeavingNotRead('the seat bar of the company was not read');
    return { ...(await leavingBoundariesHere(reads, companyKeys, false)), passedOver: e.message };
  }
}

/** What a seat whose own removal is approved is told when it would enter one more record. */
export const LEAVING_SEAT_STOPPED =
  "a removal of this signer's seat is approved, so this wallet enters nothing more for the " +
  'company: a signer who stays files it instead';

const READ_AGAIN =
  'Read the chain again and do this again: once this wallet has read who is leaving the company, ' +
  'what is filed again is entered, unless your own seat is among those leaving.';

const stopsRead = new WeakMap<CompanyReach, Promise<string | null>>();

/**
 * Why this seat enters nothing more, or null, read once for each reach of the company. A failed read is not kept and is
 * refused as `FiledNotEntered`, cleared by reading the chain again: nothing is entered while who is leaving is unread.
 */
export const stopsFor = (r: CompanyReach) => async (): Promise<string | null> => {
  let read = stopsRead.get(r);
  if (read === undefined) {
    read = (async () => {
      const mine = signingPublicKeyOf(r.seat.signingSecret).toLowerCase();
      return (await leavingBoundariesRead(leavingReadsOf(r), r.companyKeys)).boundaries.has(mine)
        ? LEAVING_SEAT_STOPPED
        : null;
    })();
    stopsRead.set(r, read);
    read.catch(() => {
      stopsRead.delete(r);
    });
  }
  try {
    return await read;
  } catch (e) {
    if (e instanceof ActionStopped) throw e;
    throw new FiledNotEntered(
      e instanceof LeavingNotRead ? e.message : `who is leaving the company could not be read: ${messageOf(e)}`,
      { cause: e, again: READ_AGAIN }
    );
  }
};

/**
 * The anchor's door to who is leaving. Unread, it answers nobody (only an anchored retirement binds) and calls `unread`;
 * a proposal passed over is said through `unread` too, so the anchor is never held up and never reads as complete.
 */
export const leavingForTheAnchor =
  (r: CompanyReach, companyKeys: KeysHeld, unread?: (why: string) => void) =>
  async (): Promise<BoundariesAtTheRaise> => {
    try {
      const read = await leavingBoundariesRead(leavingReadsOf(r), companyKeys);
      if (read.passedOver !== null) unread?.(read.passedOver);
      return { boundaries: read.boundaries, unchecked: read.unchecked };
    } catch (e) {
      if (!(e instanceof LeavingNotRead)) throw e;
      unread?.(e.message);
      return { boundaries: new Map(), unchecked: new Set() };
    }
  };
