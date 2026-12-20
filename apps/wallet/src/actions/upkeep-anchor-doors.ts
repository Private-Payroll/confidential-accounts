/** The anchor's doors for a seat action's upkeep, through the step's view of the company or this wallet's own reads. */
import { anchoredOnTheWayIn } from '../../../../packages/web-shared/src/anchored-on-the-way-in.js';
import { anchorServiceThrough } from '../../../../packages/web-shared/src/anchored-through-the-view.js';
import { signerMaterialOf } from '../../../../packages/web-shared/src/private-state.js';
import { type AnchorDoors, anchorTheRecordsHere } from '../../../../packages/web-shared/src/records-anchored-here.js';
import { treeKeptHere } from '../../../../packages/web-shared/src/tree-kept-in-the-browser.js';
import { messageOf } from '../../../../src/core/what-was-thrown.js';
import { type CompanyReach } from './company-reach.js';
import { type Handed } from './hand-over-in-the-wallet.js';
import { leavingForTheAnchor } from './leaving-read-in-the-wallet.js';

/**
 * The anchor's doors, each through the step's view of the company or this wallet's own reads; `unread` is told why who
 * is leaving could not be read, so the act says it was left partial.
 */
export async function anchorDoorsIn(r: CompanyReach, unread?: (why: string) => void): Promise<AnchorDoors> {
  const found = await r.judges.keysFoundFor(r.accountId, r.sealed);
  return {
    accountId: r.accountId,
    material: signerMaterialOf(r.seat),
    manifest: r.stepView.current().manifest,
    tree: r.stepView.current().tree,
    ...treeKeptHere(),
    directory: () => r.stepView.current().directory(),
    directoryFilings: () => r.stepView.current().filings(),
    fileDirectory: async (filing) => {
      await r.stepView.current().write([{ to: 'directory', filing }]);
    },
    onChain: () => r.stepView.current().doors.onChain(),
    vouching: r.judges.vouchingFor(r.accountId),
    tagSeats: r.judges.tagSeatsFor(r.account),
    leaving: leavingForTheAnchor(r, found, unread),
    service: anchorServiceThrough(r.stepView),
    builder: r.builder,
    ...(r.handOver === undefined ? {} : { handOver: r.handOver }),
    view: r.stepView
  };
}

/** Anchors the directory first when a change raises the approvals needed, and marks the press as having sent something. */
export const anchorDirectoryDoorIn = (r: CompanyReach, handed: Handed) => async (): Promise<unknown> => {
  handed.over = true;
  return anchorTheRecordsHere(await anchorDoorsIn(r));
};

/** Anchors what is waiting, this action's own filings among them, even when the company was anchored within the day. */
export async function anchoredAtTheEnd(
  doors: AnchorDoors
): Promise<{ readonly anchored: number } | { readonly notAnchored: string }> {
  const first = await anchoredOnTheWayIn(doors);
  if ('waits' in first) {
    if (first.waits === 'this-seat-does-not-anchor')
      return {
        notAnchored: "this seat's role does not anchor the company's records; a seat that may anchor them does"
      };
    try {
      return { anchored: (await anchorTheRecordsHere(doors)).anchored };
    } catch (e) {
      return { notAnchored: messageOf(e) };
    }
  }
  return 'notAnchored' in first ? { notAnchored: first.notAnchored } : { anchored: first.anchored };
}
