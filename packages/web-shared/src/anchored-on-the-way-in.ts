/** The anchoring and filing again a seat action does on its way in and at its end, so no entry a seat filed is lost. */
import { type Hex, signingPublicKeyOf } from '../../../src/core/crypto.js';
import { messageOf } from '../../../src/core/what-was-thrown.js';
import { WITNESSED_AS } from '../../../src/midnight/record-manifest.js';
import { mayFile, type SeatChange } from '../../../src/midnight/seat-directory.js';
import { heldHere, throughTheView } from './anchored-through-the-view.js';
import { type AnchorDoors, type Anchored, AnchorNotMade, anchorTheRecordsHere } from './records-anchored-here.js';
import { type DirectoryBelieved, directoryNotYetAnchored } from './vault-page-doors.js';

/** How long a company's records may wait, with nothing of the directory waiting, before the anchor at a seat action's end anchors them unasked. */
export const ANCHORED_AT_LEAST_EVERY_MS = 24 * 60 * 60 * 1000;

/**
 * What the anchor at a seat action's end did, in words that say what resolves it; never thrown, so the action it ends is
 * never undone by it, and a filing left waiting is anchored by the next.
 */
type OnTheWayIn =
  | (Anchored & FiledAgainOnTheWayIn)
  | { readonly waits: 'anchored-within-a-day' | 'this-seat-does-not-anchor' }
  | ({ readonly notAnchored: string } & FiledAgainOnTheWayIn);

/** What the anchor filed again before it anchored at once: this seat's own entry, passed over. */
interface FiledAgainOnTheWayIn {
  readonly filedAgain?: 'own-entry';
}

/**
 * Files this seat's own entry again as the directory's next version when the records passed it over and no seat believed
 * holds this key; its statement names no version, so the same entry serves. True when filed.
 */
async function ownEntryFiledAgain(given: AnchorDoors, here: DirectoryBelieved): Promise<boolean> {
  const doors = throughTheView(given);
  const mine = signingPublicKeyOf(doors.material.signingSecret as Hex);
  if (doors.fileDirectory === undefined || here.dir.seats.some((x) => x.signingKey === mine)) return false;
  const own = (here.passedOver ?? []).filter(
    (f) => f.change.kind === 'claim' && f.change.entry.statement.signingKey.toLowerCase() === mine
  );
  if (own.length === 0) return false;
  const filings = await doors.directoryFilings();
  await doors.fileDirectory({
    company: doors.accountId,
    version: filings.length + 1,
    change: own[own.length - 1]!.change
  });
  return true;
}

/** Files a change to the directory as version `signedFor` and anchors it at once; refused, with nothing filed, unless
 * that is the directory's next version. */
export async function directoryChangeFiledHere(
  given: AnchorDoors,
  change: SeatChange,
  signedFor: number
): Promise<{ readonly version: number; readonly anchor: Anchored | { readonly notAnchored: string } }> {
  const doors = throughTheView(given);
  if (doors.fileDirectory === undefined) {
    throw new AnchorNotMade(
      "this page cannot file a change to the company's directory. Nothing was filed. Reload the page to get the " +
        'current version'
    );
  }
  const filings = await doors.directoryFilings();
  if (filings.length + 1 !== signedFor) {
    throw new AnchorNotMade(
      `the change was signed for version ${signedFor} of the company's directory, and the directory holds ` +
        `${filings.length} version${filings.length === 1 ? '' : 's'} now, so its signatures do not fit the next one. Nothing was filed. ` +
        'Have it signed again as the directory stands now'
    );
  }
  await doors.fileDirectory({ company: doors.accountId, version: signedFor, change });
  try {
    return { version: signedFor, anchor: await anchorTheRecordsHere(given) };
  } catch (e) {
    if (!(e instanceof AnchorNotMade)) throw e;
    return { version: signedFor, anchor: { notAnchored: e.message } };
  }
}

/** Anchors what was just filed again, saying what it filed; a refusal is said, never thrown. */
async function anchoredAtOnce(
  doors: AnchorDoors,
  filedAgain: NonNullable<FiledAgainOnTheWayIn['filedAgain']>
): Promise<OnTheWayIn> {
  try {
    return { ...(await anchorTheRecordsHere(doors)), filedAgain };
  } catch (e) {
    return { notAnchored: messageOf(e), filedAgain };
  }
}

/* One such anchor at a time per company on this device: a second asked for while one runs waits on it. */
const onTheWayIn = new Map<string, Promise<OnTheWayIn>>();

/**
 * The anchor a seat action asks for, after what it owes is filed again: at once when a directory version waits, otherwise
 * when the last anchor call landed a day ago or more by its block's time. Nothing waiting sends nothing.
 */
export function anchoredOnTheWayIn(doors: AnchorDoors): Promise<OnTheWayIn> {
  const running = onTheWayIn.get(doors.accountId);
  if (running !== undefined) return running;
  const now = doors.now ?? (() => new Date());
  const attempt = (async (): Promise<OnTheWayIn> => {
    try {
      const here = await throughTheView(doors).directory();
      /* A change filed is anchored at once by the device that filed it, so a later change of who holds the account cannot leave it unanchored under a threshold it was not signed at. */
      if (await ownEntryFiledAgain(doors, here)) return await anchoredAtOnce(doors, 'own-entry');
      const mine = signingPublicKeyOf(doors.material.signingSecret as Hex);
      const seat = here.dir.seats.find((x) => x.signingKey === mine);
      if (seat === undefined || seat.retired !== null || !mayFile(seat).includes(WITNESSED_AS)) {
        return { waits: 'this-seat-does-not-anchor' };
      }
      const { landed, records } = await heldHere({ ...doors, directory: async () => here }, {});
      /* When the account's last anchor call landed: the time its block's author set, as the account's history holds it. */
      const last = landed.length === 0 ? Number.NaN : landed[landed.length - 1]!.at;
      const since = now().getTime() - last;
      if (
        records.stopped === null &&
        Number.isFinite(since) &&
        since >= 0 &&
        since < ANCHORED_AT_LEAST_EVERY_MS &&
        directoryNotYetAnchored({ dir: here.dir, records, refusedAt: here.refusedAt }).length === 0
      ) {
        return { waits: 'anchored-within-a-day' };
      }
      return await anchorTheRecordsHere(doors);
    } catch (e) {
      return { notAnchored: messageOf(e) };
    }
  })().finally(() => {
    onTheWayIn.delete(doors.accountId);
  });
  onTheWayIn.set(doors.accountId, attempt);
  return attempt;
}
