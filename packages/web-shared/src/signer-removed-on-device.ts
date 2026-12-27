/**
 * A signer removed from this device: the removal raised, approved and carried out on the chain, then the leaving
 * seat's retirement filed and anchored, and the company's key changed after it.
 */
import type { RecordsKeyStatement } from 'midnight-identity/profile/records-key';
import type { KeysHeld } from 'vaults-core/core/company-key.js';
import type { Hex } from 'vaults-core/core/crypto.js';
import type { RetirementTerms } from 'vaults-core/core/proposal-filing.js';
import { noAdminLeftRefusal, removalThresholdRefusal } from 'vaults-core/core/vault-approvers.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { NO_RETIREMENT, recordedIs, retirementDigestOf } from 'vaults-core/midnight/retirement-digest.js';
import type { DirectorySeat, SeatChange } from 'vaults-core/midnight/seat-directory.js';

import {
  type GovernanceDoors,
  type GovernedOutcome,
  governOnDevice,
  riseWaitsForTheDirectory,
  stepsOf,
  type ThresholdChangeSteps
} from './company-change-on-device.js';
import { type KeyRotated, type RotationDoors } from './company-key-here.js';
import { rotateTheCompanyKeyHere } from './company-key-sealed.js';
import { sameGovernance } from './governance-compared.js';
import { HEX64 } from './governed-call-on-device.js';
import { refusedBeforeSending } from './hand-over.js';
import { removedNotRetired } from './key-change-owed.js';
import {
  EVERY_RECORD_ASKED,
  leaversPendingIn,
  type RaiseRead,
  removalRefusalHere,
  retirementFiledHere,
  retirementTermsHere
} from './retirement-signed-here.js';
import { NotOpenedOnThisDevice } from './round-opened-here.js';
import { seatRaisingTheBarHere } from './seat-raising-the-bar-here.js';
import { removalsOpenHere, seatsLeavingHere } from './seats-leaving-here.js';
import { type DirectoryHere, directoryNotYetAnchored } from './vault-page-doors.js';

/* ── A SIGNER REMOVED, FROM THIS DEVICE ──────────────────────────────────────── */

/** What a removal asks of this device beyond any governance change. */
export type RemovalDoors = GovernanceDoors & {
  /** The seats the chain holds that the company's roster has admitted, the ones that may still admit a signer. */
  readonly admittedSeats: () => Promise<readonly string[]>;
  /**
   * The leaving seat's records-key statement as the roster this device believes holds it, exactly as its own wallet
   * signed it (`leaversStatementIn`); null where no statement counts for the seat.
   */
  readonly leaversStatement: (seat: DirectorySeat) => Promise<RecordsKeyStatement | null>;
  /**
   * Files a change to the company's directory as the version given and anchors it at once (`directoryChangeFiledHere`).
   * Absent, no removal is finished from this device.
   */
  readonly directoryChange?: (change: SeatChange, version: number) => Promise<unknown>;
  /** What changing the company's key needs once a removal is carried out and its retirement anchored; absent, none is. */
  readonly companyKey?: Pick<
    RotationDoors,
    | 'filings'
    | 'served'
    | 'payKeyOpened'
    | 'payKeyCircuits'
    | 'account'
    | 'onChain'
    | 'waiting'
    | 'admitted'
    | 'file'
    | 'revoked'
  >;
};

/**
 * The removal is open on the chain and can never be carried out there: a signer was removed or replaced since it was
 * raised, so the account refuses it (`requireApproved`). Nothing was filed or sent.
 */
export class RemovalRaisedAgain extends Error {
  constructor() {
    super(
      'a signer was removed or replaced since this removal was raised, so the chain will never carry it out. Nothing was filed ' +
        'or sent. Withdraw it from the device of the signer who raised it, then raise the removal again: a retirement already ' +
        'anchored for this seat stays, and is not signed again.'
    );
    this.name = 'RemovalRaisedAgain';
  }
}

/** The removal's proposal is closed, and the account this wallet reads still seats the signer: they are not said to be gone. */
export class SeatStillHeld extends Error {
  readonly nothingWasSent = false;
  constructor() {
    super(
      "the removal was sent, and the company's account, as this wallet reads it, still holds this signer's seat. They are " +
        'not removed until it does not. Open the company again in a minute, and finish the removal from there.'
    );
    this.name = 'SeatStillHeld';
  }
}

/**
 * Where a removal stands after this device has done what it can, and, once it is done, what changing the company's key
 * came to. A change of the key that fails leaves the removal done.
 */
export type RemovalOutcome = GovernedOutcome & { readonly rotation?: KeyRotated };

/**
 * A removal done, and the company's key changed after it from this device where it can; whatever the change of the key
 * comes to, even a throw, the removal stays done.
 */
const rotatedAfter = async (
  doors: RemovalDoors,
  viewingKey: KeysHeld,
  leaf: string,
  outcome: RemovalOutcome
): Promise<RemovalOutcome> => {
  if (outcome.state !== 'done' || doors.companyKey === undefined || doors.records === undefined) return outcome;
  let rotation: KeyRotated;
  try {
    rotation = await rotateTheCompanyKeyHere(
      {
        ...doors.companyKey,
        accountId: doors.accountId,
        material: doors.material,
        records: doors.records,
        leaving: () => seatsLeavingHere(doors, viewingKey, true)
      },
      { leaf }
    );
  } catch (e) {
    rotation = { state: 'not-rotated', why: messageOf(e) };
  }
  return { ...outcome, rotation };
};

/**
 * Refuses, with nothing filed or sent, a removal the chain will never carry out; else the proposal as the account's
 * history holds it, or `no-history` where this page reads none.
 */
const refuseAnOutrunRemoval = async (doors: RemovalDoors, chainId: string): Promise<RaiseRead> => {
  if (doors.records!.roundsOnChain === undefined) return 'no-history';
  const read = (await doors.records!.roundsOnChain([chainId.toLowerCase()]))?.[chainId.toLowerCase()];
  if (read?.outrun === true) throw new RemovalRaisedAgain();
  return read;
};

/** Every directory version filed and not yet anchored, anchored from here where this device may; refused while one still waits. */
const directoryAnchoredFirst = async (doors: RemovalDoors): Promise<void> => {
  let here = await doors.records!.directory();
  if (directoryNotYetAnchored(here).length > 0 && doors.anchorDirectory !== undefined) {
    await doors.anchorDirectory();
    here = await doors.records!.directory();
  }
  const left = directoryNotYetAnchored(here);
  if (left.length > 0) {
    throw new Error(
      `The chain has removed the signer, and ${left.length > 1 ? 'versions' : 'version'} ${left.join(', ')} of the ` +
        "company's directory, the retirement among them, are filed and not yet anchored, so the company's key is not " +
        'changed yet. Anything this press already sent may have gone through and stands; nothing more is sent. Open the ' +
        'company on the device of a seat that may anchor, then finish the removal again.'
    );
  }
};

/**
 * **A REMOVAL THE CHAIN HAS CARRIED OUT, FINISHED FROM THIS DEVICE**: the leaf is off the chain, so its retirement,
 * as the removal's proposal sealed it, is filed in the directory and anchored, then the company's key is changed.
 */
const removalFinishedHere = async (
  doors: RemovalDoors,
  viewingKey: KeysHeld,
  leaf: string,
  here: DirectoryHere
): Promise<RemovalOutcome> => {
  const filed = await retirementFinishedHere(doors, viewingKey, leaf, here);
  await directoryAnchoredFirst(doors);
  return rotatedAfter(doors, viewingKey, leaf, filed);
};

/**
 * The retirement of `leaf` filed from this device, from the removals it opened or empty where the chain recorded none,
 * unless the directory already holds it or holds no entry for the seat; `NoRetirementToFile` when it has none to file.
 */
async function retirementFinishedHere(
  doors: RemovalDoors,
  viewingKey: KeysHeld,
  leaf: string,
  here: DirectoryHere
): Promise<RemovalOutcome> {
  const seat = here.dir.seats.find((x) => x.seat === leaf);
  if (seat === undefined || seat.retired !== null) return { state: 'done', round: null };
  const recorded = here.retiredOnChain(leaf);
  const carried =
    recorded === NO_RETIREMENT
      ? undefined
      : (await removalsOpenHere(doors, viewingKey, false)).find(
          (r) =>
            r.leaf === leaf &&
            r.opened.retirement !== undefined &&
            recordedIs(doors.accountId, leaf, r.opened.retirement, recorded)
        );
  if (
    (recorded === NO_RETIREMENT || carried !== undefined) &&
    (await retirementFiledHere(doors, leaf, carried?.opened.retirement))
  ) {
    return { state: 'done', round: null };
  }
  throw Object.assign(
    new Error(
      'The chain no longer holds this signer, and this device finds no retirement of their seat that the chain recorded. ' +
        'Nothing more was sent. Open the company on the device of a signer who approved the removal, which opens its ' +
        'retirement and files it.'
    ),
    { name: 'NoRetirementToFile' }
  );
}

/**
 * A removal the chain carried out and nobody finished, finished from this device: the retirement filed and anchored where
 * the directory does not hold it, then the company's key changed. Nothing is raised, approved or sent for the removal.
 * @throws SeatStillHeld while the account, as this wallet reads it, still holds the seat
 */
export async function carriedRemovalFinishedHere(
  doors: RemovalDoors,
  viewingKey: KeysHeld,
  leaf: string
): Promise<RemovalOutcome> {
  if (doors.records === undefined)
    throw new NotOpenedOnThisDevice(
      "This page cannot read the company's records, so it cannot finish a removal. Reload the page to get the current version."
    );
  const here = await doors.records.directory(EVERY_RECORD_ASKED);
  if (here.holders.seats.includes(leaf)) throw new SeatStillHeld();
  return removalFinishedHere(doors, viewingKey, leaf, here);
}

/**
 * The retirement of every seat the chain removed that the directory does not hold yet, each filed and anchored from this
 * device; one it cannot file is named in `left` with why, and holds up no other.
 */
export async function retirementsOwedFiledHere(
  doors: RemovalDoors,
  viewingKey: KeysHeld,
  here: DirectoryHere
): Promise<{
  readonly filed: readonly string[];
  readonly left: readonly { readonly seat: string; readonly why: string }[];
}> {
  const filed: string[] = [];
  const left: { seat: string; why: string }[] = [];
  for (const seat of removedNotRetired(here)) {
    try {
      await retirementFinishedHere(doors, viewingKey, seat, here);
      filed.push(seat);
    } catch (e) {
      left.push({ seat, why: messageOf(e) });
    }
  }
  if (filed.length > 0) await directoryAnchoredFirst(doors);
  return { filed, left };
}

/** The leaf and the approvals a removal asks for, each checked before anything is read; refused in words otherwise. */
function removalAskedOf(input: { leaf: string; newThreshold?: number }): { leaf: string; newThreshold: number } {
  const leaf = input.leaf.toLowerCase();
  if (!HEX64.test(leaf)) throw refusedBeforeSending(new Error("that is not a signer's seat. Nothing was sent."));
  const newThreshold = input.newThreshold ?? 0;
  if (!Number.isSafeInteger(newThreshold) || newThreshold < 0) {
    throw refusedBeforeSending(
      new Error(
        'the approvals needed once the signer is removed must be a whole number; 0 keeps the number in force. Nothing was sent.'
      )
    );
  }
  return { leaf, newThreshold };
}

/**
 * A signer removed as far as this device can take it: one proposal at the seat bar bound to its retirement's digest,
 * carried out on the chain first, then the retirement filed and the company's key changed; never on the service's word.
 */
export async function removeSignerOnDevice(
  doors: RemovalDoors,
  input: {
    viewingKey: KeysHeld;
    leaf: string;
    name: string;
    newThreshold?: number;
    summary?: string;
  } & ThresholdChangeSteps
): Promise<RemovalOutcome> {
  if (doors.records === undefined) {
    throw new NotOpenedOnThisDevice(
      "This page cannot read the company's records, so it cannot remove a signer. Reload the page to get " +
        'the current version.'
    );
  }
  const { leaf, newThreshold } = removalAskedOf(input);
  const records = doors.records;
  let here = await records.directory(EVERY_RECORD_ASKED);
  if (!here.holders.seats.includes(leaf)) return removalFinishedHere(doors, input.viewingKey, leaf, here);
  let seat = here.dir.seats.find((x) => x.seat === leaf);
  /* The removal asked, at the threshold asked: another open removal of the same seat is another proposal. */
  const digestOf = (terms: RetirementTerms | undefined): string => retirementDigestOf(doors.accountId, leaf, terms);
  const asked = (terms: RetirementTerms | undefined) => ({
    kind: 'remove-signer' as const,
    leaf,
    ...(newThreshold === 0 ? {} : { threshold: String(newThreshold) }),
    retirement: digestOf(terms)
  });
  const live = (await removalsOpenHere(doors, input.viewingKey)).find(
    (r) =>
      r.leaf === leaf &&
      r.opened.governance !== undefined &&
      sameGovernance(r.opened.governance, asked(r.opened.retirement))
  );
  /*
   * Before a raise, what the leaving seat entered and the anchor does not hold yet is anchored first, so the head the raise
   * lands over holds it. Once raised, what that seat files is past its boundary at the raise, and is not anchored for it.
   */
  if (
    live === undefined &&
    seat !== undefined &&
    seat.retired === null &&
    leaversPendingIn(here, seat.signingKey) > 0 &&
    doors.anchorDirectory !== undefined
  ) {
    await doors.anchorDirectory();
    here = await records.directory(EVERY_RECORD_ASKED);
    seat = here.dir.seats.find((x) => x.seat === leaf);
  }
  const made = seat === undefined || seat.retired !== null ? undefined : await retirementTermsHere(doors, here, seat);
  /*
   * Before a raise nothing has been sent. Once it is raised, the raise and anything this device sent before the check
   * stand, and a refusal sends nothing more for the removal from here.
   */
  const refuse = async (terms: RetirementTerms | undefined, raised = false, raise?: RaiseRead): Promise<void> => {
    const now = await records.directory(EVERY_RECORD_ASKED);
    const bound = raised
      ? null
      : (removalThresholdRefusal(now.holders, leaf as Hex, newThreshold) ??
        noAdminLeftRefusal(now.dir.seats, await doors.admittedSeats(), leaf));
    const why = bound?.replace(/\.$/u, '') ?? (await removalRefusalHere(doors, now, leaf, terms, raised, raise));
    if (why === null) return;
    throw refusedBeforeSending(
      new Error(
        raised
          ? `This removal is raised, and this device does not approve it or carry it out: ${why}. Nothing more is sent for it from here.`
          : `This removal is not raised from this device: ${why}. Nothing was sent.`
      )
    );
  };
  let outcome: GovernedOutcome;
  try {
    outcome = await governOnDevice(doors, {
      viewingKey: input.viewingKey,
      change: asked(live === undefined ? made : live.opened.retirement),
      summary:
        input.summary ??
        (newThreshold === 0
          ? `Remove ${input.name} as a signer`
          : `Remove ${input.name} as a signer, and need ${newThreshold} approvals`),
      body: {
        leaf: leaf as Hex,
        ...(newThreshold === 0 ? {} : { newThreshold }),
        ...(made === undefined ? {} : { retirement: made })
      },
      /* Before a raise, the terms about to be raised; at an approval or the carrying out, the proposal's own, judged at
       * the end of the block it was raised in. */
      before: async (opened) => {
        const raisingTheBar = await seatRaisingTheBarHere(doors, input.viewingKey);
        if (raisingTheBar !== null) throw new Error(raisingTheBar);
        if (opened === undefined) await refuse(made);
        else await refuse(opened.retirement, true, await refuseAnOutrunRemoval(doors, opened.chainId));
        if (newThreshold > 0) await riseWaitsForTheDirectory(doors, newThreshold);
        await input.before?.();
      },
      beforeCarry: async (opened) => {
        await refuseAnOutrunRemoval(doors, opened.chainId);
      },
      carry: (opened) => ({
        circuit: 'removeSignerAndSetThreshold',
        leaf,
        threshold: String(newThreshold),
        retirement: digestOf(opened.retirement),
        proposal: opened.chainId,
        proposalSalt: opened.salt,
        removing: true
      }),
      ...stepsOf(input)
    });
  } catch (e) {
    /* A carrying out that failed may have lost to another device's: whether the leaf is off is read from the chain again. */
    const now = await records.directory(EVERY_RECORD_ASKED);
    if (!now.holders.seats.includes(leaf)) return removalFinishedHere(doors, input.viewingKey, leaf, now);
    throw e;
  }
  if (outcome.state !== 'done') return outcome;
  const now = await records.directory(EVERY_RECORD_ASKED);
  if (now.holders.seats.includes(leaf)) throw new SeatStillHeld();
  return removalFinishedHere(doors, input.viewingKey, leaf, now);
}
